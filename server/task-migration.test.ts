import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { Store, type TaskRecord } from "./store.ts";
import {
  planTaskMigration,
  runTaskBootMigration,
  TASK_MIGRATION_MARKER,
  type TaskMigrationBot,
} from "./task-migration.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };
const NOW = 1_750_000_000_000;

function makeTask(over: Partial<TaskRecord> & { threadId: string }): TaskRecord {
  return {
    title: "Thread",
    createdAt: 1_000,
    updatedAt: 2_000,
    resumeCursors: {},
    ...over,
  };
}

describe("planTaskMigration (plain data)", () => {
  it("marks reportsBack threads as tasks and resolves only closed or confirmed-finished jobs", () => {
    const closedJob = makeTask({
      threadId: "t-closed",
      updatedAt: 5_000,
      openedBy: { botId: "b1", name: "Scout", threadId: "t-main", reportsBack: true, delegationId: "d-closed", at: 1_000 },
      closedBy: { botId: "b1", name: "Scout", at: 4_500 },
    });
    const finishedJob = makeTask({
      threadId: "t-finished",
      updatedAt: 6_000,
      openedBy: { botId: "b1", name: "Scout", threadId: "t-main", reportsBack: true, delegationId: "d-done", at: 1_000 },
    });
    const unsureJob = makeTask({
      threadId: "t-unsure",
      updatedAt: 7_000,
      openedBy: { botId: "b1", name: "Scout", threadId: "t-main", reportsBack: true, delegationId: "d-running", at: 1_000 },
    });
    const alreadyDone = makeTask({
      threadId: "t-already",
      task: true,
      resolvedAt: 3_000,
      resolvedBy: "person",
      openedBy: { botId: "b1", name: "Scout", threadId: "t-main", reportsBack: true, delegationId: "d-old", at: 1_000 },
    });
    const bot: TaskMigrationBot = {
      id: "b1",
      threadId: "t-main",
      tasks: [makeTask({ threadId: "t-main" }), closedJob, finishedJob, unsureJob, alreadyDone],
    };

    const changes = planTaskMigration({
      bots: [bot],
      oneMainChat: false,
      now: NOW,
      jobFinished: (task) => task.openedBy?.delegationId === "d-done",
    });

    expect(changes).toEqual([
      { botId: "b1", threadId: "t-closed", kind: "task", patch: { task: true, resolvedAt: 4_500, resolvedBy: "bot" } },
      { botId: "b1", threadId: "t-finished", kind: "task", patch: { task: true, resolvedAt: 6_000, resolvedBy: "bot" } },
      { botId: "b1", threadId: "t-unsure", kind: "task", patch: { task: true } },
    ]);
  });

  it("archives only eligible non-main threads under oneMainChat and preserves main, tasks, work, routines, pinned, and already-archived threads", () => {
    const main = makeTask({ threadId: "t-main", createdAt: 1_000, askedAt: 5_000 });
    const newerTask = makeTask({
      threadId: "t-report",
      createdAt: 2_000,
      askedAt: 9_000,
      openedBy: { botId: "b1", name: "Scout", threadId: "t-main", reportsBack: true, at: 2_000 },
    });
    const existingTask = makeTask({ threadId: "t-existing-task", task: true, createdAt: 2_500 });
    const teammateWork = makeTask({
      threadId: "t-work",
      openedBy: { botId: "b2", name: "Chief", kind: "work", at: 2_000 },
    });
    const routine = makeTask({ threadId: "t-routine", routineRunId: "run-1" });
    const pinned = makeTask({ threadId: "t-pinned", pinned: true });
    const archived = makeTask({ threadId: "t-archived", archivedAt: 1_234 });
    const extraOld = makeTask({ threadId: "t-extra", createdAt: 3_000, askedAt: 4_000 });
    const bot: TaskMigrationBot = {
      id: "b1",
      threadId: "t-main",
      tasks: [main, newerTask, existingTask, teammateWork, routine, pinned, archived, extraOld],
    };

    const changes = planTaskMigration({ bots: [bot], oneMainChat: true, now: NOW });
    expect(changes).toEqual([
      { botId: "b1", threadId: "t-report", kind: "task", patch: { task: true } },
      { botId: "b1", threadId: "t-extra", kind: "archive", patch: { archivedAt: NOW } },
    ]);
  });

  it("does not archive extra threads when oneMainChat is false", () => {
    const bot: TaskMigrationBot = {
      id: "b1",
      threadId: "t-main",
      tasks: [makeTask({ threadId: "t-main" }), makeTask({ threadId: "t-extra" })],
    };
    expect(planTaskMigration({ bots: [bot], oneMainChat: false, now: NOW })).toEqual([]);
  });
});

describe("runTaskBootMigration", () => {
  const dirs: string[] = [];

  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("applies once, logs once, is idempotent, and never touches rooms", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omb-task-mig-"));
    dirs.push(dataDir);
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Scout" });
    const group = store.createGroup("Ops", [bot.id]);
    const extraGroupThread = store.createGroupTask(group.id, "Side topic")!.threadId;

    const job = store.createTask(bot.id, "Price check", false, undefined, {
      botId: bot.id, name: bot.name, threadId: bot.threadId, reportsBack: true, delegationId: "d-1", at: 1_000,
    })!;
    const extra = store.createTask(bot.id, "Old chat", false)!;
    const logs: string[] = [];

    const first = runTaskBootMigration({
      dataDir,
      store,
      oneMainChat: true,
      coordinator: { node: (id) => (id === "d-1" ? { status: "completed" } as never : undefined) },
      now: () => NOW,
      log: (line) => logs.push(line),
    });

    expect(first).toEqual({ ran: true, tasksMarked: 1, archived: 1 });
    expect(logs).toHaveLength(1);
    expect(existsSync(join(dataDir, TASK_MIGRATION_MARKER))).toBe(true);
    expect(store.taskByThread(bot.id, job.threadId)).toMatchObject({ task: true, resolvedBy: "bot" });
    expect(typeof store.taskByThread(bot.id, job.threadId)?.resolvedAt).toBe("number");
    expect(store.taskByThread(bot.id, extra.threadId)?.archivedAt).toBe(NOW);
    expect(store.taskByThread(bot.id, bot.threadId)?.archivedAt).toBeUndefined();
    expect(store.groupTaskByThread(group.id, extraGroupThread)?.archivedAt).toBeUndefined();

    const second = runTaskBootMigration({
      dataDir,
      store,
      oneMainChat: true,
      now: () => NOW + 1_000,
      log: (line) => logs.push(line),
    });
    expect(second).toEqual({ ran: false, tasksMarked: 0, archived: 0 });
    expect(logs).toHaveLength(1);
  });

  it("resolves a job whose assignment is gone, and keeps a running one Working", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "omb-task-mig-"));
    dirs.push(dataDir);
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Scout" });
    const opened = (delegationId: string) => ({ botId: bot.id, name: bot.name, threadId: bot.threadId, reportsBack: true as const, delegationId, at: 1_000 });
    const pruned = store.createTask(bot.id, "Weather 8 Nov", false, undefined, opened("gone"))!;
    const running = store.createTask(bot.id, "Tidy inbox", false, undefined, opened("live"))!;
    runTaskBootMigration({
      dataDir, store, oneMainChat: true, now: () => NOW, log: () => undefined,
      coordinator: { node: (id) => (id === "live" ? { status: "running" } as never : undefined) },
    });
    expect(store.taskByThread(bot.id, pruned.threadId)).toMatchObject({ task: true, resolvedBy: "bot" });
    expect(store.taskByThread(bot.id, running.threadId)?.resolvedAt).toBeUndefined();
  });
});
