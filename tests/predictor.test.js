import test from 'node:test';
import assert from 'node:assert/strict';

import {
  checkTimeFor,
  generateDepartureSlots,
  getNextDailyAlarmMs,
  resolveTargetDate,
} from '../src/lib/time.js';
import {
  buildComputeRoutesBody,
  buildWaypoint,
  parseProtobufDurationSeconds,
} from '../src/lib/routes.js';
import { fetchPlaceAutocomplete } from '../src/lib/places.js';
import {
  mergeSavedAddresses,
  parseImportedSavedPlaces,
} from '../src/lib/savedPlaces.js';
import { buildManualBusyEvents, findSlotConflicts } from '../src/lib/conflicts.js';
import { evaluateCommuteWindow } from '../src/lib/predictor.js';

test('generateDepartureSlots generates 15-minute slots across 08:30-10:00', () => {
  const now = new Date(2026, 10, 24, 8, 0, 0); // 8:00 AM local
  const targetDate = new Date(2026, 10, 24, 0, 0, 0);
  const slots = generateDepartureSlots({
    targetDate,
    windowStart: '08:30',
    windowEnd: '10:00',
    intervalMinutes: 15,
    now,
  });

  assert.equal(slots.length, 7);
  assert.deepEqual(
    slots.map((s) => s.slotKey),
    ['08:30', '08:45', '09:00', '09:15', '09:30', '09:45', '10:00']
  );
  assert.ok(slots.every((s) => s.isFuture === true));
});

test('resolveTargetDate rolls to tomorrow when auto mode is run after windowEnd', () => {
  const now = new Date(2026, 10, 24, 12, 15, 0); // 12:15 PM
  const { targetDate, rolledToTomorrow } = resolveTargetDate({
    windowEnd: '10:00',
    targetDateMode: 'auto',
    now,
  });
  assert.equal(rolledToTomorrow, true);
  assert.equal(targetDate.getDate(), 25);
});

test('getNextDailyAlarmMs skips weekends when activeDays is Mon-Fri', () => {
  // Friday Nov 27, 2026 at 8:05 AM -> next Mon-Fri 8:00 AM is Monday Nov 30
  const fridayAfter8 = new Date(2026, 10, 27, 8, 5, 0);
  const nextMs = getNextDailyAlarmMs({
    checkTime: '08:00',
    activeDays: [1, 2, 3, 4, 5],
    now: fridayAfter8,
  });
  const nextDate = new Date(nextMs);
  assert.equal(nextDate.getDay(), 1);
  assert.equal(nextDate.getDate(), 30);
  assert.equal(nextDate.getHours(), 8);
  assert.equal(nextDate.getMinutes(), 0);
});

test('buildComputeRoutesBody omits departureTime when null and sets trafficModel for TRAFFIC_AWARE_OPTIMAL', () => {
  const body = buildComputeRoutesBody({
    originAddress: 'Origin St',
    destinationAddress: 'Office Ave',
    departureTimeIso: null,
    routingPreference: 'TRAFFIC_AWARE_OPTIMAL',
  });

  assert.equal(body.travelMode, 'DRIVE');
  assert.equal(body.routingPreference, 'TRAFFIC_AWARE_OPTIMAL');
  assert.equal(body.trafficModel, 'BEST_GUESS');
  assert.equal('departureTime' in body, false);
  assert.equal(parseProtobufDurationSeconds('1540s'), 1540);
});

