#!/usr/bin/env node
// Compares brand-bearing lines of a rebranded upstream tree with a SuperBot commit.
// Usage: node scripts/upstream-sync/rebrand-check.mjs <rebranded-dir> <git-ref>
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, ref] = process.argv.slice(2);
if (!dir || !ref) {
  console.error("usage: rebrand-check.mjs <rebranded-dir> <git-ref>");
  process.exit(2);
}

const BRAND = /[Mm]aus|MAUS|[Ss]uper[Bb]ot|SUPERBOT/;
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });

function brandLines(text) {
  const counts = new Map();
  for (const line of text.split("\n")) {
    if (!BRAND.test(line)) continue;
    const key = line.trim();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function delta(a, b) {
  const out = [];
  for (const [line, n] of a) if ((b.get(line) ?? 0) < n) out.push(`- ${line}`);
  for (const [line, n] of b) if ((a.get(line) ?? 0) < n) out.push(`+ ${line}`);
  return out;
}

const verbose = process.argv.includes("-v");
const files = git("ls-tree", "-r", "--name-only", ref).split("\n").filter(Boolean);
let differing = 0;
for (const file of files) {
  const local = join(dir, file);
  if (!existsSync(local) || file === "pnpm-lock.yaml" || file === "src/locales/source-hashes.json") continue;
  const ours = git("show", `${ref}:${file}`);
  const theirs = readFileSync(local, "utf8");
  if (ours === theirs) continue;
  const lines = delta(brandLines(theirs), brandLines(ours));
  if (lines.length === 0) continue;
  differing++;
  console.log(`${file} (${lines.length})`);
  if (verbose) for (const line of lines.slice(0, 8)) console.log(`    ${line.slice(0, 200)}`);
}
console.log(`files with differing brand lines: ${differing}`);
