# Privacy Policy for Apna Time Aayega

Last updated: Nov 27, 2026

Apna Time Aayega is a Chrome extension that suggests the best time to leave for a commute, using Google Maps traffic predictions. This policy explains what data the extension handles.

## Data stored on your device

The extension stores the following in Chrome's local storage (`chrome.storage.local`) on your computer:

- Your Google Maps Platform API key
- Saved addresses (labels and addresses you enter or import)
- Travel windows (days, times, and the origin and destination you choose)
- Manual busy times you add
- The results of your most recent commute checks

This data stays on your device. The developer does not have a server that receives it, and the extension does not sync it to any other service. Removing the extension deletes this data.

## Data sent to Google

When you run a commute check or type in the address field, the extension sends requests directly from your browser to Google:

- **Places API (New):** the text you type into an address field, so Google can suggest matching places.
- **Routes API:** the origin and destination addresses or place IDs, and the departure times being checked, so Google can estimate drive times.

Google processes these requests under its own terms and privacy policy: https://cloud.google.com/maps-platform/terms and https://policies.google.com/privacy

## Sharing and Google Maps links

The "Share this plugin" panel and the "Open in Google Maps" button only open a new tab. Sharing opens WhatsApp or your email app with a message containing the public Chrome Web Store link. "Open in Google Maps" opens Google Maps directions for the origin and destination of that travel window, so those addresses are sent to Google when you click it. The extension sends no other data when you use these buttons.

## Data the extension does not collect

The extension does not collect analytics, does not use advertising or tracking, does not sell or share data with third parties, and does not read your browsing history, your Google account or your calendar.

## Notifications and alarms

The extension sets local alarms and shows local desktop notifications with your best departure time, including a "time to leave" reminder shortly before it. The reminder re-checks traffic through the Routes API as described above. These are generated on your device and are not sent to any server.

## Children

The extension is not directed at children under 13.

## Changes

If this policy changes, the updated version will be posted at the same URL with a new "Last updated" date.

## Contact

[info@bazinga-labs.com]
