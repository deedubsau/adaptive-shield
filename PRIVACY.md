# Privacy

Adaptive Shield has no telemetry endpoint, remote classifier, account service, or remote code loader. Its own observation pipeline does not upload browsing records.

The extension operates on pages granted host access. It can read URLs, selected readable responses, cookie getter results, and Web Storage getter results.

- At most 48 source values are retained in page memory. They are eligible for matching for 15 seconds. Expired entries are removed lazily and may remain until a later sink check, eviction, or document destruction.
- Page reports omit query strings/fragments and redact currently known source values in paths.
- Browser observations and learned filters retain origin/path. Paths may contain personal information or identifiers. This is not anonymization.
- Selected observations persist in `chrome.storage.session`; the network correlation cache lives in worker memory. Neither is sent to a server by the extension.
- Clearing learned state through the popup clears worker evidence and rules. It does not clear the page's source ledger; reload the page or disable the extension to discard that ledger.
- Normal page requests still reach their destinations unless blocked. Detecting a sensitive flow does not prevent transmission.
- The demo uses synthetic values and two loopback origins.

Do not attach raw browsing logs, real tokens, cookies, or user data to issues. Sanitize examples first.
