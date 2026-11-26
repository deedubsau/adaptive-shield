import assert from "node:assert/strict";
import test from "node:test";
import { loadClassicGlobal, plain, readJson, readProjectFile } from "../test-support/helpers.mjs";

const Policy = await loadClassicGlobal("extension/policy-shared.js", "__AdaptiveShieldPolicy");

test("scores known ad hosts for immediate blocking", () => {
  const result = Policy.scoreRequest("https://delivery.doubleclick.net/pixel?id=7", { type: "image" });
  assert.equal(result.action, "block");
  assert.ok(result.score >= 10);
  assert.ok(result.reasons.includes("known-blocked-domain"));
});

for (const [url, type] of [
  ["https://shop.example/telemetry", "beacon"],
  ["https://shop.example/beacon", "ping"],
  ["https://shop.example/pixel?utm_source=newsletter&gclid=id&fbclid=id", "fetch"],
  ["https://shop.example/tracking?utm_source=test&gclid=id", "xmlhttprequest"]
]) {
  test(`unknown destination remains observable and reachable: ${type} ${url}`, () => {
    const result = Policy.scoreRequest(url, { type });
    assert.ok(result.score >= 6);
    assert.equal(result.action, "observe");
  });
}

test("strips tracking parameters without losing ordinary query state", () => {
  const result = Policy.stripTrackingParameters(
    "https://example.test/watch?episode=4&session_id=functional&utm_source=newsletter&gclid=secret"
  );
  assert.equal(result.changed, true);
  const url = new URL(result.url);
  assert.equal(url.searchParams.get("episode"), "4");
  assert.equal(url.searchParams.get("session_id"), "functional");
  assert.equal(url.searchParams.has("utm_source"), false);
  assert.equal(url.searchParams.has("gclid"), false);
});

test("removes cue-delimited HLS ad segments while retaining content", async () => {
  const playlist = await readProjectFile("fixtures/video.m3u8");
  const result = Policy.sanitizeHls(playlist);
  assert.equal(result.changed, true);
  assert.ok(result.removedLines >= 6);
  assert.match(result.text, /content-1\.ts/);
  assert.match(result.text, /content-2\.ts/);
  assert.doesNotMatch(result.text, /ad-[12]\.ts/);
  assert.doesNotMatch(result.text, /CUE-(?:OUT|IN)/);
});

test("fails open on an unterminated HLS cue instead of truncating a live window", () => {
  const playlist = "#EXTM3U\n#EXT-X-CUE-OUT:8\n#EXTINF:4,\nmaybe-ad.ts\n#EXTINF:4,\nnext-window.ts\n";
  const result = Policy.sanitizeHls(playlist);
  assert.equal(result.changed, false);
  assert.equal(result.text, playlist);
});

test("removes structural JSON ads without rewriting content objects", async () => {
  const manifest = await readJson("fixtures/ad-manifest.json");
  const result = Policy.sanitizeJsonValue(manifest);
  const value = plain(result.value);
  assert.equal(result.changed, true);
  assert.equal(value.adBreaks, undefined);
  assert.equal(value.metadata.trackingPixels, undefined);
  assert.deepEqual(value.items.map((item) => item.id), ["episode-1", "episode-2"]);
});

test("fails open for invalid JSON", () => {
  const source = "not-json";
  const result = Policy.sanitizeJsonText(source);
  assert.equal(result.changed, false);
  assert.equal(result.text, source);
});

test("preserves a JSON __proto__ key without changing the output prototype", () => {
  const input = JSON.parse('{"__proto__":{"polluted":"yes"},"title":"safe"}');
  const result = Policy.sanitizeJsonValue(input);
  assert.equal(Object.prototype.hasOwnProperty.call(result.value, "__proto__"), true);
  assert.equal(result.value.polluted, undefined);
  assert.match(JSON.stringify(result.value), /"__proto__"/);
});

test("fails open when a JSON value exceeds the traversal budget", () => {
  const input = {};
  let cursor = input;
  for (let depth = 0; depth < 70; depth += 1) {
    cursor.child = {};
    cursor = cursor.child;
  }
  cursor.ads = [{ type: "ad" }];
  const result = Policy.sanitizeJsonValue(input);
  assert.equal(result.changed, false);
  assert.equal(result.limited, true);
  assert.equal(result.value, input);
});

test("normalizes learned rules to origin and path, excluding volatile query data", () => {
  assert.equal(
    Policy.normalizeRuleFilter("https://metrics.example.test/collect?identity=private-value"),
    "|https://metrics.example.test/collect^"
  );
  assert.equal(Policy.normalizeRuleFilter("https://metrics.example.test/a*wildcard"), null);
});

test("uses a DNR separator boundary so a learned path does not match a longer name", () => {
  const filter = Policy.normalizeRuleFilter("https://metrics.example.test/collect?x=1");
  assert.equal(filter, "|https://metrics.example.test/collect^");
  assert.notEqual(filter, "|https://metrics.example.test/collect");
});
