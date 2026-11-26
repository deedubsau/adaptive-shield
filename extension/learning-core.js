(function installAdaptiveShieldLearning(global) {
  "use strict";

  if (global.__AdaptiveShieldLearning) {
    return;
  }

  const PROMOTABLE_TYPES = new Set([
    "image",
    "media",
    "other",
    "ping",
    "xmlhttprequest"
  ]);

  function createRecord(observation, now = Date.now()) {
    return {
      evidenceScore: Number(observation.score || 0),
      trustedBlockCandidate: observation.source === "network" && observation.trustedBlockCandidate === true,
      firstSeen: now,
      key: observation.key,
      kinds: [observation.kind || observation.source || "unknown"],
      lastSeen: now,
      networkCount: observation.source === "network" ? 1 : 0,
      pageCount: observation.source === "page" ? 1 : 0,
      promotedRuleId: null,
      requestType: observation.requestType || "other",
      tabId: observation.tabId,
      topDomain: observation.topDomain || null,
      url: observation.url,
      urlFilter: observation.urlFilter
    };
  }

  function updateRecord(record, observation, now = Date.now()) {
    const next = { ...record };
    next.lastSeen = now;
    next.evidenceScore = Math.max(next.evidenceScore || 0, Number(observation.score || 0));
    next.trustedBlockCandidate = record.trustedBlockCandidate === true ||
      (observation.source === "network" && observation.trustedBlockCandidate === true);
    if (observation.source === "network") {
      next.networkCount = (next.networkCount || 0) + 1;
    } else if (observation.source === "page") {
      next.pageCount = (next.pageCount || 0) + 1;
    }
    const kinds = new Set(next.kinds || []);
    kinds.add(observation.kind || observation.source || "unknown");
    next.kinds = [...kinds].slice(-12);
    if (!next.topDomain && observation.topDomain) {
      next.topDomain = observation.topDomain;
    }
    return next;
  }

  function shouldPromote(record) {
    if (!record || record.promotedRuleId || !PROMOTABLE_TYPES.has(record.requestType)) {
      return false;
    }
    if (!Number.isInteger(record.tabId) || record.tabId < 0 || !record.urlFilter) {
      return false;
    }
    const networkCount = Number(record.networkCount || 0);
    // A response that we can safely transform should remain reachable; blocking
    // the containing first-party manifest is usually more destructive than the ad.
    if ((record.kinds || []).includes("manifest-rewrite")) {
      return false;
    }

    // Scores, repetition, and page claims are observations, not authority.
    // Only an independently classified browser request can authorize a rule.
    return record.trustedBlockCandidate === true && networkCount > 0;
  }

  function buildSessionRule(record, ruleId) {
    const condition = {
      isUrlFilterCaseSensitive: true,
      resourceTypes: [record.requestType],
      tabIds: [record.tabId],
      urlFilter: record.urlFilter
    };
    if (record.topDomain) {
      condition.topDomains = [record.topDomain];
    }
    return {
      action: { type: "block" },
      condition,
      id: ruleId,
      priority: 2
    };
  }

  const api = Object.freeze({
    PROMOTABLE_TYPES,
    buildSessionRule,
    createRecord,
    shouldPromote,
    updateRecord,
    version: 1
  });

  Object.defineProperty(global, "__AdaptiveShieldLearning", {
    configurable: false,
    enumerable: false,
    value: api,
    writable: false
  });
})(globalThis);
