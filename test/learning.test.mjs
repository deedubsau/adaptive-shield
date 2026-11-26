import assert from "node:assert/strict";
import test from "node:test";
import { loadClassicGlobal, plain } from "../test-support/helpers.mjs";

const Learning = await loadClassicGlobal("extension/learning-core.js", "__AdaptiveShieldLearning");

function observation(overrides = {}) {
  return {
    key: "41|example.test|ping||https://collector.test/collect",
    kind: "source-sink-flow",
    requestType: "ping",
    score: 5,
    source: "page",
    tabId: 41,
    topDomain: "example.test",
    url: "https://collector.test/collect?identity=private",
    urlFilter: "|https://collector.test/collect^",
    ...overrides
  };
}

test("a page flow and one ordinary network request cannot authorize blocking", () => {
  const first = Learning.createRecord(observation(), 100);
  assert.equal(Learning.shouldPromote(first), false);
  const second = Learning.updateRecord(first, observation({ source: "network", kind: "network-request" }), 200);
  assert.equal(Learning.shouldPromote(second), false);
});

test("ordinary beacons remain allowed regardless of repetition", () => {
  let record = Learning.createRecord(observation({ score: 2, source: "network" }), 100);
  for (let index = 0; index < 100; index += 1) {
    record = Learning.updateRecord(record, observation({ score: 2, source: "network" }), 200 + index);
  }
  assert.equal(Learning.shouldPromote(record), false);
  record = Learning.updateRecord(record, observation({ score: 2, source: "network" }), 300);
  assert.equal(Learning.shouldPromote(record), false);
});

test("only browser-classified block candidates can promote", () => {
  const trusted = observation({ source: "network", kind: "network-request", trustedBlockCandidate: true });
  assert.equal(Learning.shouldPromote(Learning.createRecord(trusted)), true);
  let forged = Learning.createRecord(observation({ score: 100, trustedBlockCandidate: true }));
  forged = Learning.updateRecord(forged, observation({ source: "network", score: 0 }));
  assert.equal(Learning.shouldPromote(forged), false);
  forged = Learning.updateRecord(forged, observation({ score: 100, trustedBlockCandidate: true }));
  assert.equal(Learning.shouldPromote(forged), false);
});

test("builds a Chrome 145 tab-and-top-domain scoped session rule", () => {
  const record = Learning.createRecord(observation({ score: 8 }), 100);
  const rule = plain(Learning.buildSessionRule(record, 10001));
  assert.deepEqual(rule, {
    action: { type: "block" },
    condition: {
      isUrlFilterCaseSensitive: true,
      resourceTypes: ["ping"],
      tabIds: [41],
      topDomains: ["example.test"],
      urlFilter: "|https://collector.test/collect^"
    },
    id: 10001,
    priority: 2
  });
});

test("does not promote script flows or records without a valid tab", () => {
  const script = Learning.createRecord(observation({ requestType: "script", score: 10 }), 100);
  const tabless = Learning.createRecord(observation({ tabId: -1, score: 10 }), 100);
  assert.equal(Learning.shouldPromote(script), false);
  assert.equal(Learning.shouldPromote(tabless), false);
});

test("never promotes page-only or successfully rewritten-manifest evidence", () => {
  const forgedPageOnly = Learning.createRecord(observation({ score: 10 }), 100);
  assert.equal(Learning.shouldPromote(forgedPageOnly), false);

  const rewrite = Learning.createRecord(observation({ kind: "manifest-rewrite", score: 9 }), 100);
  const corroborated = Learning.updateRecord(
    rewrite,
    observation({ kind: "network-request", score: 9, source: "network", trustedBlockCandidate: true }),
    200
  );
  assert.equal(Learning.shouldPromote(corroborated), false);
});
