# Changelog

## 1.0.4-dev.8

- Aligned heating, window and hot-water icons in a left-hand slot and battery icons in a right-hand slot within the existing status column. Empty slots preserve alignment without visible placeholders.
- Preserved the four-column layout and all data collection, configuration and API behavior.
- Added a regression test for the separate icon groups.

## 1.0.4-dev.7

- Restricted battery aggregation and display to heating zones. Hot-water zones never show a battery status, even when a shared device reports one.
- Retained hot-water temperature and droplet, the existing four-column layout, configuration and API request budget.
- Added backend and frontend regression tests for hot water and other non-heating zones.

## 1.0.4-dev.6

- Reduced horizontal table-cell padding and reserved more available width for zone names.
- Prevented zone-name and status-icon wrapping; status icons remain horizontal.
- No changes to the backend, data collection, configuration or request budget.

## 1.0.4-dev.5

- Always display battery icons in the existing status column.
- Removed the separate battery-column implementation and the `batteryPosition` and `batteryColumnName` settings. Old values are ignored.
- Retained optional battery display, low-battery-only mode, metadata schedule and API budget behavior.
- Updated all affected frontend tests, including a regression check that obsolete options cannot add a fifth column.

## 1.0.4-dev.4

- Added `batteryPosition` with compact `"status"` placement as the default and separate `"column"` as an option.
- Enabled low-battery-only mode by default when battery status is enabled; existing explicit configuration is respected.
- Existing status icons remain visible, and the icon group can wrap to avoid excessive width.
- Added three automated layout tests (38 tests total). No backend or API request changes.

## 1.0.4-dev.3

- Added optional battery-status column and configurable low-battery-only display.
- Summarizes reported normal, low and unknown device battery states per zone without exposing serial numbers or inventing percentages.
- Reuses the existing zone metadata calls; when enabled, the default six-hour refresh interval is adjustable and included in request budget planning.
- Added seven automatic battery tests (35 total).
- Battery reporting still requires a live test with the user’s devices; the classic API provides categorical status.

## 1.0.4-dev.2

- Fixed hot-water zone ID 0 incorrectly being rejected by metadata validation.
- Kept positive home IDs and rejected negative or invalid zone IDs.
- Added safe validation messages without logging account or zone details.
- Added regression tests for zone 0 and invalid IDs (28 tests total).
- Hot-water fix confirmed on a real MagicMirror installation; full live regression testing of this packaged release remains pending.

## 1.0.4-dev.1

Development candidate for testing before v1.0.4.

### Changed
- Poll all zone states in a single request per home.
- Share one polling cycle across module instances and cache home/zone metadata.
- Persist a configurable rolling daily request budget and respect API quota responses.
- Keep OAuth refresh tokens outside the module directory, with automatic legacy migration.
- Expose only required display data to the frontend.
- Preserve the last successful snapshot on temporary failures and mark unavailable zones.
- Render zone labels using safe text nodes; scope CSS to the module.

### Fixed
- Immediate refresh after device authentication and recovery after authentication failures.
- Duplicate poll timers and stale data timestamps.
- Missing temperature or humidity values, hot water and open-window detection.
- Debug configuration and README inconsistencies.

### Development
- Pin the tado° client dependency and include a reproducible npm lockfile.
- Add 26 automated tests and GitHub Actions for Node.js 22, 24 and 26.

### Known limitations
- Live testing on a real MagicMirror installation and tado° account is still required.
- The module supports the classic tado° zone API, not tado° X.
- The upstream client has no configurable request timeout.
