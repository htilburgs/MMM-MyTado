# MMM-MyTado
A [MagicMirror²](https://github.com/MagicMirrorOrg/MagicMirror) module for displaying tado° thermostat information. Inspired by Wouter Eekhout's original MMM-Tado module.

<img width="402" height="272" alt="SCR-20260226-ukba" src="https://github.com/user-attachments/assets/d3121022-f48e-4c22-9f9b-e2c04a2189d5" />

> **Development version (v1.0.4-dev.2):** This branch is intended for testing before merging into the stable branch. Live tado° and MagicMirror testing is still required.

## Features

- Home and zone names, optional zone filter.
- Current and target temperature, humidity, heating activity, heating off/frost protection, open window and hot-water status.
- Configurable column titles, temperature colors and last update.
- Shared polling and cached home/zone metadata, optimized for the tado° REST API request limits.
- OAuth device login, persistent private refresh token and automatic recovery after temporary errors.
- Explicit messages for unavailable zones, failed updates, authentication and API quota limits.

This revision targets the classic tado° zone API (V3/V3+). tado° X uses a different room API and is not supported or validated by this module. The REST API is not officially supported for third-party integrations; future API changes may affect the module.

## Installation

Install the development branch for testing:

```bash
cd ~/MagicMirror/modules
git clone --branch dev https://github.com/htilburgs/MMM-MyTado.git
cd MMM-MyTado
npm ci
```

For the stable version, clone the repository without the `--branch dev` option and follow the README of the stable branch.

## Updating an existing installation

Stop MagicMirror before updating and make a backup **outside** the MagicMirror web directory. The old token file may contain credentials, so keep the backup private. Keep the existing module directory name and the legacy token file (if present) so it can migrate automatically.

If you have a Git checkout and want to test the development version, first check for local changes using `git status`. Commit or back up your own changes before switching branches:

```bash
cd ~/MagicMirror/modules/MMM-MyTado
git fetch origin
git switch dev
git pull --ff-only origin dev
npm ci
npm run check
npm test
```

If Git does not automatically track the remote branch, use `git switch -c dev --track origin/dev` instead of `git switch dev` on your first switch to the branch.

For a manual ZIP update, copy the extracted files and directories into the existing module directory and execute the three npm commands above. Keep the legacy token for automatic migration. Never upload local credentials, runtime data, or `node_modules` to GitHub.

Restart MagicMirror using your usual method. Your existing `config.js` remains compatible. If rolling back, remember that refresh tokens rotate; an old token from your backup may no longer be valid and may require a new OAuth login.

## Configuration

Add the following to the `modules` array in MagicMirror's `config/config.js`:

```javascript
{
    module: "MMM-MyTado",
    position: "top_right",
    header: "TADO Thermostaat",
    disabled: false,
    config: {
        updateInterval: 1800000,
        dailyRequestBudget: 80,
        showZones: [],
        showHomeName: true,
        showColumnHeaders: true,
        useColors: true,
        showLastUpdate: true,
        debug: false,
        zoneColumnName: "ZONE",
        tempColumnName: "TEMP (°C)",
        humidityColumnName: "",
        statusColumnName: "STATUS",
        lastUpdateName: "Last update"
    }
},
```

| Option | Default | Description |
|---|---|---|
| `updateInterval` | `1800000` | Requested polling interval in milliseconds (30 minutes). Actual polling may be slower to preserve the request budget. Bounds: 60 seconds to 24 hours. |
| `dailyRequestBudget` | `80` | Maximum local REST request attempts per rolling 24 hours, including metadata calls (10–20,000). Leave headroom for other integrations. Increase only if your tado° account permits it. |
| `showZones` | `[]` | Show all zones or exact names, e.g. `["Living room", "Office"]`. Filtering is local and independent for each MagicMirror module instance. |
| `showHomeName` | `true` | Show the home name. |
| `showColumnHeaders` | `true` | Show table headers. |
| `useColors` | `true` | Display room temperature colors. Hot-water temperatures are not classified as room temperatures. |
| `showLastUpdate` | `true` | Show time of the last successful data response; date is included for older data. |
| `debug` | `false` | Enable additional non-sensitive server debugging. MagicMirror's log level must also permit debug output. |
| `zoneColumnName` | `"ZONE"` | Zone header. |
| `tempColumnName` | `"TEMP (°C)"` | Temperature header. |
| `humidityColumnName` | `""` | Humidity header (empty by default). |
| `statusColumnName` | `"STATUS"` | Status header. |
| `lastUpdateName` | `"Last update"` | Last-update label. |

Changing the display options requires no extra API requests. Multiple module instances use the shortest requested interval and the lowest request budget; the effective interval may be lengthened by the number of homes and quota.

## Authentication

The first time you run the module, tado° requires device authorization. Check the MagicMirror server logs for:

```
MMM-MyTado: Device authentication required. Open: https://login.tado.com/oauth2/device?user_code=...
```

Open the logged URL on your own browser and complete the tado° login. The module fetches immediately after authorization. Do not publish or share the one-time authorization URL.

The library handles OAuth token rotation. The module saves only the current refresh token at:

```
~/.config/MMM-MyTado/refresh-token.json
```

The account running MagicMirror owns this directory (mode 0700) and its files (mode 0600). A legacy `tado_refresh_token.json` in the module directory is migrated automatically and removed after successful migration. If the private token already exists and an old file remains, a warning advises manual cleanup. No token, email address, username or mobile-device details are sent to the frontend. One tado° account per MagicMirror server user is supported; separate processes under the same OS user must not independently rotate the same token.

To intentionally reauthorize, stop MagicMirror, delete the private refresh-token file (and any remaining old token file you no longer need), restart, and follow the new device URL. The request-budget file is separate and should not be deleted to avoid unnecessary quota exhaustion.

## API usage and limits

tado° [documents](https://help.tado.com/en/articles/12165739-limitation-for-rest-api-usage) 100 REST requests per day on free accounts and 20,000 per day for Auto-Assist/AI Assist subscribers.

The previous version used one account request, one zone-list request per home, and one request per selected zone on every poll. As of version v1.1.0 it uses:
- one state request per nonempty home per poll, independent of the number of zones;
- one account request and one zone-list request per home, normally once per day;
- a quicker metadata refresh after a detected zone-list mismatch when metadata is at least an hour old.

For one home with five zones and a 30-minute interval, the original code would typically use **336 REST requests/day** (48 × 7), versus **about 50 REST requests/day** (48 + 2) with this revision on an ordinary uninterrupted day. Extra calls may occur on startup, errors and metadata changes. Authentication traffic is separate.

The default request budget is 80 attempts per rolling day, persisted in private storage. The module slows polls for multiple homes and stops when the budget is used up. It also honors known exhausted rate-limit headers and HTTP 429 replies, including Retry-After or the Tado reset time if supplied. If headers are unavailable, a conservative pause is applied after a 429. Local accounting cannot track requests from other integrations; they share the account quota, and API responses remain authoritative. If budget state cannot be saved, the module falls back to in-memory accounting and logs a warning.

If a refresh fails, the last complete snapshot remains on screen with an error indication and its original timestamp. Missing or offline zone data is marked unavailable instead of treating absent sensor readings as zero. Authentication or network failures use increasing retry delays.

## Testing

```bash
npm ci
npm run check
npm test
npm audit --omit=dev
```

GitHub Actions runs syntax checks and the test suite on push and pull requests targeting `main` or `dev` (when actions are enabled). It tests Node.js 22, 24 and 26 without requiring credentials.

The automated tests use fake Tado responses and a minimal DOM implementation. They also verify the actual installed client's bulk API method and rate-limit access. They do not connect to a real tado° account or run a real MagicMirror/Electron browser. Do a live smoke test after installation: authorize, verify current temperature / target, heating, humidity, hot water, zone filtering, and check that the next refresh occurs only once.

## Versions

- v1.0.0 – Initial release
- v1.0.1 – Last update option
- v1.0.2 – Home name and status icon alignment
- v1.0.3 – Debug option
- v1.0.4 - Fix for tado° hot-water zone ID 0, safe validation diagnostics, and two regression tests.
- v1.0.4-dev.1 – Development candidate: bulk polling, shared scheduler, rate-limit handling, safe token storage, safer DOM rendering, better error/status handling, tests and updated documentation.

## Credits

- Inspired by [MMM-Tado by WouterEekhout](https://github.com/WouterEekhout/MMM-Tado).
- Uses [node-tado-client](https://github.com/mattdavis90/node-tado-client), pinned to 1.1.1 for reproducible installs.
- Original author: H. Tilburgs.
- MIT license.
