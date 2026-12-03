import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  QUOTA_USER_MESSAGE,
  RoutesQuotaError,
  guardRouteFetcher,
  isQuotaError,
  pacificDateKey,
} from '../src/lib/quota.js';
import { computeTrafficRoute } from '../src/lib/routes.js';
import { evaluateCommuteWindow } from '../src/lib/predictor.js';
import { evaluateReachTrip } from '../src/lib/reach.js';

test('the quota day follows Pacific time, where Google resets it', () => {
  assert.equal(pacificDateKey(new Date('2026-12-03T07:30:00Z')), '2026-12-02');
  assert.equal(pacificDateKey(new Date('2026-12-03T08:30:00Z')), '2026-12-03');
});

test('isQuotaError matches our error, HTTP 429, and Google quota text', () => {
  assert.equal(isQuotaError(new RoutesQuotaError()), true);
  assert.equal(isQuotaError({ status: 429, message: 'nope' }), true);
  assert.equal(isQuotaError(new Error("Quota exceeded for quota metric 'Directions'")), true);
  assert.equal(isQuotaError(new Error('Routes API (500): backend')), false);
});

test('a 429 from the Routes API becomes a short quota error', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 429,
    json: async () => ({ error: { message: 'Quota exceeded for project_number:2262470752' } }),
  });
  await assert.rejects(
    computeTrafficRoute({ apiKey: 'k', originAddress: 'A', destinationAddress: 'B', fetchImpl }),
    (err) => err instanceof RoutesQuotaError && err.message === QUOTA_USER_MESSAGE
  );
});

test('one quota failure stops the rest of a commute check', async () => {
  let calls = 0;
  await assert.rejects(
    evaluateCommuteWindow({
      settings: {
        googleMapsApiKey: 'k',
        savedAddresses: [
          { id: 'home', label: 'Home', address: '1 Main St' },
          { id: 'office', label: 'Office', address: '2 Market St' },
        ],
        manualEvents: [],
      },
      travelWindow: {
        id: 'win-2',
        windowStart: '08:30',
        windowEnd: '10:00',
        originAddressId: 'home',
        destinationAddressId: 'office',
      },
      includeNowCheck: false,
      now: new Date(2026, 11, 3, 7, 0),
      routeFetcher: async () => {
        calls += 1;
        throw new RoutesQuotaError();
      },
    }),
    (err) => err instanceof RoutesQuotaError
  );
  // Three calls can already be in flight; the other four slots are not sent.
  assert.equal(calls, 3);
});

test('a reach check stops sampling departures after the first quota failure', async () => {
  let calls = 0;
  await assert.rejects(
    evaluateReachTrip({
      settings: {
        googleMapsApiKey: 'k',
        savedAddresses: [
          { id: 'addr-home', label: 'Home', address: '1 Main St' },
          { id: 'addr-work', label: 'Office', address: '2 Market St' },
        ],
      },
      trip: { destination: 'work', arriveBy: '09:00', source: 'address' },
      now: new Date(2026, 11, 3, 8, 0),
      routeFetcher: async ({ departureTimeIso }) => {
        calls += 1;
        if (departureTimeIso) throw new Error('Quota exceeded for today');
        return { durationSeconds: 1500, trafficDelaySeconds: 0, routeDescription: 'I-680' };
      },
    }),
    (err) => err instanceof RoutesQuotaError
  );
  assert.equal(calls, 2);
});

test('guardRouteFetcher does not call through once the quota is used up', async () => {
  let calls = 0;
  const fetchRoute = guardRouteFetcher(async () => {
    calls += 1;
    throw new Error('HTTP 429: Quota exceeded');
  });
  await assert.rejects(fetchRoute({}), (err) => err instanceof RoutesQuotaError);
  await assert.rejects(fetchRoute({}), (err) => err instanceof RoutesQuotaError);
  assert.equal(calls, 1);
});
