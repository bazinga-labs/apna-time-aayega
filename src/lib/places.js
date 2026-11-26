/**
 * Google Maps Platform Places API (New) Autocomplete client.
 * Docs: https://developers.google.com/maps/documentation/places/web-service/place-autocomplete?utm_campaign=gmp_git_agentskills_v1
 */

const PLACES_AUTOCOMPLETE_ENDPOINT = 'https://places.googleapis.com/v1/places:autocomplete';
const GMP_SOLUTION_ID = 'gmp_git_agentskills_v1';
const AUTOCOMPLETE_FIELD_MASK =
  'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat';

/**
 * Fetches address & place autocomplete predictions via Places API (New).
 */
export async function fetchPlaceAutocomplete({
  apiKey,
  input,
  sessionToken,
  regionCode = '',
  fetchImpl = fetch,
}) {
  const query = String(input || '').trim();
  if (!apiKey || query.length < 3) {
    return [];
  }

  const body = {
    input: query,
    sessionToken: sessionToken || crypto.randomUUID(),
  };

  if (regionCode) {
    body.regionCode = regionCode;
  }

  const response = await fetchImpl(PLACES_AUTOCOMPLETE_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey.trim(),
      'X-Goog-FieldMask': AUTOCOMPLETE_FIELD_MASK,
      'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ID,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let message = `Places Autocomplete error (${response.status})`;
    try {
      const errJson = await response.json();
      if (errJson?.error?.message) {
        message = `Places API (${response.status}): ${errJson.error.message}`;
      }
    } catch {
      // Ignore parse error
    }
    throw new Error(message);
  }

  const data = await response.json();
  const suggestions = Array.isArray(data?.suggestions) ? data.suggestions : [];

  return suggestions
    .map((item) => item?.placePrediction)
    .filter(Boolean)
    .map((pred) => ({
      placeId: pred.placeId || '',
      text: pred.text?.text || '',
      mainText: pred.structuredFormat?.mainText?.text || pred.text?.text || '',
      secondaryText: pred.structuredFormat?.secondaryText?.text || '',
    }))
    .filter((p) => p.text);
}
