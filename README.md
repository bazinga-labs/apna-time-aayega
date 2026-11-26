# Apna Time Aayega (Chrome Extension)

A Manifest V3 Chrome Extension that checks Google Maps **Routes API** traffic predictions across your daily travel windows (e.g., **8:30 AM – 10:00 AM**), then notifies you at **8:00 AM** with the best time to leave.

## Features

- **Traffic-Aware Window Scan**: Evaluates every 15-minute departure slot across each travel window using Google Maps Platform `computeRoutes` (`TRAFFIC_AWARE_OPTIMAL` + `departureTime`). It also reports the live "now" drive time.
- **Travel Windows**: Each window sets days of the week, a start and end time, an origin and destination from your Address Book, and an enabled flag. Windows are named after their endpoints (for example, "Home → Office").
- **Address Book + Places Autocomplete**: Each address is a compact `[Label] [Address]` row with **Places API (New)** autocomplete. A **Google Takeout GeoJSON** importer (`Saved Places.json` / `Labeled places.json`) is included, since `maps.google.com` has no public API for personal saved lists.
- **Busy Times**: Add manual busy blocks under Preferences. Departures whose trip plus buffer overlaps a busy block are marked as conflicts.
- **Daily Scheduler & Desktop Alert**: Uses `chrome.alarms` and `chrome.notifications` to run each enabled window at 30 minutes before it opens, and updates the extension badge with the best departure time.
- **Dashboard**: A single page with four collapsible sections (Travel Windows, Address Book, Preferences, API & Connections). All sections start collapsed. The toolbar button expands or collapses them all.

## Load the Extension in Chrome

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select `/Users/amit/work/traveltime`.
4. Click the **Apna Time Aayega** icon in your toolbar (or open Extension Options) to launch the **Dashboard**.

## Setup Credentials

### Google Maps Platform API Key (Routes API and Places API)
- **Quick Prototyping (No Billing Required):** Mint a free **Maps Demo Key** at [Maps Demo Key](https://developers.google.com/maps/demo-key). Demo keys are for personal Google accounts only, are not for production, and pause when the daily quota is reached. Only Compute Routes and Places API (New) are supported.
- **Production:** Create an API key in [Google Cloud Console](https://console.cloud.google.com/google/maps-apis/credentials?utm_campaign=gmp_git_agentskills_v1), enable **Routes API** and **Places API (New)**, and apply [API key restrictions](https://docs.cloud.google.com/api-keys/docs/add-restrictions-api-keys?utm_campaign=gmp_git_agentskills_v1).
- Paste the key into **API & Connections -> Google Maps API Key**, then click **Save**.

## Live Reload While Developing (optional)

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
