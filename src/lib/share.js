/**
 * "Share this plugin" helpers. Only the public Chrome Web Store link is shared; no user data.
 */

export const STORE_URL =
  'https://chromewebstore.google.com/detail/apna-time-aayega/lfcghbipgldelgpiacbiaaocekjddpof';

export const SHARE_SUBJECT = 'Apna Time Aayega: find the best time to leave';

/**
 * Default message, ending with the store link.
 */
export function buildShareMessage(url = STORE_URL) {
  return `Check out Apna Time Aayega, a Chrome extension that predicts the best time to leave for your commute using Google Maps traffic. ${url}`;
}

export function whatsappUrl(message) {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

export function mailtoUrl({ subject = SHARE_SUBJECT, body }) {
  return `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
