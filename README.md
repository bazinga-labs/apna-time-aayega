# Apna Time Aayega (Chrome Extension)

A Manifest V3 Chrome Extension that checks Google Maps **Routes API** traffic predictions across your daily travel windows (e.g., **8:30 AM – 10:00 AM**), then notifies you at **8:00 AM** with the best time to leave.

## Features

- **Traffic-Aware Window Scan**: Evaluates every 15-minute departure slot across each travel window using Google Maps Platform `computeRoutes` (`TRAFFIC_AWARE_OPTIMAL` + `departureTime`). It also reports the live "now" drive time.
- **Travel Windows**: Each window sets days of the week, a start and end time, an origin and destination from your Address Book, and an enabled flag. Windows are named after their endpoints (for example, "Home → Office").
- **Address Book + Places Autocomplete**: Each address is a compact `[Label] [Address]` row with **Places API (New)** autocomplete.
- **Busy Times**: Add manual busy blocks under Preferences. Departures whose trip plus buffer overlaps a busy block are marked as conflicts.
- **Daily Scheduler & Desktop Alert**: Uses `chrome.alarms` and `chrome.notifications` to run each enabled window at 30 minutes before it opens, and updates the extension badge with the best departure time.
- **Time-to-Leave Reminder**: After any check, a second alarm fires a few minutes (default 10, set in Preferences) before that window's best departure time. It re-checks traffic first, then notifies "leave in N min", or says the best time moved if traffic changed. The latest check for each window decides its reminder. It needs desktop notifications on, Chrome running, and is skipped when the best time is less than a minute away or already past.
- **Reach by**: At the top of the popup, `Reach [Home | Work] [today | tomorrow] by [time] from [source]`, then the same slate as a travel window: **Check**, **Open in Google Maps**, the live commute, the best leave time, and up to eight later departures colored by traffic. The time box suggests every 15 minutes for the rest of today, or the whole of tomorrow, with your last five times first (marked Recent), and accepts typed times such as `9`, `930` or `5:45 pm`. The source is **Current Location** (the `geolocation` permission, read only when you press Check) or the other end of the commute: Office when going Home, Home when going to Work. **Check** samples departures on the quarter hour before the arrival time and shows the latest one that still arrives on time, plus an earlier one when it saves 5 minutes or more of driving. If even leaving now is late, it says by how much. Busy times are not applied. **Remind when to leave** sets one reminder, using the Preferences lead time and desktop-notification switch. It re-checks traffic for the same trip before it notifies. With Current Location, the re-check reuses the position from when you pressed Check. The form, the checkbox and the last result are remembered.
- **Popup**: One slate per travel window, showing `Home → Office`, the schedule, **Check**, **Open in Google Maps** (live directions), the live commute, the best leave time, and up to eight later departures. Each departure is colored by how long the drive is versus the usual no-traffic time: usual, slower, heavy, or jammed. The toolbar badge and a banner turn red while no Google Maps API key is saved. **Share this plugin** opens a panel with the Chrome Web Store link to copy or send over WhatsApp or email.
- **Dashboard**: A single page with five collapsible sections (Travel Windows, Address Book, Preferences, API & Connections, Share this plugin). All sections start collapsed. The toolbar button expands or collapses them all. Share this plugin has the same store link, message, and WhatsApp or email actions as the popup.
- **Update notice**: After Chrome installs a newer version, a desktop notification fires when desktop notifications are on, and the popup and dashboard show the release notes until you click **Got it**. A reload that does not change the version, and a first install, stay quiet. The developer-tooling section of the notes is left out.

## Load the Extension in Chrome

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select `/path/to/repo`.
4. Click the **Apna Time Aayega** icon in your toolbar (or open Extension Options) to launch the **Dashboard**.

## Setup Credentials

