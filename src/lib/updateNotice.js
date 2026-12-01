/**
 * One-time notice after Chrome installs a newer version of this extension.
 * The notes are read from the packaged release_notes.txt; only the fact that
 * a notice is pending is stored.
 */

export const UPDATE_NOTICE_KEY = 'updateNotice';
export const UPDATE_NOTIFICATION_ID = 'extension-updated';

/**
 * True only for an extension update whose version string actually changed.
 * A same-version reload (unpacked Reload, dev live reload) and a first install do not qualify.
 */
export function shouldAnnounceUpdate(details, currentVersion) {
  return Boolean(
    details &&
      details.reason === 'update' &&
      details.previousVersion &&
      currentVersion &&
      details.previousVersion !== currentVersion
  );
}

/**
 * Drops the developer-tooling section, which is for the git tag, not the product.
 * The cut is the first line whose text starts with "Developer tooling".
 */
export function userFacingNotes(text) {
  const lines = String(text || '').split(/\r?\n/);
  const cut = lines.findIndex((line) => line.trim().toLowerCase().startsWith('developer tooling'));
  return (cut === -1 ? lines : lines.slice(0, cut)).join('\n').trim();
}

export function updateNotificationCopy({ version, previousVersion }) {
  return {
    title: `Apna Time Aayega updated to ${version}`,
    message: `Updated from ${previousVersion}. Open to see what changed.`,
  };
}

export async function loadReleaseNotes() {
  try {
    const res = await fetch(chrome.runtime.getURL('release_notes.txt'));
    if (!res.ok) return '';
    return userFacingNotes(await res.text());
  } catch {
    return '';
  }
}

export async function readUpdateNotice() {
  const stored = await chrome.storage.local.get(UPDATE_NOTICE_KEY);
  const notice = stored[UPDATE_NOTICE_KEY];
  if (!notice?.version || !notice?.previousVersion) return null;
  return { version: notice.version, previousVersion: notice.previousVersion };
}

export function dismissUpdateNotice() {
  return chrome.storage.local.remove(UPDATE_NOTICE_KEY);
}

/**
 * Fills `root` while an update notice is pending, and clears it when the notice is dismissed
 * from this page or any other one.
 */
export async function mountUpdateNotice(root) {
  async function show() {
    const notice = await readUpdateNotice();
    if (!notice) {
      root.replaceChildren();
      root.classList.add('hidden');
      return;
    }
    const notes = await loadReleaseNotes();
    root.classList.remove('hidden');
    root.replaceChildren();

    const title = document.createElement('p');
    title.className = 'update-notice-title';
    title.textContent = `Updated from ${notice.previousVersion} to ${notice.version}`;

    const body = document.createElement('pre');
    body.className = 'update-notice-notes';
    body.textContent = notes || 'This version is installed. The release notes could not be loaded.';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary btn-sm';
    button.id = 'dismissUpdateNotice';
    button.textContent = 'Got it';
    button.addEventListener('click', () => {
      dismissUpdateNotice().catch(() => {});
    });

    root.append(title, body, button);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && UPDATE_NOTICE_KEY in changes) show().catch(() => {});
  });
  await show();
}
