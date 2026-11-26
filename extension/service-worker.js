"use strict";

importScripts("policy-shared.js", "learning-core.js");

const Policy = globalThis.__AdaptiveShieldPolicy;
const Learning = globalThis.__AdaptiveShieldLearning;
const STATE_KEY = "adaptiveShieldStateV2";
const RULE_ID_MIN = 10000;
const RULE_ID_MAX = 19999;
const MAX_RECORDS = 300;
const MAX_RULES_PER_TAB = 64;
const MAX_LEARNED_RULES = 4500;
const MAX_OBSERVATIONS_PER_TAB_MINUTE = 250;
const MAX_RECENT_NETWORK_REQUESTS = 500;
const RECENT_NETWORK_TTL_MS = 5000;

const records = new Map();
const rulesByKey = new Map();
const ruleMetadata = new Map();
const promotionTasks = new Map();
const promotionTabIds = new Map();
const observationBudgets = new Map();
const recentNetworkRequests = new Map();
const tabTopDomains = new Map();
const closedTabs = new Set();
const tabMutationQueues = new Map();
const resettingTabs = new Set();
let nextRuleId = RULE_ID_MIN;
let persistenceTimer = null;
let persistenceQueue = Promise.resolve();
let clearingAll = false;

const ready = restoreState().catch((error) => {
  console.error("Adaptive Shield could not restore its session state", error);
  records.clear();
  rulesByKey.clear();
  ruleMetadata.clear();
  nextRuleId = RULE_ID_MIN;
});

function validDnrTopDomain(hostname) {
  return Boolean(
    hostname &&
    hostname !== "localhost" &&
    !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) &&
    !hostname.includes(":")
  );
}

function hostnameFrom(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch (_error) {
    return null;
  }
}

function privacySafeUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return `${url.origin}${url.pathname}`;
  } catch (_error) {
    return String(rawUrl || "").slice(0, 2048);
  }
}

function normalizeRequestType(type) {
  const normalized = String(type || "other").toLowerCase();
  return Learning.PROMOTABLE_TYPES.has(normalized) ? normalized : normalized;
}

function observationKey(observation) {
  return [
    observation.tabId,
    observation.topDomain || "*",
    observation.requestType,
    observation.urlFilter
  ].join("|");
}

function networkCorrelationKey(tabId, requestType, urlFilter) {
  return [tabId, requestType, urlFilter].join("|");
}

function rememberRecentNetwork(key, observation, recorded) {
  recentNetworkRequests.delete(key);
  recentNetworkRequests.set(key, { observation, recorded, time: Date.now() });
  const cutoff = Date.now() - RECENT_NETWORK_TTL_MS;
  for (const [candidate, entry] of recentNetworkRequests) {
    if (entry.time < cutoff || recentNetworkRequests.size > MAX_RECENT_NETWORK_REQUESTS) {
      recentNetworkRequests.delete(candidate);
    } else {
      break;
    }
  }
}

function consumeObservationBudget(tabId, now = Date.now()) {
  const current = observationBudgets.get(tabId);
  if (!current || now - current.windowStart >= 60000) {
    observationBudgets.set(tabId, { count: 1, windowStart: now });
    return true;
  }
  if (current.count >= MAX_OBSERVATIONS_PER_TAB_MINUTE) return false;
  current.count += 1;
  return true;
}

function serializeState() {
  const retained = [...records.values()]
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, MAX_RECORDS);
  return {
    nextRuleId,
    records: retained,
    rules: [...ruleMetadata.entries()].map(([id, metadata]) => ({ id, ...metadata }))
  };
}

async function persistState() {
  if (persistenceTimer !== null) {
    clearTimeout(persistenceTimer);
    persistenceTimer = null;
  }
  const snapshot = serializeState();
  persistenceQueue = persistenceQueue
    .catch(() => {})
    .then(() => chrome.storage.session.set({ [STATE_KEY]: snapshot }));
  await persistenceQueue;
}

function schedulePersist() {
  if (persistenceTimer !== null) {
    return;
  }
  persistenceTimer = setTimeout(() => {
    persistenceTimer = null;
    const snapshot = serializeState();
    persistenceQueue = persistenceQueue
      .catch(() => {})
      .then(() => chrome.storage.session.set({ [STATE_KEY]: snapshot }));
  }, 200);
}

