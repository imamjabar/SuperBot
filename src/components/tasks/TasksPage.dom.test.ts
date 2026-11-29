// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Routine } from "@/lib/routines";
import type { AppState, Bot, Message, Task } from "@/state/store";

const fixture = vi.hoisted(() => ({
  state: {} as AppState,
  dispatch: vi.fn(),
}));

vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    useStore: () => ({
      state: fixture.state,
      dispatch: fixture.dispatch,
      refreshSnapshot: vi.fn(),
    }),
  };
});

vi.mock("@/components/DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/DesktopCapabilities")>(),
  useCaptionChrome: () => ({ dragProps: {}, noDragStyle: {} }),
}));

import { initialState } from "@/state/store";
import { TasksPage } from "./TasksPage";
import { TaskHeader } from "./TaskHeader";
import { ThreadChip } from "@/components/ThreadChip";

const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const makeTask = (threadId: string, title: string, extra: Partial<Task> = {}): Task => ({
  threadId,
  title,
  createdAt: NOW - 2 * HOUR,
  updatedAt: NOW - HOUR,
  task: true,
  ...extra,
});

const makeBot = (id: string, name: string, tasks: Task[]): Bot => ({
  id,
  threadId: tasks[0]?.threadId ?? `${id}-main`,
  mainThreadId: `${id}-main`,
  name,
  title: "",
  description: "",
  color: "green",
  notifications: true,
  unread: false,
  modelSelection: { instanceId: "test", model: "m" },
  messages: [],
  tasks,
});

const makeRoutine = (id: string, name: string, botId: string): Routine => ({
  id,
  name,
  prompt: "Run weekly summary",
  target: "bot",
  botId,
  runOn: "maus",
  enabled: true,
  schedule: { type: "daily", time: "15:43", weekdays: [5] },
  durationMinutes: 30,
  nextRunAt: NOW + 3 * DAY,
  createdAt: NOW - DAY,
  updatedAt: NOW - DAY,
});

let host: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  fixture.dispatch.mockClear();
  const chief = makeBot("chief", "Chief", [
    { threadId: "chief-main", title: "Our chat", createdAt: NOW - DAY },
    makeTask("task-need", "Book Jakarta flight", {
      activity: "waiting-on-you",
      unread: true,
      updatedAt: NOW - 15 * 60_000,
      brief: {
        summary: "Comparing morning departures for Monday.",
        steps: [
          { title: "Check airlines", state: "done" },
          { title: "Confirm seat choice", detail: "Window or aisle?", state: "waiting" },
        ],
        updates: [
          { text: "Found 2 direct options under budget", at: NOW - 15 * 60_000 },
          { text: "Started flight search", at: NOW - 45 * 60_000 },
        ],
        updatedAt: NOW - 15 * 60_000,
      },
    }),
    makeTask("task-work", "Draft Q4 report", {
      busy: true,
      activity: "working",
      updatedAt: NOW - 30 * 60_000,
    }),
    makeTask("task-done-today", "Tidy inbox", {
      resolvedAt: NOW - HOUR,
      resolvedBy: "bot",
      updatedAt: NOW - HOUR,
    }),
    makeTask("task-done-old", "Archive Q2 invoices", {
      createdAt: NOW - 11 * DAY,
      resolvedAt: NOW - 10 * DAY,
      resolvedBy: "person",
      updatedAt: NOW - 10 * DAY,
    }),
  ]);
  const scout = makeBot("scout", "Scout", [
    { threadId: "scout-main", title: "Scout chat", createdAt: NOW - DAY },
  ]);

  fixture.state = {
    ...initialState,
    selectedId: "chief",
    activeView: "tasks",
    bots: [chief, scout],
    routines: [makeRoutine("routine-1", "Weekly digest", "chief")],
  };

  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "PATCH" && url.includes("/tasks/")) {
      return new Response(JSON.stringify({ bot: chief }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (init?.method === "POST" && url === "/api/tasks") {
      return new Response(JSON.stringify({ botId: "chief", threadId: "task-created" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/job?since=0")) {
      return new Response(JSON.stringify({
        threadId: "task-need",
        state: "running",
        reason: "Waiting on Scout",
        version: "v1",
        nodes: [
          { id: "n1", rootId: "n1", depth: 0, botId: "chief", botName: "Chief", threadId: "task-need", status: "running" },
          { id: "n2", rootId: "n1", parentId: "n1", depth: 1, botId: "scout", botName: "Scout", threadId: "scout-step", threadTitle: "Compare fares", status: "running" },
        ],
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("TasksPage", () => {
  it("renders Working (Needs input first), Scheduled, and Resolved groups, and filters by Today/All and search", () => {
    flushSync(() => root.render(createElement(TasksPage)));

    const workingRows = [...host.querySelectorAll('[data-testid="tasks-group-working"] [data-testid^="task-row-"]')]
      .map((el) => el.getAttribute("data-testid"));
    expect(workingRows).toEqual(["task-row-task-need", "task-row-task-work"]);

    const needRow = host.querySelector('[data-testid="task-row-task-need"]')!;
    expect(needRow.textContent).toContain("Book Jakarta flight");
    expect(needRow.textContent).toContain("Needs input");
    expect(needRow.textContent).toContain("Found 2 direct options under budget");
    expect(needRow.textContent).toContain("Chief");
    expect(host.querySelector('[data-testid="task-unread-task-need"]')).toBeTruthy();

    expect(host.querySelector('[data-testid="scheduled-row-routine-1"]')?.textContent).toContain("Weekly digest");
    expect(host.querySelector('[data-testid="task-row-task-done-today"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="task-row-task-done-old"]')).toBeNull();

    flushSync(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="tasks-tab-all"]')?.click();
    });
    expect(host.querySelector('[data-testid="task-row-task-done-old"]')).toBeTruthy();

    flushSync(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="tasks-search-toggle"]')?.click();
    });
    const input = host.querySelector<HTMLInputElement>('[data-testid="tasks-search-input"]')!;
    flushSync(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "report");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector('[data-testid="task-row-task-work"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="task-row-task-need"]')).toBeNull();
  });

  it("calls PATCH resolvedAt when clicking Resolve and Reopen on rows", async () => {
    flushSync(() => root.render(createElement(TasksPage)));

    flushSync(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="task-resolve-task-work"]')?.click();
    });
    await settle();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bots/chief/tasks/task-work",
      expect.objectContaining({ method: "PATCH" }),
    );
    const resolveCall = fetchMock.mock.calls.find(([url]) => url === "/api/bots/chief/tasks/task-work")!;
    const resolveBody = JSON.parse(String(resolveCall[1].body));
    expect(typeof resolveBody.resolvedAt).toBe("number");
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "botPatched" }));

    fetchMock.mockClear();
    flushSync(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="task-resolve-task-done-today"]')?.click();
    });
    await settle();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bots/chief/tasks/task-done-today",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ resolvedAt: null }) }),
    );
  });

  it("submits Add a task via POST /api/tasks and opens the created task", async () => {
    flushSync(() => root.render(createElement(TasksPage)));

    const input = host.querySelector<HTMLInputElement>('[data-testid="add-task-bar"] input')!;
    const form = host.querySelector<HTMLFormElement>('[data-testid="add-task-bar"]')!;
    flushSync(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "Prepare board slides");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    flushSync(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/tasks",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ text: "Prepare board slides" }) }),
    );
    expect(fixture.dispatch).toHaveBeenCalledWith({
      type: "switchTask",
      botId: "chief",
      threadId: "task-created",
    });
  });

  it("shows the empty state line when there are no tasks or routines", () => {
    fixture.state = {
      ...fixture.state,
      bots: [makeBot("chief", "Chief", [{ threadId: "chief-main", title: "Our chat", createdAt: NOW }])],
      routines: [],
    };
    flushSync(() => root.render(createElement(TasksPage)));
    expect(host.querySelector('[data-testid="tasks-empty"]')?.textContent)
      .toContain("Quick questions stay in chat.");
  });
});

