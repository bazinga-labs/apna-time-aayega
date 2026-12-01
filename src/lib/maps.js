/**
 * Builds a Google Maps "directions" link for a commute.
 * The Maps URL API cannot take a departure time, so the link opens live directions only.
 * Docs: https://developers.google.com/maps/documentation/urls/get-started#directions-action
 */

const MAPS_DIRECTIONS_BASE = 'https://www.google.com/maps/dir/?api=1';

/**
 * Returns the query value Maps expects for one endpoint: its address, or "lat,lng".
 * Returns '' when the entry has neither.
 */
export function endpointQuery(entry) {
  if (!entry) return '';
  const address = String(entry.address || '').trim();
  if (address) return address;
  const { latitude, longitude } = entry.latLng || {};
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) return `${latitude},${longitude}`;
  return '';
}

/**
 * Directions URL from origin to destination, or null when either endpoint is unusable.
 */
export function buildMapsDirectionsUrl(originEntry, destEntry) {
  const origin = endpointQuery(originEntry);
  const destination = endpointQuery(destEntry);
  if (!origin || !destination) return null;
  const params = new URLSearchParams({ origin, destination, travelmode: 'driving' });
  return `${MAPS_DIRECTIONS_BASE}&${params.toString().replace(/\+/g, '%20')}`;
}
