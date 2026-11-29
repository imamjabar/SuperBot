#!/usr/bin/env node
// Rewrites an upstream OpenMausBot checkout into SuperBot naming before a 3-way merge.
// Usage: node scripts/upstream-sync/rebrand.mjs <dir>
// Identifiers that stored data, installed apps or other repos depend on stay
// `openmausbot` (data dir, app id, URL scheme, IPC and saved-key names).
import { readdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = process.argv[2];
if (!root) {
  console.error("usage: rebrand.mjs <dir>");
  process.exit(2);
}

const SKIP_DIRS = new Set([".git", "node_modules", "third_party"]);
const SKIP_FILES = new Set([
  "LICENSE",
  "NOTICE",
  "LICENSING.md",
  "enterprise/LICENSE",
  "pnpm-lock.yaml",
  "src/locales/source-hashes.json",
]);

const PROTECT = [
  /milind-soni\/OpenMausBot[^\s)"'`\]]*/g,
  /(?:Prudctual|someone)\/OpenMausBot/g,
  /repo: "?OpenMausBot"?/g,
  /cd OpenMausBot(?:\/deploy)?/g,
  /[\w.-]*openmausbot\.com/g,
  /OpenMausBot\.Test/g,
  /OpenMausBot phone credential v1/g,
  /OpenMausBot Enterprise License/g,
  /OpenMausBot contributors/g,
  /Modified by OpenMausBot/g,
  /fork of OpenMausBot/g,
  /Forked from \*\*OpenMausBot\*\*/g,
  /OpenMausBot:\/\//g,
];

const RULES = [
  [/x-openmausbot-/g, "x-superbot-"],
  [/X-OpenMausBot-/g, "X-SuperBot-"],
  [/\/\.well-known\/openmausbot/g, "/.well-known/superbot"],
  [/OPENMAUSBOT_/g, "SUPERBOT_"],
  [/app: "openmausbot"/g, 'app: "superbot"'],
  [/app (!|=)== "openmausbot"/g, 'app $1== "superbot"'],
  [/"app":"openmausbot"/g, '"app":"superbot"'],
  [/includes\((['"])openmausbot\1\)/g, "includes($1superbot$1)"],
  [/COMPOSE_PROJECT_NAME:-openmausbot/g, "COMPOSE_PROJECT_NAME:-superbot"],
  [/@openmausbot\/docs/g, "@superbot/docs"],
  [/openmausbot-docs/g, "superbot-docs"],
  [/__openmausbotCreateRequire/g, "__superbotCreateRequire"],
  [/OpenMausBot/g, "SuperBot"],
  [/MausBot Cloud/g, "SuperBot Cloud"],
];

const VISIBLE_MAUSBOT = /(?<![A-Za-z])MausBot(?![A-Za-z])/g;

function visibleMausBotFile(rel) {
  return (
    /^src\/locales\/[^/]+\.json$/.test(rel) ||
    /^server\/system-prompt[^/]*\.ts$/.test(rel) ||
    /\.mdx?$/.test(rel)
  );
}

function sourceFile(rel) {
  return /^(src|server|shared|electron|packages|companion|apps)\//.test(rel) && /\.(ts|tsx|mts|mjs|cjs|js)$/.test(rel);
}

function rewrite(rel, text) {
  const saved = [];
  let out = text;
  for (const pattern of PROTECT) {
    out = out.replace(pattern, (match) => {
      saved.push(match);
      return `\uE000${saved.length - 1}\uE001`;
    });
  }
  for (const [from, to] of RULES) out = out.replace(from, to);
  if (visibleMausBotFile(rel)) {
    out = out.replace(VISIBLE_MAUSBOT, "SuperBot");
  } else if (sourceFile(rel) && rel !== "shared/default-bot.ts") {
    out = out
      .split("\n")
      .map((line) => (/['"`]/.test(line) ? line.replace(VISIBLE_MAUSBOT, "SuperBot") : line))
      .join("\n");
  }
  out = out.replace(/\uE000(\d+)\uE001/g, (_, i) => saved[Number(i)]);
  out = out.replace(/(api\.github\.com\/repos|raw\.githubusercontent\.com)\/milind-soni\/OpenMausBot\/(releases|channels|main\/announcements|main\/\$\{)/g, "$1/imamjabar/SuperBot/$2");
  return out;
}

let changed = 0;
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const rel = relative(root, abs).split(sep).join("/");
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(abs);
      continue;
    }
    if (SKIP_FILES.has(rel)) continue;
    const buf = readFileSync(abs);
    if (buf.subarray(0, 8192).includes(0)) continue;
    const text = buf.toString("utf8");
    const next = rewrite(rel, text);
    if (next !== text) {
      writeFileSync(abs, next);
      changed++;
    }
  }
}

walk(root);
console.log(`rebranded ${changed} files`);
