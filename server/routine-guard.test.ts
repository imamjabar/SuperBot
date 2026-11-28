import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  extractSignedOutApp,
  isNotYetAnswer,
  NOT_YET_DELAYS_MIN,
  normalizeRoutineError,
} from "./routine-guard.ts";
import { RoutineManager } from "./routines.ts";

const MINUTE = 60_000;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "omb-guard-"));
  dirs.push(dir);
  let now = Date.parse("2026-11-29T09:00:00Z");
  let thread = 0;
  const notices: string[] = [];
  const started: Array<{ threadId: string; prompt: string }> = [];

  const manager = new RoutineManager({
    file: join(dir, "routines.json"),
    now: () => now,
    botState: () => "ready",
    createTask: () => ({ threadId: `t-${++thread}` }),
    startTurn: async (_botId, threadId, prompt) => { started.push({ threadId, prompt }); },
    onRoutineNotice: (_routine, msg) => notices.push(msg),
  });

  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
  const routine = manager.create({
    name: "Deploy Check",
    prompt: "Check deploy status.",
    botId: "bot-1",
    schedule: { type: "interval", everyMinutes: 15, anchorAt: now + 15 * MINUTE },
  });
  return { manager, routine, notices, started, settle, advance: (ms: number) => { now += ms; }, now: () => now };
}

