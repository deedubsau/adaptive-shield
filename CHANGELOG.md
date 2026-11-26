# Changelog

## 0.1.1 (unreleased)

- Removed score-based immediate blocking of unknown hosts, including ordinary telemetry beacons.
- Added regressions for several combined heuristic signals and native beacon delivery.
- Expanded browser coverage to disabled/native-only/full comparisons, real session rules, forged reports, worker termination/restoration, navigation, tab closure, and popup clearing.
- Added pinned Playwright 1.62.1 browser CI with trace artifacts and a Chrome debugging-pipe installation path.
- Documented overlap with established filtering and behavioral tracking projects.
- Added browser validation for first-script injection, cross-origin and inherited frames, malformed/oversized response preservation, complete browser relaunch, and extracted ZIP behavior.

## 0.1.0 — Above the Network (unreleased)

- Initial MV3 research extension, popup, local fixture, and policy tests.
- Readable HLS/JSON response transformations and local source-flow observations.
- Restricted automatic DNR promotion to browser-observed known blocked hosts.
- Fixed stale response data when an XHR object is reused.
- Added benign/sensitive beacon comparison; delivery loss no longer counts as a successful flow test.
- Migrated away from score-based session evidence and rules.
- Added CI, draft prerelease packaging, MPL-2.0 licensing, and contributor documentation.

An isolated Chromium 151 Windows smoke run passed. The remaining browser checklist and real-site compatibility must be verified before publishing a prerelease.
