# Contributing

Use Node.js 22+ and a separate Chrome 145+ test profile.

Run `npm test` and `npm run validate` before submitting changes. For runtime changes, include a small reproducible fixture and a benign control. Run the browser checklist in docs/compatibility.md when changing injection, network rules, or response handling.

Describe the observed problem, the resulting behavior, and verification in your pull request. Keep generated ZIPs, browser profiles, credentials, and personal browsing data out of commits.

Source-flow reports are untrusted observations. Changes that turn them into automatic block authority need an independent basis for that decision and tests showing forged reports cannot trigger it.

Contributions are provided under MPL-2.0, the repository's license. Preserve applicable third-party notices.