async function restoreState() {
  // Discard evidence from the retired score-based promotion policy.
  await chrome.storage.session.remove("adaptiveShieldStateV1");
  const stored = await chrome.storage.session.get(STATE_KEY);
  const state = stored?.[STATE_KEY];
  if (state && Array.isArray(state.records)) {
    for (const record of state.records.slice(0, MAX_RECORDS)) {
      if (record?.key) records.set(record.key, record);
    }
  }
  if (state && Array.isArray(state.rules)) {
    for (const metadata of state.rules) {
      if (
        !Number.isInteger(metadata.id) ||
        metadata.id < RULE_ID_MIN ||
        metadata.id > RULE_ID_MAX ||
        !metadata.key
      ) continue;
      rulesByKey.set(metadata.key, metadata.id);
      ruleMetadata.set(metadata.id, {
        key: metadata.key,
        tabId: metadata.tabId,
        topDomain: metadata.topDomain || null
      });
    }
  }
  nextRuleId = Number.isInteger(state?.nextRuleId) && state.nextRuleId >= RULE_ID_MIN && state.nextRuleId <= RULE_ID_MAX
    ? state.nextRuleId
    : RULE_ID_MIN;

  const installed = await chrome.declarativeNetRequest.getSessionRules();
  const installedIds = new Set(installed.map((rule) => rule.id));
  for (const [id, metadata] of [...ruleMetadata.entries()]) {
    if (!installedIds.has(id)) {
      ruleMetadata.delete(id);
      rulesByKey.delete(metadata.key);
      const record = records.get(metadata.key);
      if (record) records.set(metadata.key, { ...record, promotedRuleId: null });
    }
  }
  const orphanedIds = installed
    .map((rule) => rule.id)
    .filter((id) => id >= RULE_ID_MIN && id <= RULE_ID_MAX && !ruleMetadata.has(id));
  if (orphanedIds.length > 0) {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: orphanedIds });
  }
}

