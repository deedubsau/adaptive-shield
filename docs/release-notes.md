Experimental application-layer filtering for Chrome MV3.

Includes readable HLS/JSON transformations, local source-flow observations,
and a two-origin demo with benign controls. Page reports and repetition cannot
authorize native blocking. XHR reuse and old-rule migration have regression tests.

This draft must remain unpublished until a maintainer records the Chrome version,
OS, revision, and results of docs/compatibility.md. Node tests and local manifest
checks do not establish browser compatibility.

The initial working tree passed an isolated Chrome for Testing 151.0.7922.34
Windows smoke run: HLS/JSON and beacon controls twice, reused XHR, and no unknown
destination session rules. The remaining manual checklist is still required.

Download the ZIP and matching SHA-256 file. Extract the ZIP and load the extracted
folder through chrome://extensions in a separate test profile.
