#!/usr/bin/env node
// Restores upstream modules that merged code still imports (TS2307 in a tsc log) from the rebranded upstream commit.
// Usage: node scripts/upstream-sync/restore-missing.mjs <theirs-ref> <tsc-log>
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const [theirsRef, logFile] = process.argv.slice(2);
const inTheirs = (p) => {
  try {
    execFileSync("git", ["cat-file", "-e", `${theirsRef}:${p}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const candidates = (base) => {
  const stem = base.replace(/\.(ts|tsx|mts|mjs|js|cjs)$/, "");
  return [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.d.mts`, `${stem}.mjs`, `${stem}/index.ts`, `${stem}/index.tsx`];
};
const restored = new Set();
const missing = new Set();
const re = /^([^ (]+)\(\d+,\d+\): error TS2307: Cannot find module '([^']+)'/;
for (const line of readFileSync(logFile, "utf8").split("\n")) {
  const m = re.exec(line);
  if (!m) continue;
  const [, from, spec] = m;
  if (!spec.startsWith(".") && !spec.startsWith("@/")) continue;
  const base = spec.startsWith("@/") ? join("src", spec.slice(2)) : normalize(join(dirname(from), spec));
  const hits = candidates(base).filter((p) => !existsSync(p) && inTheirs(p));
  if (hits.length === 0) {
    missing.add(`${from} -> ${spec}`);
    continue;
  }
  for (const p of hits) {
    if (restored.has(p)) continue;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, execFileSync("git", ["show", `${theirsRef}:${p}`], { maxBuffer: 1 << 28 }));
    restored.add(p);
  }
}
console.log(`restored ${restored.size}`);
for (const p of restored) console.log(`  + ${p}`);
console.log(`unresolved ${missing.size}`);
for (const p of missing) console.log(`  ? ${p}`);
