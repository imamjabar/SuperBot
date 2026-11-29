#!/usr/bin/env node
// Resolves an in-progress `git merge <upstream>` by policy, leaving SuperBot-protected
// files at our version for agents to finish by hand.
// Usage: node scripts/upstream-sync/resolve.mjs <base-ref> <theirs-ref>
// Writes .omb-scratch/sync-manual.txt (protected, needs a hand merge) and
// .omb-scratch/sync-theirs-review.txt (took upstream; SuperBot had real changes there).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [baseRef, theirsRef] = process.argv.slice(2);
if (!theirsRef) {
  console.error("usage: resolve.mjs <base-ref> <theirs-ref>");
  process.exit(2);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
const gitOk = (...args) => {
  try {
    execFileSync("git", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const here = fileURLToPath(new URL(".", import.meta.url));

const OURS = [
  /^\.github\//,
  /^scripts\/ci-[^/]*\.test\.ts$/,
  /^scripts\/ci-scope\.mjs$/,
  /^(docs\/DIRECTION|docs\/HANDOFF|CLAUDE|AGENTS|PRODUCT|README)\.md$/,
  /^compose\.yaml$/,
  /^deploy\//,
  /^docs\/(deploy-vps|byo-vps|self-hosting)\.md$/,
  /^\.gitignore$/,
  /^\.node-version$/,
  /^src\/locales\/source-hashes\.json$/,
];
const protectedList = readFileSync(`${here}protected-paths.txt`, "utf8")
  .split("\n")
  .map((s) => s.trim())
  .filter(Boolean);
const isProtected = (p) => protectedList.some((entry) => (/[/-]$/.test(entry) ? p.startsWith(entry) : p === entry));
const isOurs = (p) => OURS.some((re) => re.test(p));

const counts = {};
const bump = (rule) => (counts[rule] = (counts[rule] ?? 0) + 1);
const manual = [];
const review = [];

const headFiles = new Set(git("ls-tree", "-r", "--name-only", "HEAD").split("\n").filter(Boolean));
const indexFiles = new Set(git("ls-files").split("\n").filter(Boolean));
for (const p of new Set([...headFiles, ...indexFiles])) {
  if (!isOurs(p)) continue;
  if (headFiles.has(p)) git("checkout", "HEAD", "--", p);
  else git("rm", "-q", "--cached", "--force", "--", p);
  bump("ours-path");
}

execFileSync("node", [`${here}merge-package.mjs`, baseRef, "HEAD", theirsRef], { stdio: "inherit" });
git("add", "package.json");
execFileSync("node", [`${here}merge-locales.mjs`, baseRef, "HEAD", theirsRef], { stdio: "inherit" });
for (const f of git("ls-files", "src/locales/*.json").split("\n").filter(Boolean)) {
  if (!f.endsWith("source-hashes.json")) git("add", f);
}

const status = git("status", "--porcelain=v1", "-z").split("\0").filter(Boolean);
for (const line of status) {
  const code = line.slice(0, 2);
  const p = line.slice(3);
  if (!["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(code)) continue;
  if (code === "DU" || code === "DD") {
    git("rm", "-q", "--", p);
    bump("deleted-by-us");
    continue;
  }
  if (isProtected(p) || code === "UD") {
    if (gitOk("cat-file", "-e", `HEAD:${p}`)) {
      writeFileSync(p, git("show", `HEAD:${p}`));
      git("add", "--", p);
    } else git("rm", "-q", "--", p);
    manual.push(p);
    bump(code === "UD" && !isProtected(p) ? "deleted-by-them-manual" : "protected-manual");
    continue;
  }
  if (gitOk("cat-file", "-e", `${theirsRef}:${p}`)) {
    git("checkout", "--theirs", "--", p);
    git("add", "--", p);
  } else git("rm", "-q", "--", p);
  bump("theirs");
  if (!gitOk("diff", "--quiet", baseRef, "HEAD", "--", p)) review.push(p);
}

mkdirSync(".omb-scratch", { recursive: true });
writeFileSync(".omb-scratch/sync-manual.txt", manual.join("\n") + "\n");
writeFileSync(".omb-scratch/sync-theirs-review.txt", review.join("\n") + "\n");
console.log(counts, { manual: manual.length, review: review.length });
