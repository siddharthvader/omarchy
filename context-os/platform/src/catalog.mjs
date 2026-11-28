import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRows, insist } from "./program.mjs";
import {
  appendRows,
  one,
  run,
  saveArtifact,
  register,
  capability,
  all,
} from "./database.mjs";

const dir = process.env.CONTEXT_EXAMPLES || "/usr/share/context-os/examples";
const media = process.env.CONTEXT_MEDIA || "/usr/lib/context-os/static/media";
const safe = (k) =>
  typeof k === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(k);
const packs = new Map();
if (existsSync(dir))
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".json") || !safe(file.slice(0, -5))) continue;
    const pack = JSON.parse(readFileSync(join(dir, file), "utf8"));
    checkRows(pack.rows);
    packs.set(file.slice(0, -5), pack);
  }
export const examples = () =>
  Array.from(packs, ([id, p]) => ({
    id,
    name: p.name,
    description: p.description,
  }));
export function importPhoto(cid, alias, file) {
  insist(
    safe(alias) &&
      typeof file === "string" &&
      /^[a-z0-9-]+\.(webp|jpg)$/.test(file),
    "Invalid photo in sample pack.",
  );
  if (one("SELECT aid FROM p_media WHERE cid=? AND alias=?", cid, alias))
    return;
  const bytes = readFileSync(join(media, file));
  insist(bytes.length <= 2000000, "Sample image is too large.");
  const aid = saveArtifact(
    cid,
    file.endsWith(".jpg") ? "image/jpeg" : "image/webp",
    bytes,
    alias,
  );
  run("INSERT INTO p_media VALUES(?,?,?)", cid, alias, aid);
}
export function importExample(cid, key) {
  const p = packs.get(key);
  insist(p, "This example is unavailable.");
  for (const [alias, file] of Object.entries(p.photos || {}))
    importPhoto(cid, alias, file);
  appendRows(cid, p.rows);
  for (const key of p.capabilities || []) enableTool(cid, key);
}

const toolDir =
  process.env.CONTEXT_TOOLS || "/usr/share/context-os/capabilities";
const tools = new Map();
if (existsSync(toolDir))
  for (const file of readdirSync(toolDir).sort()) {
    if (!/^[a-z0-9-]+[.]json$/.test(file)) continue;
    const tool = JSON.parse(readFileSync(join(toolDir, file), "utf8"));
    insist(
      tool.id === "photo.fit" &&
        tool.action === "fit" &&
        Array.isArray(tool.inputs),
      "Unknown system capability adapter.",
    );
    tools.set(tool.id, tool);
  }
export const availableTools = () => Array.from(tools.values());
export function enableTool(cid, key) {
  const tool = tools.get(key);
  insist(tool, "This system capability is unavailable.");
  return register(cid, tool.program, "system", null, tool.action);
}
export function enabledTool(cid, action) {
  for (const row of all(
    "SELECT hash FROM p_caps WHERE cid=? AND kind=?",
    cid,
    action,
  )) {
    const p = capability(cid, row.hash, action);
    if (tools.get(p.operator)?.action === action) return row.hash;
  }
  throw Error("Add this capability to the context before running it.");
}
