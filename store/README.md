# Chrome Web Store — manual release

This project has **no CI/CD**. You build a zip locally and upload it in the [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole).

## Release checklist

1. Bump `version` in `manifest.json` and `package.json` (keep them equal).
2. Run `npm test`.
3. Run `npm run package` → zip lands in `dist/insta-unfollowers-vX.Y.Z.zip`.
4. Load the zip (or unpacked `src` + manifest after `npm run build`) in Chrome and smoke-test scan / unfollow / fans.
5. Upload the zip in the Developer Dashboard.
6. Privacy policy URL: host [`privacy.html`](../privacy.html) publicly (e.g. GitHub Pages) and paste that URL in the listing. Repo homepage is already set via `homepage_url`.
7. Paste permission justifications from [`PERMISSIONS.md`](../PERMISSIONS.md).
8. Attach screenshots (see below).

## Screenshots (required)

| Asset | Size | Notes |
| --- | --- | --- |
| Screenshots | **1280×800** or 640×400 | 1–5 images; show the real popup UI |
| Small promo tile | 440×280 | Optional |
| Large promo tile | 920×680 | Optional |
| Marquee | 1400×560 | Optional |

Capture from a real logged-in Instagram session. Put finished PNGs in this folder (they are not packed into the extension zip).

## Icons

Extension icons under `icons/` (16 / 32 / 48 / 128) are already generated; no action needed unless branding changes.
