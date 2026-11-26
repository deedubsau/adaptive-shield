(function installAdaptiveShieldInterposer() {
  "use strict";

  const Policy = globalThis.__AdaptiveShieldPolicy;
  if (!Policy || globalThis.__AdaptiveShieldInterposerInstalled) {
    return;
  }

  Object.defineProperty(globalThis, "__AdaptiveShieldInterposerInstalled", {
    configurable: false,
    enumerable: false,
    value: true,
    writable: false
  });

  const CHANNEL = "adaptive-shield:observation:v1";
  const MAX_REWRITE_BYTES = 2 * 1024 * 1024;
  const MAX_SENSITIVE_VALUES = 48;
  const SENSITIVE_VALUE_TTL_MS = 15000;
  const sensitiveValues = new Map();
  const nativePostMessage = globalThis.postMessage;
  const pageBaseUrl = () => globalThis.document?.baseURI || globalThis.location?.href || "https://invalid.local/";

  function privacySafeReportUrl(url) {
    let pathname = url.pathname;
    const now = Date.now();
    for (const [value, metadata] of sensitiveValues) {
      if (metadata.expiresAt <= now) continue;
      pathname = pathname.replaceAll(value, ":redacted");
      pathname = pathname.replaceAll(encodeURIComponent(value), ":redacted");
    }
    return `${url.origin}${pathname}`;
  }

  function report(kind, rawUrl, requestType, result, extra = {}) {
    const url = Policy.toUrl(rawUrl, pageBaseUrl());
    if (!url || (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "ws:" && url.protocol !== "wss:")) {
      return;
    }
    Reflect.apply(nativePostMessage, globalThis, [
      {
        action: result?.action || "observe",
        channel: CHANNEL,
        kind,
        reasons: Array.isArray(result?.reasons) ? result.reasons.slice(0, 8) : [],
        removed: Number(extra.removed || 0),
        requestType,
        score: Math.max(0, Math.min(10, Number(result?.score || 0))),
        time: Date.now(),
        url: privacySafeReportUrl(url)
      },
      "*"
    ]);
  }

  function syntheticBlockedResponse() {
    return new Response(null, {
      headers: { "x-adaptive-shield": "blocked" },
      status: 204,
      statusText: "No Content"
    });
  }

  function rememberSensitivePrimitive(value, source) {
    if (typeof value !== "string" && typeof value !== "number") return;
    const normalized = String(value).trim();
    if (normalized.length < 6 || normalized.length > 256 || /^\d{1,5}$/.test(normalized)) return;
    sensitiveValues.delete(normalized);
    sensitiveValues.set(normalized, { expiresAt: Date.now() + SENSITIVE_VALUE_TTL_MS, source });
    while (sensitiveValues.size > MAX_SENSITIVE_VALUES) {
      sensitiveValues.delete(sensitiveValues.keys().next().value);
    }
  }

  function rememberSensitiveValue(value, source) {
    rememberSensitivePrimitive(value, source);
    if (typeof value !== "string" || !/^[\[{]/.test(value.trim())) return;
    try {
      let budget = 16;
      const visit = (candidate) => {
        if (budget <= 0 || candidate === null || candidate === undefined) return;
        if (typeof candidate === "string" || typeof candidate === "number") {
          budget -= 1;
          rememberSensitivePrimitive(candidate, source);
          return;
        }
        if (Array.isArray(candidate)) {
          for (const item of candidate) visit(item);
        } else if (typeof candidate === "object") {
          for (const item of Object.values(candidate)) visit(item);
        }
      };
      visit(JSON.parse(value));
    } catch (_error) {
      // Storage values are often opaque strings rather than JSON.
    }
  }

  function bodyStrings(body) {
    if (body === null || body === undefined) return [];
    if (typeof body === "string") return [body];
    if (globalThis.URLSearchParams && body instanceof globalThis.URLSearchParams) return [body.toString()];
    if (globalThis.FormData && body instanceof globalThis.FormData) {
      return [...body.values()].filter((value) => typeof value === "string");
    }
    return [];
  }

  function sensitiveSourcesAtSink(rawUrl, body) {
    const url = Policy.toUrl(rawUrl, pageBaseUrl());
    if (!url || url.origin === globalThis.location?.origin) return [];

    const now = Date.now();
    // Query/body matching gives a stable endpoint after the report strips the
    // query. Path identifiers are not correlated because retaining a useful
    // path rule would also retain the sensitive value.
    const payloads = [url.search, ...bodyStrings(body)];
    const sources = new Set();
    for (const [value, metadata] of sensitiveValues) {
      if (metadata.expiresAt <= now) {
        sensitiveValues.delete(value);
        continue;
      }
      const encoded = encodeURIComponent(value);
      if (payloads.some((payload) => payload.includes(value) || payload.includes(encoded))) {
        sources.add(metadata.source);
      }
    }
    return [...sources];
  }

  function reportSourceSink(rawUrl, requestType, body) {
    const sources = sensitiveSourcesAtSink(rawUrl, body);
    if (sources.length === 0) return false;
    report("source-sink-flow", rawUrl, requestType, {
      action: "observe",
      reasons: sources.slice(0, 4).map((source) => `sensitive-source:${source}`),
      score: 5
    });
    return true;
  }

  // This is deliberately taint-lite: values stay in this page's memory, expire
  // quickly, and only source categories—not the sensitive values—cross worlds.
  const documentCookie = globalThis.Document && Object.getOwnPropertyDescriptor(globalThis.Document.prototype, "cookie");
  if (documentCookie?.get && documentCookie.configurable) {
    Object.defineProperty(globalThis.Document.prototype, "cookie", {
      ...documentCookie,
      get() {
        const value = Reflect.apply(documentCookie.get, this, []);
        for (const pair of String(value || "").split(";")) {
          const separator = pair.indexOf("=");
          if (separator >= 0) rememberSensitiveValue(pair.slice(separator + 1).trim(), "cookie");
        }
        return value;
      }
    });
  }

  const storagePrototype = globalThis.Storage?.prototype;
  if (storagePrototype && typeof storagePrototype.getItem === "function") {
    const nativeGetItem = storagePrototype.getItem;
    Object.defineProperty(storagePrototype, "getItem", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function adaptiveShieldGetItem(key) {
        const value = Reflect.apply(nativeGetItem, this, [key]);
        let source = "web-storage";
        try {
          source = this === globalThis.sessionStorage ? "session-storage" : "local-storage";
        } catch (_error) {
          // Sandboxed frames can deny access to the named storage globals.
        }
        rememberSensitiveValue(value, source);
        return value;
      }
    });
  }

  function rebuildResponse(original, text, marker) {
    const headers = new Headers(original.headers);
    headers.delete("content-encoding");
    headers.delete("content-length");
    headers.set("x-adaptive-shield", marker);
    const rebuilt = new Response(text, {
      headers,
      status: original.status,
      statusText: original.statusText
    });
    return preserveResponseMetadata(rebuilt, original);
  }

  function preserveResponseMetadata(response, original) {
    for (const property of ["redirected", "type", "url"]) {
      try {
        Object.defineProperty(response, property, {
          configurable: true,
          enumerable: false,
          value: original[property]
        });
      } catch (_error) {
        // Response objects are normally extensible; fail soft if a page changes that.
      }
    }
    try {
      const nativeClone = response.clone;
      Object.defineProperty(response, "clone", {
        configurable: true,
        enumerable: false,
        value: function adaptiveShieldResponseClone() {
          return preserveResponseMetadata(Reflect.apply(nativeClone, this, []), original);
        }
      });
    } catch (_error) {
      // The rebuilt response itself remains usable even if clone cannot be shadowed.
    }
    return response;
  }

  async function readTextBounded(response) {
    const clone = response.clone();
    const reader = clone.body?.getReader?.();
    if (!reader) return null;
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_REWRITE_BYTES) {
        void reader.cancel("Adaptive Shield rewrite size limit").catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  }

  async function maybeRewriteResponse(response, requestUrl, initialResult) {
    if (!response || response.type === "opaque" || response.status === 204) {
      return response;
    }

    const contentType = response.headers.get("content-type") || "";
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > MAX_REWRITE_BYTES) {
      return response;
    }
    const url = Policy.toUrl(response.url || requestUrl, pageBaseUrl());
    if (!url) {
      return response;
    }

    try {
      if (Policy.isHlsCandidate(url, contentType)) {
        const source = await readTextBounded(response);
        if (source === null) return response;
        const sanitized = Policy.sanitizeHls(source);
        if (sanitized.changed) {
          report("manifest-rewrite", url.href, "xmlhttprequest", initialResult, { removed: sanitized.removedLines });
          return rebuildResponse(response, sanitized.text, "hls-rewritten");
        }
      } else if (Policy.isJsonManifestCandidate(url, contentType)) {
        const source = await readTextBounded(response);
        if (source === null) return response;
        const sanitized = Policy.sanitizeJsonText(source);
        if (sanitized.changed) {
          report("manifest-rewrite", url.href, "xmlhttprequest", initialResult, { removed: sanitized.removed });
          return rebuildResponse(response, sanitized.text, "json-rewritten");
        }
      }
    } catch (_error) {
      // Fail open. Opaque, locked, or unexpectedly large bodies stay untouched.
    }
    return response;
  }

  const nativeFetch = globalThis.fetch;
  if (typeof nativeFetch === "function") {
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: async function adaptiveShieldFetch(input, init) {
        const rawUrl = input && typeof input === "object" && typeof input.url === "string" ? input.url : input;
        const result = Policy.scoreRequest(rawUrl, {
          baseUrl: pageBaseUrl(),
          type: "fetch"
        });

        if (result.action === "block") {
          report("fetch-block", rawUrl, "xmlhttprequest", result);
          return syntheticBlockedResponse();
        }

        let effectiveInput = input;
        const method = String(init?.method || input?.method || "GET").toUpperCase();
        if ((typeof input === "string" || input instanceof URL) && (method === "GET" || method === "HEAD")) {
          const stripped = Policy.stripTrackingParameters(rawUrl, pageBaseUrl());
          if (stripped.changed) {
            effectiveInput = stripped.url;
            report("url-rewrite", rawUrl, "xmlhttprequest", result);
          }
        }

        const effectiveUrl = effectiveInput && typeof effectiveInput === "object" && typeof effectiveInput.url === "string"
          ? effectiveInput.url
          : effectiveInput;
        const flowObserved = reportSourceSink(effectiveUrl, "xmlhttprequest", init?.body);
        if (result.action !== "allow" && !flowObserved) {
          report("fetch-observe", rawUrl, "xmlhttprequest", result);
        }
        const response = await Reflect.apply(nativeFetch, this, [effectiveInput, init]);
        return maybeRewriteResponse(response, effectiveInput, result);
      }
    });
  }

  const xhrMetadata = new WeakMap();
  const xhrRewriteCache = new WeakMap();
  const xhrPrototype = globalThis.XMLHttpRequest?.prototype;
  if (xhrPrototype && typeof xhrPrototype.open === "function") {
    const nativeOpen = xhrPrototype.open;
    Object.defineProperty(xhrPrototype, "open", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function adaptiveShieldXhrOpen(method, rawUrl, ...rest) {
        const result = Policy.scoreRequest(rawUrl, {
          baseUrl: pageBaseUrl(),
          type: "xmlhttprequest"
        });
        let effectiveUrl = rawUrl;
        if (result.action === "block") {
          effectiveUrl = "data:application/json,%7B%7D";
          method = "GET";
          report("xhr-block", rawUrl, "xmlhttprequest", result);
        } else {
          const normalizedMethod = String(method || "GET").toUpperCase();
          const stripped = Policy.stripTrackingParameters(rawUrl, pageBaseUrl());
          if ((normalizedMethod === "GET" || normalizedMethod === "HEAD") && stripped.changed) {
            effectiveUrl = stripped.url;
            report("url-rewrite", rawUrl, "xmlhttprequest", result);
          } else if (result.action !== "allow") {
            report("xhr-observe", rawUrl, "xmlhttprequest", result);
          }
        }
        const opened = Reflect.apply(nativeOpen, this, [method, effectiveUrl, ...rest]);
        xhrRewriteCache.delete(this);
        xhrMetadata.set(this, { effectiveUrl: String(effectiveUrl), originalUrl: String(rawUrl), result });
        return opened;
      }
    });

    if (typeof xhrPrototype.send === "function") {
      const nativeSend = xhrPrototype.send;
      Object.defineProperty(xhrPrototype, "send", {
        configurable: true,
        enumerable: false,
        writable: true,
        value: function adaptiveShieldXhrSend(body) {
          const metadata = xhrMetadata.get(this);
          if (metadata) reportSourceSink(metadata.effectiveUrl, "xmlhttprequest", body);
          return Reflect.apply(nativeSend, this, [body]);
        }
      });
    }

    function rewrittenXhrValue(xhr, originalValue, mode) {
      if (xhr.readyState !== 4) return originalValue;
      const cached = xhrRewriteCache.get(xhr);
      if (cached && Object.hasOwn(cached, mode)) return cached[mode];

      const metadata = xhrMetadata.get(xhr);
      if (!metadata) return originalValue;
      let contentType = "";
      try {
        contentType = xhr.getResponseHeader("content-type") || "";
      } catch (_error) {
        return originalValue;
      }
      try {
        const contentLength = Number(xhr.getResponseHeader("content-length") || 0);
        if (contentLength > MAX_REWRITE_BYTES) return originalValue;
        if (typeof originalValue === "string" && originalValue.length > MAX_REWRITE_BYTES) return originalValue;

        const finalUrl = xhr.responseURL || metadata.effectiveUrl;
        const url = Policy.toUrl(finalUrl, pageBaseUrl());
        let value = originalValue;
        let removed = 0;
        if (mode === "responseText" && typeof originalValue === "string" && Policy.isHlsCandidate(url, contentType)) {
          const sanitized = Policy.sanitizeHls(originalValue);
          if (sanitized.changed) {
            value = sanitized.text;
            removed = sanitized.removedLines;
          }
        } else if (Policy.isJsonManifestCandidate(url, contentType)) {
          const sanitized = mode === "responseText"
            ? Policy.sanitizeJsonText(originalValue)
            : Policy.sanitizeJsonValue(originalValue);
          if (sanitized.changed) {
            value = mode === "responseText" ? sanitized.text : sanitized.value;
            removed = sanitized.removed;
          }
        }
        const nextCache = { ...(cached || {}), [mode]: value };
        xhrRewriteCache.set(xhr, nextCache);
        if (removed > 0 && !nextCache.reported) {
          nextCache.reported = true;
          report("manifest-rewrite", finalUrl, "xmlhttprequest", metadata.result, { removed });
        }
        return value;
      } catch (_error) {
        return originalValue;
      }
    }

    for (const property of ["responseText", "response"]) {
      const descriptor = Object.getOwnPropertyDescriptor(xhrPrototype, property);
      if (!descriptor?.get || !descriptor.configurable) continue;
      Object.defineProperty(xhrPrototype, property, {
        ...descriptor,
        get() {
          const originalValue = Reflect.apply(descriptor.get, this, []);
          const responseType = String(this.responseType || "");
          if (property === "responseText" && (responseType === "" || responseType === "text")) {
            return rewrittenXhrValue(this, originalValue, "responseText");
          }
          if (property === "response" && (responseType === "" || responseType === "text")) {
            return rewrittenXhrValue(this, originalValue, "responseText");
          }
          if (property === "response" && responseType === "json") {
            return rewrittenXhrValue(this, originalValue, "response");
          }
          return originalValue;
        }
      });
    }
  }

  const navigatorPrototype = globalThis.Navigator?.prototype;
  if (navigatorPrototype && typeof navigatorPrototype.sendBeacon === "function") {
    const nativeSendBeacon = navigatorPrototype.sendBeacon;
    Object.defineProperty(navigatorPrototype, "sendBeacon", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function adaptiveShieldSendBeacon(rawUrl, data) {
        const result = Policy.scoreRequest(rawUrl, {
          baseUrl: pageBaseUrl(),
          type: "beacon"
        });
        if (result.action === "block") {
          report("beacon-block", rawUrl, "ping", result);
          return true;
        }
        const stripped = Policy.stripTrackingParameters(rawUrl, pageBaseUrl());
        const effectiveUrl = stripped.changed ? stripped.url : rawUrl;
        const flowObserved = reportSourceSink(effectiveUrl, "ping", data);
        if ((result.action !== "allow" || stripped.changed) && !flowObserved) {
          report("beacon-observe", rawUrl, "ping", result);
        }
        return Reflect.apply(nativeSendBeacon, this, [effectiveUrl, data]);
      }
    });
  }

  function installWorkerWrapper(name) {
    const NativeWorker = globalThis[name];
    if (typeof NativeWorker !== "function") {
      return;
    }
    function AdaptiveWorker(rawUrl, options) {
      const result = Policy.scoreRequest(rawUrl, {
        baseUrl: pageBaseUrl(),
        type: "script"
      });
      let effectiveUrl = rawUrl;
      let temporaryUrl = null;
      if (result.action === "block") {
        temporaryUrl = URL.createObjectURL(new Blob(["/* blocked by Adaptive Shield */"], { type: "text/javascript" }));
        effectiveUrl = temporaryUrl;
        report("worker-block", rawUrl, "script", result);
      }
      const instance = Reflect.construct(NativeWorker, [effectiveUrl, options], new.target || NativeWorker);
      if (temporaryUrl) {
        setTimeout(() => URL.revokeObjectURL(temporaryUrl), 10000);
      }
      return instance;
    }
    Object.setPrototypeOf(AdaptiveWorker, NativeWorker);
    AdaptiveWorker.prototype = NativeWorker.prototype;
    Object.defineProperty(globalThis, name, {
      configurable: true,
      enumerable: false,
      value: AdaptiveWorker,
      writable: true
    });
  }

  installWorkerWrapper("Worker");
  installWorkerWrapper("SharedWorker");

  const TRANSPARENT_GIF = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";
  const DOM_TARGETS = [
    [globalThis.HTMLImageElement?.prototype, "src", "image", TRANSPARENT_GIF],
    [globalThis.HTMLImageElement?.prototype, "srcset", "image", TRANSPARENT_GIF],
    [globalThis.HTMLScriptElement?.prototype, "src", "script", "data:text/javascript,"],
    [globalThis.HTMLIFrameElement?.prototype, "src", "sub_frame", "about:blank"],
    [globalThis.HTMLLinkElement?.prototype, "href", "stylesheet", "data:text/css,"],
    [globalThis.HTMLSourceElement?.prototype, "src", "media", "data:application/octet-stream,"],
    [globalThis.HTMLVideoElement?.prototype, "poster", "image", TRANSPARENT_GIF],
    [globalThis.HTMLMediaElement?.prototype, "src", "media", "data:application/octet-stream,"]
  ];

  function firstSrcsetUrl(value) {
    return String(value || "").split(",", 1)[0].trim().split(/\s+/, 1)[0];
  }

  for (const [prototype, property, requestType, replacement] of DOM_TARGETS) {
    if (!prototype) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
    if (!descriptor?.set || !descriptor.configurable) {
      continue;
    }
    Object.defineProperty(prototype, property, {
      ...descriptor,
      set(value) {
        const candidate = property === "srcset" ? firstSrcsetUrl(value) : value;
        const result = Policy.scoreRequest(candidate, {
          baseUrl: pageBaseUrl(),
          type: requestType
        });
        if (result.action === "block") {
          report("dom-block", candidate, requestType, result);
          return Reflect.apply(descriptor.set, this, [replacement]);
        }
        reportSourceSink(candidate, requestType);
        return Reflect.apply(descriptor.set, this, [value]);
      }
    });
  }

  const elementPrototype = globalThis.Element?.prototype;
  if (elementPrototype && typeof elementPrototype.setAttribute === "function") {
    const nativeSetAttribute = elementPrototype.setAttribute;
    const fetchAttributes = new Set(["href", "poster", "src", "srcset"]);
    Object.defineProperty(elementPrototype, "setAttribute", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: function adaptiveShieldSetAttribute(name, value) {
        const normalizedName = String(name).toLowerCase();
        if (fetchAttributes.has(normalizedName)) {
          const tag = String(this.tagName || "").toLowerCase();
          const requestType =
            normalizedName === "href" && tag === "link" ? "stylesheet" :
            normalizedName === "poster" && tag === "video" ? "image" :
            (normalizedName === "src" || normalizedName === "srcset") && tag === "script" ? "script" :
            (normalizedName === "src" || normalizedName === "srcset") && tag === "iframe" ? "sub_frame" :
            (normalizedName === "src" || normalizedName === "srcset") && ["audio", "video", "source"].includes(tag) ? "media" :
            (normalizedName === "src" || normalizedName === "srcset") && ["img", "input"].includes(tag) ? "image" : null;
          if (!requestType) {
            return Reflect.apply(nativeSetAttribute, this, [name, value]);
          }
          const candidate = normalizedName === "srcset" ? firstSrcsetUrl(value) : value;
          const result = Policy.scoreRequest(candidate, {
            baseUrl: pageBaseUrl(),
            type: requestType
          });
          if (result.action === "block") {
            report("dom-block", candidate, requestType, result);
            const replacement = requestType === "script" ? "data:text/javascript," :
              requestType === "stylesheet" ? "data:text/css," :
              requestType === "sub_frame" ? "about:blank" : TRANSPARENT_GIF;
            return Reflect.apply(nativeSetAttribute, this, [name, replacement]);
          }
          reportSourceSink(candidate, requestType);
        }
        return Reflect.apply(nativeSetAttribute, this, [name, value]);
      }
    });
  }
})();
