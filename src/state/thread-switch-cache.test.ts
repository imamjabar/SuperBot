import { afterEach, describe, expect, it } from "vitest";
import type { Message } from "./store";
import {
  clearThreadSwitchCache,
  forgetThread,
  recallThread,
  rememberThread,
} from "./thread-switch-cache";

const msg = (id: string, text = id): Message => ({
  id,
  at: 1,
  role: "user",
  kind: "text",
  text,
});

describe("thread-switch-cache", () => {
  afterEach(() => clearThreadSwitchCache());

  it("evicts the least-recently-used thread beyond 8 entries", () => {
    for (let i = 1; i <= 8; i++) {
      rememberThread({
        threadId: `t${i}`,
        messages: [msg(`m${i}`)],
        hasMore: i % 2 === 0,
        activeLeafId: `m${i}`,
        pinnedMessageId: i === 1 ? "m1" : undefined,
      });
    }
    expect(recallThread("t1")?.pinnedMessageId).toBe("m1");
    rememberThread({ threadId: "t9", messages: [msg("m9")] });
    expect(recallThread("t2")).toBeUndefined();
    expect(recallThread("t1")?.messages.map((m) => m.id)).toEqual(["m1"]);
    expect(recallThread("t9")?.messages.map((m) => m.id)).toEqual(["m9"]);
  });

  it("skips empty transcripts and awaiting snapshots", () => {
    rememberThread({ threadId: "empty", messages: [] });
    rememberThread({ threadId: "only-optimistic", messages: [msg("optimistic-1")] });
    rememberThread({ threadId: "awaiting", messages: [msg("m1")], awaitingThreadSnapshot: true });
    expect(recallThread("empty")).toBeUndefined();
    expect(recallThread("only-optimistic")).toBeUndefined();
    expect(recallThread("awaiting")).toBeUndefined();
  });

  it("drops optimistic messages and optimistic activeLeafId", () => {
    rememberThread({
      threadId: "t1",
      messages: [msg("m1"), msg("optimistic-send-1")],
      hasMore: true,
      activeLeafId: "optimistic-send-1",
      pinnedMessageId: "m1",
    });
    expect(recallThread("t1")).toEqual({
      messages: [msg("m1")],
      hasMore: true,
      activeLeafId: undefined,
      pinnedMessageId: "m1",
    });
  });

  it("forgets one thread or clears the entire cache", () => {
    rememberThread({ threadId: "a", messages: [msg("ma")] });
    rememberThread({ threadId: "b", messages: [msg("mb")] });
    forgetThread("a");
    expect(recallThread("a")).toBeUndefined();
    expect(recallThread("b")?.messages.map((m) => m.id)).toEqual(["mb"]);
    clearThreadSwitchCache();
    expect(recallThread("b")).toBeUndefined();
  });
});