test('evaluateCommuteWindow picks fastest conflict-free departure slot and respects meeting buffer', async () => {
  const now = new Date(2026, 10, 24, 8, 0, 0);

  // Simulated durations per departure slot:
  // 08:30 -> 35 min (arrives 09:05 -> conflicts with the 09:00-09:30 meeting)
  // 08:45 -> 30 min (arrives 09:15 -> conflicts)
  // 09:00 -> 28 min (departs during the meeting -> conflicts)
  // 09:15 -> 25 min (departs during the meeting -> conflicts)
  // 09:30 -> 24 min (clear, fastest clear slot)
  // 09:45 -> 29 min (clear)
  // 10:00 -> 32 min (clear)
  const durationMap = new Map([
    ['08:30', 35 * 60],
    ['08:45', 30 * 60],
    ['09:00', 28 * 60],
    ['09:15', 25 * 60],
    ['09:30', 24 * 60],
    ['09:45', 29 * 60],
    ['10:00', 32 * 60],
  ]);

  const analysis = await evaluateCommuteWindow({
    settings: {
      googleMapsApiKey: 'test-key',
      savedAddresses: [
        { id: 'home', label: 'Home', address: '1 Main St', placeId: '', latLng: null },
        { id: 'office', label: 'Office', address: '2 Market St', placeId: '', latLng: null },
      ],
      manualEvents: [{ id: 'm1', summary: 'Team Standup', startHHMM: '09:00', endHHMM: '09:30' }],
      meetingBufferMinutes: 5,
    },
    travelWindow: {
      id: 'win-test',
      days: [1, 2, 3, 4, 5],
      windowStart: '08:30',
      windowEnd: '10:00',
      originAddressId: 'home',
      destinationAddressId: 'office',
      enabled: true,
    },
    includeNowCheck: false,
    now,
    routeFetcher: async ({ departureTimeIso }) => {
      const d = new Date(departureTimeIso);
      const key = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const dur = durationMap.get(key);
      return {
        durationSeconds: dur,
        staticDurationSeconds: 20 * 60,
        trafficDelaySeconds: dur - 20 * 60,
        distanceMeters: 16093,
        routeDescription: 'Test Highway',
      };
    },
  });

  assert.equal(analysis.windowName, 'Home → Office');
  assert.equal(analysis.allSlotsConflicting, false);
  assert.equal(analysis.bestSlot.slotKey, '09:30');
  assert.equal(analysis.bestSlot.durationSeconds, 24 * 60);
  assert.equal(analysis.slots.find((s) => s.slotKey === '08:30').hasConflict, true);
  assert.equal(analysis.slots.find((s) => s.slotKey === '09:00').hasConflict, true);
  assert.equal(analysis.slots.find((s) => s.slotKey === '09:30').hasConflict, false);
  assert.equal(analysis.nowDurationSeconds, null);
});

test('evaluateCommuteWindow reports the live now drive time when the now check is enabled', async () => {
  const now = new Date(2026, 10, 24, 8, 0, 0);
  const analysis = await evaluateCommuteWindow({
    settings: {
      googleMapsApiKey: 'test-key',
      savedAddresses: [
        { id: 'home', label: 'Home', address: '1 Main St', placeId: '', latLng: null },
        { id: 'office', label: 'Office', address: '2 Market St', placeId: '', latLng: null },
      ],
      manualEvents: [],
    },
    travelWindow: {
      id: 'win-test',
      days: [1, 2, 3, 4, 5],
      windowStart: '08:30',
      windowEnd: '08:45',
      originAddressId: 'home',
      destinationAddressId: 'office',
      enabled: true,
    },
    now,
    routeFetcher: async ({ departureTimeIso }) => ({
      durationSeconds: departureTimeIso === null ? 42 * 60 : 30 * 60,
      staticDurationSeconds: 30 * 60,
      trafficDelaySeconds: 0,
      distanceMeters: 0,
      routeDescription: 'Test',
    }),
  });
  assert.equal(analysis.nowDurationSeconds, 42 * 60);
});

test('findSlotConflicts flags buffer shortfall before a meeting', () => {
  const depart = new Date(2026, 10, 24, 8, 30, 0).getTime();
  const arrive = new Date(2026, 10, 24, 8, 57, 0).getTime(); // 3 min before 9:00 meeting
  const meetingStart = new Date(2026, 10, 24, 9, 0, 0).getTime();
  const meetingEnd = new Date(2026, 10, 24, 9, 30, 0).getTime();

  const res = findSlotConflicts({
    departTimeMs: depart,
    arriveTimeMs: arrive,
    bufferMinutes: 5,
    busyEvents: [{ id: 'm1', summary: '1:1', startMs: meetingStart, endMs: meetingEnd }],
  });

  assert.equal(res.hasConflict, true);
  assert.match(res.conflicts[0].reason, /buffer/i);
});

test('buildWaypoint prioritizes placeId over address and falls back cleanly', () => {
  assert.deepEqual(
    buildWaypoint({ address: '123 St', placeId: 'ChIJ123' }),
    { placeId: 'ChIJ123' }
  );
  assert.deepEqual(
    buildWaypoint({ address: '123 St', placeId: '' }),
    { address: '123 St' }
  );
  assert.deepEqual(
    buildWaypoint({ address: '', placeId: '', latLng: { latitude: 37.4, longitude: -122.1 } }),
    { location: { latLng: { latitude: 37.4, longitude: -122.1 } } }
  );
});

