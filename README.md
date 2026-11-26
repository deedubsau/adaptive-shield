# Adaptive Shield
### Above the Network

An experimental Chrome MV3 extension for readable HLS/JSON response rewriting and local source-to-sink observation.

**Status: research prototype.** It is not a general replacement for an established blocker. Page-reported flows are forgeable and never authorize native blocking. Automatic session rules require a browser-observed destination in the bundled known-host policy.

## Try it

Requires Chrome 145+ and Node.js 22 or newer. No application dependencies or install step.

```sh
npm test
npm run validate
npm run serve
```

1. Open `chrome://extensions`, enable Developer mode, and choose **Load unpacked**.
2. Select this repository's `extension/` folder.
3. Visit `http://127.0.0.1:4173` and run the three probes.
4. Open the extension popup to inspect local observations.

Use a separate test profile. The extension requests access to HTTP(S) pages and can modify application behavior.

## What it demonstrates

| Probe | Expected behavior |
| --- | --- |
| HLS playlist | Removes the fixture's cue-delimited ad segments while retaining both content segments. |
| JSON manifest | Removes the fixture's ad item and tracking fields while retaining editorial entries. |
| Source → sink | Reports an identifier read from Web Storage and sent to a second local origin. Both the sensitive and benign groups still deliver 6/6. |

The beacon comparison is an observation test. Fewer delivered requests is a failure, not evidence of successful source-to-sink blocking. Page messages cannot prove the identity of their sender.

The local fixture uses ports 4173 and 4174. It sends synthetic data only to loopback servers.

## How it works

- Static DNR rules handle a small set of known advertising hosts.
- A `document_start` MAIN-world hook wraps Fetch, XHR, beacons, worker construction, and selected DOM URL setters.
- Readable HLS and JSON candidate responses pass through local transformations.
- Cookie and Web Storage values can be matched against outgoing query/body values for a 15-second eligibility window.
- An isolated bridge bounds page observations. The service worker independently classifies browser requests.
- Page scores, event names, repetition, and source-flow claims do not authorize session rules. Known-host browser observations can.

Immediate page blocking and automatic session promotion both require a bundled known host. Unknown destinations remain reachable regardless of score, URL tokens, or repetition. Parameter stripping and HLS/JSON transformations are still heuristic and can cause false positives.

## Verification and limitations

The Node suite covers pure policy, mocked interposition, XHR reuse, service-worker promotion, migration, and local manifest checks. These checks do not certify Chrome's API contract or replace loading the extension in a browser.

The browser regression runner compares disabled, native-only, and full-extension profiles. It verifies ordinary telemetry delivery, response transformations, known-host blocking, forged-report handling, actual session-rule scoping and cleanup, worker restoration, and popup clearing. See the compatibility document for recorded browser versions and remaining checks.

HLS support is deliberately narrow: production encryption keys, sequence numbers, discontinuities, and live playlist behavior need protocol-aware work. JSON rewriting uses field heuristics. Opaque responses, worker internals, service workers, parser/preload traffic, and transformed identifiers are not generally covered. MAIN-world hooks can be bypassed or modified by the page.

See [architecture](docs/architecture.md), [compatibility and browser checks](docs/compatibility.md), [related projects](docs/related-work.md), and [privacy](PRIVACY.md).

## Build a release

```sh
npm run package
```

Packaging requires PowerShell 7 (`pwsh`). It creates a ZIP and SHA-256 checksum in `dist/`, containing extension source and license notices only. Extract the ZIP, then load that extracted folder in Chrome.

CI tests Windows/Linux with Node 22/24, runs pinned Playwright browser regressions, and builds the ZIP. Windows also checks installed Chrome through its extension debugging API. Pushing a matching `v0.1.1` tag runs verification and creates a **draft prerelease**, which remains unpublished until a maintainer has completed the browser checklist.

## Contribute

Start with [CONTRIBUTING.md](CONTRIBUTING.md) and [the roadmap](docs/roadmap.md). Small reproducible fixtures and benign controls are especially useful.

## License

This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

The notice applies to the original source files in this repository. See [LICENSE](LICENSE) for the complete text.
