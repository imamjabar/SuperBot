#!/usr/bin/env node
// 3-way merge of package.json for an upstream sync; writes ./package.json.
// Usage: node scripts/upstream-sync/merge-package.mjs <base-ref> <ours-ref> <theirs-ref>
// SuperBot identity, engines and package manager stay ours; each dependency takes
// the higher version; entries SuperBot deleted stay deleted.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [baseRef, oursRef, theirsRef] = process.argv.slice(2);
if (!theirsRef) {
  console.error("usage: merge-package.mjs <base-ref> <ours-ref> <theirs-ref>");
  process.exit(2);
}
const load = (ref) => JSON.parse(execFileSync("git", ["show", `${ref}:package.json`], { encoding: "utf8" }));
const base = load(baseRef);
const ours = load(oursRef);
const theirs = load(theirsRef);

const SKIP_DEPS = new Set(["wrangler"]);

function parts(spec) {
  const m = /(\d+)\.(\d+)\.(\d+)(?:-([\w.]+))?/.exec(spec);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? "~"] : null;
}

function higher(a, b) {
  const pa = parts(a);
  const pb = parts(b);
  if (!pa || !pb) return a;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i] ? a : b;
  return pa[3] >= pb[3] ? a : b;
}

function mergeDeps(field) {
  const b = base[field] ?? {};
  const o = ours[field] ?? {};
  const t = theirs[field] ?? {};
  const out = { ...o };
  for (const [name, spec] of Object.entries(t)) {
    if (SKIP_DEPS.has(name)) continue;
    if (name in o) out[name] = higher(o[name], spec);
    else if (!(name in b)) out[name] = spec;
  }
  return Object.fromEntries(Object.entries(out).sort(([x], [y]) => x.localeCompare(y)));
}

function mergeScripts() {
  const b = base.scripts ?? {};
  const o = ours.scripts ?? {};
  const out = { ...o };
  for (const [name, cmd] of Object.entries(theirs.scripts ?? {})) {
    if (!(name in o) && !(name in b)) out[name] = cmd;
  }
  return out;
}

const merged = {
  ...ours,
  scripts: mergeScripts(),
  dependencies: mergeDeps("dependencies"),
  devDependencies: mergeDeps("devDependencies"),
};
for (const key of Object.keys(theirs)) {
  if (!(key in merged) && !(key in base)) merged[key] = theirs[key];
}
writeFileSync("package.json", `${JSON.stringify(merged, null, 2)}\n`);
console.log("package.json merged");
