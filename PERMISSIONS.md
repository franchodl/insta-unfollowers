# Permission justifications (Chrome Web Store)

Paste or adapt these when filling the CWS permission justification fields.

## `storage`

Stores scan results, ignore lists, and short history snapshots locally so the popup can show the last scan without rescanning.

## `unlimitedStorage`

Follow graphs for large accounts (plus rolling history) can exceed Chrome’s default ~10&nbsp;MB `chrome.storage.local` quota. All data stays on the device.

## `scripting`

Injects / reinjects the content script and MAIN-world friendship bridge into the user’s open `instagram.com` tab when the popup cannot reach an already-loaded content script (for example after an extension reload).

## Host permission `https://www.instagram.com/*`

Required to run the content script and friendship bridge on Instagram, and to call Instagram’s own web APIs from the user’s logged-in session. The extension does not access other sites.

## Host permissions `https://*.cdninstagram.com/*` and `https://*.fbcdn.net/*`

Used only so the popup can load profile picture URLs returned by Instagram (avatars). Requests use `credentials: 'omit'` and URLs are validated before fetch.
