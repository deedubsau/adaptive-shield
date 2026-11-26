# Security reporting

This is an experimental extension. Supported development is on main; there is no production support guarantee.

Report reproducible defects using sanitized local fixtures. For vulnerabilities involving sensitive data or a usable exploit, use GitHub's private vulnerability reporting if enabled. If it is unavailable, open a minimal issue requesting a private reporting channel without including exploit details or private data.

Please include the affected revision, browser version, minimal trigger, expected and observed behavior, and whether the result depends on page-world tampering.

Page messages are explicitly untrusted. They must not authorize native blocking. No remote executable policy or telemetry is part of the design. A known limitation is not a promise that similar behavior is harmless; explain the concrete impact.
