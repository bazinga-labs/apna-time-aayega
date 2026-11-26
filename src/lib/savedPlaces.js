/**
 * Google Maps Takeout GeoJSON/JSON importer for the Address Book.
 */

/**
 * Parses Google Maps Takeout JSON/GeoJSON ("Saved Places.json" / "Labeled places.json")
 * or a plain JSON array of { label, address } objects.
 *
 * Google Takeout GeoJSON feature shape:
 * {
 *   "type": "Feature",
 *   "geometry": { "type": "Point", "coordinates": [lng, lat] },
 *   "properties": {
 *     "Location": { "Address": "...", "Business Name": "...", "Geo Coordinates": { ... } },
 *     "Title": "..."
 *   }
 * }
 */
export function parseImportedSavedPlaces(rawText) {
  const parsed = JSON.parse(String(rawText || '').trim());
  const imported = [];

  if (parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
    for (const feat of parsed.features) {
      const props = feat?.properties || {};
      const loc = props.Location || props.location || {};
      const label = String(
        props.Title ||
          props.title ||
          props.name ||
          loc['Business Name'] ||
          loc.name ||
          ''
      ).trim();
      const address = String(loc.Address || loc.address || props.address || '').trim();

      let latLng = null;
      const coords = feat?.geometry?.coordinates;
      if (
        Array.isArray(coords) &&
        coords.length >= 2 &&
        Number.isFinite(coords[0]) &&
        Number.isFinite(coords[1]) &&
        (coords[0] !== 0 || coords[1] !== 0)
      ) {
        latLng = { latitude: Number(coords[1]), longitude: Number(coords[0]) };
      }

      if (!label && !address && !latLng) continue;

      imported.push({
        id: `saved-${Date.now()}-${imported.length}`,
        label: label || address || 'Saved Place',
        address: address || (latLng ? `${latLng.latitude.toFixed(5)}, ${latLng.longitude.toFixed(5)}` : ''),
        placeId: '',
        latLng,
        source: 'takeout',
      });
    }
    return imported;
  }

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item) continue;
      const label = String(item.label || item.name || item.title || '').trim();
      const address = String(item.address || '').trim();
      if (!label && !address) continue;
      imported.push({
        id: `saved-${Date.now()}-${imported.length}`,
        label: label || address,
        address: address || label,
        placeId: String(item.placeId || '').trim(),
        latLng: item.latLng || null,
        source: 'import',
      });
    }
    return imported;
  }

  throw new Error('Unrecognized file format. Upload a Google Takeout GeoJSON (.json) file.');
}

/**
 * Merges newly imported places into existing savedAddresses without duplicating labels.
 */
export function mergeSavedAddresses(existing = [], incoming = []) {
  const result = [...existing];
  const indexByLabel = new Map();
  result.forEach((item, idx) => {
    indexByLabel.set(String(item.label || '').trim().toLowerCase(), idx);
  });

  for (const item of incoming) {
    const key = String(item.label || '').trim().toLowerCase();
    if (!key) continue;
    if (indexByLabel.has(key)) {
      result[indexByLabel.get(key)] = { ...result[indexByLabel.get(key)], ...item };
    } else {
      indexByLabel.set(key, result.length);
      result.push(item);
    }
  }
  return result;
}
