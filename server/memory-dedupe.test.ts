import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { flushDecisionLog, readDecisions } from "./decision-log.ts";
import { applyNearDuplicateMerges, mergeGuardReason, NEAR_DUPE_MAX_MERGES, planNearDuplicateMerges, runNearDuplicatePass } from "./memory-dedupe.ts";
import { parseMemoryEntries } from "./memory-entries.ts";
import { createMemoryUpkeep, type UpkeepBot } from "./memory-upkeep.ts";
import { l2Normalize, type TextEmbedder } from "./memory-vectors.ts";
import { closeMessageDb } from "./message-db.ts";
import { readMemoryFile, writeMemoryFile, WORKSPACES_DIR } from "./workspace.ts";

const BOT: UpkeepBot = { id: "bot-dedupe-test", name: "TidyBot", memoryUpkeep: true };

describe("mergeGuardReason", () => {
  it("blocks pairs that differ in numbers", () => {
    expect(mergeGuardReason("Budget cap is 50 dollars", "Budget cap is 60 dollars")).toBe("numbers");
    expect(mergeGuardReason("Balance is -10", "Balance is 10")).toBe("numbers");
    expect(mergeGuardReason("Standup at 9 every day", "Daily standup at 9")).toBeNull();
  });

  it("blocks pairs that differ in English or Indonesian negation words", () => {
    expect(mergeGuardReason("Likes spicy food", "Does not like spicy food")).toBe("negation");
    expect(mergeGuardReason("Deploy on Friday", "Never deploy on Friday")).toBe("negation");
    expect(mergeGuardReason("Allow auto send", "No auto send")).toBe("negation");
    expect(mergeGuardReason("Suka kopi pahit", "Tidak suka kopi pahit")).toBe("negation");
    expect(mergeGuardReason("Ini proyek utama", "Ini bukan proyek utama")).toBe("negation");
    expect(mergeGuardReason("Kirim email otomatis", "Jangan kirim email otomatis")).toBe("negation");
    expect(mergeGuardReason("Never deploy on Friday", "Never push deploys on Friday")).toBeNull();
  });

  it("blocks pairs that differ in proper names", () => {
    expect(mergeGuardReason("Weekly sync with Alice", "Weekly sync with Bob")).toBe("proper-names");
    expect(mergeGuardReason("Alice works remotely", "Bob works remotely")).toBe("proper-names");
    expect(mergeGuardReason("Lives in Jakarta", "Lives in Bandung")).toBe("proper-names");
    expect(mergeGuardReason("Alice prefers concise weekly updates", "Alice likes brief weekly updates")).toBeNull();
  });
});

describe("planNearDuplicateMerges & applyNearDuplicateMerges", () => {
  it("keeps newer wording, strikes older through, and enforces max 50 merges", () => {
    const text = [
      "- 2026-10-01 · Prefers brief replies",
      "- 2026-11-15 · Prefers short, concise replies",
      "- 2026-11-10 · Budget is 100",
      "- 2026-11-12 · Budget is 200",
    ].join("\n");
    const entries = parseMemoryEntries(text);
    const sameA = l2Normalize(new Float32Array([1, 0, 0]));
    const sameB = l2Normalize(new Float32Array([0.99, 0.14, 0])); // cosine ~0.99
    const other = l2Normalize(new Float32Array([0, 1, 0]));

    const merges = planNearDuplicateMerges(entries, [sameA, sameB, other, other]);
    expect(merges).toHaveLength(1);
    expect(merges[0]!.winner.date).toBe("2026-11-15");
    expect(merges[0]!.loser.date).toBe("2026-10-01");

    const applied = applyNearDuplicateMerges(text, merges, "2026-11-29");
    expect(applied.text).toContain("- 2026-10-01 · ~~Prefers brief replies~~ · superseded 2026-11-29");
    expect(applied.text).toContain("- 2026-11-15 · Prefers short, concise replies");

    const manyLines = Array.from({ length: 60 }, (_, i) => `- 2026-10-${String((i % 28) + 1).padStart(2, "0")} · Prefers concise status note variant ${String.fromCharCode(65 + (i % 26))}`).join("\n");
    const manyEntries = parseMemoryEntries(manyLines);
    const identicalVecs = manyEntries.map(() => l2Normalize(new Float32Array([1, 0])));
    // All bodies contain single uppercase letters mid-sentence? Avoid proper-name guard by using lowercase words:
    const safeLines = Array.from({ length: 60 }, (_, i) => `- 2026-10-${String((i % 28) + 1).padStart(2, "0")} · prefers concise status note`).join("\n");
    const safeEntries = parseMemoryEntries(safeLines);
    expect(planNearDuplicateMerges(safeEntries, identicalVecs)).toHaveLength(NEAR_DUPE_MAX_MERGES);
  });
});

describe("nightly upkeep near-duplicate merge integration", () => {
  beforeEach(() => {
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    rmSync(WORKSPACES_DIR, { recursive: true, force: true });
  });

  it("merges near-duplicates during nightly tidy and records decision-log rows", async () => {
    writeMemoryFile(
      BOT.id,
      [
        "- 2026-10-01 · Prefers brief morning summaries",
        "- 2026-11-20 · Prefers concise morning summaries",
        "- 2026-11-21 · Never sends drafts without review",
      ].join("\n") + "\n",
    );

    const fakeEmbedder: TextEmbedder = {
      ready: () => true,
      embed: async (texts) =>
        texts.map((text) =>
          text.toLowerCase().includes("morning summaries")
            ? l2Normalize(new Float32Array([1, 0, 0]))
            : l2Normalize(new Float32Array([0, 1, 0])),
        ),
    };

    const upkeep = createMemoryUpkeep({
      bots: () => [BOT],
      bot: (id) => (id === BOT.id ? BOT : undefined),
      engine: () => null,
      busy: () => false,
      addToAboutMe: () => 0,
      sourceLabel: () => "chat",
      quietMs: () => 1_000,
      tidyHour: () => 3,
      embedder: () => fakeEmbedder,
      now: () => new Date(2026, 10, 29, 4, 0),
    });

    const report = await upkeep.tidy(BOT.id);
    expect(report.nearDuplicates).toBe(1);

    const after = readMemoryFile(BOT.id).text;
    expect(after).toContain("- 2026-10-01 · ~~Prefers brief morning summaries~~ · superseded 2026-11-29");
    expect(after).toContain("- 2026-11-20 · Prefers concise morning summaries");

    await flushDecisionLog(DATA_DIR);
    const decisions = readDecisions(DATA_DIR, 20);
    expect(decisions.some((row) => row.source === "memory-dedupe" && row.tool === "memory_dedupe" && row.botId === BOT.id)).toBe(true);

    // Second pass with no remaining near-duplicates makes zero merges
    const second = await runNearDuplicatePass({ botId: BOT.id, botName: BOT.name, today: "2026-11-29", embedder: fakeEmbedder });
    expect(second.merges).toBe(0);
  });
});
