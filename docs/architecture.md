# Architecture

Adaptive Shield combines local application response transformations with observational flow analysis. This is a research hypothesis, not a claim of demonstrated novelty or broad blocking effectiveness.

## Authority

There are two distinct paths:

```text
page source read → query/body match → bounded bridge → local observation
                                                       (no block authority)

browser request → bundled known-host classification → tab/site DNR rule
```

The bundled static DNR baseline already covers most known-host requests. Session promotion is deliberately conservative and may be redundant with that baseline. Discovering safe rules for previously unknown destinations remains research work.

A page can fabricate an event name, score, reason, and destination. A matching browser request proves only that the destination was requested. The worker therefore sets `trustedBlockCandidate` solely from its own known-host check on a passive browser request. The learner ignores page attempts to set that flag. Request repetition never grants block authority.

Records containing a successful manifest-rewrite report are excluded from subsequent promotion. That report is still forgeable; it is a conservative suppression signal, not authentication. Rules already installed are not revoked merely because a later report claims a rewrite.

## Application hooks

The MAIN-world script runs at document start and wraps Fetch, XHR, sendBeacon, worker constructors, and selected DOM URL setters. Immediate blocking requires a bundled known host, just like session promotion. Scores still rank observations; a token such as telemetry or a high score never authorizes blocking of an unknown host. Parameter stripping and response transformations remain independent heuristics.

Fetch transformations retain ordinary access to response URL/type/redirect metadata and clone behavior. Response bodies are bounded at 2 MiB while reading, but there is no read timeout; a stalled candidate can delay Fetch. XHR checks declared/text length and applies a bounded JSON traversal. A successful XHR open invalidates cached results from the preceding request.

The HLS adapter removes cue blocks and selected ad signals. It is not a full HLS parser. The JSON adapter removes selected field names and ad-labelled array items. Both need compatibility testing against real applications.

## Observation data

Cookie and Web Storage primitives are eligible for matching for 15 seconds. The page ledger holds at most 48 values; expiry is checked on use, not by a deletion timer. Expired entries can remain in page memory until another sink check, eviction, or document destruction.

Query strings/fragments are removed from page reports; currently known values in paths are redacted. Browser observations retain origin/path independently and can contain identifiers embedded in paths. No body is persisted. See PRIVACY.md.

A five-second cache of up to 500 normalized network entries supports correlation in either event order. Expiration is checked when used and pruned on insertion. It does not authenticate a claimed source flow.

## Session lifecycle

Evidence uses storage key `adaptiveShieldStateV2`. Startup discards V1 score-based evidence and removes session rules with no matching V2 metadata.

Rules have a tab ID, resource type, case-sensitive origin/path filter with a separator boundary, and a top hostname where supported. Limits are 64 rules per tab and 4,500 total. Observations are capped at 250 per tab per minute, with 300 retained records.

Promotions are serialized per key. Tab cleanup waits for relevant promotions; global clearing waits for pending work. Persistence writes are queued. Same-host navigation retains rules; cross-host navigation and tab closure remove associated state. Browser timing, frame attribution, and lifecycle behavior still require browser-level verification.

## Trust and coverage limits

The isolated bridge validates message shape and bounds reports but cannot authenticate MAIN-world observations. Page hooks can be tampered with or bypassed. Parameter stripping and field-name heuristics can break legitimate applications.

No debugger, proxy, native host, remote classifier, remote executable policy, or telemetry service is used. Worker internals, opaque responses, preload/parser traffic, transformed identifiers, and general data-flow tracing are outside current coverage.
