import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getActiveWindow, hasWindowEndpoints, isWindowConfigured, windowLabel } from '../src/lib/predictor.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/lib/storage.js';

const withAddresses = (overrides = {}) =>
  normalizeSettings({
    ...DEFAULT_SETTINGS,
    googleMapsApiKey: 'test-key',
    savedAddresses: [
      { id: 'addr-home', label: 'Home', address: '1 Main St', placeId: '', latLng: null },
      { id: 'addr-work', label: 'Office', address: '2 Market St', placeId: '', latLng: null },
    ],
    ...overrides,
  });

test('a window is configured when both endpoints resolve from the address book', () => {
  const settings = withAddresses();
  assert.equal(isWindowConfigured(settings, getActiveWindow(settings)), true);
});

test('a window is not configured when an endpoint has no address', () => {
  const settings = withAddresses({
    savedAddresses: [
      { id: 'addr-home', label: 'Home', address: '', placeId: '', latLng: null },
      { id: 'addr-work', label: 'Office', address: '2 Market St', placeId: '', latLng: null },
    ],
  });
  assert.equal(isWindowConfigured(settings, getActiveWindow(settings)), false);
});

test('a window is not configured without a Maps API key', () => {
  const settings = withAddresses({ googleMapsApiKey: '' });
  assert.equal(isWindowConfigured(settings, getActiveWindow(settings)), false);
});

test('hasWindowEndpoints ignores the API key', () => {
  const settings = withAddresses({ googleMapsApiKey: '' });
  assert.equal(hasWindowEndpoints(settings, getActiveWindow(settings)), true);
  assert.equal(hasWindowEndpoints(settings, null), false);
});

test('windowLabel names a window after its origin and destination labels', () => {
  const settings = withAddresses();
  assert.equal(windowLabel(settings, getActiveWindow(settings)), 'Home → Office');
});

test('normalizeSettings migrates address shortnames and drops retired settings', () => {
  const settings = normalizeSettings({
    calendarMode: 'google',
    googleOAuthClientId: 'client-id',
    calendarConnected: true,
    savedAddresses: [{ id: 'addr-home', shortname: 'Home', label: 'Home', address: '1 Main St' }],
    travelWindows: [
      {
        id: 'win-morning',
        shortname: 'Home → Office',
        days: [1],
        windowStart: '08:30',
        windowEnd: '10:00',
        originAddressId: 'addr-home',
        destinationAddressId: 'addr-work',
        checkTime: '08:00',
        intervalMinutes: 15,
      },
    ],
  });
  assert.equal(settings.calendarMode, undefined);
  assert.equal(settings.googleOAuthClientId, undefined);
  assert.equal(settings.savedAddresses[0].label, 'Home');
  assert.equal('shortname' in settings.savedAddresses[0], false);
  assert.equal('checkTime' in settings.travelWindows[0], false);
  assert.equal(settings.travelWindows[0].enabled, true);
});
