import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/state/api";
import {
  createOutboxEngine,
  isRetryableSendError,
  OUTBOX_MAX_AGE_MS,
  OUTBOX_MAX_ATTEMPTS,
  outboxBackoffMs,
  recordOutboxAttemptFailure,
  selectDueOutboxEntries,
  shouldGiveUpOutbox,
  type OutboxEntry,
  type OutboxPersistence,
} from "./outbox";

function memoryPersistence(initial: OutboxEntry[] = []): OutboxPersistence & { rows: Map<string, OutboxEntry> } {
  const rows = new Map(initial.map((entry) => [entry.sendId, entry]));
  return {
    rows,
    async getAll() {
      return [...rows.values()];
    },
    async put(entry) {
      rows.set(entry.sendId, entry);
    },
    async delete(sendId) {
      rows.delete(sendId);
    },
    async clear() {
      rows.clear();
    },
  };
}

function entry(overrides: Partial<OutboxEntry> & { sendId: string; threadId: string }): OutboxEntry {
  return {
    id: overrides.sendId,
    draftId: `bot:b1:${overrides.threadId}`,
    target: { kind: "bot", botId: "b1" },
    text: overrides.sendId,
    requestText: overrides.sendId,
    attachments: [],
    createdAt: 1_000,
    attempts: 0,
    nextAttemptAt: 1_000,
    status: "waiting",
    ...overrides,
  };
}

describe("outbox scheduling rules", () => {
  it("backs off exponentially and gives up after 6 attempts or 24 hours", () => {
    expect(outboxBackoffMs(1)).toBe(2_000);
    expect(outboxBackoffMs(2)).toBe(4_000);
    expect(outboxBackoffMs(3)).toBe(8_000);
    expect(outboxBackoffMs(4)).toBe(16_000);
    expect(outboxBackoffMs(5)).toBe(32_000);
    expect(outboxBackoffMs(10)).toBe(300_000);

    expect(shouldGiveUpOutbox({ createdAt: 0, attempts: OUTBOX_MAX_ATTEMPTS - 1 }, 10_000)).toBe(false);
    expect(shouldGiveUpOutbox({ createdAt: 0, attempts: OUTBOX_MAX_ATTEMPTS }, 10_000)).toBe(true);
    expect(shouldGiveUpOutbox({ createdAt: 1_000, attempts: 1 }, 1_000 + OUTBOX_MAX_AGE_MS - 1)).toBe(false);
    expect(shouldGiveUpOutbox({ createdAt: 1_000, attempts: 1 }, 1_000 + OUTBOX_MAX_AGE_MS)).toBe(true);
  });

  it("enforces head-of-line ordering per thread and one-in-flight per thread", () => {
    const a1 = entry({ sendId: "s-a1", threadId: "t-a", createdAt: 100, nextAttemptAt: 500 });
    const a2 = entry({ sendId: "s-a2", threadId: "t-a", createdAt: 200, nextAttemptAt: 200 });
    const b1 = entry({ sendId: "s-b1", threadId: "t-b", createdAt: 150, nextAttemptAt: 200 });
    const c1 = entry({ sendId: "s-c1", threadId: "t-c", createdAt: 160, nextAttemptAt: 200 });

    // At now=300, a1 is not due yet; a2 MUST NOT skip ahead of a1 in thread t-a.
    // Thread t-c is in-flight so c1 is skipped; thread t-b is idle and due.
    const first = selectDueOutboxEntries([a2, a1, b1, c1], new Set(["t-c"]), 300);
    expect(first.due.map((e) => e.sendId)).toEqual(["s-b1"]);
    expect(first.expired).toEqual([]);

    // At now=500, a1 becomes due and is picked (still not a2).
    const second = selectDueOutboxEntries([a2, a1, b1], new Set(), 500);
    expect(second.due.map((e) => e.sendId)).toEqual(["s-a1", "s-b1"]);
  });

  it("distinguishes retryable network/5xx errors from non-retryable 4xx refusals", () => {
    expect(isRetryableSendError(undefined)).toBe(false);
    expect(isRetryableSendError(null)).toBe(false);
    expect(isRetryableSendError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableSendError(new DOMException("timed out", "TimeoutError"))).toBe(true);
    expect(isRetryableSendError(new ApiError("bad gateway", 502))).toBe(true);
    expect(isRetryableSendError(new ApiError("rate limit", 429))).toBe(true);
    expect(isRetryableSendError(new ApiError("timeout", 408))).toBe(true);
    expect(isRetryableSendError(new ApiError("conflict", 409))).toBe(false);
    expect(isRetryableSendError(new ApiError("bad request", 400))).toBe(false);
    expect(isRetryableSendError(new DOMException("aborted", "AbortError"))).toBe(false);
  });

  it("transitions an entry to failed on the 6th attempt or on a non-retryable error", () => {
    const fifth = recordOutboxAttemptFailure(entry({ sendId: "s1", threadId: "t1", attempts: 4, createdAt: 100 }), 1_000, "offline", true);
    expect(fifth.status).toBe("waiting");
    expect(fifth.attempts).toBe(5);
    expect(fifth.nextAttemptAt).toBe(1_000 + outboxBackoffMs(5));

    const sixth = recordOutboxAttemptFailure(fifth, 40_000, "offline", true);
    expect(sixth.status).toBe("failed");
    expect(sixth.attempts).toBe(6);

    const refused = recordOutboxAttemptFailure(entry({ sendId: "s2", threadId: "t1", attempts: 0 }), 1_000, "conflict", false);
    expect(refused.status).toBe("failed");
  });
});

