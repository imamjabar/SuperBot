import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  noteWeeklySpend,
  resetWeeklyAllowanceForTests,
  takeWeeklyAlert,
  WEEKLY_ALLOWANCE_WAITING,
  weeklyAllowanceState,
  weekWindow,
} from "./allowance.ts";
import { RoutineManager } from "./routines.ts";
import { appendUsage, flushUsageLedger } from "./usage-ledger.ts";

const dirs: string[] = [];
afterEach(() => {
  resetWeeklyAllowanceForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("weekly allowance week boundaries in non-UTC time zones", () => {
  it("computes Monday 00:00 boundaries in Asia/Jakarta (UTC+7) and America/Los_Angeles (UTC-8)", () => {
    // 2026-11-29T16:59:59Z is Sunday 23:59:59+07:00 in Asia/Jakarta -> still week of 2026-11-23.
    const sunLateJkt = weekWindow(new Date("2026-11-29T16:59:59Z"), "Asia/Jakarta");
    expect(sunLateJkt.week).toBe("2026-11-23");
    expect(new Date(sunLateJkt.startMs).toISOString()).toBe("2026-11-22T17:00:00.000Z");
    expect(new Date(sunLateJkt.nextWeekStartMs).toISOString()).toBe("2026-11-29T17:00:00.000Z");

    // 1 second later: 2026-11-29T17:00:00Z is Monday 00:00:00+07:00 in Asia/Jakarta -> new week 2026-11-30!
    const monStartJkt = weekWindow(new Date("2026-11-29T17:00:00Z"), "Asia/Jakarta");
    expect(monStartJkt.week).toBe("2026-11-30");
    expect(new Date(monStartJkt.startMs).toISOString()).toBe("2026-11-29T17:00:00.000Z");
    expect(new Date(monStartJkt.nextWeekStartMs).toISOString()).toBe("2026-12-06T17:00:00.000Z");

    // 2026-11-30T07:59:59Z is Sunday 23:59:59-08:00 in America/Los_Angeles -> still week of 2026-11-23.
    const sunLateLa = weekWindow(new Date("2026-11-30T07:59:59Z"), "America/Los_Angeles");
    expect(sunLateLa.week).toBe("2026-11-23");
    expect(new Date(sunLateLa.nextWeekStartMs).toISOString()).toBe("2026-11-30T08:00:00.000Z");

    // 1 second later: Monday 00:00:00-08:00 in America/Los_Angeles -> week of 2026-11-30.
    const monStartLa = weekWindow(new Date("2026-11-30T08:00:00Z"), "America/Los_Angeles");
    expect(monStartLa.week).toBe("2026-11-30");
  });
});

describe("weekly allowance notifications and routine holding", () => {
  it("sends 80% and 100% notices once each per week and resets next week or when raised", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-allowance-"));
    dirs.push(dir);
    const tz = "Asia/Jakarta";
    const now = new Date("2026-11-25T10:00:00Z"); // Wednesday in Jakarta (week 2026-11-23)

    const book = async (atIso: string, costUsd: number, threadId: string) => {
      const row = {
        at: atIso,
        botId: "b1",
        botName: "Bot",
        threadId,
        instanceId: "claude",
        driverKind: "claudeAgent",
        model: "claude-sonnet-4-5",
        input: 100,
        output: 100,
        costUsd,
        trigger: { kind: "owner" as const },
      };
      const p = appendUsage(dir, row);
      noteWeeklySpend(dir, row, p);
      await flushUsageLedger(dir);
    };

    // Spend from previous week is ignored.
    await book("2026-11-22T16:59:00Z", 50, "prev-week");
    const cfg = { budgets: { weeklyUsd: 10 } };
    expect(weeklyAllowanceState(cfg, dir, now, tz)?.spentUsd).toBe(0);

    // 80% -> one warn notice, not repeated on another turn at 85%.
    await book("2026-11-25T09:00:00Z", 8, "t1");
    const s80 = weeklyAllowanceState(cfg, dir, now, tz)!;
    expect(s80.warn).toBe(true);
    expect(s80.exceeded).toBe(false);
    expect(takeWeeklyAlert(dir, s80)).toBe("warn");
    expect(takeWeeklyAlert(dir, s80)).toBeNull();

    await book("2026-11-25T09:10:00Z", 0.5, "t2");
    expect(takeWeeklyAlert(dir, weeklyAllowanceState(cfg, dir, now, tz))).toBeNull();

    // 100% -> one reached notice, not repeated.
    await book("2026-11-25T09:20:00Z", 1.5, "t3");
    const s100 = weeklyAllowanceState(cfg, dir, now, tz)!;
    expect(s100.exceeded).toBe(true);
    expect(takeWeeklyAlert(dir, s100)).toBe("reached");
    expect(takeWeeklyAlert(dir, s100)).toBeNull();

    // Raising the limit clears exceeded and allows fresh alerts at the new cap.
    const raised = { budgets: { weeklyUsd: 20 } };
    const sRaised = weeklyAllowanceState(raised, dir, now, tz)!;
    expect(sRaised.exceeded).toBe(false);
    expect(sRaised.warn).toBe(false);

    // Next week starts fresh at $0.
    const nextWeek = new Date("2026-11-30T01:00:00Z"); // Monday 08:00+07:00
    expect(weeklyAllowanceState(cfg, dir, nextWeek, tz)?.spentUsd).toBe(0);
  });

  it("holds scheduled and event runs at >=100%, allows manual runs, and resumes on limit raise or next week", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-allowance-hold-"));
    dirs.push(dir);
    const tz = "Asia/Jakarta";
    let now = Date.parse("2026-11-29T16:00:00Z"); // Sunday 23:00+07:00
    let weeklyUsd = 10;
    let thread = 0;
    const started: string[] = [];

    await appendUsage(dir, {
      at: "2026-11-25T10:00:00Z",
      botId: "b1",
      botName: "Bot",
      threadId: "prior",
      instanceId: "claude",
      driverKind: "claudeAgent",
      model: "claude-sonnet-4-5",
      input: 100,
      output: 100,
      costUsd: 10,
      trigger: { kind: "owner" },
    });
    await flushUsageLedger(dir);

    const manager = new RoutineManager({
      file: join(dir, "routines.json"),
      now: () => now,
      botState: () => "ready",
      createTask: () => ({ threadId: `t-${++thread}` }),
      startTurn: async (_botId, threadId) => { started.push(threadId); },
      weeklyAllowance: () => {
        const state = weeklyAllowanceState({ budgets: { weeklyUsd } }, dir, new Date(now), tz);
        return state ? { exceeded: state.exceeded, nextWeekAt: state.nextWeekAt } : null;
      },
    });
    const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

    const routine = manager.create({
      name: "Nightly Report",
      prompt: "Send report.",
      botId: "b1",
      schedule: { type: "interval", everyMinutes: 15, anchorAt: now + 15 * 60_000 },
    });

    // Scheduled run is held with "Waiting: weekly allowance reached".
    now += 15 * 60_000;
    await manager.tick();
    await settle();
    const sched = manager.listRuns().find((r) => r.routineId === routine.id)!;
    expect(sched.status).toBe("queued");
    expect(sched.attention).toBe(WEEKLY_ALLOWANCE_WAITING);
    expect(new Date(sched.retryAt!).toISOString()).toBe("2026-11-29T17:00:00.000Z");
    expect(started).toHaveLength(0);

    // Webhook/event run is also held.
    const wh = manager.enqueueWebhook({
      webhookId: "wh-1", webhookName: "Order Hook", prompt: "Handle order", botId: "b1",
      runOn: "maus", deliveryId: "del-1", receivedAt: now,
    });
    await settle();
    const whRun = manager.listRuns().find((r) => r.id === wh.id)!;
    expect(whRun.status).toBe("queued");
    expect(whRun.attention).toBe(WEEKLY_ALLOWANCE_WAITING);
    expect(started).toHaveLength(0);

    // Manual run still executes despite weekly allowance reached.
    const manual = manager.runNow(routine.id)!;
    await settle();
    expect(manager.listRuns().find((r) => r.id === manual.id)!.status).toBe("running");
    expect(started).toHaveLength(1);
    manager.handleRuntimeEvent({ type: "turn.completed", threadId: started[0]!, ok: true, stopReason: "end_turn" } as never);
    await settle();

    // Raising the weekly allowance releases the held runs immediately!
    weeklyUsd = 25;
    manager.releaseAllowanceHeld();
    await settle();
    expect(started.length).toBeGreaterThanOrEqual(2);
  });
});
