import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { plain, readProjectFile } from "../test-support/helpers.mjs";

async function interposerHarness() {
  const messages = [];
  const nativeBeacons = [];

  class FakeDocument {}
  Object.defineProperty(FakeDocument.prototype, "cookie", {
    configurable: true,
    get() {
      return "visitor=cookie-secret-789";
    },
    set(_value) {}
  });

  class FakeStorage {
    constructor(values = {}) {
      this.values = new Map(Object.entries(values));
    }

    getItem(key) {
      return this.values.get(key) ?? null;
    }
  }

  class FakeNavigator {
    sendBeacon(url, body) {
      nativeBeacons.push({ body, url: String(url) });
      return true;
    }
  }

  class FakeXHR {
    open(_method, url) {
      if (url === "invalid") throw new Error("Invalid URL");
      this.readyState = 1;
      this.responseURL = url;
      this.responseType = "";
    }
    send() {}
    getResponseHeader(name) { return name === "content-type" ? "application/json" : null; }
    get responseText() { return this.text; }
    get response() { return this.responseType === "json" ? JSON.parse(this.text) : this.text; }
  }

  const playlistResponse = new Response(
    "#EXTM3U\n#EXTINF:4,\ncontent.ts\n#EXT-X-CUE-OUT:4\n#EXTINF:4,\nad.ts\n#EXT-X-CUE-IN\n",
    { headers: { "content-type": "application/vnd.apple.mpegurl" } }
  );
  Object.defineProperties(playlistResponse, {
    redirected: { configurable: true, value: true },
    type: { configurable: true, value: "cors" },
    url: { configurable: true, value: "https://publisher.test/video.m3u8" }
  });

  const context = vm.createContext({
    Blob,
    Document: FakeDocument,
    FormData,
    Headers,
    Navigator: FakeNavigator,
    Response,
    Storage: FakeStorage,
    TextDecoder,
    XMLHttpRequest: FakeXHR,
    URL,
    URLSearchParams,
    console,
    document: new FakeDocument(),
    fetch: async () => playlistResponse,
    localStorage: new FakeStorage({ identity: "private-identity-123" }),
    location: {
      href: "https://publisher.test/watch",
      origin: "https://publisher.test"
    },
    navigator: new FakeNavigator(),
    postMessage(message, targetOrigin) {
      messages.push({ message: plain(message), targetOrigin });
    },
    sessionStorage: new FakeStorage(),
    setTimeout
  });

  for (const relativePath of ["extension/policy-shared.js", "extension/main-world.js"]) {
    const source = await readProjectFile(relativePath);
    new vm.Script(source, { filename: relativePath }).runInContext(context);
  }
  return { context, messages, nativeBeacons };
}

for (const mode of ["responseText", "response", "json"]) {
  test(`reused XHR clears the previous ${mode} rewrite`, async () => {
    const { context } = await interposerHarness();
    const xhr = new context.XMLHttpRequest();
    const read = () => mode === "json" ? xhr.response : xhr[mode];
    xhr.open("GET", "https://publisher.test/manifest.json");
    if (mode === "json") xhr.responseType = "json";
    xhr.text = '{"title":"first","ads":[]}';
    xhr.readyState = 4;
    const first = read();
    assert.equal(typeof first === "string" ? JSON.parse(first).title : first.title, "first");
    xhr.open("GET", "https://publisher.test/profile.json");
    if (mode === "json") xhr.responseType = "json";
    xhr.text = '{"title":"second"}';
    xhr.readyState = 4;
    const second = read();
    assert.equal(typeof second === "string" ? JSON.parse(second).title : second.title, "second");
  });
}

test("rewrites a bounded HLS response while preserving URL metadata and clone behavior", async () => {
  const { context } = await interposerHarness();
  const response = await context.fetch("https://publisher.test/video.m3u8");
  assert.equal(response.url, "https://publisher.test/video.m3u8");
  assert.equal(response.redirected, true);
  assert.equal(response.type, "cors");
  assert.equal(response.headers.get("x-adaptive-shield"), "hls-rewritten");
  assert.doesNotMatch(await response.clone().text(), /ad\.ts/);
  assert.equal(response.clone().url, response.url);
});

test("correlates a Web Storage source with a cross-origin beacon without reporting the value", async () => {
  const { context, messages, nativeBeacons } = await interposerHarness();
  const identity = context.localStorage.getItem("identity");
  const accepted = context.navigator.sendBeacon(
    `https://collector.test/collect?identity=${encodeURIComponent(identity)}`,
    JSON.stringify({ identity })
  );

  assert.equal(accepted, true);
  assert.equal(nativeBeacons.length, 1);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].message.kind, "source-sink-flow");
  assert.equal(messages[0].message.url, "https://collector.test/collect");
  assert.ok(messages[0].message.reasons.includes("sensitive-source:local-storage"));
  assert.equal(JSON.stringify(messages).includes(identity), false);
});

test("does not call an ordinary same-origin send a source-to-sink flow", async () => {
  const { context, messages } = await interposerHarness();
  const identity = context.localStorage.getItem("identity");
  context.navigator.sendBeacon("https://publisher.test/collect", identity);
  assert.equal(messages.some(({ message }) => message.kind === "source-sink-flow"), false);
});

test("ordinary telemetry beacon reaches the native browser API", async () => {
  const { context, messages, nativeBeacons } = await interposerHarness();
  const url = "https://publisher.test/telemetry";
  assert.equal(context.navigator.sendBeacon(url, '{"event":"checkout-complete"}'), true);
  assert.equal(nativeBeacons.length, 1);
  assert.equal(nativeBeacons[0].url, url);
  assert.equal(messages.some(({ message }) => message.kind === "beacon-block"), false);
  assert.equal(messages.some(({ message }) => message.kind === "beacon-observe"), true);
});

test("redacts a known source value from a reported URL path", async () => {
  const { context, messages } = await interposerHarness();
  const identity = context.localStorage.getItem("identity");
  context.navigator.sendBeacon(`https://collector.test/${identity}/collect`, "ordinary-body");
  assert.equal(JSON.stringify(messages).includes(identity), false);
  assert.equal(messages[0].message.url, "https://collector.test/:redacted/collect");
});