### Google Maps Platform API Key (Routes API and Places API)
- **Quick Prototyping (No Billing Required):** Mint a free **Maps Demo Key** at [Maps Demo Key](https://developers.google.com/maps/demo-key). Demo keys are for personal Google accounts only, are not for production, and pause when the daily quota is reached. Only Compute Routes and Places API (New) are supported.
- **Production:** Create an API key in [Google Cloud Console](https://console.cloud.google.com/google/maps-apis/credentials?utm_campaign=gmp_git_agentskills_v1), enable **Routes API** and **Places API (New)**, and apply [API key restrictions](https://docs.cloud.google.com/api-keys/docs/add-restrictions-api-keys?utm_campaign=gmp_git_agentskills_v1).
- Paste the key into **API & Connections -> Google Maps API Key**, then click **Save**.

## Development Workflow (quick start)

```bash
npm run setup      # once: installs Playwright and its Chromium
npm run dev        # opens Chromium with the extension loaded + live reload
npm run check      # unit tests + headless end-to-end tests
```

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the watcher and opens Chromium with the extension and the dashboard (`?devReload`). Your API key and settings persist in `.dev-profile/` (git-ignored). |
| `.test.env` | Optional, git-ignored. Copy `.test.env.example` to `.test.env` and fill in your Google Maps API key, Home and Work addresses, travel windows, traffic model, pre-meeting buffer, avoid options, notifications, the leave reminder and busy times. `npm run dev` writes these into the dev profile at launch (replacing the profile's saved settings); `DEV_SEED=0 npm run dev` skips that. `npm run env:check` prints what would be loaded with the key masked. `./run_tests.sh` and `./run_tests.sh --incognito` load it too. |
| `npm test` | Unit tests (`tests/*.test.js`). |
| `npm run test:e2e` | Headless Playwright tests against a mocked Google API. `npm run test:e2e:headed` shows the browser. |
| `./run_tests.sh` | Opens the dashboard in your real **Google Chrome** (normal window, `BROWSER_APP="Brave Browser"` for another Chromium browser) and starts the live-reload watcher. macOS cannot open `chrome-extension://` pages through the default-browser setting, so this uses `open -a`. Load the extension once first: run `./run_tests.sh --setup`, which opens `chrome://extensions`, copies this folder's path to your clipboard and walks you through Load unpacked (branded Chrome 137+ cannot load it from the command line; I checked on Chrome 158). Without it the page shows `ERR_BLOCKED_BY_CLIENT`. The ID is computed from the folder path, or set `EXTENSION_ID`. Settings from `.test.env` are handed over once through a one-time token, never in the URL. After pulling changes to `src/`, click Reload on `chrome://extensions` once. |
| `./run_tests.sh --incognito` | Installs what's missing (Node via Homebrew, Playwright, Chromium), then opens an **incognito** Chromium window with the extension loaded and allowed in incognito. Nothing is saved; the profile is deleted on exit. It loads a temporary copy of the extension with `"incognito": "split"`, because Chromium blocks pages of the default (`spanning`) mode in incognito tabs with `ERR_BLOCKED_BY_CLIENT`; your `manifest.json` is not changed. The copy is a snapshot (no live reload) and incognito storage starts empty. Set `CHECK_BROWSER_PAGE=src/popup.html` to open another page. |
| `./run_tests.sh --notifications` | Opens Chromium with two planted reminders (Reach, and Home → Office). Both desktop notifications appear about 30 seconds later. It does not use your Chrome profile or `.test.env`. |
| `npm run screenshot` | Loads the extension headlessly and saves `screenshots/dashboard.png`, `dashboard-expanded.png` and `popup.png` (git-ignored). |
| `npm run check` | Unit tests plus e2e tests. Run before committing. |

Branded Google Chrome 137+ ignores `--load-extension`, so `npm run dev` and the e2e tests use Playwright's Chromium. To try changes in your everyday Chrome, use **Load unpacked** as described above.

## Live Reload While Developing (optional)

`npm run dev` does this for you. The manual steps, if you prefer your own browser:


1. In a terminal, from the repo root, run `node dev/watch.mjs` (Node 18+, no dependencies).
2. In Chrome, open the dashboard once with the dev flag: `chrome-extension://<extension-id>/src/dashboard.html?devReload`. Copy the ID from `chrome://extensions`. Keep that tab open.
3. Edit as usual. Changes to dashboard or CSS files reload that tab. Changes to `src/background.js`, `src/lib/*`, or `manifest.json` reload the extension and reopen the dashboard.

Without `?devReload`, the page never polls. Unsaved form edits are lost on reload. For a release build, remove the `127.0.0.1:8765` host permission.

## End-to-End Tests (Playwright)

These load the real unpacked extension into Chromium, open the dashboard and popup, and run analyses against a local mock of the Google APIs. No real Google requests are made.

```bash
cd e2e
npm install
npx playwright install chromium   # downloads Playwright's Chromium (once)
npm test
```

- Set `E2E_HEADLESS=1` to run without a window.
- Set `E2E_CHROME_PATH=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` to use your installed Chrome instead. Installed Chrome versions can differ from Playwright's bundled Chromium, so use whichever one loads the extension.
- The suite creates a throwaway self-signed certificate with `openssl`, which macOS ships.
- `e2e/node_modules` is generated; don't commit it.

## Running Unit Tests

```bash
npm test          # from the repo root; runs all of tests/*.test.js with node --test
```
