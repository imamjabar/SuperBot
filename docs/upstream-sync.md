# Syncing with upstream OpenMausBot

SuperBot is a fork of [OpenMausBot](https://github.com/milind-soni/OpenMausBot). Upstream changes come in as a real 3-way merge, so git keeps the upstream side as a parent for the next sync.

## How the merge is built

Upstream history is never pushed. Each sync merges one rebranded snapshot commit:

- `B`: upstream at the previous sync point, rebranded; a root commit. The first sync used v0.1.141, SuperBot's fork base.
- `T`: upstream at the new point, rebranded, with Cloud/team-hosting paths removed. Its parent is `B`.

The 0.4.0 merge commit records `T` as its second parent. The next sync uses that `T` as `B` and needs no graft. (The first sync used a local-only `git replace --graft d1b6bcb5 $B`.)

## Scripts (`scripts/upstream-sync/`)

| Script | Purpose |
|---|---|
| `rebrand.mjs <dir>` | Rewrites an upstream checkout into SuperBot naming. It keeps `openmausbot` identifiers that stored data and installed apps depend on: `~/.openmausbot`, `com.openmausbot.*`, `openmausbot://`, IPC and saved-key names. |
| `rebrand-check.mjs <dir> <ref>` | Compares brand-bearing lines of a rebranded tree with a SuperBot commit. |
| `resolve.mjs <B> <T>` | Resolves the in-progress merge by policy. Writes the hand-merge list (`protected-paths.txt` matches) and the review list. |
| `merge-package.mjs`, `merge-locales.mjs`, `reconcile-locales.mjs` | 3-way merge of `package.json` and the locale catalogs. Translations written against older English text fall back to English. |
| `restore-missing.mjs <ref> <tsc-log>` | Restores upstream modules that merged code still imports. |
| `hunks.mjs` | Takes upstream for diff3 hunks where SuperBot only removed base lines. |

## Policy

- SuperBot behaviour wins: one main chat per bot, busy reply, durable jobs, Tasks, Simple settings, dictation/Whisper, Mac lending, VPS install, desktop leases, branding.
- For shared visuals, upstream's design wins.
- Cloud and team hosting code may come back as plumbing. Its UI stays dormant because SuperBot's desktop preload exposes no Cloud bridges and a self-hosted server never runs as a Cloud home. Do not add those bridges.
- `enterprise/` follows upstream under its own licence. No SuperBot feature may depend on it.
