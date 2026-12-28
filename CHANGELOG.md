# Changelog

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