describe("TaskHeader and TaskBriefSheet", () => {
  it("shows task status, opens the brief sheet with steps, updates, and helpers, and resolves via PATCH", async () => {
    const chief = fixture.state.bots[0]!;
    const task = chief.tasks!.find((t) => t.threadId === "task-need")!;
    flushSync(() => root.render(createElement(TaskHeader, { bot: chief, task })));

    const header = host.querySelector('[data-testid="task-header"]')!;
    expect(header.textContent).toContain("Book Jakarta flight");
    expect(header.textContent).toContain("Needs input");
    expect(header.textContent).toContain("2 updates");

    flushSync(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="task-header-title"]')?.click();
    });
    await settle();

    const sheet = document.body.querySelector('[data-testid="task-brief-sheet"]')!;
    expect(sheet).toBeTruthy();
    expect(sheet.textContent).toContain("Comparing morning departures for Monday.");
    expect(sheet.textContent).toContain("What Chief is doing");
    expect(sheet.textContent).toContain("Confirm seat choice");
    expect(sheet.textContent).toContain("Decisions and updates");
    expect(sheet.textContent).toContain("Found 2 direct options under budget");
    expect(sheet.textContent).toContain("Helpers");
    expect(sheet.textContent).toContain("Scout");
    expect(sheet.textContent).toContain("Compare fares");

    const jobCallsBefore = fetchMock.mock.calls.filter(([url]) => String(url).includes("/job?since=0")).length;
    flushSync(() => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="task-brief-refresh"]')?.click();
    });
    await settle();
    const jobCallsAfter = fetchMock.mock.calls.filter(([url]) => String(url).includes("/job?since=0")).length;
    expect(jobCallsAfter).toBe(jobCallsBefore + 1);

    flushSync(() => {
      host.querySelector<HTMLButtonElement>('[data-testid="task-resolve-toggle"]')?.click();
    });
    await settle();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/bots/chief/tasks/task-need",
      expect.objectContaining({ method: "PATCH" }),
    );
  });
});

describe("Main chat task chip", () => {
  it("renders live task title and status from state and opens the task on click", () => {
    fixture.state = { ...fixture.state, activeView: "chat", selectedId: "chief" };
    const message: Message = {
      id: "m1",
      at: NOW,
      role: "bot",
      kind: "activity",
      from: { botId: "chief", name: "Chief", color: "green" },
      tool: { name: "Sent to Chief", ok: true },
      threadRef: { botId: "chief", threadId: "task-need", title: "Old title" },
    };
    flushSync(() => root.render(createElement(ThreadChip, { message })));
    const chip = host.querySelector<HTMLButtonElement>('[data-task-chip="task-need"]')!;
    expect(chip).toBeTruthy();
    expect(chip.textContent).toContain("Book Jakarta flight");
    expect(chip.textContent).toContain("Needs input");

    flushSync(() => chip.click());
    expect(fixture.dispatch).toHaveBeenCalledWith({
      type: "switchTask",
      botId: "chief",
      threadId: "task-need",
    });
  });
});
