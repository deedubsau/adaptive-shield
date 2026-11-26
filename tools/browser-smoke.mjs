import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { chromium } = await import(process.env.SHIELD_PLAYWRIGHT_PATH
  ? pathToFileURL(resolve(process.env.SHIELD_PLAYWRIGHT_PATH)).href : "playwright");
const root = resolve(import.meta.dirname, "..");
const pagePort = "4273";
const collectorPort = "4274";
const fixture = `http://127.0.0.1:${pagePort}/?collectorPort=${collectorPort}`;
const collector = `http://127.0.0.1:${collectorPort}`;
const channel = process.env.SHIELD_BROWSER_CHANNEL || "chromium";
assert.ok(["chromium", "chrome"].includes(channel), "SHIELD_BROWSER_CHANNEL must be chromium or chrome");
const sourceExtension = resolve(process.env.SHIELD_EXTENSION_PATH || resolve(root, "extension"));
const variant = process.env.SHIELD_EXTENSION_PATH ? "packaged" : "source";
const resultRoot = resolve(root, "test-results", channel, variant);
const results = [];
let context;
const server = spawn(process.execPath, ["tools/dev-server.mjs"], {
  cwd: root, windowsHide: true,
  env: { ...process.env, SHIELD_PORT: pagePort, SHIELD_COLLECTOR_PORT: collectorPort },
  stdio: ["ignore", "pipe", "pipe"]
});
let serverErrors = "";
server.stderr.on("data", chunk => { serverErrors += chunk; });

