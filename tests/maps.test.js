import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMapsDirectionsUrl, endpointQuery } from '../src/lib/maps.js';

const home = { address: '1 Main St, Pleasanton, CA' };
const office = { address: '2 Market St & 1st, San Francisco' };

test('directions URL carries encoded origin, destination and driving mode', () => {
  const url = new URL(buildMapsDirectionsUrl(home, office));
  assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(url.searchParams.get('api'), '1');
  assert.equal(url.searchParams.get('origin'), home.address);
  assert.equal(url.searchParams.get('destination'), office.address);
  assert.equal(url.searchParams.get('travelmode'), 'driving');
});

test('an endpoint without an address falls back to lat,lng', () => {
  assert.equal(endpointQuery({ address: '', latLng: { latitude: 37.5, longitude: -121.9 } }), '37.5,-121.9');
});

test('the URL is null when either endpoint is unusable', () => {
  assert.equal(buildMapsDirectionsUrl({ address: '' }, office), null);
  assert.equal(buildMapsDirectionsUrl(home, null), null);
});
