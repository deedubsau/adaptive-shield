import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import { readJson } from "../test-support/helpers.mjs";

const manifest = await readJson("extension/manifest.json");
const baseline = await readJson("extension/rules/baseline.json");
const extensionRoot = new URL("../extension/", import.meta.url);

test("uses the constrained Chrome 145 MV3 permission contract", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(Number(manifest.minimum_chrome_version), 145);
  assert.ok(manifest.permissions.includes("declarativeNetRequestWithHostAccess"));
  assert.ok(manifest.permissions.includes("webRequest"));
  for (const forbidden of ["debugger", "nativeMessaging", "proxy", "webRequestBlocking"] ) {
    assert.equal(manifest.permissions.includes(forbidden), false);
  }
});

test("installs the isolated validator before the untrusted MAIN-world hook", () => {
  assert.equal(manifest.content_scripts.length, 2);
  assert.equal(manifest.content_scripts[0].world, "ISOLATED");
  assert.deepEqual(manifest.content_scripts[0].js, ["isolated-bridge.js"]);
  assert.equal(manifest.content_scripts[1].world, "MAIN");
  assert.deepEqual(manifest.content_scripts[1].js, ["policy-shared.js", "main-world.js"]);
  for (const entry of manifest.content_scripts) {
    assert.equal(entry.run_at, "document_start");
    assert.equal(entry.all_frames, true);
    assert.equal(entry.match_origin_as_fallback, true);
    assert.ok(entry.matches.every((pattern) => pattern.endsWith("/*")));
  }
});

test("all manifest-referenced extension files exist", async () => {
  const referenced = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    "learning-core.js",
    "popup.css",
    "popup.js",
    ...manifest.content_scripts.flatMap((entry) => entry.js),
    ...manifest.declarative_net_request.rule_resources.map((entry) => entry.path)
  ];
  await Promise.all(referenced.map((relativePath) => access(new URL(relativePath, extensionRoot))));
});

test("static DNR rules have unique IDs and valid non-navigation resource types", () => {
  const ids = baseline.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length);
  const allowed = new Set([
    "csp_report", "font", "image", "main_frame", "media", "object", "other", "ping",
    "script", "stylesheet", "sub_frame", "webbundle", "websocket", "webtransport", "xmlhttprequest"
  ]);
  for (const rule of baseline) {
    assert.equal(rule.action.type, "block");
    assert.ok(rule.condition.resourceTypes.length > 0);
    assert.ok(rule.condition.resourceTypes.every((type) => allowed.has(type)));
    assert.equal(rule.condition.resourceTypes.includes("main_frame"), false);
  }
});
