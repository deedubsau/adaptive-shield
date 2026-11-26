# Related projects

Reviewed 2026-10-02. These are architectural comparisons based on project documentation, not results of a head-to-head effectiveness benchmark.

## Practical equivalents

| Project | Relevant overlap | What to learn or compare |
| --- | --- | --- |
| [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home) | An established MV3 content blocker combining declarative filtering with CSS/JS injection. | Use it as a Chrome baseline when measuring whether our application hooks add useful coverage. Its filter lists and site fixes are much broader than this lab's policy. |
| [uBlock Origin scriptlets](https://github.com/gorhill/uBlock/wiki/Resources-Library) | Includes m3u-prune, JSON pruning for Fetch/XHR, and trusted response replacement. | Response rewriting and HLS pruning are existing techniques. Evaluate narrower site rules and content-preservation tests rather than claiming this mechanism is new. This library reference does not mean every scriptlet is available in every uBO Lite configuration. |
| [AdGuard Browser Extension](https://github.com/AdguardTeam/AdguardBrowserExtension) and [Scriptlets](https://github.com/AdguardTeam/Scriptlets) | A production blocker with scriptlet injection and an open filtering library. | Compare explicit request matching, transformations, and site exception handling. The extension repository supports MV2 and MV3; capabilities depend on platform and permissions. |
| [Privacy Badger](https://privacybadger.org/) | Algorithmic detection of tracking behavior, including identifying cookies and storage. | Behavioral learning predates this lab. Default learning updates come from Badger Sett. It is a tracker blocker, not a generic JSON/HLS rewriting engine. |
| [Brave Shields](https://brave.com/blog/brave-shields-manifest-v3/) | Browser-integrated advertising and tracking protection. | Native browser filtering has a different capability boundary from a Chrome extension. It is a practical alternative for users willing to change browsers. |

## Implications for this experiment

An explainable source-to-sink research tool is a reasonable direction to investigate: show which source category matched which request, keep ordinary delivery measurable, and produce reproducible fixtures for proposed filtering rules. This is a proposed focus, not a demonstrated unique capability or a completed automatic rule-discovery system.

Privacy Badger's history is particularly relevant. EFF [disabled local learning by default](https://www.eff.org/deeplinks/2020/10/privacy-badger-changing-protect-you-better) because attacker-controlled learned blocking state could support fingerprinting and history probing. In this prototype, page claims and unknown destinations cannot authorize automatic blocking. Source matching alone also does not prove that a request is an ad.

Next comparisons should keep separate profiles for no extension, our bundled DNR baseline, the full lab, and an established blocker. Measure preserved application behavior alongside unwanted content removal. Our current automated comparisons cover synthetic local fixtures; no comparative real-site benchmark has been completed.