describe("routine guard helpers", () => {
  it("normalizes variable timestamps, UUIDs, request ids, and durations while keeping status codes", () => {
    const a = normalizeRoutineError("HTTP 502 at 2026-11-29T09:00:00Z req_abc12345 (1200ms)");
    const b = normalizeRoutineError("HTTP 502 at 2026-11-29T10:15:30Z req_xyz98765 (840ms)");
    const c = normalizeRoutineError("HTTP 404 at 2026-11-29T10:15:30Z req_xyz98765 (840ms)");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("extracts connected-app sign-out signals and ignores bot AI sign-out", () => {
    expect(extractSignedOutApp("Couldn't read Gmail. Reconnect it in Connected apps.")).toEqual({ key: "gmail", label: "Gmail" });
    expect(extractSignedOutApp("Slack token expired — please reconnect")).toEqual({ key: "slack", label: "Slack" });
    expect(extractSignedOutApp("This bot's AI is signed out. Sign in again in Settings.")).toBeNull();
  });

  it("matches Not yet (case-insensitive) and Indonesian Belum", () => {
    expect(isNotYetAnswer("Not yet")).toBe(true);
    expect(isNotYetAnswer("not yet, build still running")).toBe(true);
    expect(isNotYetAnswer("  **NOT YET.** waiting")).toBe(true);
    expect(isNotYetAnswer("Belum")).toBe(true);
    expect(isNotYetAnswer("belum selesai, coba lagi nanti")).toBe(true);
    expect(isNotYetAnswer("Nothing new")).toBe(false);
    expect(isNotYetAnswer("Belumber")).toBe(false);
  });
});

describe("routine guard auto-pause rules", () => {
  it("pauses after 3 newest non-manual runs fail with the same normalized error and posts one notice", async () => {
    const h = setup();
    const triggerFailure = async (error: string) => {
      h.advance(15 * MINUTE);
      await h.manager.tick();
      await h.settle();
      const run = h.manager.listRuns().find((r) => r.status === "running")!;
      h.manager.handleRuntimeEvent({ type: "runtime.error", threadId: run.threadId!, message: error } as never);
      h.manager.handleRuntimeEvent({ type: "turn.completed", threadId: run.threadId!, ok: false, stopReason: "refusal" } as never);
      await h.settle();
    };

    await triggerFailure("Upstream 502 at 2026-11-29T09:15:00Z req_aaa11111");
    await triggerFailure("Upstream 502 at 2026-11-29T09:30:00Z req_bbb22222");
    expect(h.manager.listRoutines()[0]!.enabled).toBe(true);
    expect(h.notices).toHaveLength(0);

    await triggerFailure("Upstream 502 at 2026-11-29T09:45:00Z req_ccc33333");
    expect(h.manager.listRoutines()[0]!.enabled).toBe(false);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("Deploy Check");
    expect(h.notices[0]).toContain("Upstream 502");

    // Re-enabling resets the guard window so 1 new failure does not immediately re-pause.
    h.manager.update(h.routine.id, { enabled: true });
    await triggerFailure("Upstream 502 at 2026-11-29T10:00:00Z req_ddd44444");
    expect(h.manager.listRoutines()[0]!.enabled).toBe(true);
    expect(h.notices).toHaveLength(1);
  });

  it("pauses with a reconnect notice when 3 runs in a row report the same connected app signed out", async () => {
    const h = setup();
    const errors = [
      "Couldn't read Gmail. Reconnect it in Connected apps.",
      "Gmail token expired (401)",
      "Gmail is signed out — reconnect required",
    ];
    for (const err of errors) {
      h.advance(15 * MINUTE);
      await h.manager.tick();
      await h.settle();
      const run = h.manager.listRuns().find((r) => r.status === "running")!;
      h.manager.handleRuntimeEvent({ type: "runtime.error", threadId: run.threadId!, message: err } as never);
      h.manager.handleRuntimeEvent({ type: "turn.completed", threadId: run.threadId!, ok: false, stopReason: "refusal" } as never);
      await h.settle();
    }
    expect(h.manager.listRoutines()[0]!.enabled).toBe(false);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("Reconnect Gmail");
  });

  it("never counts manual runs toward auto-pause or the Not yet ladder", async () => {
    const h = setup();
    for (let i = 0; i < 4; i++) {
      h.manager.runNow(h.routine.id);
      await h.settle();
      const run = h.manager.listRuns().find((r) => r.status === "running")!;
      h.manager.handleRuntimeEvent({ type: "runtime.error", threadId: run.threadId!, message: "Same error" } as never);
      h.manager.handleRuntimeEvent({ type: "turn.completed", threadId: run.threadId!, ok: false, stopReason: "refusal" } as never);
      await h.settle();
    }
    expect(h.manager.listRoutines()[0]!.enabled).toBe(true);
    expect(h.notices).toHaveLength(0);

    // Manual run answering "Not yet" does not schedule rechecks.
    h.manager.runNow(h.routine.id);
    await h.settle();
    const manualRun = h.manager.listRuns().find((r) => r.status === "running")!;
    h.manager.handleRuntimeEvent({ type: "item.completed", threadId: manualRun.threadId!, itemType: "assistant_text", text: "Not yet" } as never);
    h.manager.handleRuntimeEvent({ type: "turn.completed", threadId: manualRun.threadId!, ok: true, stopReason: "end_turn" } as never);
    await h.settle();
    expect(h.manager.listRuns().filter((r) => r.status === "queued")).toHaveLength(0);
  });
});

describe("Not yet / Belum recheck ladder", () => {
  it("rechecks at 15, 30, 60, 120, 240 min then gives up with a notice", async () => {
    const h = setup();
    // Use a daily routine so regular interval ticks do not collide with the 15..240m ladder.
    const daily = h.manager.create({
      name: "PR Merge Wait",
      prompt: "Is the PR merged?",
      botId: "bot-1",
      schedule: { type: "daily", time: "09:15", weekdays: [0, 1, 2, 3, 4, 5, 6] },
    });

    // Trigger initial scheduled run at 09:15 local.
    const nextAt = h.manager.listRoutines().find((r) => r.id === daily.id)!.nextRunAt!;
    h.advance(nextAt - h.now());
    await h.manager.tick();
    await h.settle();

    const answers = ["Not yet — CI running", "Belum siap", "not yet", "BELUM.", "Not yet", "Belum"];
    const observedDelaysMin: number[] = [];

    for (let step = 0; step < answers.length; step++) {
      const running = h.manager.listRuns().find((r) => r.routineId === daily.id && r.status === "running")!;
      expect(running).toBeDefined();
      const finishedAt = h.now();
      h.manager.handleRuntimeEvent({ type: "item.completed", threadId: running.threadId!, itemType: "assistant_text", text: answers[step]! } as never);
      h.manager.handleRuntimeEvent({ type: "turn.completed", threadId: running.threadId!, ok: true, stopReason: "end_turn" } as never);
      await h.settle();

      const queued = h.manager.listRuns().find((r) => r.routineId === daily.id && r.status === "queued");
      if (step < NOT_YET_DELAYS_MIN.length) {
        expect(queued).toBeDefined();
        const delayMin = Math.round((queued!.retryAt! - finishedAt) / MINUTE);
        observedDelaysMin.push(delayMin);
        expect(queued!.notYetAttempt).toBe(step + 1);
        // Advance just before retryAt -> still queued.
        h.advance(queued!.retryAt! - h.now() - 1000);
        await h.manager.tick();
        expect(h.manager.listRuns().find((r) => r.id === queued!.id)!.status).toBe("queued");
        // Advance to retryAt -> dispatches.
        h.advance(1000);
        await h.manager.tick();
        await h.settle();
      } else {
        expect(queued).toBeUndefined();
      }
    }

    expect(observedDelaysMin).toEqual([15, 30, 60, 120, 240]);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("Gave up rechecking");
    expect(h.notices[0]).toContain("PR Merge Wait");
  });
});
