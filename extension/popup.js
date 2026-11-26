"use strict";

const elements = {
  clear: document.querySelector("#clear"),
  error: document.querySelector("#error"),
  learnedRules: document.querySelector("#learned-rules"),
  observations: document.querySelector("#observations"),
  recent: document.querySelector("#recent"),
  refresh: document.querySelector("#refresh"),
  tabRules: document.querySelector("#tab-rules")
};

function displayUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const text = `${url.hostname}${url.pathname}`;
    return text.length > 54 ? `${text.slice(0, 51)}…` : text;
  } catch (_error) {
    return "unavailable";
  }
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return Number.isInteger(tab?.id) ? tab.id : null;
}

function renderRecent(records) {
  elements.recent.replaceChildren();
  if (!Array.isArray(records) || records.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No suspicious flows observed in this browser session.";
    elements.recent.append(empty);
    return;
  }

  for (const record of records) {
    const item = document.createElement("li");
    if (record.promoted) item.classList.add("promoted");

    const url = document.createElement("span");
    url.className = "url";
    url.textContent = displayUrl(record.url);
    url.title = displayUrl(record.url);

    const score = document.createElement("span");
    score.className = "score";
    score.textContent = record.promoted ? "BLOCK" : `S${Number(record.score || 0)}`;

    const detail = document.createElement("span");
    detail.className = "detail";
    detail.textContent = `${record.requestType} · ${Number(record.count || 0)} signal(s) · ${(record.kinds || []).join(", ")}`;

    item.append(url, score, detail);
    elements.recent.append(item);
  }
}

async function loadState() {
  elements.error.hidden = true;
  elements.refresh.disabled = true;
  try {
    const tabId = await activeTabId();
    const state = await chrome.runtime.sendMessage({ type: "get-state", tabId });
    if (state?.error) throw new Error(state.error);
    elements.tabRules.textContent = String(state?.tabRules ?? 0);
    elements.learnedRules.textContent = String(state?.learnedRules ?? 0);
    elements.observations.textContent = String(state?.records ?? 0);
    renderRecent(state?.recent);
  } catch (error) {
    elements.error.textContent = `Could not read local state: ${error?.message || error}`;
    elements.error.hidden = false;
  } finally {
    elements.refresh.disabled = false;
  }
}

elements.refresh.addEventListener("click", () => void loadState());
elements.clear.addEventListener("click", async () => {
  elements.clear.disabled = true;
  elements.error.hidden = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "clear-learned" });
    if (result?.error) throw new Error(result.error);
    await loadState();
  } catch (error) {
    elements.error.textContent = `Could not clear learned rules: ${error?.message || error}`;
    elements.error.hidden = false;
  } finally {
    elements.clear.disabled = false;
  }
});

void loadState();