test('parseImportedSavedPlaces imports Google Takeout GeoJSON and merges by label', () => {
  const geojson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-122.084, 37.422] },
        properties: {
          Title: 'Office',
          Location: { Address: 'Office Park Way', 'Business Name': 'Office HQ' },
        },
      },
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-122.1, 37.4] },
        properties: {
          Title: 'Home',
          Location: { Address: 'Residential Rd' },
        },
      },
    ],
  });

  const imported = parseImportedSavedPlaces(geojson);
  assert.equal(imported.length, 2);
  assert.equal(imported[0].label, 'Office');
  assert.equal(imported[0].address, 'Office Park Way');
  assert.deepEqual(imported[0].latLng, { latitude: 37.422, longitude: -122.084 });

  const merged = mergeSavedAddresses(
    [{ id: '1', label: 'Home', address: 'Old Address', placeId: '', latLng: null }],
    imported
  );
  assert.equal(merged.length, 2);
  assert.equal(merged.find((a) => a.label.toLowerCase() === 'home').address, 'Residential Rd');
});

test('fetchPlaceAutocomplete sends required Places API New headers and maps predictions', async () => {
  let capturedUrl = '';
  let capturedInit = null;
  const results = await fetchPlaceAutocomplete({
    apiKey: 'demo-key',
    input: '1600 Amph',
    sessionToken: 'tok-1',
    fetchImpl: async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return {
        ok: true,
        json: async () => ({
          suggestions: [
            {
              placePrediction: {
                placeId: 'ChIJabc',
                text: { text: 'Place A, City' },
                structuredFormat: {
                  mainText: { text: 'Place A' },
                  secondaryText: { text: 'City' },
                },
              },
            },
          ],
        }),
      };
    },
  });

  assert.equal(capturedUrl, 'https://places.googleapis.com/v1/places:autocomplete');
  assert.equal(capturedInit.headers['X-Goog-Maps-Solution-ID'], 'gmp_git_agentskills_v1');
  assert.equal(results.length, 1);
  assert.equal(results[0].placeId, 'ChIJabc');
  assert.equal(results[0].mainText, 'Place A');
});

test('background.js loads all module imports and registers MV3 listeners cleanly', async () => {
  const noopEvent = () => ({ addListener: () => {} });
  globalThis.chrome = {
    runtime: {
      onInstalled: noopEvent(),
      onStartup: noopEvent(),
      onMessage: noopEvent(),
      getURL: (p) => `chrome-extension://test/${p}`,
    },
    alarms: {
      onAlarm: noopEvent(),
      clear: async () => true,
      create: async () => {},
      get: async () => null,
    },
    notifications: {
      onClicked: noopEvent(),
      create: async () => {},
      clear: async () => {},
    },
    action: {
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {},
      getBadgeText: async () => '',
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
      onChanged: noopEvent(),
    },
  };

  const bg = await import('../src/background.js');
  assert.equal(typeof bg.syncAllWindowAlarms, 'function');
  assert.equal(typeof bg.runCommuteAnalysis, 'function');
  assert.equal(typeof bg.syncKeyBadge, 'function');
  delete globalThis.chrome;
});

test('checkTimeFor runs 30 minutes before a window opens', () => {
  assert.equal(checkTimeFor('08:30'), '08:00');
  assert.equal(checkTimeFor('17:00'), '16:30');
  assert.equal(checkTimeFor('00:10'), '00:00');
});

test('buildManualBusyEvents converts HH:MM entries on the target date and skips invalid ones', () => {
  const events = buildManualBusyEvents(
    [
      { id: 'late', summary: 'Late', startHHMM: '10:00', endHHMM: '10:30' },
      { id: 'early', summary: 'Early', startHHMM: '09:00', endHHMM: '09:15' },
      { id: 'backwards', summary: 'Backwards', startHHMM: '11:00', endHHMM: '10:00' },
    ],
    new Date(2026, 10, 24)
  );
  assert.deepEqual(events.map((e) => e.summary), ['Early', 'Late']);
});
