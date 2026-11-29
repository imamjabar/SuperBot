import { describe, expect, it, vi } from "vitest";
import type { Message } from "@/state/store";
import {
  clipUtf8String,
  createTranscriptCache,
  mergeTranscriptMessages,
  planTranscriptEvictions,
  prepareCachedThreadRecord,
  sanitizeMessageForCache,
  syncTranscriptCacheWorkspace,
  TRANSCRIPT_CACHE_MAX_MESSAGES,
  TRANSCRIPT_CACHE_TOOL_OUTPUT_BYTES,
  utf8Bytes,
  type CachedThreadRecord,
  type TranscriptCacheStorage,
} from "./transcript-cache";

function msg(id: string, overrides: Partial<Message> = {}): Message {
  return {
    id,
    role: "bot",
    kind: "text",
    text: `message ${id}`,
    at: 1_000,
    ...overrides,
  };
}

function memoryTranscriptStorage(): TranscriptCacheStorage & { threads: Map<string, CachedThreadRecord> } {
  const threads = new Map<string, CachedThreadRecord>();
  const meta = new Map<string, unknown>();
  return {
    threads,
    async getThread(threadId) {
      return threads.get(threadId) ?? null;
    },
    async listSummaries() {
      return [...threads.values()].map((row) => ({
        threadId: row.threadId,
        lastOpenedAt: row.lastOpenedAt,
        bytes: row.bytes,
      }));
    },
    async putThread(record) {
      threads.set(record.threadId, record);
    },
    async deleteThreads(threadIds) {
      for (const id of threadIds) threads.delete(id);
    },
    async getMeta<T>(key: string) {
      return (meta.get(key) as T | undefined) ?? null;
    },
    async putMeta<T>(key: string, value: T) {
      meta.set(key, value);
    },
    async clearAll() {
      threads.clear();
      meta.clear();
    },
  };
}

describe("transcript cache clipping & budgets", () => {
  it("clips UTF-8 strings cleanly to byte limits without splitting surrogate pairs", () => {
    const emoji = "😀".repeat(600); // 4 bytes each = 2400 bytes
    const { text, clipped } = clipUtf8String(emoji, TRANSCRIPT_CACHE_TOOL_OUTPUT_BYTES);
    expect(clipped).toBe(true);
    expect(utf8Bytes(text)).toBeLessThanOrEqual(TRANSCRIPT_CACHE_TOOL_OUTPUT_BYTES);
    expect(utf8Bytes(text)).toBe(2048);
    expect(Array.from(text).every((ch) => ch === "😀")).toBe(true);
  });

  it("clips tool outputs to 2 KB without mutating the live message", () => {
    const hugeOutput = "x".repeat(5_000);
    const live = msg("tool-1", { kind: "activity", tool: { name: "Bash", ok: true, output: hugeOutput } });
    const cached = sanitizeMessageForCache(live);
    expect(cached).not.toBe(live);
    expect(live.tool?.output).toBe(hugeOutput);
    expect(utf8Bytes(cached.tool!.output!)).toBe(TRANSCRIPT_CACHE_TOOL_OUTPUT_BYTES);
    expect(cached.tool?.clipped).toBe(true);
  });

  it("excludes optimistic rows and keeps only the newest 200 messages", () => {
    const list: Message[] = [];
    for (let i = 0; i < 230; i += 1) list.push(msg(`m-${i}`, { at: i }));
    list.push(msg("optimistic-send-1", { role: "user", sendId: "send-1", at: 999 }));

    const record = prepareCachedThreadRecord({ threadId: "t1", messages: list, now: 5_000 });
    expect(record).not.toBeNull();
    expect(record!.messages).toHaveLength(TRANSCRIPT_CACHE_MAX_MESSAGES);
    expect(record!.messages[0]?.id).toBe("m-30");
    expect(record!.messages.at(-1)?.id).toBe("m-229");
    expect(record!.messages.some((m) => m.id.startsWith("optimistic-"))).toBe(false);
    expect(record!.hasMore).toBe(true);
  });

  it("enforces the per-thread byte budget by dropping oldest messages first", () => {
    const list = Array.from({ length: 40 }, (_, i) => msg(`m-${i}`, { text: "a".repeat(200) }));
    const record = prepareCachedThreadRecord(
      { threadId: "t1", messages: list, now: 5_000 },
      { maxThreadBytes: 2_000 },
    );
    expect(record).not.toBeNull();
    expect(record!.bytes).toBeLessThanOrEqual(2_000);
    expect(record!.messages.length).toBeGreaterThan(0);
    expect(record!.messages.at(-1)?.id).toBe("m-39");
    expect(record!.hasMore).toBe(true);
  });

  it("evicts least-recently-opened threads when total cache size exceeds budget", () => {
    const existing = [
      { threadId: "t-old", lastOpenedAt: 100, bytes: 15_000_000 },
      { threadId: "t-mid", lastOpenedAt: 200, bytes: 12_000_000 },
      { threadId: "t-new", lastOpenedAt: 300, bytes: 10_000_000 },
    ];
    const evicted = planTranscriptEvictions(existing, { threadId: "t-incoming", bytes: 10_000_000 }, 32_000_000);
    expect(evicted).toEqual(["t-old"]);

    const evictedTwo = planTranscriptEvictions(existing, { threadId: "t-incoming", bytes: 20_000_000 }, 32_000_000);
    expect(evictedTwo).toEqual(["t-old", "t-mid"]);
  });
});

