import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR, parseConfigPatch, semanticRecallEnabled } from "./config.ts";
import { buildSemanticRecall, fuseReciprocalRank, SEMANTIC_MAX_RESULTS, SEMANTIC_MIN_COSINE, SEMANTIC_RRF_K } from "./memory-semantic-recall.ts";
import { l2Normalize, readStoredVectorsForBot, syncMemoryVectors, type TextEmbedder } from "./memory-vectors.ts";
import { closeMessageDb } from "./message-db.ts";
import { buildRecall } from "./recall.ts";
import { writeMemoryFile, writeMemoryTopic, WORKSPACES_DIR } from "./workspace.ts";

const BOT = "bot-semantic-recall-test";

function makeAxisEmbedder(axes: Record<string, number[]>): TextEmbedder {
  return {
    ready: () => true,
    embed: async (texts) =>
      texts.map((text) => {
        const lower = text.toLowerCase();
        const vec = new Float32Array(8);
        for (const [needle, weights] of Object.entries(axes)) {
          if (!lower.includes(needle)) continue;
          for (let i = 0; i < weights.length; i += 1) vec[i] = (vec[i] ?? 0) + weights[i]!;
        }
        return l2Normalize(vec);
      }),
  };
}

describe("memory.semanticRecall config", () => {
  it("defaults to true and accepts explicit false/true", () => {
    expect(semanticRecallEnabled({})).toBe(true);
    expect(semanticRecallEnabled({ memory: {} })).toBe(true);
    expect(semanticRecallEnabled({ memory: { semanticRecall: false } })).toBe(false);
    expect(semanticRecallEnabled({ memory: { semanticRecall: true } })).toBe(true);
    expect(parseConfigPatch({ memory: { semanticRecall: false } }).memory?.semanticRecall).toBe(false);
  });
});

describe("fuseReciprocalRank", () => {
  it("boosts items appearing in both lists above single-list rank-1 items with k=60", () => {
    const keyword = ["alpha", "shared", "beta"];
    const vector = ["gamma", "shared", "delta"];
    // shared: 1/62 + 1/62 = 0.03226; alpha/gamma: 1/61 = 0.01639
    const fused = fuseReciprocalRank([keyword, vector], (x) => x, { k: SEMANTIC_RRF_K, limit: 14 });
    expect(fused[0]).toBe("shared");
    expect(fused.slice(1, 3)).toEqual(["alpha", "gamma"]);
  });

  it("caps output at limit (default 14)", () => {
    const listA = Array.from({ length: 20 }, (_, i) => `a-${i}`);
    const listB = Array.from({ length: 20 }, (_, i) => `b-${i}`);
    expect(fuseReciprocalRank([listA, listB], (x) => x)).toHaveLength(SEMANTIC_MAX_RESULTS);
  });
});

describe("buildSemanticRecall", () => {
  beforeEach(() => {
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    rmSync(WORKSPACES_DIR, { recursive: true, force: true });
  });

  it("recalls semantically related notes above cosine >= 0.6 and ignores notes below threshold", async () => {
    writeMemoryTopic(BOT, "travel.md", "---\ntitle: Travel\n---\n- 2026-11-01 · Prefers aisle seats on overnight flights\n");
    writeMemoryTopic(BOT, "hobbies.md", "---\ntitle: Hobbies\n---\n- 2026-11-01 · Plays acoustic guitar on Sundays\n");
    writeMemoryFile(BOT, "- 2026-11-01 · Always loaded flight preference\n");

    const embedder = makeAxisEmbedder({
      "aisle seats": [1, 0, 0, 0],
      "boarding pass": [0.95, 0.31, 0, 0], // cosine ~0.95 with aisle seats
      "guitar": [0, 1, 0, 0], // cosine ~0.31 (< 0.6) with boarding pass
      "always loaded": [1, 0, 0, 0],
    });

    const synced = await syncMemoryVectors(BOT, embedder);
    expect(synced.embedded).toBe(3);
    expect(readStoredVectorsForBot(BOT)).toHaveLength(3);

    // No keyword overlap between "boarding pass booking" and "aisle seats on overnight flights"
    const keywordOnly = buildRecall({ botId: BOT, message: "booking my boarding pass tonight", threadIds: [], label: () => "", author: () => "" });
    expect(keywordOnly).toBeNull();

    const hybrid = await buildSemanticRecall(
      { botId: BOT, message: "booking my boarding pass tonight", threadIds: [], label: () => "", author: () => "" },
      { embedder, minCosine: SEMANTIC_MIN_COSINE, scheduleBackgroundIndex: false },
    );
    expect(hybrid?.text).toContain("Prefers aisle seats on overnight flights");
    expect(hybrid?.text).not.toContain("acoustic guitar");
    // MEMORY.md is always-loaded and excluded from recall passages
    expect(hybrid?.text).not.toContain("Always loaded flight preference");
  });

  it("falls back to exact keyword recall when the model is absent, downloading, or fails", async () => {
    writeMemoryTopic(BOT, "dining.md", "---\naliases: [restaurants]\n---\n- 2026-11-01 · Loves pasta and espresso\n");
    const input = { botId: BOT, message: "recommend restaurants for pasta tonight", threadIds: [], label: () => "", author: () => "" };
    const expected = buildRecall(input);
    expect(expected?.text).toContain("Loves pasta");

    let ensureCalled = 0;
    const missingEmbedder: TextEmbedder = {
      ready: () => false,
      ensureModel: () => { ensureCalled += 1; },
      embed: async () => { throw new Error("should not embed when unready"); },
    };
    const whenMissing = await buildSemanticRecall(input, { embedder: missingEmbedder, scheduleBackgroundIndex: false });
    expect(whenMissing).toEqual(expected);
    expect(ensureCalled).toBe(1);

    const failingEmbedder: TextEmbedder = {
      ready: () => true,
      embed: async () => { throw new Error("runtime failure"); },
    };
    const whenFailed = await buildSemanticRecall(input, { embedder: failingEmbedder, scheduleBackgroundIndex: false });
    expect(whenFailed).toEqual(expected);

    const whenDisabled = await buildSemanticRecall(input, { semanticEnabled: false, embedder: failingEmbedder, scheduleBackgroundIndex: false });
    expect(whenDisabled).toEqual(expected);
  });

  it("re-embeds changed entries and prunes removed entries on sync", async () => {
    writeMemoryTopic(BOT, "notes.md", "- 2026-11-01 · Uses dark theme\n- 2026-11-01 · Drinks matcha\n");
    let calls = 0;
    const embedder: TextEmbedder = {
      ready: () => true,
      embed: async (texts) => {
        calls += texts.length;
        return texts.map(() => l2Normalize(new Float32Array([1, 0, 0, 0])));
      },
    };
    expect(await syncMemoryVectors(BOT, embedder)).toEqual({ embedded: 2, pruned: 0 });
    expect(await syncMemoryVectors(BOT, embedder)).toEqual({ embedded: 0, pruned: 0 });
    expect(calls).toBe(2);

    writeMemoryTopic(BOT, "notes.md", "- 2026-11-01 · Uses dark theme\n- 2026-11-02 · Drinks oolong\n");
    expect(await syncMemoryVectors(BOT, embedder)).toEqual({ embedded: 1, pruned: 1 });
    expect(calls).toBe(3);
  });
});
