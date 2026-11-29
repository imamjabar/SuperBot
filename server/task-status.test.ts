import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import type { HandoffView } from "./coordinator.ts";
import { Store } from "./store.ts";
import {
  hasLiveReportingAssignment,
  isTaskThread,
  onTurnStartedForTask,
  parseResolvedAtPatch,
  settleReportedChildTask,
  shouldResolveReportedJob,
} from "./task-status.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };

beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

describe("task-status helpers", () => {
  it("identifies task threads by task flag or reportsBack", () => {
    expect(isTaskThread({ task: true })).toBe(true);
    expect(isTaskThread({ openedBy: { botId: "b", name: "B", reportsBack: true, at: 1 } })).toBe(true);
    expect(isTaskThread({ openedBy: { botId: "b", name: "B", kind: "work", at: 1 } })).toBe(false);
    expect(isTaskThread({})).toBe(false);
    expect(isTaskThread(undefined)).toBe(false);
  });

  it("advertises live reporting assignments only while an active child reports to a live parent", () => {
    const parent = { id: "root", botId: "b1", threadId: "main", status: "waiting" } as HandoffView;
    const child = { id: "c1", parentId: "root", botId: "b1", threadId: "job", reply: "resume", status: "running" } as HandoffView;
    const liveCoord = {
      active: () => [parent, child],
      node: (id: string) => (id === "root" ? parent : id === "c1" ? child : undefined),
    };
    expect(hasLiveReportingAssignment(liveCoord, "b1", "job")).toBe(true);
    expect(hasLiveReportingAssignment(liveCoord, "b1", "main")).toBe(false);

    const finishedCoord = {
      active: () => [{ id: "followup", botId: "b1", threadId: "job", reply: "none", status: "running" } as HandoffView],
      node: () => undefined,
    };
    expect(hasLiveReportingAssignment(finishedCoord, "b1", "job")).toBe(false);
  });

  it("resolves completed report-back tasks unless parked on a question or still working", () => {
    const task = { task: true as const, openedBy: { botId: "b1", name: "B", reportsBack: true as const, at: 1 }, activity: "idle" as const };
    const completed = { threadId: "job", status: "completed" as const };
    expect(shouldResolveReportedJob(completed, task, undefined, false, false)).toBe(true);
    expect(shouldResolveReportedJob({ ...completed, question: "Which city?" }, task, undefined, false, false)).toBe(false);
    expect(shouldResolveReportedJob({ ...completed, cards: ["c1"] }, task, undefined, false, false)).toBe(false);
    expect(shouldResolveReportedJob(completed, { ...task, activity: "waiting-on-you" }, undefined, false, false)).toBe(false);
    expect(shouldResolveReportedJob(completed, task, undefined, true, false)).toBe(false);
    expect(shouldResolveReportedJob({ threadId: "job", status: "failed" }, task, undefined, false, false)).toBe(false);
    expect(shouldResolveReportedJob(completed, task, "stopped", false, false)).toBe(false);
  });

  it("resolves reported tasks and reopens them when a new turn starts", () => {
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Scout" });
    const job = store.createTask(bot.id, "Research", false, undefined, {
      botId: bot.id, name: bot.name, threadId: bot.threadId, reportsBack: true, at: 1,
    }, undefined, undefined, undefined, true)!;
    const coordinator = { activeDirect: () => false, awaitingAnswer: () => false };

    settleReportedChildTask(
      store,
      coordinator,
      { botId: bot.id, threadId: job.threadId, status: "completed" },
      { botId: bot.id },
      undefined,
      () => 9_999,
    );
    expect(store.taskByThread(bot.id, job.threadId)).toMatchObject({ resolvedAt: 9_999, resolvedBy: "bot" });

    onTurnStartedForTask(store, bot.id, job.threadId, true);
    expect(store.taskByThread(bot.id, job.threadId)?.resolvedAt).toBeUndefined();
    expect(store.taskByThread(bot.id, job.threadId)?.resolvedBy).toBeUndefined();
  });

  it("validates resolvedAt patches", () => {
    expect(parseResolvedAtPatch(1234, { task: true })).toEqual({
      ok: true,
      patch: { resolvedAt: 1234, resolvedBy: "person" },
      reopen: false,
    });
    expect(parseResolvedAtPatch(null, { task: true })).toEqual({
      ok: true,
      patch: { resolvedAt: undefined, resolvedBy: undefined },
      reopen: true,
    });
    expect(parseResolvedAtPatch(1234, {})).toMatchObject({ ok: false, status: 400 });
    expect(parseResolvedAtPatch(-5, { task: true })).toMatchObject({ ok: false, status: 400 });
  });
});
