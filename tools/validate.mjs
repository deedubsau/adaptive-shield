import { access, readFile } from "node:fs/promises";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const extensionRoot = new URL("../extension/", import.meta.url);

async function json(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, root), "utf8"));
}

const manifest = await json("extension/manifest.json");
const baseline = await json("extension/rules/baseline.json");
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

check(manifest.manifest_version === 3, "manifest_version must be 3");
check(Number(manifest.minimum_chrome_version) >= 145, "minimum_chrome_version must cover topDomains (145+)");
check(manifest.content_scripts?.[0]?.world === "ISOLATED", "the isolated bridge must be the first content script");
check(manifest.content_scripts?.[1]?.world === "MAIN", "the page interposer must use MAIN world");

const forbiddenPermissions = ["debugger", "nativeMessaging", "proxy", "webRequestBlocking"];
for (const permission of forbiddenPermissions) {
  check(!manifest.permissions?.includes(permission), `unexpected high-power permission: ${permission}`);
}

const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  "learning-core.js",
  "popup.css",
  "popup.js",
  ...manifest.content_scripts.flatMap((entry) => entry.js || []),
  ...manifest.declarative_net_request.rule_resources.map((entry) => entry.path)
].filter(Boolean);

for (const relativePath of referenced) {
  try {
    await access(new URL(relativePath, extensionRoot));
  } catch (_error) {
    failures.push(`missing manifest resource: ${relativePath}`);
  }
}

const ids = baseline.map((rule) => rule.id);
check(new Set(ids).size === ids.length, "static DNR rule IDs must be unique");
for (const rule of baseline) {
  check(Number.isInteger(rule.id) && rule.id > 0, `invalid DNR rule ID: ${rule.id}`);
  check(rule.action?.type === "block", `baseline rule ${rule.id} is not a block rule`);
  check(Array.isArray(rule.condition?.resourceTypes) && rule.condition.resourceTypes.length > 0, `baseline rule ${rule.id} has no resource types`);
}

const extensionScripts = [...new Set(referenced.filter((path) => path.endsWith(".js")))];
for (const relativePath of extensionScripts) {
  const source = await readFile(new URL(relativePath, extensionRoot), "utf8");
  try {
    new vm.Script(source, { filename: relativePath });
  } catch (error) {
    failures.push(`${relativePath} does not parse: ${error.message}`);
  }
  check(!/\beval\s*\(|\bnew\s+Function\s*\(/.test(source), `${relativePath} contains dynamic code execution`);
}

if (failures.length > 0) {
  console.error("Adaptive Shield validation failed:\n");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`Local manifest/resource/syntax checks passed: ${baseline.length} static rules and ${extensionScripts.length} extension scripts.`);
}
