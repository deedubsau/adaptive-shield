import { readFile } from "node:fs/promises";
import vm from "node:vm";

const projectRoot = new URL("../", import.meta.url);

export async function readProjectFile(relativePath) {
  return readFile(new URL(relativePath, projectRoot), "utf8");
}

export async function readJson(relativePath) {
  return JSON.parse(await readProjectFile(relativePath));
}

export async function loadClassicGlobal(relativePath, globalName) {
  const context = vm.createContext({
    URL,
    URLSearchParams,
    console
  });
  const source = await readProjectFile(relativePath);
  new vm.Script(source, { filename: relativePath }).runInContext(context);
  return context[globalName];
}

export function plain(value) {
  return JSON.parse(JSON.stringify(value));
}
