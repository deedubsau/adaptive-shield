(function installAdaptiveShieldBridge() {
  "use strict";

  const CHANNEL = "adaptive-shield:observation:v1";
  const ALLOWED_KINDS = new Set([
    "beacon-block",
    "beacon-observe",
    "dom-ad-slot",
    "dom-block",
    "fetch-block",
    "fetch-observe",
    "manifest-rewrite",
    "source-sink-flow",
    "url-rewrite",
    "worker-block",
    "xhr-block",
    "xhr-observe"
  ]);
  const ALLOWED_TYPES = new Set([
    "image",
    "media",
    "other",
    "ping",
    "script",
    "stylesheet",
    "sub_frame",
    "xmlhttprequest"
  ]);
  const seen = new Set();
  let sent = 0;
  const MAX_REPORTS = 120;

  function safeHttpUrl(rawUrl) {
    try {
      const raw = String(rawUrl);
      if (raw.length > 4096) return null;
      const url = new URL(raw, document.baseURI || location.href);
      return (url.protocol === "http:" || url.protocol === "https:") && url.href.length <= 4096
        ? url.href
        : null;
    } catch (_error) {
      return null;
    }
  }

  function forward(observation) {
    if (sent >= MAX_REPORTS) {
      return;
    }
    const url = safeHttpUrl(observation.url);
    if (!url || !ALLOWED_KINDS.has(observation.kind) || !ALLOWED_TYPES.has(observation.requestType)) {
      return;
    }
    const key = `${observation.kind}|${observation.requestType}|${url}`;
    if (seen.has(key) && observation.kind !== "beacon-observe" && observation.kind !== "source-sink-flow") {
      return;
    }
    seen.add(key);
    sent += 1;
    chrome.runtime.sendMessage({
      observation: {
        action: String(observation.action || "observe").slice(0, 32),
        kind: observation.kind,
        reasons: Array.isArray(observation.reasons)
          ? observation.reasons.slice(0, 8).map((reason) => String(reason).slice(0, 128))
          : [],
        removed: Math.max(0, Math.min(10000, Number(observation.removed || 0))),
        requestType: observation.requestType,
        score: Math.max(0, Math.min(10, Number(observation.score || 0))),
        time: Number(observation.time || Date.now()),
        url
      },
      type: "page-observation"
    }).catch(() => {
      // The extension may have reloaded while this document remained open.
    });
  }

  addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== CHANNEL) {
      return;
    }
    forward(event.data);
  });

  const AD_SLOT = /(?:^|[\s_-])(?:ad|ads|advert|sponsor|sponsored)(?:$|[\s_-])/i;
  const URL_ATTRIBUTES = ["src", "srcset", "href", "poster"];

  function requestTypeFor(element) {
    const tag = String(element.tagName || "").toLowerCase();
    if (tag === "script") return "script";
    if (tag === "iframe") return "sub_frame";
    if (tag === "link") return "stylesheet";
    if (tag === "audio" || tag === "video" || tag === "source") return "media";
    return "image";
  }

  function inspectElement(element) {
    if (!(element instanceof Element) || sent >= MAX_REPORTS) {
      return;
    }
    const marker = [
      element.id,
      element.className,
      element.getAttribute("aria-label"),
      element.getAttribute("data-testid")
    ].filter((value) => typeof value === "string").join(" ").slice(0, 2048);
    if (!AD_SLOT.test(marker)) {
      return;
    }
    for (const attribute of URL_ATTRIBUTES) {
      const rawValue = element.getAttribute(attribute);
      if (!rawValue) continue;
      const candidate = attribute === "srcset" ? rawValue.split(",", 1)[0].trim().split(/\s+/, 1)[0] : rawValue;
      forward({
        action: "observe",
        kind: "dom-ad-slot",
        reasons: ["ad-labelled-dom-slot"],
        requestType: requestTypeFor(element),
        score: 3,
        time: Date.now(),
        url: candidate
      });
    }
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        inspectElement(mutation.target);
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        inspectElement(node);
        for (const descendant of node.querySelectorAll("[src], [srcset], [href], [poster]")) {
          inspectElement(descendant);
          if (sent >= MAX_REPORTS) return;
        }
      }
    }
  });

  observer.observe(document, {
    attributeFilter: URL_ATTRIBUTES,
    attributes: true,
    childList: true,
    subtree: true
  });
})();
