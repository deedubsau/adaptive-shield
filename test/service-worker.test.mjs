import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

async function workerHarness(installed = []) {
  const rules = new Map(installed.map((rule) => [rule.id, rule]));
  const removedStorage = [];
  const event = () => ({ addListener() {} });
  const chrome = {
    storage: { session: {
      get: async () => ({}), set: async () => {},
      remove: async (key) => { removedStorage.push(key); }
    } },
    declarativeNetRequest: {
      getSessionRules: async () => [...rules.values()],
      updateSessionRules: async ({ addRules = [], removeRuleIds = [] }) => {
        for (const id of removeRuleIds) rules.delete(id);
        for (const rule of addRules) rules.set(rule.id, rule);
      }
    },
    tabs: { get: async () => ({ url: "https://publisher.test/" }), onRemoved: event(), onCreated: event() },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    runtime: { onMessage: event(), onInstalled: event() },
    webRequest: { onBeforeRequest: event() }
  };
  const context = vm.createContext({ chrome, URL, console, setTimeout: () => 1, clearTimeout() {} });
  context.importScripts = (...paths) => {
    for (const path of paths) vm.runInContext(readFileSync(new URL("../extension/" + path, import.meta.url), "utf8"), context);
  };
  vm.runInContext(readFileSync(new URL("../extension/service-worker.js", import.meta.url), "utf8"), context);
  await vm.runInContext("ready", context);
  return { context, rules, removedStorage };
}

test("service worker never promotes ordinary repeated beacons", async () => {
  const { context, rules } = await workerHarness();
  for (let i = 0; i < 12; i++) {
    await context.observeNetworkRequest({ tabId: 1, type: "ping", url: "https://publisher.test/save-progress" });
  }
  assert.equal(rules.size, 0);
});

for (const networkFirst of [true, false]) {
  test("forged flow cannot promote a benign request, networkFirst=" + networkFirst, async () => {
    const { context, rules } = await workerHarness();
    const network = () => context.observeNetworkRequest({
      tabId: 1, type: "xmlhttprequest", url: "https://collector.test/collect"
    });
    const page = () => context.observePageMessage({ observation: {
      kind: "source-sink-flow", requestType: "xmlhttprequest",
      url: "https://collector.test/collect", score: 100, trustedBlockCandidate: true
    } }, { tab: { id: 1, url: "https://publisher.test/" } });
    if (networkFirst) await network();
    await page();
    if (!networkFirst) await network();
    assert.equal(rules.size, 0);
  });
}

test("known blocked host observed by browser can create a scoped rule", async () => {
  const { context, rules } = await workerHarness();
  await context.observeNetworkRequest({ tabId: 1, type: "image", url: "https://doubleclick.net/pixel" });
  assert.equal(rules.size, 1);
  const rule = [...rules.values()][0];
  assert.deepEqual(Array.from(rule.condition.tabIds), [1]);
  assert.deepEqual(Array.from(rule.condition.topDomains), ["publisher.test"]);
});

test("migration removes old score-based rules and evidence", async () => {
  const { rules, removedStorage } = await workerHarness([{ id: 10001 }]);
  assert.equal(rules.size, 0);
  assert.ok(removedStorage.includes("adaptiveShieldStateV1"));
});
