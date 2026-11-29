import { describe, expect, it } from "vitest";
import type { Routine } from "@/lib/routines";
import type { Bot, Message, Task } from "@/state/store";
import {
  collectTasks,
  consumeTaskReturnOrigin,
  filterTasks,
  groupTasks,
  helperJobNodes,
  isListedTask,
  isSameLocalDay,
  isTaskOpenChip,
  isTodayTask,
  needsInputTaskCount,
  peekTaskReturnOrigin,
  scheduledRoutines,
  setTaskReturnOrigin,
  sortResolvedTasks,
  sortWorkingTasks,
  taskDisplayState,
  taskLatestUpdateText,
  taskNeedsInput,
  taskRecency,
  taskStatus,
  taskUpdateCount,
  type TaskJobNode,
} from "./tasks";

const NOW = new Date(2026, 10, 29, 15, 30, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const makeTask = (threadId: string, title: string, extra: Partial<Task> = {}): Task => ({
  threadId,
  title,
  createdAt: NOW - 2 * HOUR,
  ...extra,
});

const makeBot = (id: string, name: string, tasks: Task[], extra: Partial<Bot> = {}): Bot => ({
  id,
  threadId: tasks[0]?.threadId ?? `${id}-main`,
  name,
  title: "",
  description: "",
  color: "green",
  notifications: true,
  unread: false,
  modelSelection: { instanceId: "test", model: "m" },
  messages: [],
  tasks,
  ...extra,
});

describe("task status & derivation", () => {
  it("distinguishes Working, Needs input, and Resolved states", () => {
    const working = makeTask("t1", "Draft deck", { task: true, busy: true, activity: "working" });
    const needsInput = makeTask("t2", "Book flight", { task: true, activity: "waiting-on-you" });
    const resolved = makeTask("t3", "Summary", { task: true, resolvedAt: NOW - HOUR, activity: "waiting-on-you" });

    expect(taskStatus(working)).toBe("working");
    expect(taskNeedsInput(working)).toBe(false);
    expect(taskDisplayState(working)).toBe("working");

    expect(taskStatus(needsInput)).toBe("working");
    expect(taskNeedsInput(needsInput)).toBe(true);
    expect(taskDisplayState(needsInput)).toBe("needs-input");

    expect(taskStatus(resolved)).toBe("resolved");
    expect(taskNeedsInput(resolved)).toBe(false);
    expect(taskDisplayState(resolved)).toBe("resolved");
  });

  it("extracts latest brief update text, update count, and recency", () => {
    const t = makeTask("t1", "Audit", {
      task: true,
      createdAt: 100,
      updatedAt: 200,
      brief: {
        summary: "Auditing spend",
        updates: [
          { text: "Waiting on Q3 invoice", at: 400 },
          { text: "Started audit", at: 300 },
        ],
        updatedAt: 500,
      },
    });
    expect(taskLatestUpdateText(t)).toBe("Waiting on Q3 invoice");
    expect(taskUpdateCount(t)).toBe(2);
    expect(taskRecency(t)).toBe(500);
    expect(taskLatestUpdateText(makeTask("t2", "Empty", { task: true }))).toBeUndefined();
    expect(taskUpdateCount(makeTask("t2", "Empty", { task: true }))).toBe(0);
  });

  it("recognizes listed tasks and excludes archived, routine runs, and non-task threads", () => {
    expect(isListedTask(makeTask("t1", "Task", { task: true }))).toBe(true);
    expect(isListedTask(makeTask("t2", "Report-back", { openedBy: { botId: "a", name: "A", at: 1, reportsBack: true } }))).toBe(true);
    expect(isListedTask(makeTask("t3", "Archived", { task: true, archivedAt: 10 }))).toBe(false);
    expect(isListedTask(makeTask("t4", "Routine", { task: true, routineRunId: "r1" }))).toBe(false);
    expect(isListedTask(makeTask("t5", "Main chat"))).toBe(false);
  });
});

describe("collection, Today filter, sorting, and counts", () => {
  const chief = makeBot("chief", "Chief", [
    makeTask("main", "Our chat"),
    makeTask("t-work-old", "Long research", { task: true, createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY }),
    makeTask("t-need", "Pick hotel", { task: true, activity: "waiting-on-you", updatedAt: NOW - 2 * HOUR }),
    makeTask("t-work-new", "Write memo", { task: true, busy: true, updatedAt: NOW - HOUR }),
    makeTask("t-res-today", "Today's summary", { task: true, resolvedAt: NOW - HOUR, updatedAt: NOW - HOUR }),
    makeTask("t-res-old", "Last week's report", { task: true, createdAt: NOW - 6 * DAY, resolvedAt: NOW - 5 * DAY, updatedAt: NOW - 5 * DAY }),
    makeTask("t-archived", "Archived task", { task: true, archivedAt: NOW - HOUR, activity: "waiting-on-you" }),
  ]);
  const scout = makeBot("scout", "Scout", [
    makeTask("s-need", "Approve quote", { task: true, activity: "waiting-on-you", updatedAt: NOW - 30 * 60_000 }),
  ]);
  const hidden = makeBot("hidden", "Hidden", [
    makeTask("h-need", "Secret task", { task: true, activity: "waiting-on-you" }),
  ], { hidden: true });

  it("collects visible tasks across bots and counts Needs input accurately", () => {
    const all = collectTasks([chief, scout, hidden]);
    expect(all.map((entry) => entry.task.threadId)).toEqual([
      "t-work-old",
      "t-need",
      "t-work-new",
      "t-res-today",
      "t-res-old",
      "s-need",
    ]);
    expect(needsInputTaskCount([chief, scout, hidden])).toBe(2);
  });

  it("Today tab keeps all Working tasks (even older ones) plus Resolved tasks updated today", () => {
    const all = collectTasks([chief, scout]);
    expect(isSameLocalDay(NOW - HOUR, NOW)).toBe(true);
    expect(isSameLocalDay(NOW - 5 * DAY, NOW)).toBe(false);

    const today = groupTasks(all, { tab: "today", now: NOW });
    expect(today.working.map((e) => e.task.threadId)).toEqual(["s-need", "t-need", "t-work-new", "t-work-old"]);
    expect(today.resolved.map((e) => e.task.threadId)).toEqual(["t-res-today"]);

    const everything = groupTasks(all, { tab: "all", now: NOW });
    expect(everything.resolved.map((e) => e.task.threadId)).toEqual(["t-res-today", "t-res-old"]);
    expect(isTodayTask(all.find((e) => e.task.threadId === "t-work-old")!, NOW)).toBe(true);
    expect(isTodayTask(all.find((e) => e.task.threadId === "t-res-old")!, NOW)).toBe(false);
  });

  it("filters tasks by title case-insensitively", () => {
    const all = collectTasks([chief, scout]);
    const matched = filterTasks(all, { tab: "all", query: "  MEMO ", now: NOW });
    expect(matched.map((e) => e.task.threadId)).toEqual(["t-work-new"]);
  });

  it("sorts Working with Needs input first, then recency; Resolved newest first", () => {
    const all = collectTasks([chief, scout]);
    const working = sortWorkingTasks(all.filter((e) => e.status === "working"));
    expect(working.map((e) => e.task.threadId)).toEqual(["s-need", "t-need", "t-work-new", "t-work-old"]);

    const resolved = sortResolvedTasks(all.filter((e) => e.status === "resolved"));
    expect(resolved.map((e) => e.task.threadId)).toEqual(["t-res-today", "t-res-old"]);
  });
});

describe("scheduledRoutines, helperJobNodes, isTaskOpenChip, and return origins", () => {
  it("lists only enabled routines for visible bots, sorted by nextRunAt and filtered by query", () => {
    const chief = makeBot("chief", "Chief", []);
    const hidden = makeBot("hidden", "Hidden", [], { hidden: true });
    const base: Routine = {
      id: "r1",
      name: "Friday digest",
      prompt: "Send digest",
      target: "bot",
      botId: "chief",
      runOn: "maus",
      enabled: true,
      schedule: { type: "daily", time: "15:43", weekdays: [5] },
      durationMinutes: 30,
      nextRunAt: NOW + 2 * DAY,
      createdAt: 1,
      updatedAt: 1,
    };
    const routines: Routine[] = [
      base,
      { ...base, id: "r2", name: "Morning brief", nextRunAt: NOW + HOUR },
      { ...base, id: "r3", name: "Paused", enabled: false, nextRunAt: null },
      { ...base, id: "r4", name: "Hidden bot", botId: "hidden", nextRunAt: NOW + 10 },
    ];

    expect(scheduledRoutines(routines, [chief, hidden]).map((e) => e.routine.id)).toEqual(["r2", "r1"]);
    expect(scheduledRoutines(routines, [chief, hidden], "friday").map((e) => e.routine.id)).toEqual(["r1"]);
  });

  it("returns only teammate nodes from a task job view", () => {
    const nodes: TaskJobNode[] = [
      { id: "n1", rootId: "n1", depth: 0, botId: "chief", botName: "Chief", threadId: "task-1", status: "running" },
      { id: "n2", rootId: "n1", parentId: "n1", depth: 1, botId: "scout", botName: "Scout", threadId: "scout-work", threadTitle: "Check prices", status: "running" },
      { id: "n3", rootId: "n1", parentId: "n1", depth: 1, botId: "designer", botName: "Designer", threadId: "design-work", status: "completed" },
    ];
    expect(helperJobNodes(nodes, "chief", "task-1").map((n) => n.botId)).toEqual(["scout", "designer"]);
  });

  it("identifies main-chat task-opening activity rows while ignoring progress and result noise", () => {
    const chief = makeBot("chief", "Chief", [
      makeTask("main", "Main"),
      makeTask("task-1", "Market research", { task: true }),
    ]);
    const opened: Message = {
      id: "m1", at: 1, role: "bot", kind: "activity",
      from: { botId: "chief", name: "Chief", color: "green" },
      tool: { name: "Sent to Chief", ok: true },
      threadRef: { botId: "chief", threadId: "task-1", title: "Market research" },
    };
    const stillWorking: Message = { ...opened, id: "m2", tool: { name: "Still working on Market research (2m)", ok: true } };
    const resultRow: Message = { ...opened, id: "m3", roomRequest: { id: "req-1", phase: "result" } };
    const failedRow: Message = { ...opened, id: "m4", tool: { name: "Sent to Chief", ok: false } };
    const mainRef: Message = { ...opened, id: "m5", threadRef: { botId: "chief", threadId: "main", title: "Main" } };

    expect(isTaskOpenChip(opened, [chief])).toBe(true);
    expect(isTaskOpenChip(stillWorking, [chief])).toBe(false);
    expect(isTaskOpenChip(resultRow, [chief])).toBe(false);
    expect(isTaskOpenChip(failedRow, [chief])).toBe(false);
    expect(isTaskOpenChip(mainRef, [chief])).toBe(false);
  });

  it("tracks and consumes task return origins", () => {
    expect(peekTaskReturnOrigin("unknown")).toEqual({ kind: "tasks" });
    setTaskReturnOrigin("task-9", { kind: "chat", botId: "chief", threadId: "main" });
    expect(peekTaskReturnOrigin("task-9")).toEqual({ kind: "chat", botId: "chief", threadId: "main" });
    expect(consumeTaskReturnOrigin("task-9")).toEqual({ kind: "chat", botId: "chief", threadId: "main" });
    expect(peekTaskReturnOrigin("task-9")).toEqual({ kind: "tasks" });
  });
});
