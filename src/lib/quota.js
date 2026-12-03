/**
 * The Routes API daily quota. Google resets it at midnight Pacific time.
 * Once a call is rejected, further checks the same day only repeat the 429.
 */

export const QUOTA_USER_MESSAGE =
  'Google Maps route quota is used up for today. It resets overnight. A production key in the dashboard has a higher limit.';

export class RoutesQuotaError extends Error {
  constructor(message = QUOTA_USER_MESSAGE) {
    super(message);
    this.name = 'RoutesQuotaError';
  }
}

/** True for our own quota error, an HTTP 429, or Google's "Quota exceeded" text. */
export function isQuotaError(err) {
  return err?.name === 'RoutesQuotaError' || err?.status === 429 || /quota exceeded/i.test(String(err?.message || ''));
}

/** Today's date in Pacific time, as YYYY-MM-DD. That is the quota window. */
export function pacificDateKey(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Wraps a route fetcher so the first quota failure is remembered and later calls in the
 * same check are not sent. Concurrent calls already in flight still finish.
 */
export function guardRouteFetcher(routeFetcher) {
  let blocked = null;
  return async (opts) => {
    if (blocked) throw blocked;
    try {
      return await routeFetcher(opts);
    } catch (err) {
      if (isQuotaError(err)) blocked = err?.name === 'RoutesQuotaError' ? err : new RoutesQuotaError();
      if (blocked) throw blocked;
      throw err;
    }
  };
}
