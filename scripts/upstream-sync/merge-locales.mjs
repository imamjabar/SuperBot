#!/usr/bin/env node
// 3-way key merge of src/locales/*.json for an upstream sync; writes the working tree.
// Usage: node scripts/upstream-sync/merge-locales.mjs <base-ref> <ours-ref> <theirs-ref>
// Per key: one side changed -> that side; both changed -> theirs; removed by theirs and
// untouched by us -> removed. Catalogs upstream lacks (id) follow en's key set; missing
// translations are listed in .omb-scratch/id-missing.txt.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const [baseRef, oursRef, theirsRef] = process.argv.slice(2);
if (!theirsRef) {
  console.error("usage: merge-locales.mjs <base-ref> <ours-ref> <theirs-ref>");
  process.exit(2);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const load = (ref, file) => {
  try {
    return JSON.parse(git("show", `${ref}:src/locales/${file}`));
  } catch {
    return null;
  }
};
const catalogs = (ref) =>
  git("ls-tree", "--name-only", `${ref}:src/locales`)
    .split("\n")
    .filter((f) => f.endsWith(".json") && f !== "source-hashes.json");

function merge(base, ours, theirs) {
  const out = {};
  const keys = [...Object.keys(theirs), ...Object.keys(ours).filter((k) => !(k in theirs))];
  for (const key of keys) {
    const inB = key in base;
    const inO = key in ours;
    const inT = key in theirs;
    if (inT && inO) {
      out[key] = theirs[key] !== base[key] ? theirs[key] : ours[key];
    } else if (inT) {
      if (!inB) out[key] = theirs[key];
      else if (theirs[key] !== base[key]) out[key] = theirs[key];
    } else if (inO) {
      if (!inB || ours[key] !== base[key]) out[key] = ours[key];
    }
  }
  return out;
}

const write = (file, obj) => writeFileSync(`src/locales/${file}`, `${JSON.stringify(obj, null, 2)}\n`);

let mergedEn = null;
for (const file of ["en.json", ...catalogs(oursRef).filter((f) => f !== "en.json")]) {
  const ours = load(oursRef, file);
  const theirs = load(theirsRef, file);
  if (!ours) continue;
  if (!theirs) continue;
  const merged = merge(load(baseRef, file) ?? {}, ours, theirs);
  if (file === "en.json") mergedEn = merged;
  write(file, merged);
  console.log(`${file}: ${Object.keys(merged).length} keys`);
}

const missing = [];
for (const file of catalogs(oursRef)) {
  if (load(theirsRef, file)) continue;
  const ours = load(oursRef, file);
  const enOurs = load(oursRef, "en.json");
  const out = {};
  for (const key of Object.keys(mergedEn)) {
    if (key in ours && enOurs[key] === mergedEn[key]) out[key] = ours[key];
    else missing.push(`${file}\t${key}`);
  }
  write(file, out);
  console.log(`${file}: ${Object.keys(out).length} keys, ${missing.length} to translate`);
}
mkdirSync(".omb-scratch", { recursive: true });
writeFileSync(".omb-scratch/id-missing.txt", missing.join("\n") + (missing.length ? "\n" : ""));