describe("mergeTranscriptMessages", () => {
  it("reuses unchanged message object references and replaces only modified ones", () => {
    const m1 = msg("m1", { text: "hello", at: 1 });
    const m2 = msg("m2", { text: "original", at: 2, reactions: [{ emoji: "👍", by: "u1", at: 2 }] });
    const cached = [m1, m2];

    // Identical server copy: every message object AND array reference are preserved.
    const identicalServer = [
      msg("m1", { text: "hello", at: 1 }),
      msg("m2", { text: "original", at: 2, reactions: [{ emoji: "👍", by: "u1", at: 2 }] }),
    ];
    const unchanged = mergeTranscriptMessages(cached, identicalServer);
    expect(unchanged).toBe(cached);
    expect(unchanged[0]).toBe(m1);
    expect(unchanged[1]).toBe(m2);

    // m2 changed and m3 arrived: m1 keeps exact identity, m2 gets new object, m3 appended.
    const m2Updated = msg("m2", { text: "edited", at: 2 });
    const m3 = msg("m3", { text: "new", at: 3 });
    const merged = mergeTranscriptMessages(cached, [msg("m1", { text: "hello", at: 1 }), m2Updated, m3]);
    expect(merged).not.toBe(cached);
    expect(merged[0]).toBe(m1);
    expect(merged[1]).toBe(m2Updated);
    expect(merged[2]).toBe(m3);
  });

  it("keeps unconfirmed optimistic messages until their sendId arrives from the server", () => {
    const m1 = msg("m1", { text: "hi" });
    const opt = msg("optimistic-s1", { role: "user", text: "sending", sendId: "s1" });

    const stillPending = mergeTranscriptMessages([m1, opt], [msg("m1", { text: "hi" })]);
    expect(stillPending).toEqual([m1, opt]);
    expect(stillPending[0]).toBe(m1);
    expect(stillPending[1]).toBe(opt);

    const confirmed = msg("m2", { role: "user", text: "sending", sendId: "s1" });
    const afterConfirm = mergeTranscriptMessages([m1, opt], [msg("m1", { text: "hi" }), confirmed]);
    expect(afterConfirm).toEqual([m1, confirmed]);
  });
});

describe("transcript cache lifecycle & workspace clearing", () => {
  it("writes, reads, touches LRU, evicts oldest thread, and clears on workspace switch", async () => {
    let clock = 1_000;
    const storage = memoryTranscriptStorage();
    const cache = createTranscriptCache(storage, {
      now: () => clock,
      maxTotalBytes: 1_500,
      maxThreadBytes: 800,
    });

    await cache.writeThread({ threadId: "t1", messages: [msg("a", { text: "x".repeat(400) })], markOpened: true });
    clock = 2_000;
    await cache.writeThread({ threadId: "t2", messages: [msg("b", { text: "y".repeat(400) })], markOpened: true });
    // Re-opening t1 makes t2 the least-recently-opened thread.
    clock = 3_000;
    const readT1 = await cache.readThread("t1");
    expect(readT1?.messages[0]?.id).toBe("a");
    clock = 4_000;
    await cache.writeThread({ threadId: "t3", messages: [msg("c", { text: "z".repeat(400) })], markOpened: true });

    expect(storage.threads.has("t2")).toBe(false);
    expect(storage.threads.has("t1")).toBe(true);
    expect(storage.threads.has("t3")).toBe(true);

    const map = new Map<string, string>();
    const kv = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); } };
    const clear = vi.fn(() => cache.clear());
    expect(await syncTranscriptCacheWorkspace("local|http://a|Home", kv, clear)).toBe(false);
    expect(clear).not.toHaveBeenCalled();
    expect(await syncTranscriptCacheWorkspace("remote|https://b|Work", kv, clear)).toBe(true);
    expect(clear).toHaveBeenCalledOnce();
    expect(storage.threads.size).toBe(0);
  });
});
