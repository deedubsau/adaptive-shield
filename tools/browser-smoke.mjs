import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Install Playwright separately, or point SHIELD_PLAYWRIGHT_PATH at its index.mjs.
const { chromium } = await import(process.env.SHIELD_PLAYWRIGHT_PATH
  ? pathToFileURL(resolve(process.env.SHIELD_PLAYWRIGHT_PATH)).href : "playwright");
const root = resolve(import.meta.dirname, "..");
const pagePort = "4273";
const collectorPort = "4274";
const server = spawn(process.execPath, ["tools/dev-server.mjs"], {
  cwd: root, windowsHide: true,
  env: { ...process.env, SHIELD_PORT: pagePort, SHIELD_COLLECTOR_PORT: collectorPort },
  stdio: ["ignore", "pipe", "pipe"]
});
let context;
try {
  await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(([code]) => { throw new Error(`Fixture server exited: ${code}`); }),
    new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error("Server startup timeout")), 10000); timer.unref(); })
  ]);
  await mkdir(resolve(root, ".browser-profile"), { recursive: true });
  const profile = await mkdtemp(resolve(root, ".browser-profile/smoke-"));
  const extension = resolve(root, "extension");
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  assert.match(worker.url(), /^chrome-extension:/);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${pagePort}/?collectorPort=${collectorPort}`);
  for (let round = 0; round < 2; round++) {
    for (const probe of ["hls", "json", "flow"]) {
      await page.locator(`#${probe}-test`).click();
      await page.waitForFunction(id => !document.querySelector(id).disabled, `#${probe}-test`);
      assert.match(await page.locator(`#${probe}-status`).innerText(), /^PASS/, `${probe} round ${round + 1}`);
    }
  }
  const reused = await page.evaluate(async () => {
    const xhr = new XMLHttpRequest();
    const read = url => new Promise((resolve, reject) => {
      xhr.open("GET", url);
      xhr.onload = () => resolve(xhr.responseText);
      xhr.onerror = reject;
      xhr.send();
    });
    const first = await read("/video.m3u8");
    const second = await read("/ad-manifest.json");
    return { first, second };
  });
  assert.match(reused.first, /content-1.ts/);
  assert.equal(JSON.parse(reused.second).items.length, 2);
  assert.deepEqual(await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules()), []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: context.browser().version(), platform: process.platform,
    probes: "HLS, JSON, and flow twice; reused XHR; no unknown session rules", result: "PASS" }, null, 2));
} finally {
  await context?.close();
  server.kill();
}
