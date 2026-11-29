import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { medianCostUsd, routineCostCapUsd, shouldStopForCostCap } from "./routine-cost-cap.ts";
import { RoutineManager } from "./routines.ts";

const MINUTE = 60_000;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("routine cost cap math", () => {
  it("computes median for odd and even counts and ignores non-positive/unpriced runs", () => {
    expect(medianCostUsd([])).toBeNull();
    expect(medianCostUsd([0.1, 0.5, 0.2])).toBe(0.2);
    expect(medianCostUsd([0.1, 0.2, 0.4, 0.8])).toBeCloseTo(0.3, 6);
  });

  it("returns no cap until 3 priced runs exist and uses only the last 10 priced runs", () => {
    const mk = (i: number, cost: number | null) => ({
      id: `r-${i}`,
      routineId: "rt-1",
      cost,
      finishedAt: 1_000 + i * 100,
      createdAt: 1_000 + i * 100,
      status: "completed" as const,
    });
    expect(routineCostCapUsd([mk(1, 0.1), mk(2, 0.2)], "rt-1")).toBeNull();
    expect(routineCostCapUsd([mk(1, 0.1), mk(2, 0.2), mk(3, null)], "rt-1")).toBeNull();

    const three = routineCostCapUsd([mk(1, 0.1), mk(2, 0.2), mk(3, 0.5)], "rt-1");
    expect(three?.medianUsd).toBeCloseTo(0.2, 6);
    expect(three?.capUsd).toBeCloseTo(0.6, 6);

    // 12 priced runs: oldest 2 are $100, newest 10 are $0.10 -> median must be $0.10, cap $0.30.
    const twelve = [mk(1, 100), mk(2, 100), ...Array.from({ length: 10 }, (_, idx) => mk(3 + idx, 0.1))];
    const cap = routineCostCapUsd(twelve, "rt-1");
    expect(cap?.sampleSize).toBe(10);
    expect(cap?.medianUsd).toBeCloseTo(0.1, 6);
    expect(cap?.capUsd).toBeCloseTo(0.3, 6);
  });

  it("exempts manual runs and checks > 3x median strictly", () => {
    const history = [1, 2, 3].map((i) => ({
      id: `h-${i}`, routineId: "rt-1", cost: 0.2, finishedAt: i * 100, createdAt: i * 100, status: "completed" as const,
    }));
    expect(shouldStopForCostCap({ id: "x", routineId: "rt-1", manual: false, triggerSource: "schedule" }, 0.6, history).exceeded).toBe(false);
    expect(shouldStopForCostCap({ id: "x", routineId: "rt-1", manual: false, triggerSource: "schedule" }, 0.61, history).exceeded).toBe(true);
    expect(shouldStopForCostCap({ id: "x", routineId: "rt-1", manual: false, triggerSource: "webhook" }, 0.61, history).exceeded).toBe(true);
    expect(shouldStopForCostCap({ id: "x", routineId: "rt-1", manual: true, triggerSource: "manual" }, 50, history).exceeded).toBe(false);
  });
});

describe("RoutineManager per-run cost cap enforcement", () => {
  it("stops a scheduled run cleanly mid-turn once live metered cost passes 3x median, while manual runs are exempt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-cost-cap-"));
    dirs.push(dir);
    let now = Date.parse("2026-11-29T09:00:00Z");
    let thread = 0;
    const interrupted: string[] = [];
    const failed: string[] = [];
    const notices: string[] = [];

    const manager = new RoutineManager({
      file: join(dir, "routines.json"),
      now: () => now,
      botState: () => "ready",
      createTask: () => ({ threadId: `t-${++thread}` }),
      startTurn: async () => {},
      interruptTurn: async (_botId, threadId) => { interrupted.push(threadId); },
      onRunFailed: (run) => failed.push(run.id),
      onRoutineNotice: (_routine, msg) => notices.push(msg),
      // $0.001 per 1000 tokens for deterministic live metering.
      estimateCost: (_run, usage) => (usage.input + usage.output) * 0.000001,
    });

    const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
    const routine = manager.create({
      name: "Daily Digest",
      prompt: "Summarize updates.",
      botId: "bot-1",
      schedule: { type: "interval", everyMinutes: 15, anchorAt: now + 15 * MINUTE },
    });

    // Seed 3 priced runs with costs 0.10, 0.20, 0.30 -> median 0.20 -> cap 0.60.
    for (const cost of [0.1, 0.2, 0.3]) {
      now += 15 * MINUTE;
      await manager.tick();
      await settle();
      const run = manager.listRuns().find((r) => r.status === "running")!;
      manager.handleRuntimeEvent({ type: "turn.completed", threadId: run.threadId!, ok: true, stopReason: "end_turn", cost } as never);
      await settle();
    }

    // 4th scheduled run: live token usage exceeds $0.60 -> stopped cleanly mid-turn!
    now += 15 * MINUTE;
    await manager.tick();
    await settle();
    const cappedRun = manager.listRuns().find((r) => r.status === "running")!;
    manager.handleRuntimeEvent({ type: "thread.token-usage.updated", threadId: cappedRun.threadId!, input: 400_000, output: 250_000 } as never);
    await settle();

    const after = manager.listRuns().find((r) => r.id === cappedRun.id)!;
    expect(after.status).toBe("cancelled");
    expect(after.stopReason).toBe("cost_cap");
    expect(interrupted).toEqual([cappedRun.threadId]);
    expect(failed).toEqual([]);
    expect(notices).toEqual([]);

    // Manual run with $5.00 cost is exempt and completes normally.
    manager.runNow(routine.id);
    await settle();
    const manual = manager.listRuns().find((r) => r.status === "running")!;
    manager.handleRuntimeEvent({ type: "thread.token-usage.updated", threadId: manual.threadId!, input: 5_000_000, output: 0 } as never);
    manager.handleRuntimeEvent({ type: "turn.completed", threadId: manual.threadId!, ok: true, stopReason: "end_turn", cost: 5 } as never);
    await settle();

    const manualAfter = manager.listRuns().find((r) => r.id === manual.id)!;
    expect(manualAfter.status).toBe("completed");
    expect(manualAfter.stopReason).toBeUndefined();
    expect(interrupted).toHaveLength(1);
  });
});
