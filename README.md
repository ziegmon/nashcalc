# Fighting Game Nash Equilibrium Calculator

A graphical user interface (GUI) tool built with Python to calculate Nash Equilibria and related game theory strategies for fighting games.

## Web version
The web version is a single page, `public/index.html`, behind a login in `worker/index.js`. Your data is kept on each device and synced through a Cloudflare D1 database (`worker/sync.js`). Changes made while the connection is down are kept and uploaded later. After the first visit the app also starts without a connection.

### Installing
Open the app in the browser and log in first, then:
- **Android (Chrome):** menu, "Add to Home screen", "Install"
- **iPhone (Safari):** share button, "Add to Home Screen". The installed app has its own storage and may ask you to log in once. Wait for "Synced" in Safari first, so nothing is left behind there.
- **Desktop (Chrome, Edge):** install icon in the address bar

With a connection the app always loads the current version. Without one, or if it is very slow, it starts the version stored on the device. "Log out" removes the data and the stored app from the device. Only the service worker in `public/sw.js`, the manifest, icons and the font (IBM Plex Sans, license in `public/fonts/OFL.txt`) sit next to the page.

### Local testing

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

## Prerequisites
- Python 3 (with Tkinter, included in standard installers)
- numpy>=1.24.0
- scipy>=1.10.0

## Installation
***1. Clone or Download the Repository:***
```
git clone https://github.com/simonziegs/nashcalc.git
```
***2. Install Dependencies:***
```
python -m pip install -r requirements.txt
```
***3. Run the Application:***
```
python src/main.py
```
## Usage
Set Scenario Context:
- Use the "Scenario Context" panel to record the situation: attacker/defender character (SF6 roster dropdowns), each player's Drive gauge (0–6) and Super meter (0–3) bars, and whether the position is Midscreen or Corner.

- These are labels only — they are saved with the scenario and shown in the results panel and Compare Folder table, but do not affect the Nash calculation.

Set Moves:
- Add/remove moves.

- Edit move names in the "Move Names" section.

- Enter numerical payoffs in the matrix, representing the attacker’s utility for each move pair. (Positive values for the attacker, negative values favor the defender).

- Simplify strategies for attacker and defender using a greedy algorithm to remove as many moves as possible while keeping the EV within a set threshold (%).

- Make Binary: Convert payoffs to -1, 0, or 1 based on a ±1000 threshold.

View Results:
- Results appear in the right panel, showing strategy frequencies and expected payoff (EV).

Manage Scenarios:
- Save Scenario: Save the current setup to a JSON file.

- Load Scenario: Load a previously saved scenario.

- Link a Cell: Right-click a payoff cell to link another scenario file. The cell's value becomes that scenario's EV plus the cell's own damage, so nested scenarios feed into the current one.

- Compare Folder: From the File menu, solve every scenario in a folder (recursively) and rank them by EV in a sortable table. Double-click a row to load that scenario.
