#!/usr/bin/env node
// After merge-locales: drops translations written against an English text that is no longer the merged
// English (they fall back to English), drops keys English no longer has, and records hashes for the rest.
// Usage: node scripts/upstream-sync/reconcile-locales.mjs <ours-ref> <theirs-ref>
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { sourceHash } from "../generate-locale.mjs";

const [oursRef, theirsRef] = process.argv.slice(2);
if (!theirsRef) {
  console.error("usage: reconcile-locales.mjs <ours-ref> <theirs-ref>");
  process.exit(2);
}
const dir = "src/locales";
const show = (ref, file) => {
  try {
    return JSON.parse(execFileSync("git", ["show", `${ref}:${dir}/${file}`], { encoding: "utf8", maxBuffer: 1 << 28 }));
  } catch {
    return null;
  }
};
const read = (file) => JSON.parse(readFileSync(`${dir}/${file}`, "utf8"));
const en = read("en.json");
const sides = [
  { en: show(oursRef, "en.json"), hashes: show(oursRef, "source-hashes.json")?.locales ?? {}, ref: oursRef },
  { en: show(theirsRef, "en.json"), hashes: show(theirsRef, "source-hashes.json")?.locales ?? {}, ref: theirsRef },
];
const locales = {};
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "en.json" && f !== "source-hashes.json").sort()) {
  const code = file.slice(0, -5);
  const catalog = read(file);
  const fromSides = sides.map((side) => ({ ...side, catalog: show(side.ref, file) }));
  const out = {};
  const hashes = {};
  let dropped = 0;
  for (const [key, value] of Object.entries(catalog)) {
    if (!(key in en)) {
      dropped++;
      continue;
    }
    const want = sourceHash(en[key]);
    const origin = fromSides.find((side) => side.catalog?.[key] === value);
    const writtenAgainst = origin ? (origin.hashes[code]?.[key] ?? (origin.en?.[key] !== undefined ? sourceHash(origin.en[key]) : want)) : want;
    if (writtenAgainst !== want) {
      dropped++;
      continue;
    }
    out[key] = value;
    hashes[key] = want;
  }
  writeFileSync(`${dir}/${file}`, `${JSON.stringify(out, null, 2)}\n`);
  locales[code] = hashes;
  console.log(`${code}: kept ${Object.keys(out).length}, dropped ${dropped}`);
}
writeFileSync(`${dir}/source-hashes.json`, `${JSON.stringify({ version: 1, locales }, null, 2)}\n`);
