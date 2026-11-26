# Compatibility and browser verification

Target: Chrome 145+; Node.js 22/24 for development. Local manifest checks are not browser schema validation.

## Before publishing a prerelease

Record the browser version, OS, revision, and results here or in the release notes.

1. Load extension/ unpacked in a separate profile. Check both extension and service-worker error views.
2. Start npm run serve; load the loopback fixture in a fresh tab.
3. Run HLS and JSON probes twice. Verify both retain content and remove the fixture's ad structures.
4. Run the flow comparison. Both groups must deliver 6/6, the sensitive group should produce page reports, and the benign group should not.
5. Confirm unknown flow destinations do not create DNR rules, including after page message spoofing.
6. Exercise Fetch and reused XHR, page reload, cross-host navigation, tab closure, worker restart, and Clear learned.
7. Disable the extension and repeat the probes to establish the raw baseline.

## Recorded smoke run — 2026-09-06

Chrome for Testing 151.0.7922.34, Windows, isolated headless persistent profile, unpacked extension. Tested the initial 0.1.0 working tree before its first commit using `tools/browser-smoke.mjs`.

- Extension service worker loaded.
- HLS, JSON, and benign/sensitive flow probes passed twice. Both beacon groups delivered 6/6 each run.
- Reused XHR returned the second response correctly.
- No session rules were created for the unknown loopback destinations; no page errors occurred.

This is a smoke test, not the entire checklist above. Spoofing and migration are covered by mocked worker tests; browser lifecycle, raw disabled baseline, popup/error-view inspection, and real-site compatibility remain manual checks.

To repeat, install Playwright separately and its Chromium browser, then run `npm run test:browser`. Alternatively set `SHIELD_PLAYWRIGHT_PATH` to the installed package's `index.mjs`. Use `PLAYWRIGHT_BROWSERS_PATH` if browsers are installed outside Playwright's default cache. The script uses loopback ports 4273/4274 and retains its isolated profile under the ignored `.browser-profile/` directory.

## Known boundaries

HLS rewriting is limited to the fixture's signalling patterns and does not maintain every media sequence, key, or discontinuity invariant. No DASH adapter is included. JSON field matching is heuristic.

Page hooks do not cover every browser network path or worker realm. Source matching does not trace arbitrary JavaScript transformations and is not an ad classifier. Unknown requests stay eligible to transmit even when a flow is observed.
