import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { recordMemoryChange } from "./memory-journal.ts";
import { clearMemorySnapshots, MemorySnapshotStore, SNAPSHOT_DELTA_HEADER, SNAPSHOT_DELTA_MAX_CHARS, SNAPSHOT_IDLE_MS } from "./memory-snapshot.ts";
import { closeMessageDb } from "./message-db.ts";
import { memorySystemPrompt, writeMemoryFile, WORKSPACES_DIR } from "./workspace.ts";

const BOT = "bot-snapshot-test";

describe("MemorySnapshotStore", () => {
  it("freezes turn 1 text, reuses byte-for-byte on later turns, and appends a short delta for new facts", () => {
    const store = new MemorySnapshotStore();
    const t0 = 1_000_000;
    const baseText = "- 2026-11-29 · Prefers short replies";
    const baseRendered = `Memory:\n${baseText}`;

    const turn1 = store.resolve(BOT, "thread-1", { text: baseText, rendered: baseRendered }, { now: t0 });
    expect(turn1.refreshed).toBe(true);
    expect(turn1.reason).toBe("initial");
    expect(turn1.rendered).toBe(baseRendered);

    const turn2 = store.resolve(BOT, "thread-1", { text: baseText, rendered: `CHANGED-HEADER:\n${baseText}` }, { now: t0 + 60_000 });
    expect(turn2.refreshed).toBe(false);
    expect(turn2.rendered).toBe(baseRendered);
    expect(turn2.delta).toBe("");

    const appended = `${baseText}\n- 2026-11-29 · Uses Jakarta time`;
    const turn3 = store.resolve(BOT, "thread-1", { text: appended, rendered: `Memory:\n${appended}` }, { now: t0 + 120_000 });
    expect(turn3.refreshed).toBe(false);
    expect(turn3.rendered.startsWith(baseRendered)).toBe(true);
    expect(turn3.delta).toBe(`${SNAPSHOT_DELTA_HEADER}\n- 2026-11-29 · Uses Jakarta time`);
    expect(turn3.rendered).toBe(`${baseRendered}\n\n${turn3.delta}`);
  });

  it("refreshes on 30-minute idle, person invalidation, line edit/removal, and delta overflow", () => {
    const store = new MemorySnapshotStore();
    const t0 = 1_000_000;
    const baseText = "- 2026-11-29 · Fact A";
    store.resolve(BOT, "s-idle", { text: baseText, rendered: `R1:${baseText}` }, { now: t0 });
    const afterIdle = store.resolve(BOT, "s-idle", { text: baseText, rendered: `R2:${baseText}` }, { now: t0 + SNAPSHOT_IDLE_MS });
    expect(afterIdle.refreshed).toBe(true);
    expect(afterIdle.reason).toBe("idle");
    expect(afterIdle.rendered).toBe(`R2:${baseText}`);

    store.resolve(BOT, "s-inv", { text: baseText, rendered: `R1:${baseText}` }, { now: t0 });
    store.invalidateBot(BOT);
    const afterInvalid = store.resolve(BOT, "s-inv", { text: baseText, rendered: `R2:${baseText}` }, { now: t0 + 5_000 });
    expect(afterInvalid.refreshed).toBe(true);
    expect(afterInvalid.reason).toBe("invalidated");

    store.resolve(BOT, "s-edit", { text: baseText, rendered: `R1:${baseText}` }, { now: t0 });
    const afterRemove = store.resolve(BOT, "s-edit", { text: "- 2026-11-29 · Fact B", rendered: "R2:Fact B" }, { now: t0 + 5_000 });
    expect(afterRemove.refreshed).toBe(true);
    expect(afterRemove.reason).toBe("removed-or-edited");
    expect(afterRemove.rendered).toBe("R2:Fact B");

    store.resolve(BOT, "s-overflow", { text: baseText, rendered: `R1:${baseText}` }, { now: t0 });
    const hugeLine = `- 2026-11-29 · ${"x".repeat(SNAPSHOT_DELTA_MAX_CHARS + 10)}`;
    const afterOverflow = store.resolve(BOT, "s-overflow", { text: `${baseText}\n${hugeLine}`, rendered: `R2:FULL` }, { now: t0 + 5_000 });
    expect(afterOverflow.refreshed).toBe(true);
    expect(afterOverflow.reason).toBe("delta-overflow");
    expect(afterOverflow.delta).toBe("");
    expect(afterOverflow.rendered).toBe("R2:FULL");
  });
});

describe("memorySystemPrompt session snapshot integration", () => {
  beforeEach(() => {
    closeMessageDb();
    clearMemorySnapshots();
    rmSync(DATA_DIR, { recursive: true, force: true });
    rmSync(WORKSPACES_DIR, { recursive: true, force: true });
  });

  it("freezes MEMORY.md per thread, appends delta, and refreshes on person edit", () => {
    const t0 = Date.UTC(2026, 10, 29, 9, 0);
    const initial = "- 2026-11-29 · Prefers metric units\n";
    writeMemoryFile(BOT, initial);

    const first = memorySystemPrompt(BOT, { sessionId: "chat-1", now: t0 });
    const second = memorySystemPrompt(BOT, { sessionId: "chat-1", now: t0 + 60_000 });
    expect(second).toBe(first);

    const added = `${initial}- 2026-11-29 · Drinks black coffee\n`;
    writeMemoryFile(BOT, added);
    const third = memorySystemPrompt(BOT, { sessionId: "chat-1", now: t0 + 120_000 });
    expect(third.startsWith(first)).toBe(true);
    expect(third).toContain(SNAPSHOT_DELTA_HEADER);
    expect(third).toContain("Drinks black coffee");

    // Person edits memory via journal -> snapshot refreshes cleanly with no delta
    recordMemoryChange(BOT, { path: "MEMORY.md", actor: "person", via: "ui", before: added, after: added + "- 2026-11-29 · Edited by person\n" });
    writeMemoryFile(BOT, added + "- 2026-11-29 · Edited by person\n");
    const fourth = memorySystemPrompt(BOT, { sessionId: "chat-1", now: t0 + 130_000 });
    expect(fourth).not.toContain(SNAPSHOT_DELTA_HEADER);
    expect(fourth).toContain("Edited by person");
  });
});
