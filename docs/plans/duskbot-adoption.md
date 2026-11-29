# Ideas from DuskBot

DuskBot (github.com/DuskBotAI/duskbot, read at commit 34aa5b9, 2026-11-25) is another fork of OpenMausBot. It is
PolyForm Noncommercial: every item below is a design to rebuild in our own code. Never copy its source.

File paths in the "DuskBot" column are theirs; paths in the "SuperBot" column are ours.

## Phase A: cost and safety on the server

| Idea | DuskBot | Mechanism | SuperBot |
| --- | --- | --- | --- |
| Routine checks without AI | `server/routine-probe.ts`, `routine-script.ts`, `routine-save.ts` | Before a run, code reads a page section, RSS/Atom feed (newest 30 ids), price (JSON-LD, microdata, `og:price:amount`, first currency amount) or a fenced script. Same reading = no model call. A change is committed only after its run answers. 3 failed reads in a row tell the person once, then back off 15 min doubling to 4 h. State in `routine-probes.json`. | Missing; checks are only calendar/mail/runs/github (`shared/routines.ts:69`) |
| Email app events | (none; theirs uses a paid mail edge) | IMAP IDLE on the built-in Email connector, through the app-event path. | Planned; app events are dead today (`server/app-trigger-host.ts:57`) |
| Proactive bot without Composio | (none; from Sarah Simionescu's video "I reverse engineered Grok Bot, Muse, Instinct and more") | The default watch routine, the brief's mail reads and nightly dreaming start only when Composio is configured. Read mail from the built-in Email connector instead, so a briefing routine the person makes, the brief and dreaming run on a self-hosted install. The default watch is not created from Email: the owner does not want mail checked on its own. | Dead without Composio (`server/host/proactive.ts:97,107,127,231`; `dreamer` needs the brief on) |
| Routine guard | `server/host/routine-guard.ts` | 3 newest runs failing with the same error pause the routine with one notice; 3 runs finding the same app signed out pause it with a reconnect card. A run answering "Not yet" is rechecked at 15/30/60/120/240 min. | Partial: backoff in `server/routine-check-pacing.ts` |
| Cost cap per run | `server/routine-self-cap.ts` | A scheduled run stops at 3x the median cost of its last priced runs. No cap until 3 priced runs; manual and test runs exempt. | Missing |
| Weekly allowance | `server/allowance.ts` | One weekly figure; notices at 80% and 100%; at 100% new tasks and routine runs wait. | Partial: `budgets.monthlyUsd` in `server/config.ts:497`, not enforced |
| Memory poisoning guard | `server/memory-trust.ts` | Regexes block instruction-like lines (override, "always send to", key or `.env` requests, jailbreak). A turn that read web, mail, MCP or another bot is tainted; its facts land as low trust and never in always-loaded memory. A fact counts as the person's only when one typed message carries its distinctive tokens. Cites SpAIware (2024) and MINJA (arXiv 2503.03704). | Prompt-only (`server/memory-capture.ts:100`) |
| Unbacked-claim check | `server/claim-check.ts` | "I sent / saved / scheduled / removed" with no matching successful tool call this turn gets one hidden note: do it now or say plainly what was not done. | Missing |
| Finish guard | `server/host/finish-guard.ts`, `turn-stop-gates.ts` | A turn ending with open plan steps, an announced but undone step, an unread-back write or "shall I carry on?" is sent back: up to 6 plan carry-ons (each must close a step), 2 for the rest. Never when it ends on a real question, failed, was stopped, or a new message arrived. | Missing |

## Phase B: phone web app quick wins

| Idea | DuskBot | SuperBot |
| --- | --- | --- |
| Keyboard inset (`visualViewport` to `--keyboard-inset`) so the composer sits on the iOS keyboard | `src/mobile/keyboard.ts`, `src/lib/phone-viewport.ts` | Missing |
| Stale-chunk auto-reload after an update (one guarded reload per minute) | `src/lib/stale-chunks.ts` | Missing; `src/components/lazy-screens.tsx:8` notes the failure |
| Message times on phone: drag left to reveal | `src/mobile/message-times.ts` | Hidden on phones (`src/components/ChatView.tsx:559`) |
| Photos and Camera in the `+` menu (`capture`) | `src/components/ComposerFilePickers.tsx` | Missing |
| Key-in-message guard before send | `src/components/ComposerKeyWarning.tsx`, `src/lib/composer-secret.ts` | Missing in the composer |
| Swipe to reply (45 px incoming / 60 px outgoing) | `src/mobile/swipe-reply.ts` | Missing; long-press menu exists |
| Pull to refresh (72 px) | `src/mobile/PullToRefresh.tsx` | Missing |
| Follow iOS Larger Text | `src/mobile/text-scale.ts` | Missing |

## Phase C: memory quality

| Idea | DuskBot | Mechanism | SuperBot |
| --- | --- | --- | --- |
| Fact rows beside the files | `server/memory-facts.ts`, `memory-migrate.ts` | Files stay the truth; each line has a SQLite row: source, trust, valid from/until, status, replaced by, embedding. Rows are reconciled when a file changes. | Partial: dated entries in `server/memory-entries.ts` |
| Hybrid recall | `server/memory-recall.ts`, `memory-embed.ts`, `memory-embed.worker.ts`, `memory-time.ts` | FTS5, local embeddings (bge-small-en-v1.5 int8 ONNX, MIT, onnxruntime-web WASM in a short-lived worker, about 250 MB only while embedding), names and time windows, fused by reciprocal rank k=60; cosine gate 0.6; up to 14 facts. | Keyword only (`server/recall.ts`) |
| Nightly near-duplicate merge | `server/memory-merge.ts` | Pairs at cosine 0.95 unless numbers, negations or names differ; one model check; loser struck through, not deleted. | Exact duplicates only (`server/memory-tidy.ts`) |
| Memory snapshot per session | `server/memory-snapshot.ts` | Memory text held fixed for the session so the prompt cache stays warm; new facts arrive as a delta note (1,500 chars); refresh after 30 min idle or on removal. | Rebuilt every turn |
| Standing rules under the message | `server/standing-rules.ts` | Up to 3 "always/never" lines matching the message's terms, restated under it. Cites PrefEval (arXiv 2502.09597). | System prompt only |
| Commitments ledger | `server/host/commitments.ts` | `memory/commitments.md` with Open/Done, explicit promises only, due dates, feeds the brief. | Missing |

## Phase D: browser and tools

| Idea | DuskBot | SuperBot |
| --- | --- | --- |
| Cookie banners: press only a visible "reject / necessary only" inside a banner, never "accept" | `server/browser/cdp/consent.ts` | Missing |
| Page errors (`role=alert`, `aria-invalid`, validation messages) named after every action | `server/browser/page-errors.ts` | Missing |
| Browser dead ends: 3 identical no-op actions stop with a card; credential, credit or block pages are final for the turn; interstitial wait ladder | `server/host/browser-loops.ts`, `host/site-block-ladder.ts` | Partial: challenge detection in `server/browser/cdp/health.ts` |
| Purchase gate: "Place order / Pay / Book now" needs a confirm card at every access level | `server/purchase-gate.ts` | Partial: saved steps only (`server/saved-steps/rules.ts:20`) |
| MCP tool hints: annotation titles on approval cards; reads skip the ask only when the name has no write word and the server does not call it destructive | `server/mcp-tool-hints.ts` | Missing for MCP approvals |
| Tool-argument repair for MCP, kept only when the result validates | `server/tool-argument-repair.ts` | Connectors only (`server/connector-arguments.ts`) |
| Dry-run MCP for routine test runs: writes answered locally, reads pass | `server/dry-run-mcp.ts` | Missing |

## Phase E: later

- Persisted send outbox with per-thread order (`src/state/outbox-queue.ts`); on-device transcript cache, newest 200 messages per thread (`src/state/transcript-cache.ts`).
- Inline PDF preview (`src/components/PdfFilePreview.tsx`); upload progress ring (`src/components/UploadRing.tsx`); justified image rows.
- Mac app: Cmd-Q guard while bots work (`electron/quit-guard.mjs`); windows kept on a visible display (`electron/window-placement.mjs`).
- "Ask about this" pill on selected text (`src/components/SelectionAskPill.tsx`).
- Deliverable second look (`server/host/deliverable-check.ts`): one helper call on turns that produced a file.
- Open-ask ledger (`server/host/open-asks.ts`); turn beats (`server/turn-beats.ts`); proactive offers (`server/host/offers.ts`).

## Skipped

dusk cloud, accounts and billing; their relay and link service; Cloudflare mail edge; Composio broker; Telegram, Discord and Slack bridges; telemetry; the Mac notch island; Windows and Linux packaging; the Capacitor phone app; the small-model router; local voice models.
