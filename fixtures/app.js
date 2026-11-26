"use strict";

const requestedCollectorPort = Number(new URLSearchParams(location.search).get("collectorPort") || 4174);
const collectorPort = Number.isInteger(requestedCollectorPort) && requestedCollectorPort >= 1 && requestedCollectorPort <= 65535
  ? String(requestedCollectorPort)
  : "4174";
const collectorOrigin = `${location.protocol}//${location.hostname}:${collectorPort}`;
const result = document.querySelector("#result");
const identityKey = "adaptive-shield-lab-identity";

if (!localStorage.getItem(identityKey)) {
  localStorage.setItem(identityKey, `lab-${crypto.randomUUID()}`);
}

function setStatus(id, text, passed) {
  const output = document.querySelector(id);
  output.textContent = text;
  output.className = passed ? "pass" : "fail";
}

async function withBusyButton(button, task) {
  button.disabled = true;
  try {
    await task();
  } catch (error) {
    result.textContent = String(error?.stack || error);
  } finally {
    button.disabled = false;
  }
}

document.querySelector("#hls-test").addEventListener("click", (event) => {
  void withBusyButton(event.currentTarget, async () => {
    const response = await fetch("/video.m3u8");
    const text = await response.text();
    const rewritten = text.includes("content-1.ts") && text.includes("content-2.ts") &&
      !text.includes("ad-1.ts") && !text.includes("ad-2.ts");
    setStatus("#hls-status", rewritten ? "PASS · ad splice absent" : "RAW · ad splice present", rewritten);
    result.textContent = text;
  });
});

document.querySelector("#json-test").addEventListener("click", (event) => {
  void withBusyButton(event.currentTarget, async () => {
    const response = await fetch("/ad-manifest.json");
    const manifest = await response.json();
    const serialized = JSON.stringify(manifest, null, 2);
    const rewritten = manifest.items?.length === 2 && manifest.items.every((item) => item.type === "content") &&
      !("adBreaks" in manifest) && !manifest.metadata?.trackingPixels;
    setStatus("#json-status", rewritten ? "PASS · ad objects absent" : "RAW · ad objects present", rewritten);
    result.textContent = serialized;
  });
});

document.querySelector("#flow-test").addEventListener("click", (event) => {
  void withBusyButton(event.currentTarget, async () => {
    const identity = localStorage.getItem(identityKey);
    const run = crypto.randomUUID();
    const reports = { benign: 0, sensitive: 0 };
    const onReport = (event) => {
      if (event.source !== window || event.data?.channel !== "adaptive-shield:observation:v1" ||
          event.data.kind !== "source-sink-flow") return;
      if (event.data.url === collectorOrigin + "/collect/benign") reports.benign += 1;
      if (event.data.url === collectorOrigin + "/collect/sensitive") reports.sensitive += 1;
    };
    window.addEventListener("message", onReport);
    const attempts = [];
    try {
      for (let index = 1; index <= 6; index += 1) {
        for (const group of ["benign", "sensitive"]) {
          const body = JSON.stringify(group === "sensitive" ? { identity, index } : { index });
          const accepted = navigator.sendBeacon(collectorOrigin + "/collect/" + group + "?run=" + run, body);
          attempts.push({ group, index, accepted });
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      let stats;
      for (let poll = 0; poll < 10; poll += 1) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        stats = await fetch(collectorOrigin + "/stats?run=" + run).then((response) => response.json());
        if (stats.benign === 6 && stats.sensitive === 6) break;
      }
      const passed = attempts.every((attempt) => attempt.accepted) &&
        stats.benign === 6 && stats.sensitive === 6 && reports.benign === 0 && reports.sensitive > 0;
      setStatus("#flow-status", passed ? "PASS · observed; both groups 6/6" : "NOT VERIFIED · inspect output", passed);
      result.textContent = JSON.stringify({ attempts, collector: stats, reports,
        note: "Page reports are forgeable. This fixture checks behavior, not authenticity or ad classification." }, null, 2);
    } finally {
      window.removeEventListener("message", onReport);
    }
  });
});
