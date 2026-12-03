/**
 * Google Maps Platform Routes API (v2) client.
 * Uses POST https://routes.googleapis.com/directions/v2:computeRoutes
 * Docs: https://developers.google.com/maps/documentation/routes/compute_route_directions?utm_campaign=gmp_git_agentskills_v1
 */

import { QUOTA_USER_MESSAGE, RoutesQuotaError } from './quota.js';

const ROUTES_API_ENDPOINT = 'https://routes.googleapis.com/directions/v2:computeRoutes';
export const GMP_SOLUTION_ID = 'gmp_git_agentskills_v1';
const ROUTES_FIELD_MASK =
  'routes.duration,routes.staticDuration,routes.distanceMeters,routes.description';

/**
 * Parses Google Routes API duration strings like "1540s" into integer seconds.
 */
export function parseProtobufDurationSeconds(durationStr) {
  if (typeof durationStr === 'number' && Number.isFinite(durationStr)) {
    return Math.round(durationStr);
  }
  const match = /^(\d+(?:\.\d+)?)s$/.exec(String(durationStr || '').trim());
  if (!match) return null;
  return Math.round(Number(match[1]));
}

/**
 * Formats a Routes API v2 Waypoint object.
 * Prefers Place ID when available (most accurate routing entry point),
 * falling back to address string or lat/lng coordinates.
 */
export function buildWaypoint({ address = '', placeId = '', latLng = null } = {}) {
  if (placeId) {
    return { placeId: String(placeId).trim() };
  }
  if (
    latLng &&
    Number.isFinite(latLng.latitude) &&
    Number.isFinite(latLng.longitude) &&
    !address
  ) {
    return {
      location: {
        latLng: {
          latitude: Number(latLng.latitude),
          longitude: Number(latLng.longitude),
        },
      },
    };
  }
  if (address) {
    return { address: String(address).trim() };
  }
  if (latLng && Number.isFinite(latLng.latitude) && Number.isFinite(latLng.longitude)) {
    return {
      location: {
        latLng: {
          latitude: Number(latLng.latitude),
          longitude: Number(latLng.longitude),
        },
      },
    };
  }
  return null;
}

/**
 * Builds the ComputeRoutes JSON request body.
 * Only sets `departureTime` when `departureTimeIso` is strictly in the future,
 * because the Routes API rejects past timestamps.
 */
export function buildComputeRoutesBody({
  originAddress = '',
  destinationAddress = '',
  originWaypoint = null,
  destinationWaypoint = null,
  departureTimeIso = null,
  routingPreference = 'TRAFFIC_AWARE_OPTIMAL',
  avoidTolls = false,
  avoidHighways = false,
  avoidFerries = false,
}) {
  const origin = originWaypoint || buildWaypoint({ address: originAddress });
  const destination = destinationWaypoint || buildWaypoint({ address: destinationAddress });

  const body = {
    origin,
    destination,
    travelMode: 'DRIVE',
    routingPreference,
    routeModifiers: {
      avoidTolls: Boolean(avoidTolls),
      avoidHighways: Boolean(avoidHighways),
      avoidFerries: Boolean(avoidFerries),
    },
    languageCode: 'en-US',
    units: 'IMPERIAL',
  };

  if (routingPreference === 'TRAFFIC_AWARE_OPTIMAL') {
    body.trafficModel = 'BEST_GUESS';
  }

  if (departureTimeIso) {
    body.departureTime = departureTimeIso;
  }

  return body;
}

/**
 * Calls Google Maps Routes API v2 computeRoutes for a single departure time.
 */
export async function computeTrafficRoute({
  apiKey,
  originAddress = '',
  destinationAddress = '',
  originWaypoint = null,
  destinationWaypoint = null,
  departureTimeIso = null,
  routingPreference = 'TRAFFIC_AWARE_OPTIMAL',
  avoidTolls = false,
  avoidHighways = false,
  avoidFerries = false,
  fetchImpl = fetch,
}) {
  if (!apiKey) {
    throw new Error('Google Maps API key is required.');
  }
  const hasOrigin = Boolean(originWaypoint || originAddress);
  const hasDestination = Boolean(destinationWaypoint || destinationAddress);
  if (!hasOrigin || !hasDestination) {
    throw new Error('Both origin and destination addresses are required.');
  }

  const body = buildComputeRoutesBody({
    originAddress,
    destinationAddress,
    originWaypoint,
    destinationWaypoint,
    departureTimeIso,
    routingPreference,
    avoidTolls,
    avoidHighways,
    avoidFerries,
  });

  const response = await fetchImpl(ROUTES_API_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey.trim(),
      'X-Goog-FieldMask': ROUTES_FIELD_MASK,
      'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
    },
    body: JSON.stringify(body),
  });

  if (response.status === 429) {
    throw new RoutesQuotaError(QUOTA_USER_MESSAGE);
  }

  if (!response.ok) {
    let message = `Routes API error (${response.status})`;
    try {
      const errJson = await response.json();
      if (errJson?.error?.message) {
        message = `Routes API (${response.status}): ${errJson.error.message}`;
      }
    } catch {
      const errText = await response.text().catch(() => '');
      if (errText) message = `Routes API (${response.status}): ${errText}`;
    }
    throw new Error(message);
  }

  const data = await response.json();
  const route = data?.routes?.[0];
  if (!route) {
    throw new Error('No driving route found between origin and destination.');
  }

  const durationSeconds = parseProtobufDurationSeconds(route.duration);
  const staticDurationSeconds =
    parseProtobufDurationSeconds(route.staticDuration) ?? durationSeconds;

  return {
    durationSeconds,
    staticDurationSeconds,
    trafficDelaySeconds: Math.max(0, (durationSeconds ?? 0) - (staticDurationSeconds ?? 0)),
    distanceMeters: Number(route.distanceMeters) || 0,
    routeDescription: route.description || 'Recommended route',
  };
}