async function eventually(check, label) {
  const deadline = Date.now() + 10000;
  do {
    if (await check()) return;
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

async function getStats(page, run) {
  return page.evaluate(async ({ collector, run }) =>
    (await fetch(`${collector}/stats?run=${run}`)).json(), { collector, run });
}

async function telemetry(page, run) {
  assert.equal(await page.evaluate(({ run, collector }) => navigator.sendBeacon(`${collector}/telemetry?run=${run}`,
    '{"event":"checkout-complete"}'), { run, collector }), true);
  await eventually(async () => (await getStats(page, run)).benign === 1, "ordinary telemetry delivery");
}

async function checkResponses(page, transformed) {
  const response = await page.evaluate(async () => ({
    hls: await (await fetch("/video.m3u8")).text(),
    json: await (await fetch("/ad-manifest.json")).json()
  }));
  assert.match(response.hls, /content-1\.ts/);
  assert.match(response.hls, /content-2\.ts/);
  assert.equal(response.hls.includes("ad-1.ts"), !transformed);
  assert.deepEqual(response.json.items.filter(item => item.type === "content").map(item => item.id),
    ["episode-1", "episode-2"]);
  assert.equal(response.json.items.length, transformed ? 2 : 3);
  assert.equal("adBreaks" in response.json, !transformed);
}

async function parserRequest(page) {
  // Parser-created image bypasses the MAIN-world src setter, exercising webRequest/DNR.
  await page.evaluate(async port => {
    const container = document.createElement("div");
    container.innerHTML = `<img src="http://ads.doubleclick.net:${port}/telemetry?run=${crypto.randomUUID()}">`;
    const image = container.firstElementChild;
    const finished = new Promise(resolveDone => { image.onload = image.onerror = resolveDone; });
    document.body.append(container);
    await finished;
    container.remove();
  }, collectorPort);
}

async function checkBoundaries(page, transformed) {
  await page.goto(`http://127.0.0.1:${pagePort}/boundaries.html`);
  assert.equal((await page.evaluate(() => window.earlyResponse)).items.length, transformed ? 2 : 3);
  await page.evaluate(port => {
    for (const [name, src, srcdoc] of [
      ["cross", `http://other.localhost:${port}/boundaries.html`, null],
      ["blank", "about:blank", null],
      ["srcdoc", null, '<!doctype html><html><body>srcdoc</body></html>']
    ]) {
      const iframe = document.createElement("iframe");
      iframe.name = name;
      if (src) iframe.src = src;
      if (srcdoc) iframe.srcdoc = srcdoc;
      document.body.append(iframe);
    }
  }, pagePort);
  for (const name of ["cross", "blank", "srcdoc"]) {
    await eventually(async () => Boolean(page.frame({ name })), `${name} frame attached`);
    const frame = page.frame({ name });
    await frame.waitForLoadState("load");
    if (transformed) await frame.waitForFunction(() => globalThis.__AdaptiveShieldInterposerInstalled === true);
    const manifest = await frame.evaluate(async () =>
      (await fetch(new URL("/ad-manifest.json", document.baseURI).href)).json());
    assert.equal(manifest.items.length, transformed ? 2 : 3, `${name} frame response`);
  }
  const malformed = await page.evaluate(async () => {
    const result = {};
    for (const url of ["/invalid-manifest.json", "/large-manifest.json", "/streamed-manifest.json", "/live-window.m3u8"]) {
      const response = await fetch(url);
      result[url] = { text: await response.text(), rewritten: response.headers.has("x-adaptive-shield") };
    }
    return result;
  });
  assert.equal(malformed["/invalid-manifest.json"].text, '{"ads": invalid-json}');
  for (const path of ["/large-manifest.json", "/streamed-manifest.json"]) {
    const body = JSON.parse(malformed[path].text);
    assert.deepEqual(body.ads, ["retain"]);
    assert.equal(body.padding.length, 2 * 1024 * 1024 + 1);
  }
  assert.equal(malformed["/live-window.m3u8"].text,
    "#EXTM3U\n#EXT-X-CUE-OUT:8\n#EXTINF:4,\nmaybe-ad.ts\n#EXTINF:4,\nnext-window.ts\n");
  assert.equal(Object.values(malformed).some(value => value.rewritten), false);
  await page.goto(fixture);
}

async function launch(profile, mode, extension) {
  const launched = await chromium.launchPersistentContext(profile, {
    channel, headless: true,
    ...(channel === "chrome" ? { ignoreDefaultArgs: ["--disable-extensions"] } : {}),
    ...(process.env.SHIELD_BROWSER_EXECUTABLE ? { executablePath: resolve(process.env.SHIELD_BROWSER_EXECUTABLE) } : {}),
    args: ["--no-proxy-server", "--host-resolver-rules=MAP ads.doubleclick.net 127.0.0.1, MAP lab.localhost 127.0.0.1, MAP other.localhost 127.0.0.1",
      ...(channel === "chrome" ? ["--enable-unsafe-extension-debugging"] :
        mode === "disabled" ? [] : [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`])]
  });
  try {
    if (channel === "chrome" && mode !== "disabled") {
      const installer = await launched.browser().newBrowserCDPSession();
      await installer.send("Extensions.loadUnpacked", { path: extension });
      await installer.detach();
    }
    launched.setDefaultTimeout(10000);
    launched.setDefaultNavigationTimeout(10000);
    await launched.tracing.start({ screenshots: true, snapshots: true });
    return launched;
  } catch (error) { await launched.close(); throw error; }
}

try {
  await new Promise((resolveReady, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new Error("Fixture startup timeout")), 10000);
    server.once("error", reject);
    server.once("exit", code => { clearTimeout(timer); reject(new Error(`Fixture exited ${code}: ${serverErrors}`)); });
    server.stdout.on("data", chunk => {
      output += chunk;
      if (output.includes("Collector:")) { clearTimeout(timer); resolveReady(); }
    });
  });
  await mkdir(resolve(root, ".browser-profile"), { recursive: true });
  await mkdir(resultRoot, { recursive: true });
  const runRoot = await mkdtemp(resolve(root, ".browser-profile/regression-"));
  const nativeExtension = resolve(runRoot, "native-extension");
  await cp(sourceExtension, nativeExtension, {
    recursive: true, filter: source => !source.split(/[\\/]/).includes("_metadata")
  });
  const nativeManifest = JSON.parse(await readFile(resolve(nativeExtension, "manifest.json"), "utf8"));
  nativeManifest.content_scripts = [];
  delete nativeManifest.background;
  // Generated test variant: same bundled DNR rules, with page hooks/learner absent.
  await writeFile(resolve(nativeExtension, "manifest.json"), JSON.stringify(nativeManifest));

  for (const mode of ["disabled", "native-only", "full"]) {
    const extension = mode === "native-only" ? nativeExtension : sourceExtension;
    context = await launch(resolve(runRoot, mode), mode, extension);
    const errors = [];
    context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
    const page = await context.newPage();
    await page.goto(fixture);
    await checkResponses(page, mode === "full");
    await checkBoundaries(page, mode === "full");
    await telemetry(page, crypto.randomUUID());

    // The known-host URL resolves exclusively to our local collector.
    const knownRun = crypto.randomUUID();
    const knownOutcome = await page.evaluate(async ({ run, port }) => {
      try {
        const response = await fetch(`http://ads.doubleclick.net:${port}/telemetry?run=${run}`, {
          method: "POST", body: "synthetic-fixture", mode: "no-cors"
        });
        return response.headers.get("x-adaptive-shield") === "blocked" ? "hook-blocked" : "delivered";
      } catch { return "network-blocked"; }
    }, { run: knownRun, port: collectorPort });
    assert.equal(knownOutcome, mode === "disabled" ? "delivered" : mode === "full" ? "hook-blocked" : "network-blocked");
    assert.equal((await getStats(page, knownRun)).benign, mode === "disabled" ? 1 : 0);

    if (mode === "full") {
      const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
      const extensionId = new URL(worker.url()).hostname;
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      const state = () => popup.evaluate(() => chrome.runtime.sendMessage({ type: "get-state" }));
      const rules = () => popup.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
      await page.bringToFront();
      for (let round = 0; round < 2; round++) {
        for (const probe of ["hls", "json", "flow"]) {
          await page.locator(`#${probe}-test`).click();
          await page.waitForFunction(id => !document.querySelector(id).disabled, `#${probe}-test`);
          assert.match(await page.locator(`#${probe}-status`).innerText(), /^PASS/, `${probe} round ${round + 1}`);
        }
      }
      const reused = await page.evaluate(async () => {
        const xhr = new XMLHttpRequest();
        const read = url => new Promise((resolveRead, reject) => {
          xhr.open("GET", url); xhr.onload = () => resolveRead(xhr.responseText); xhr.onerror = reject; xhr.send();
        });
        return { first: await read("/video.m3u8"), second: await read("/ad-manifest.json") };
      });
      assert.match(reused.first, /content-1\.ts/);
      assert.equal(JSON.parse(reused.second).items.length, 2);
      await popup.locator("#clear").click();
      await eventually(async () => (await state()).records === 0, "popup clear");
      assert.equal(await popup.locator("#error").isVisible(), false);
      for (const networkFirst of [true, false]) {
        const run = crypto.randomUUID();
        await page.evaluate(async ({ collector, run, networkFirst }) => {
          const url = `${collector}/telemetry`;
          const forge = () => postMessage({ channel: "adaptive-shield:observation:v1", kind: "source-sink-flow",
            action: "block", score: 10, trustedBlockCandidate: true, requestType: "ping",
            reasons: ["sensitive-source:local-storage"], time: Date.now(), url }, "*");
          const send = () => navigator.sendBeacon(`${url}?run=${run}`, "ordinary-data");
          if (networkFirst) { send(); await new Promise(r => setTimeout(r, 150)); forge(); }
          else { forge(); await new Promise(r => setTimeout(r, 150)); send(); }
        }, { collector, run, networkFirst });
        await eventually(async () => (await getStats(page, run)).benign === 1, "forged-report benign delivery");
      }
      await eventually(async () => (await state()).recent.some(record => record.kinds.includes("source-sink-flow")),
        "forged reports processed by real bridge/worker");
      await page.waitForTimeout(400);
      assert.deepEqual(await rules(), []);

      // Temporarily disable the redundant static baseline to exercise real session promotion.
      await popup.evaluate(() => chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: ["baseline"] }));
      const namedFixture = `http://lab.localhost:${pagePort}/?collectorPort=${collectorPort}`;
      await page.goto(namedFixture);
      await parserRequest(page);
      await eventually(async () => (await rules()).length === 1, "browser-observed known-host promotion");
      const installedRules = await rules();
      assert.deepEqual(installedRules[0].condition.topDomains, ["lab.localhost"]);
      assert.equal(installedRules[0].condition.tabIds.length, 1);
      assert.deepEqual(installedRules[0].condition.resourceTypes, ["image"]);

      await eventually(async () => {
        const saved = await popup.evaluate(() => chrome.storage.session.get("adaptiveShieldStateV2"));
        return saved.adaptiveShieldStateV2?.rules?.length === 1;
      }, "worker state persisted");
      const beforeRestart = (await state()).records;
      const cdp = await context.browser().newBrowserCDPSession();
      const { targetInfos } = await cdp.send("Target.getTargets");
      const target = targetInfos.find(target => target.type === "service_worker" && target.url === worker.url());
      assert.ok(target, "worker target present before termination");
      assert.equal((await cdp.send("Target.closeTarget", { targetId: target.targetId })).success, true);
      await eventually(async () => !(await cdp.send("Target.getTargets")).targetInfos.some(t => t.targetId === target.targetId),
        "worker terminated");
      assert.equal((await state()).records, beforeRestart);
      assert.deepEqual(await rules(), installedRules);
      await cdp.detach();

      await page.reload();
      await checkResponses(page, true);
      assert.deepEqual(await rules(), installedRules);
      const secondTab = await context.newPage();
      await secondTab.goto(namedFixture);
      await checkResponses(secondTab, true);
      await parserRequest(secondTab);
      await eventually(async () => (await rules()).length === 2, "second tab gets independent rule");
      await secondTab.close();
      await eventually(async () => (await rules()).length === 1, "closed tab rule removed");
      assert.deepEqual(await rules(), installedRules);
      await page.goto(`http://other.localhost:${pagePort}/?collectorPort=${collectorPort}`);
      await eventually(async () => (await rules()).length === 0, "cross-host navigation removes old rule");
      await checkResponses(page, true);
      await telemetry(page, crypto.randomUUID());
      await parserRequest(page);
      await eventually(async () => (await rules()).length === 1, "new host rule created before clear");
      await popup.locator("#clear").click();
      await eventually(async () => (await state()).records === 0, "final popup clear");
      assert.deepEqual(await rules(), []);
      await parserRequest(page);
      await eventually(async () => (await rules()).length === 1, "session rule exists before browser exit");
      await popup.evaluate(() => chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ["baseline"] }));
      await context.tracing.stop({ path: resolve(resultRoot, "full-before-relaunch.zip") });
      await context.close();
      context = null;
      // Reapply the test installation on each launch, just like Chromium's load flags.
      // Chrome's CDP-loaded test extension was not registered after browser exit.
      context = await launch(resolve(runRoot, mode), mode, extension);
      context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
      const reopened = await context.newPage();
      await reopened.goto(fixture);
      await checkResponses(reopened, true);
      const reopenedPopup = await context.newPage();
      await reopenedPopup.goto(`chrome-extension://${extensionId}/popup.html`);
      assert.deepEqual(await reopenedPopup.evaluate(() => chrome.declarativeNetRequest.getSessionRules()), []);
      assert.deepEqual(await reopenedPopup.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()), ["baseline"]);
      await telemetry(reopened, crypto.randomUUID());
    }
    assert.deepEqual(errors, []);
    results.push({ mode, browser: context.browser().version(), result: "PASS" });
    await context.tracing.stop({ path: resolve(resultRoot, `${mode}.zip`) });
    await context.close();
    context = null;
  }
  const report = { channel, variant, platform: process.platform,
    version: JSON.parse(await readFile(resolve(sourceExtension, "manifest.json"))).version, results };
  await writeFile(resolve(resultRoot, "browser-results.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  if (context) await context.tracing.stop({ path: resolve(resultRoot, "failure.zip") }).catch(() => {});
  throw error;
} finally {
  await context?.close();
  server.kill();
}
