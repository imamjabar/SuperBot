#!/usr/bin/env node
// Classifies diff3 conflict hunks in a merged file. A hunk whose "ours" side only removes or keeps base lines
// (no line of SuperBot's own) takes theirs; the rest stay as conflicts for a hand merge.
// Usage: node scripts/upstream-sync/hunks.mjs <ours> <base> <theirs> <out>
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [ours, base, theirs, out] = process.argv.slice(2);
let merged;
try {
  merged = execFileSync("git", ["merge-file", "-p", "--diff3", ours, base, theirs], { encoding: "utf8", maxBuffer: 1 << 28 });
} catch (error) {
  merged = error.stdout;
}
const baseLines = new Set(readFileSync(base, "utf8").split("\n").map((l) => l.trim()));
const lines = merged.split("\n");
const result = [];
let auto = 0;
let kept = 0;
for (let i = 0; i < lines.length; i++) {
  if (!lines[i].startsWith("<<<<<<< ")) {
    result.push(lines[i]);
    continue;
  }
  const o = [];
  const b = [];
  const t = [];
  let part = o;
  const start = i;
  for (i++; i < lines.length && !lines[i].startsWith(">>>>>>> "); i++) {
    if (lines[i].startsWith("||||||| ")) part = b;
    else if (lines[i] === "=======") part = t;
    else part.push(lines[i]);
  }
  const oursOwn = o.filter((l) => l.trim() && !baseLines.has(l.trim()));
  if (oursOwn.length === 0) {
    result.push(...t);
    auto++;
  } else {
    result.push(lines[start], ...o, "||||||| base", ...b, "=======", ...t, lines[i]);
    kept++;
  }
}
writeFileSync(out, result.join("\n"));
console.log(`auto-theirs ${auto}, left ${kept}`);
