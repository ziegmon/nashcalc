# Fighting Game Nash Equilibrium Calculator

A web app to calculate Nash Equilibria and related game theory strategies for Street Fighter 6 (including combos, matchups, and timing).

The app is a single page, `public/index.html`, behind a login in `worker/index.js`. Your data is kept on each device and synced through a Cloudflare D1 database (`worker/sync.js`). Changes made while the connection is down are kept and uploaded later. After the first visit the app also starts without a connection.

## Installing
Open the app in the browser and log in first, then:
- **Android (Chrome):** menu, "Add to Home screen", "Install"
- **iPhone (Safari):** share button, "Add to Home Screen". The installed app has its own storage and may ask you to log in once. Wait for "Synced" in Safari first, so nothing is left behind there.
- **Desktop (Chrome, Edge):** install icon in the address bar

With a connection the app always loads the current version. Without one, or if it is very slow, it starts the version stored on the device. "Log out" removes the data and the stored app from the device. Only the service worker in `public/sw.js`, the manifest, icons and the font (IBM Plex Sans, license in `public/fonts/OFL.txt`) sit next to the page.

## Local testing

For local testing, create a file `.dev.vars` in the repository root (ignored by git) with a throwaway password of at least 32 characters:
```
LOGIN_PASSWORD="..."
```
With Node.js 22.13 or newer installed, run this in the repository root:
```
npx wrangler dev
```
Then open http://localhost:8787. No build step and no Cloudflare login are needed. The database is a local one in `.wrangler`; its tables are created on first use. Only the `public` folder is served, and only after logging in.

The app starts empty. An existing `matchups.json` can be read on the Matchups page with "Import file". Settings has a backup: "Export" writes everything to one file, "Restore" reads it back.

Tests:
- `node --test`: login, sync API, service worker and configuration, no dependencies
- `npm run e2e`: browsers against a local database: sync between two devices, then offline start, updates, login and logout of the installed app. Needs Playwright once: `npm install --no-save playwright` and `npx playwright install chromium`
- `npm run cpu`: CPU time of the Worker per request

## Legacy Python version
The previous Python/Tkinter desktop version (`src/`, `requirements.txt`, `obsidian_vault/`) is archived on the `backup/python-version` branch.