describe("outbox engine", () => {
  it("resends in original order, one in flight per thread, reusing each entry's original sendId", async () => {
    let clock = 10_000;
    let online = false;
    const persistence = memoryPersistence();
    const sent: Array<{ sendId: string; threadId: string }> = [];
    const resolvers = new Map<string, () => void>();

    const engine = createOutboxEngine({
      persistence,
      isOnline: () => online,
      now: () => clock,
      send: (item) => new Promise<void>((resolve) => {
        sent.push({ sendId: item.sendId, threadId: item.threadId });
        resolvers.set(item.sendId, resolve);
      }),
    });

    engine.enqueue({
      sendId: "orig-1",
      draftId: "bot:b1:t1",
      threadId: "t1",
      target: { kind: "bot", botId: "b1" },
      text: "first",
      requestText: "first",
    });
    clock += 10;
    engine.enqueue({
      sendId: "orig-2",
      draftId: "bot:b1:t1",
      threadId: "t1",
      target: { kind: "bot", botId: "b1" },
      text: "second",
      requestText: "second",
    });
    clock += 10;
    engine.enqueue({
      sendId: "other-1",
      draftId: "bot:b2:t2",
      threadId: "t2",
      target: { kind: "bot", botId: "b2" },
      text: "parallel thread",
      requestText: "parallel thread",
    });

    expect(sent).toEqual([]);
    expect(engine.waitingForThread("t1").map((e) => e.sendId)).toEqual(["orig-1", "orig-2"]);

    online = true;
    engine.onReconnect();
    await Promise.resolve();

    // Only orig-1 is in flight for t1; other-1 runs in parallel for t2.
    expect(sent).toEqual([
      { sendId: "orig-1", threadId: "t1" },
      { sendId: "other-1", threadId: "t2" },
    ]);

    resolvers.get("orig-1")!();
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]).toEqual({ sendId: "orig-2", threadId: "t1" });

    resolvers.get("other-1")!();
    resolvers.get("orig-2")!();
    await vi.waitFor(() => expect(engine.entries()).toEqual([]));
    expect(persistence.rows.size).toBe(0);
  });

  it("gives up after 6 attempts and turns into a failed card, keeping the original sendId on manual retry", async () => {
    let clock = 1_000;
    const persistence = memoryPersistence();
    const seenSendIds: string[] = [];
    let shouldFail = true;

    const engine = createOutboxEngine({
      persistence,
      isOnline: () => true,
      now: () => clock,
      scheduleTimer: () => 0 as unknown as ReturnType<typeof setTimeout>,
      cancelTimer: () => {},
      send: async (item) => {
        seenSendIds.push(item.sendId);
        if (shouldFail) throw new TypeError("offline");
      },
    });

    engine.enqueue({
      sendId: "keep-my-id",
      draftId: "bot:b1:t1",
      threadId: "t1",
      target: { kind: "bot", botId: "b1" },
      text: "hello",
      requestText: "hello",
    });

    // Trigger 5 more failures (1 initial + 5 retries = 6 attempts total).
    for (let i = 0; i < 6; i += 1) {
      await vi.waitFor(() => expect(seenSendIds.length).toBeGreaterThanOrEqual(i + 1));
      if (engine.failedForDraft("bot:b1:t1").length > 0) break;
      clock += 600_000;
      await engine.flush();
    }

    expect(seenSendIds).toHaveLength(OUTBOX_MAX_ATTEMPTS);
    expect(new Set(seenSendIds)).toEqual(new Set(["keep-my-id"]));
    expect(engine.waitingForThread("t1")).toEqual([]);
    expect(engine.failedForDraft("bot:b1:t1").map((e) => e.sendId)).toEqual(["keep-my-id"]);

    // Manual retry reuses the exact same sendId.
    shouldFail = false;
    engine.retryNow("keep-my-id");
    await vi.waitFor(() => expect(engine.entries()).toEqual([]));
    expect(seenSendIds[seenSendIds.length - 1]).toBe("keep-my-id");
  });

  it("hydrates persisted entries, resumes interrupted sending rows, and expires rows older than 24h", async () => {
    const now = 100_000 + OUTBOX_MAX_AGE_MS;
    const persistence = memoryPersistence([
      entry({ sendId: "stale-sending", threadId: "t1", createdAt: now - 5_000, status: "sending" }),
      entry({ sendId: "expired-old", threadId: "t1", createdAt: 50_000, status: "waiting" }),
    ]);
    const engine = createOutboxEngine({
      persistence,
      isOnline: () => false,
      now: () => now,
    });
    await engine.hydrate();

    expect(engine.waitingForThread("t1").map((e) => ({ sendId: e.sendId, status: e.status }))).toEqual([
      { sendId: "stale-sending", status: "waiting" },
    ]);
    expect(engine.failedForDraft("bot:b1:t1").map((e) => e.sendId)).toEqual(["expired-old"]);
  });
});
