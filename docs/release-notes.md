Experimental application-layer filtering for Chrome MV3.

Includes readable HLS/JSON transformations, local source-flow observations,
and a two-origin demo with benign controls. Page reports and repetition cannot
authorize native blocking. XHR reuse and old-rule migration have regression tests.

This draft must remain unpublished until a maintainer records the Chrome version,
OS, revision, and results of docs/compatibility.md. Node tests and local manifest
checks do not establish browser compatibility.

Version 0.1.1 removes score-based immediate blocking of unknown hosts.
Windows regressions passed in Chromium 151.0.7922.34 and installed Chrome
154.0.8037.95 across disabled, native-only, and full-extension profiles.
Coverage includes benign telemetry, HLS/JSON, beacon controls, reused XHR,
forged reports, actual scoped session rules, worker restoration, tab cleanup,
cross-host navigation, and popup clearing. Actual media playback, real-site
compatibility, and the declared minimum Chrome version remain unverified.

Download the ZIP and matching SHA-256 file. Extract the ZIP and load the extracted
folder through chrome://extensions in a separate test profile.
