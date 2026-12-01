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

/** Puts the store link and the default message into the share fields. */
export function fillShareFields(linkInput, messageInput) {
  linkInput.value = STORE_URL;
  messageInput.value = buildShareMessage();
}

/**
 * Wires Copy, WhatsApp, and Email. `openTab` receives the URL to open.
 * The caller fills the fields; this reads whatever the user left in them.
 */
export function bindShareActions({
  linkInput,
  messageInput,
  copyLinkButton,
  copyMessageButton,
  whatsappButton,
  emailButton,
  openTab,
}) {
  async function copyText(text, button) {
    const original = button.textContent;
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
    setTimeout(() => {
      button.textContent = original;
    }, 1500);
  }

  copyLinkButton.addEventListener('click', (event) => copyText(linkInput.value, event.currentTarget));
  copyMessageButton.addEventListener('click', (event) => copyText(messageInput.value, event.currentTarget));
  whatsappButton.addEventListener('click', () => openTab(whatsappUrl(messageInput.value)));
  emailButton.addEventListener('click', () => openTab(mailtoUrl({ body: messageInput.value })));
}