function allocateRuleId() {
  const used = new Set(ruleMetadata.keys());
  for (let attempts = 0; attempts <= RULE_ID_MAX - RULE_ID_MIN; attempts += 1) {
    const candidate = nextRuleId;
    nextRuleId = candidate >= RULE_ID_MAX ? RULE_ID_MIN : candidate + 1;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  throw new Error("Adaptive Shield session rule range is exhausted");
}

async function updateBadge(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  const count = [...ruleMetadata.values()].filter((metadata) => metadata.tabId === tabId).length;
  await chrome.action.setBadgeBackgroundColor({ color: "#0f766e", tabId });
  await chrome.action.setBadgeText({ tabId, text: count > 0 ? String(Math.min(99, count)) : "" });
}

async function topDomainForTab(tabId, fallbackUrl) {
  if (closedTabs.has(tabId)) return null;
  const cached = tabTopDomains.get(tabId);
  if (cached) return { topDomain: cached };
  try {
    const tab = await chrome.tabs.get(tabId);
    if (closedTabs.has(tabId)) return null;
    const topDomain = hostnameFrom(tab?.url) || hostnameFrom(fallbackUrl);
    if (topDomain) tabTopDomains.set(tabId, topDomain);
    return { topDomain };
  } catch (_error) {
    return null;
  }
}

async function promoteRecord(record) {
  if (clearingAll || resettingTabs.has(record.tabId)) return;
  if (rulesByKey.has(record.key) || !Learning.shouldPromote(record)) {
    return;
  }
  const pendingForTab = [...promotionTabIds.values()].filter((tabId) => tabId === record.tabId).length;
  const tabRuleCount = [...ruleMetadata.values()].filter((metadata) => metadata.tabId === record.tabId).length + pendingForTab;
  if (tabRuleCount >= MAX_RULES_PER_TAB) return;
  if (ruleMetadata.size + promotionTasks.size >= MAX_LEARNED_RULES) return;
  if (promotionTasks.has(record.key)) {
    return promotionTasks.get(record.key);
  }

  promotionTabIds.set(record.key, record.tabId);
  const task = (async () => {
    if (clearingAll || resettingTabs.has(record.tabId)) return;
    if (rulesByKey.has(record.key)) return;
    const current = records.get(record.key) || record;
    if (!Learning.shouldPromote(current)) return;

    const ruleId = allocateRuleId();
    const rule = Learning.buildSessionRule(current, ruleId);
    if (!validDnrTopDomain(current.topDomain)) {
      delete rule.condition.topDomains;
    }

    await chrome.declarativeNetRequest.updateSessionRules({ addRules: [rule] });
    const latest = records.get(current.key) || current;
    const promoted = { ...latest, promotedRuleId: ruleId };
    records.set(latest.key, promoted);
    rulesByKey.set(latest.key, ruleId);
    ruleMetadata.set(ruleId, {
      key: latest.key,
      tabId: latest.tabId,
      topDomain: latest.topDomain || null
    });
    await Promise.all([persistState(), updateBadge(latest.tabId)]);
  })().finally(() => {
    promotionTasks.delete(record.key);
    promotionTabIds.delete(record.key);
  });

  promotionTasks.set(record.key, task);
  return task;
}

async function recordObservation(observation) {
  await ready;
  if (!Number.isInteger(observation.tabId) || observation.tabId < 0 || !observation.urlFilter) {
    return;
  }
  if (clearingAll || resettingTabs.has(observation.tabId)) return;
  if (!consumeObservationBudget(observation.tabId)) return;
  observation.key = observationKey(observation);
  const current = records.get(observation.key);
  let next = current
    ? Learning.updateRecord(current, observation)
    : Learning.createRecord(observation);
  const installedRuleId = rulesByKey.get(observation.key);
  if (installedRuleId) next = { ...next, promotedRuleId: installedRuleId };
  records.set(next.key, next);

  if (records.size > MAX_RECORDS) {
    const oldest = ([...records.values()]
      .filter((record) => !record.promotedRuleId)
      .sort((a, b) => a.lastSeen - b.lastSeen)[0]) ||
      [...records.values()].sort((a, b) => a.lastSeen - b.lastSeen)[0];
    if (oldest) records.delete(oldest.key);
  }

  schedulePersist();
  await promoteRecord(next);
}

function pageEvidenceScore(kind, recomputedScore) {
  if (kind === "source-sink-flow") return Math.max(5, recomputedScore);
  if (kind === "dom-ad-slot") return Math.max(3, recomputedScore);
  if (kind === "url-rewrite") return Math.max(2, recomputedScore);
  return recomputedScore;
}

async function observePageMessage(message, sender) {
  const observation = message?.observation;
  const tabId = sender.tab?.id;
  if (!observation || !Number.isInteger(tabId)) return;

  const requestType = normalizeRequestType(observation.requestType);
  const scored = Policy.scoreRequest(observation.url, { type: requestType });
  const topDomain = hostnameFrom(sender.tab?.url);
  if (topDomain) tabTopDomains.set(tabId, topDomain);
  const urlFilter = Policy.normalizeRuleFilter(observation.url);
  const pageObservation = {
    kind: observation.kind,
    requestType,
    score: pageEvidenceScore(observation.kind, scored.score),
    source: "page",
    tabId,
    topDomain,
    url: privacySafeUrl(observation.url),
    urlFilter
  };
  await recordObservation(pageObservation);

  const correlationKey = networkCorrelationKey(tabId, requestType, urlFilter);
  const recent = recentNetworkRequests.get(correlationKey);
  if (
    recent &&
    !recent.recorded &&
    Date.now() - recent.time <= RECENT_NETWORK_TTL_MS &&
    recent.observation.topDomain === topDomain
  ) {
    recent.recorded = true;
    await recordObservation({ ...recent.observation });
  }
}

async function observeNetworkRequest(details) {
  if (details.tabId < 0 || !/^https?:/i.test(details.url)) {
    return;
  }
  if (details.type === "main_frame") {
    closedTabs.delete(details.tabId);
    const destinationTopDomain = hostnameFrom(details.url);
    await clearTabState(details.tabId, {
      retainTopDomain: destinationTopDomain,
      updateTabBadge: true
    });
    if (destinationTopDomain) tabTopDomains.set(details.tabId, destinationTopDomain);
    return;
  }
  const requestType = normalizeRequestType(details.type);
  if (!Learning.PROMOTABLE_TYPES.has(requestType)) {
    return;
  }
  const urlFilter = Policy.normalizeRuleFilter(details.url);
  if (!urlFilter) return;
  const tabContext = await topDomainForTab(details.tabId, details.initiator || details.documentUrl || "");
  if (!tabContext || closedTabs.has(details.tabId)) return;
  const scored = Policy.scoreRequest(details.url, { type: requestType });
  const networkObservation = {
    kind: "network-request",
    requestType,
    score: scored.score,
    trustedBlockCandidate: Policy.isKnownBlockedDomain(new URL(details.url).hostname),
    source: "network",
    tabId: details.tabId,
    topDomain: tabContext.topDomain,
    url: privacySafeUrl(details.url),
    urlFilter
  };
  const fullKey = observationKey(networkObservation);
  const shouldRecord = scored.score > 0 || Number(records.get(fullKey)?.pageCount || 0) > 0;
  const correlationKey = networkCorrelationKey(details.tabId, requestType, urlFilter);
  rememberRecentNetwork(correlationKey, networkObservation, shouldRecord);
  if (shouldRecord) await recordObservation(networkObservation);
}

async function clearLearnedRules() {
  await ready;
  clearingAll = true;
  await Promise.allSettled([...promotionTasks.values()]);
  await Promise.allSettled([...tabMutationQueues.values()]);
  const affectedTabs = new Set(
    [...ruleMetadata.values()].map((metadata) => metadata.tabId).filter(Number.isInteger)
  );
  try {
    const installed = await chrome.declarativeNetRequest.getSessionRules();
    const ids = installed
      .map((rule) => rule.id)
      .filter((id) => id >= RULE_ID_MIN && id <= RULE_ID_MAX);
    if (ids.length > 0) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
    }
    records.clear();
    rulesByKey.clear();
    ruleMetadata.clear();
    observationBudgets.clear();
    recentNetworkRequests.clear();
    nextRuleId = RULE_ID_MIN;
    await Promise.allSettled([
      chrome.action.setBadgeText({ text: "" }),
      ...[...affectedTabs].map((tabId) => chrome.action.setBadgeText({ tabId, text: "" }))
    ]);
    await persistState();
  } finally {
    clearingAll = false;
  }
}

