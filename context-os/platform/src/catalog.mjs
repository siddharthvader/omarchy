import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRows, insist } from "./program.mjs";
import { appendRows, one, run, saveArtifact } from "./database.mjs";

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
}
