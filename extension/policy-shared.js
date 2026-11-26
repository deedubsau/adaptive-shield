(function installAdaptiveShieldPolicy(global) {
  "use strict";

  if (global.__AdaptiveShieldPolicy) {
    return;
  }

  const KNOWN_BLOCKED_DOMAINS = Object.freeze([
    "2mdn.net",
    "adnxs.com",
    "adsrvr.org",
    "doubleclick.net",
    "googleadservices.com",
    "googlesyndication.com",
    "outbrain.com",
    "scorecardresearch.com",
    "taboola.com"
  ]);

  const TRACKING_PARAMETER = /^(?:dclid|fbclid|gclid|msclkid|utm_.+)$/i;
  const HIGH_RISK_TOKEN = /(?:^|[./_-])(?:adserver|adservice|advert(?:isement|ising)?|beacon|pixel|sponsor(?:ed)?|telemetry|tracking)(?:$|[./_?&=-])/i;
  const MANIFEST_TOKEN = /(?:^|[./_-])(?:ad-?breaks?|ad-?manifest|manifest|playlist)(?:$|[./_?&=-])/i;
  const HLS_CONTENT_TYPE = /(?:application|audio)\/(?:vnd\.apple\.mpegurl|x-mpegurl)/i;
  const JSON_CONTENT_TYPE = /(?:application|text)\/(?:[a-z0-9.+-]*\+)?json/i;
  const DROP_JSON_KEY = /^(?:ad|ads|adBreak|adBreaks|advertisement|advertisements|sponsoredContent|trackingPixel|trackingPixels)$/i;
  const AD_VALUE = /^(?:ad|ads|advert|advertisement|advertising|sponsor|sponsored)$/i;

  function toUrl(value, base) {
    try {
      if (value && typeof value === "object" && typeof value.url === "string") {
        return new URL(value.url, base);
      }
      return new URL(String(value), base);
    } catch (_error) {
      return null;
    }
  }

  function isHttpUrl(url) {
    return Boolean(url && (url.protocol === "http:" || url.protocol === "https:"));
  }

  function domainMatches(hostname, domain) {
    return hostname === domain || hostname.endsWith(`.${domain}`);
  }

  function isKnownBlockedDomain(hostname) {
    const normalized = String(hostname || "").toLowerCase();
    return KNOWN_BLOCKED_DOMAINS.some((domain) => domainMatches(normalized, domain));
  }

  function trackingParameterCount(url) {
    if (!url) {
      return 0;
    }
    let count = 0;
    for (const key of url.searchParams.keys()) {
      if (TRACKING_PARAMETER.test(key)) {
        count += 1;
      }
    }
    return count;
  }

  function isHlsCandidate(url, contentType = "") {
    return Boolean(
      HLS_CONTENT_TYPE.test(contentType) ||
      (url && /\.m3u8(?:$|[?#])/i.test(url.href))
    );
  }

  function isJsonManifestCandidate(url, contentType = "") {
    if (!url) {
      return false;
    }
    const pathname = `${url.hostname}${url.pathname}`;
    return JSON_CONTENT_TYPE.test(contentType) && MANIFEST_TOKEN.test(pathname);
  }

  function scoreRequest(rawUrl, context = {}) {
    const url = toUrl(rawUrl, context.baseUrl || "https://invalid.local/");
    if (!isHttpUrl(url)) {
      return {
        action: "allow",
        reasons: [],
        score: 0,
        url
      };
    }

    const reasons = [];
    let score = 0;
    const searchable = `${url.hostname}${url.pathname}`;
    const requestType = String(context.type || "").toLowerCase();

    if (isKnownBlockedDomain(url.hostname)) {
      score += 10;
      reasons.push("known-blocked-domain");
    }
    if (HIGH_RISK_TOKEN.test(searchable)) {
      score += 4;
      reasons.push("ad-or-tracking-token");
    }
    const trackingKeys = trackingParameterCount(url);
    if (trackingKeys > 0) {
      score += Math.min(3, trackingKeys);
      reasons.push("tracking-parameters");
    }
    if (requestType === "beacon" || requestType === "ping") {
      score += 2;
      reasons.push("background-beacon");
    }
    if (requestType === "websocket" || requestType === "webtransport") {
      score += 1;
      reasons.push("persistent-channel");
    }

    let action = "allow";
    // URL tokens and request types indicate interest, not block authority.
    // Unknown hosts remain reachable even when several heuristics match.
    if (isKnownBlockedDomain(url.hostname)) {
      action = "block";
    } else if (isHlsCandidate(url, context.contentType)) {
      action = "inspect-hls";
      reasons.push("hls-candidate");
    } else if (isJsonManifestCandidate(url, context.contentType)) {
      action = "inspect-json";
      reasons.push("json-manifest-candidate");
    } else if (score >= 2) {
      action = "observe";
    }

    return { action, reasons, score, url };
  }

  function stripTrackingParameters(rawUrl, base) {
    const url = toUrl(rawUrl, base || "https://invalid.local/");
    if (!isHttpUrl(url)) {
      return { changed: false, url: rawUrl };
    }
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMETER.test(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    return { changed, url: url.href };
  }

  function normalizeRuleFilter(rawUrl, base) {
    const url = toUrl(rawUrl, base || "https://invalid.local/");
    if (!isHttpUrl(url)) {
      return null;
    }
    if (url.pathname === "/" && isKnownBlockedDomain(url.hostname)) {
      return `||${url.hostname}^`;
    }
    if (/[*^|]/.test(url.pathname)) {
      return null;
    }
    return `|${url.origin}${url.pathname}^`;
  }

  function sanitizeHls(text) {
    const source = String(text || "");
    const hadTrailingNewline = /\r?\n$/.test(source);
    const lines = source.split(/\r?\n/);
    const kept = [];
    let cueBlock = false;
    let cueBuffer = [];
    let removedLines = 0;

    for (const line of lines) {
      const trimmed = line.trim();
      const upper = trimmed.toUpperCase();
      const cueOut = /^#EXT-X-CUE-OUT(?::|$)/.test(upper);
      const cueIn = /^#EXT-X-CUE-IN(?::|$)/.test(upper);
      const interstitial =
        upper.startsWith("#EXT-X-DATERANGE:") &&
        (upper.includes('CLASS="COM.APPLE.HLS.INTERSTITIAL"') || upper.includes("X-ASSET-URI="));
      const adSignal =
        upper.startsWith("#EXT-OATCLS-SCTE35:") ||
        upper.startsWith("#EXT-X-SCTE35:");

      if (cueOut) {
        cueBlock = true;
        cueBuffer = [line];
        continue;
      }
      if (cueIn) {
        if (cueBlock) {
          removedLines += cueBuffer.length + 1;
          cueBlock = false;
          cueBuffer = [];
        } else {
          kept.push(line);
        }
        continue;
      }
      if (cueBlock) {
        cueBuffer.push(line);
        continue;
      }
      if (interstitial || adSignal) {
        removedLines += 1;
        continue;
      }
      kept.push(line);
    }

    // An unterminated cue may be a live-window boundary. Preserve it rather
    // than truncating every subsequent content segment.
    if (cueBlock) {
      kept.push(...cueBuffer);
    }

    let output = kept.join("\n");
    if (hadTrailingNewline && !output.endsWith("\n")) {
      output += "\n";
    }
    return {
      changed: removedLines > 0,
      removedLines,
      text: output
    };
  }

  function looksLikeAdObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }
    if (value.isAd === true || value.ad === true || value.sponsored === true) {
      return true;
    }
    for (const key of ["type", "kind", "role", "category", "contentType"]) {
      if (typeof value[key] === "string" && AD_VALUE.test(value[key])) {
        return true;
      }
    }
    return false;
  }

  function sanitizeJsonValue(input) {
    let removed = 0;
    let visited = 0;
    const ancestors = new WeakSet();

    function visit(value, depth = 0) {
      visited += 1;
      if (visited > 10000 || depth > 64) {
        throw new RangeError("Adaptive Shield JSON traversal limit");
      }
      if (Array.isArray(value)) {
        if (ancestors.has(value)) throw new TypeError("Adaptive Shield cyclic JSON value");
        ancestors.add(value);
        const output = [];
        for (const item of value) {
          if (looksLikeAdObject(item)) {
            removed += 1;
            continue;
          }
          output.push(visit(item, depth + 1));
        }
        ancestors.delete(value);
        return output;
      }
      if (!value || typeof value !== "object") {
        return value;
      }
      if (ancestors.has(value)) throw new TypeError("Adaptive Shield cyclic JSON value");
      ancestors.add(value);
      const output = {};
      for (const [key, item] of Object.entries(value)) {
        if (DROP_JSON_KEY.test(key)) {
          removed += 1;
          continue;
        }
        Object.defineProperty(output, key, {
          configurable: true,
          enumerable: true,
          value: visit(item, depth + 1),
          writable: true
        });
      }
      ancestors.delete(value);
      return output;
    }

    try {
      const value = visit(input);
      return { changed: removed > 0, removed, value };
    } catch (_error) {
      return { changed: false, limited: true, removed: 0, value: input };
    }
  }

  function sanitizeJsonText(text) {
    try {
      const parsed = JSON.parse(String(text));
      const result = sanitizeJsonValue(parsed);
      return {
        ...result,
        text: result.changed ? JSON.stringify(result.value) : String(text)
      };
    } catch (_error) {
      return { changed: false, removed: 0, text: String(text), value: null };
    }
  }

  const api = Object.freeze({
    HLS_CONTENT_TYPE,
    JSON_CONTENT_TYPE,
    KNOWN_BLOCKED_DOMAINS,
    isHlsCandidate,
    isJsonManifestCandidate,
    isKnownBlockedDomain,
    normalizeRuleFilter,
    sanitizeHls,
    sanitizeJsonText,
    sanitizeJsonValue,
    scoreRequest,
    stripTrackingParameters,
    toUrl,
    version: 1
  });

  Object.defineProperty(global, "__AdaptiveShieldPolicy", {
    configurable: false,
    enumerable: false,
    value: api,
    writable: false
  });
})(globalThis);