function clearTabState(tabId, options = {}) {
  const previous = tabMutationQueues.get(tabId) || Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(() => performClearTabState(tabId, options));
  tabMutationQueues.set(tabId, task);
  return task.finally(() => {
    if (tabMutationQueues.get(tabId) === task) tabMutationQueues.delete(tabId);
  });
}

async function performClearTabState(tabId, { retainTopDomain = null, updateTabBadge = false } = {}) {
  await ready;
  if (clearingAll || !Number.isInteger(tabId) || tabId < 0) return;
  resettingTabs.add(tabId);
  try {
    const pending = [...promotionTasks.entries()]
      .filter(([key]) => promotionTabIds.get(key) === tabId)
      .map(([, task]) => task);
    await Promise.allSettled(pending);

    const ids = [...ruleMetadata.entries()]
      .filter(([, metadata]) =>
        metadata.tabId === tabId && (!retainTopDomain || metadata.topDomain !== retainTopDomain)
      )
      .map(([id]) => id);
    if (ids.length > 0) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
    }
    for (const id of ids) {
      const metadata = ruleMetadata.get(id);
      if (metadata) rulesByKey.delete(metadata.key);
      ruleMetadata.delete(id);
    }
    for (const [key, record] of records) {
      if (record.tabId === tabId && (!retainTopDomain || record.topDomain !== retainTopDomain)) {
        records.delete(key);
      }
    }
    for (const [key, entry] of recentNetworkRequests) {
      if (
        entry.observation.tabId === tabId &&
        (!retainTopDomain || entry.observation.topDomain !== retainTopDomain)
      ) {
        recentNetworkRequests.delete(key);
      }
    }
    observationBudgets.delete(tabId);
    if (retainTopDomain) tabTopDomains.set(tabId, retainTopDomain);
    else tabTopDomains.delete(tabId);
    await persistState();
    if (updateTabBadge) await updateBadge(tabId);
  } finally {
    resettingTabs.delete(tabId);
  }
}

async function stateForPopup(message, sender) {
  await ready;
  const tabId = Number.isInteger(message?.tabId) ? message.tabId : sender.tab?.id;
  const recent = [...records.values()]
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, 8)
    .map((record) => ({
      count: (record.networkCount || 0) + (record.pageCount || 0),
      kinds: record.kinds,
      promoted: Boolean(record.promotedRuleId),
      requestType: record.requestType,
      score: record.evidenceScore,
      url: record.url
    }));
  return {
    learnedRules: ruleMetadata.size,
    records: records.size,
    recent,
    tabRules: Number.isInteger(tabId)
      ? [...ruleMetadata.values()].filter((metadata) => metadata.tabId === tabId).length
      : 0
  };
}

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    void observeNetworkRequest(details);
  },
  { urls: ["<all_urls>"] }
);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const task = message?.type === "page-observation"
    ? observePageMessage(message, sender).then(() => ({ ok: true }))
    : message?.type === "get-state"
      ? stateForPopup(message, sender)
      : message?.type === "clear-learned"
        ? clearLearnedRules().then(() => ({ ok: true }))
        : Promise.resolve({ error: "unknown-message" });

  task.then(sendResponse, (error) => sendResponse({ error: String(error?.message || error) }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  closedTabs.add(tabId);
  void clearTabState(tabId);
});

chrome.tabs.onCreated.addListener((tab) => {
  if (Number.isInteger(tab?.id)) closedTabs.delete(tab.id);
});

chrome.runtime.onInstalled.addListener(() => {
  void chrome.action.setBadgeBackgroundColor({ color: "#0f766e" });
});
