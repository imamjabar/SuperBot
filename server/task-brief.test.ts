import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { availableTools, catalogProfileFromEnv } from "./drivers/agents-catalog.ts";
import { createInternalTaskBriefRoute } from "./routes/internal-task-brief.ts";
import { Store } from "./store.ts";
import { applyTaskBriefPatch, prependTaskUpdate } from "./task-brief.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };

beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

describe("applyTaskBriefPatch", () => {
  it("writes summary, replaces steps, and prepends updates capped at 30 newest first", () => {
    const first = applyTaskBriefPatch(undefined, {
      summary: "Drafting the Q4 board deck in English.",
      steps: [
        { title: "Gather metrics", state: "done" },
        { title: "Confirm revenue split", detail: "Waiting on CFO numbers", state: "waiting" },
        { title: "Build slides", state: "pending" },
      ],
      update: "Pulled Q1-Q3 numbers from Stripe.",
    }, 1_000);
    expect(first).toEqual({
      ok: true,
      brief: {
        summary: "Drafting the Q4 board deck in English.",
        steps: [
          { title: "Gather metrics", state: "done" },
          { title: "Confirm revenue split", detail: "Waiting on CFO numbers", state: "waiting" },
          { title: "Build slides", state: "pending" },
        ],
        updates: [{ text: "Pulled Q1-Q3 numbers from Stripe.", at: 1_000 }],
        updatedAt: 1_000,
      },
    });
    if (!first.ok) return;

    const second = applyTaskBriefPatch(first.brief, {
      steps: [{ title: "Build slides", state: "active" }],
    }, 2_000);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.brief.summary).toBe("Drafting the Q4 board deck in English.");
    expect(second.brief.steps).toEqual([{ title: "Build slides", state: "active" }]);
    expect(second.brief.updates).toEqual([{ text: "Pulled Q1-Q3 numbers from Stripe.", at: 1_000 }]);

    let current = second.brief;
    for (let i = 1; i <= 35; i += 1) {
      const next = applyTaskBriefPatch(current, { update: `Update #${i}` }, 2_000 + i);
      expect(next.ok).toBe(true);
      if (next.ok) current = next.brief;
    }
    expect(current.updates).toHaveLength(30);
    expect(current.updates![0]).toEqual({ text: "Update #35", at: 2_035 });
    expect(current.updates![29]).toEqual({ text: "Update #6", at: 2_006 });
  });

  it("enforces field limits and rejects invalid payloads", () => {
    expect(applyTaskBriefPatch(undefined, {}, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { summary: "   " }, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { summary: "x".repeat(401) }, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { summary: "x".repeat(400) }, 1)).toMatchObject({ ok: true });

    const thirteenSteps = Array.from({ length: 13 }, (_, i) => ({ title: `Step ${i}`, state: "pending" }));
    expect(applyTaskBriefPatch(undefined, { steps: thirteenSteps }, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { steps: thirteenSteps.slice(0, 12) }, 1)).toMatchObject({ ok: true });
    expect(applyTaskBriefPatch(undefined, { steps: [{ title: "x".repeat(121), state: "active" }] }, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { steps: [{ title: "Step", detail: "x".repeat(301), state: "active" }] }, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { steps: [{ title: "Step", state: "blocked" }] }, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { update: "x".repeat(301) }, 1)).toMatchObject({ ok: false, status: 400 });
    expect(applyTaskBriefPatch(undefined, { update: "x".repeat(300) }, 1)).toMatchObject({ ok: true });
  });

  it("clips long progress text to 300 chars and caps at 30 updates", () => {
    const brief = prependTaskUpdate(undefined, "a".repeat(450), 500);
    expect(brief?.updates).toEqual([{ text: "a".repeat(300), at: 500 }]);
  });
});

describe("POST /api/internal/threads/brief", () => {
  async function callBrief(store: Store, botId: string, threadId: string, body: unknown, ownsThread = true) {
    let status = 0;
    let payload: Record<string, unknown> = {};
    const route = createInternalTaskBriefRoute({
      store,
      botId,
      threadId,
      ownsThread: () => ownsThread,
      readBody: async () => body as Record<string, unknown>,
      now: () => 5_000,
    });
    await route({
      res: {},
      path: "/api/internal/threads/brief",
      method: "POST",
      json: (_res: unknown, code: number, data: Record<string, unknown>) => { status = code; payload = data; },
    } as never);
    return { status, body: payload };
  }

  it("updates a task thread brief and emits a bot change event", async () => {
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Scout" });
    const task = store.createTask(bot.id, "Q4 deck", false, undefined, undefined, undefined, undefined, undefined, true)!;
    const events: Array<{ type: string; botId?: string }> = [];
    store.onChange((event) => events.push(event as { type: string; botId?: string }));

    const result = await callBrief(store, bot.id, task.threadId, {
      summary: "Building the Q4 deck.",
      steps: [{ title: "Outline", state: "active" }],
      update: "Started outline.",
    });

    expect(result.status).toBe(200);
    expect(store.taskByThread(bot.id, task.threadId)?.brief).toEqual({
      summary: "Building the Q4 deck.",
      steps: [{ title: "Outline", state: "active" }],
      updates: [{ text: "Started outline.", at: 5_000 }],
      updatedAt: 5_000,
    });
    expect(events.some((event) => event.type === "bot" && event.botId === bot.id)).toBe(true);
  });

  it("refuses main-chat and non-task threads with 409, and unowned threads with 403", async () => {
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Scout" });
    const plain = store.createTask(bot.id, "Other chat", false)!;

    expect((await callBrief(store, bot.id, bot.threadId, { summary: "Nope" })).status).toBe(409);
    expect((await callBrief(store, bot.id, plain.threadId, { summary: "Nope" })).status).toBe(409);
    expect((await callBrief(store, bot.id, bot.threadId, { summary: "Nope" }, false)).status).toBe(403);
  });
});

describe("update_task tool visibility", () => {
  it("is offered only when OMB_TASK_THREAD=1", () => {
    const onTask = availableTools(catalogProfileFromEnv({ OMB_TASK_THREAD: "1" })).map((tool) => tool.name);
    const onMain = availableTools(catalogProfileFromEnv({})).map((tool) => tool.name);
    expect(onTask).toContain("update_task");
    expect(onMain).not.toContain("update_task");
  });
});
