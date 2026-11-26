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

This historical run was a smoke test. The expanded run below covers several of its previously untested browser behaviors.

## Recorded regression run — 2026-10-02

Version 0.1.1 working tree based on commit 89c3822, Windows, Playwright 1.62.1, isolated headless persistent profiles:

| Browser | Extension disabled | Bundled DNR only | Full extension |
| --- | --- | --- | --- |
| Chrome for Testing / Chromium 151.0.7922.34 | PASS | PASS | PASS |
| Installed Google Chrome 154.0.8037.95 | PASS | PASS | PASS |

All three profiles checked content preservation, ordinary telemetry delivery, and a known-host request mapped to the local collector. The full profile additionally verified:

- HLS/JSON and benign/sensitive flow probes twice; both beacon groups delivered 6/6.
- Reused XHR response data.
- Forged reports processed by the real bridge/worker in both event orders, without unknown-destination blocking.
- Actual browser-observed known-host session promotion, including topDomains and tabIds in the accepted Chrome DNR rule.
- Worker termination followed by restoration of persisted evidence and installed rules.
- Same-host reload, independent rules in two tabs, removal after tab closure, and removal on cross-host navigation.
- Popup clearing of actual installed rules and observations; no page errors.

The native-only profile is a generated copy with the same static DNR policy, but no content scripts or background learner. To exercise session promotion in the full profile, the test temporarily disables its redundant baseline ruleset, then re-enables it. Test hosts resolve to loopback; no advertising service is contacted. Popup controls are exercised in an extension tab, rather than the toolbar's popup surface.

Remaining checks include actual video playback, live/encrypted HLS, real-site compatibility, Chrome 145 (the declared minimum), and toolbar/error-view inspection. Worker termination is explicitly tested; natural idle suspension is not separately tested. Linux and hosted GitHub Actions have not been run locally.

## Additional validation — 2026-10-03

The suite now exercises the first inline script before the page's other scripts, cross-origin iframe documents, inherited about:blank frames, and srcdoc frames. It verifies response transformation in each realm against disabled/native-only controls.

Browser Fetch tests preserve malformed JSON, an unterminated live cue window, and bodies above the 2 MiB transformation limit, both with a declared length and without one. Oversized content remains fully readable, including its original ad fields.

The complete browser process is closed with an actual session rule installed, then reopened using the same dedicated profile. The test extension is loaded on each startup: Chromium uses loading flags, while Chrome uses Extensions.loadUnpacked. The restarted extension transforms responses, retains the enabled static baseline, allows ordinary telemetry, and has no old session rules.

The initial Chrome attempt without reloading the test extension failed: the CDP-loaded extension was no longer registered after browser exit. This was a test-installation boundary. Persistence of a manually installed unpacked Chrome extension is a separate, still unverified scenario.

Source and extracted ZIP runs use the same suite. Each ZIP entry is compared byte-for-byte with source by the packager. The browser runner selects an extracted artifact through SHIELD_EXTENSION_PATH; profiles and result directories remain separate. The Node suite remains at 37 passing tests; these additional checks are browser assertions rather than new Node test cases.

| Browser | Source suite | Extracted ZIP suite |
| --- | --- | --- |
| Chromium 151.0.7922.34, Windows | PASS, all three modes | PASS, all three modes |
| Google Chrome 154.0.8037.95, Windows | PASS, all three modes | PASS, all three modes |

For ZIP verification, extract the packaged artifact to a new directory, set SHIELD_EXTENSION_PATH to its absolute path, and run npm run test:browser. Remove that variable to return to source testing.

## Repeat the browser suite

The application and Node tests have no dependencies. Browser tests use a separate pinned tool installation:

```powershell
npm install --prefix .browser-runtime --no-save --package-lock=false playwright@1.62.1
node .browser-runtime/node_modules/playwright/cli.js install chromium --no-shell
$env:SHIELD_PLAYWRIGHT_PATH = '.browser-runtime/node_modules/playwright/index.mjs'
npm run test:browser

# Repeat against installed Google Chrome.
$env:SHIELD_BROWSER_CHANNEL = 'chrome'
npm run test:browser
```

The Chrome path installs the unpacked test extension through `Extensions.loadUnpacked` over a debugging pipe with the required extension debugging flag. See the [Chromium implementation](https://chromium.googlesource.com/chromium/src.git/+/225b2eaa7f23c33b7c4e30c1bfc58f1bd99cbe1c) and [Puppeteer's extension guidance](https://pptr.dev/guides/chrome-extensions) for this installation mechanism.

Set SHIELD_BROWSER_CHANNEL to chromium (or remove it) to return to the bundled browser. SHIELD_BROWSER_EXECUTABLE can select a specific downloaded binary; PLAYWRIGHT_BROWSERS_PATH can select a nondefault cache. The local Chromium run used the previously downloaded 151 binary. Fresh CI uses the Chromium revision paired with pinned Playwright 1.62.1.

The suite uses loopback ports 4273/4274, retains separate profiles under ignored `.browser-profile/`, and saves traces and JSON results under `test-results/<channel>/source/` or `test-results/<channel>/packaged/`. The failure trace is written when the active browser fails after tracing starts. CI uploads these artifacts even on failure. Packaging and draft-release jobs also run the suite against the extracted ZIP before handing off the artifact.

## Known boundaries

HLS rewriting is limited to the fixture's signalling patterns and does not maintain every media sequence, key, or discontinuity invariant. No DASH adapter is included. JSON field matching is heuristic.

Page hooks do not cover every browser network path or worker realm. Source matching does not trace arbitrary JavaScript transformations and is not an ad classifier. Unknown requests stay eligible to transmit even when a flow is observed.
