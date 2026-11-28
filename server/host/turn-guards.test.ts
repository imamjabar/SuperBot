import { describe, expect, it, vi } from "vitest";

import { parseConfigPatch, turnGuardsEnabled } from "../config.ts";
import type { Message } from "../store.ts";
import { createTurnGuards, type TurnGuardTurnContext } from "./turn-guards.ts";

function message(overrides: Partial<Message>): Message {
  return { id: "m1", at: 1, role: "bot", kind: "text", ...overrides };
}

describe("turnGuards config", () => {
  it("defaults to enabled and accepts explicit boolean patches", () => {
    expect(turnGuardsEnabled({})).toBe(true);
    expect(turnGuardsEnabled({ turnGuards: {} })).toBe(true);
    expect(turnGuardsEnabled({ turnGuards: { enabled: true } })).toBe(true);
    expect(turnGuardsEnabled({ turnGuards: { enabled: false } })).toBe(false);
    expect(parseConfigPatch({ turnGuards: { enabled: false } })).toEqual({ turnGuards: { enabled: false } });
    expect(() => parseConfigPatch({ turnGuards: { enabled: "no" } })).toThrow();
  });
});

describe("createTurnGuards", () => {
  const baseCtx = (overrides: Partial<TurnGuardTurnContext> = {}): TurnGuardTurnContext => ({
    botId: "bot-1",
    threadId: "thread-1",
    turnId: "turn-1",
    generation: "gen-1",
    requestMessageId: "req-1",
    ok: true,
    stopped: false,
    internal: false,
    routine: false,
    goal: false,
    coordinated: false,
    waitingOnHuman: false,
    ...overrides,
  });

  it("runs a hidden claim-check follow-up at most once per turn", () => {
    const scheduled: Array<() => void> = [];
    const continued: Array<{ note: string; requestMessageId?: string }> = [];
    const messages: Message[] = [
      message({ id: "req-1", role: "user", kind: "text", text: "Email Alice the summary" }),
      message({ id: "b1", role: "bot", kind: "text", text: "I emailed Alice the summary.", turnId: "turn-1" }),
    ];
    const guards = createTurnGuards({
      enabled: () => true,
      messagesFor: () => messages,
      hasQueuedUserMessage: () => false,
      isStillCurrent: () => true,
      isStopped: () => false,
      isBusy: () => false,
      continueTurn: async (_botId, _threadId, note, requestMessageId) => { continued.push({ note, requestMessageId }); },
      onFallbackSettle: vi.fn(),
      schedule: (fn) => scheduled.push(fn),
      log: () => {},
    });

    expect(guards.onTurnSettled(baseCtx())).toBe(true);
    expect(scheduled).toHaveLength(1);
    scheduled.shift()!();
    expect(continued).toHaveLength(1);
    expect(continued[0]!.note).toMatch(/^\[SuperBot:/);
    expect(continued[0]!.requestMessageId).toBe("req-1");

    // Second turn for the same request with another unbacked claim does not trigger claim-check again.
    messages.push(message({ id: "b2", role: "bot", kind: "text", text: "I emailed Alice again.", turnId: "turn-2" }));
    expect(guards.onTurnSettled(baseCtx({ turnId: "turn-2", generation: "gen-2" }))).toBe(false);
    expect(scheduled).toHaveLength(0);
  });

  it("aborts a scheduled follow-up and falls back to settling if a new user message arrives", () => {
    const scheduled: Array<() => void> = [];
    const continueTurn = vi.fn(async () => {});
    const onFallbackSettle = vi.fn();
    let queued = false;
    const guards = createTurnGuards({
      enabled: () => true,
      messagesFor: () => [
        message({ id: "req-1", role: "user", kind: "text", text: "Check the logs" }),
        message({ id: "b1", role: "bot", kind: "text", text: "Let me check the logs.", turnId: "turn-1" }),
      ],
      hasQueuedUserMessage: () => queued,
      isStillCurrent: () => true,
      isStopped: () => false,
      isBusy: () => false,
      continueTurn,
      onFallbackSettle,
      schedule: (fn) => scheduled.push(fn),
      log: () => {},
    });

    expect(guards.onTurnSettled(baseCtx())).toBe(true);
    queued = true;
    scheduled.shift()!();
    expect(continueTurn).not.toHaveBeenCalled();
    expect(onFallbackSettle).toHaveBeenCalledWith("thread-1");
  });

  it("never triggers when disabled, failed, stopped, queued, internal, routine, goal, coordinated, or waiting on human", () => {
    const messages: Message[] = [
      message({ id: "req-1", role: "user", kind: "text", text: "Do it" }),
      message({ id: "b1", role: "bot", kind: "text", text: "I emailed Alice.", turnId: "turn-1" }),
    ];
    let enabled = true;
    let queued = false;
    const guards = createTurnGuards({
      enabled: () => enabled,
      messagesFor: () => messages,
      hasQueuedUserMessage: () => queued,
      isStillCurrent: () => true,
      isStopped: () => false,
      isBusy: () => false,
      continueTurn: vi.fn(async () => {}),
      onFallbackSettle: vi.fn(),
      schedule: vi.fn(),
      log: () => {},
    });

    enabled = false;
    expect(guards.onTurnSettled(baseCtx())).toBe(false);
    enabled = true;
    queued = true;
    expect(guards.onTurnSettled(baseCtx())).toBe(false);
    queued = false;
    expect(guards.onTurnSettled(baseCtx({ ok: false }))).toBe(false);
    expect(guards.onTurnSettled(baseCtx({ stopped: true }))).toBe(false);
    expect(guards.onTurnSettled(baseCtx({ internal: true }))).toBe(false);
    expect(guards.onTurnSettled(baseCtx({ routine: true }))).toBe(false);
    expect(guards.onTurnSettled(baseCtx({ goal: true }))).toBe(false);
    expect(guards.onTurnSettled(baseCtx({ coordinated: true }))).toBe(false);
    expect(guards.onTurnSettled(baseCtx({ waitingOnHuman: true }))).toBe(false);
  });
});
