import { rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import { json, readBody } from "../harness/http.ts";
import { mainThread } from "../main-thread.ts";
import { requiredScope, serviceAllowed, type RequestAuth } from "../request-auth.ts";
import { Store, type BotRecord, type TaskRecord } from "../store.ts";
import { isTaskThread } from "../task-status.ts";
import { dispatchRoutes } from "./table.ts";
import { createTaskCreateRoutes } from "./task-create.ts";
import { createTaskRoutes, type TaskRouteDeps } from "./tasks.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };
const PERSON = { kind: "session", session: { id: "s1" }, via: "cookie", scopes: ["admin", "client"] } as unknown as RequestAuth;
const BOT_SHELL = { kind: "loopback", scopes: ["client"], trust: "service" } as RequestAuth;
const servers: Server[] = [];

beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function fixture(auth: RequestAuth) {
  const store = new Store(() => sonnet);
  const bot = store.createBot({ name: "Scout" });
  store.patchBot(bot.id, { defaultBot: {} });
  const sent: Array<{ botId: string; threadId: string; text: string }> = [];
  // Only what task routes touch; a route reaching for anything else throws.
  const deps = {
    store, desktopManaged: false, cloudHome: false, hostedWorkspace: false,
    mainChat: (botId: string) => ({ threadId: store.bot(botId)!.threadId, title: "Chat" }),
    phoneSecretSubmissions: { hasBot: () => false, hasThread: () => false },
    threadStarters: { set: () => {} },
    actorKey: () => "person",
    publicBot: (record: BotRecord) => ({ id: record.id }),
    wireTask: (task: TaskRecord) => ({ threadId: task.threadId, task: task.task, resolvedAt: task.resolvedAt, resolvedBy: task.resolvedBy, closedBy: task.closedBy }),
  } as unknown as TaskRouteDeps;
  const routes = [
    createTaskRoutes(deps),
    createTaskCreateRoutes({
      store,
      phoneSecretSubmissions: { hasBot: () => false },
      threadStarters: { set: () => {} },
      actorKey: () => "person",
      send: async (_auth, botId, threadId, text) => {
        sent.push({ botId, threadId, text });
        const message = store.appendMessage(threadId, { role: "user", kind: "text", text });
        store.setTaskAskedAt(botId, threadId, message.at);
        return { ok: true, threadId, message };
      },
    }),
  ];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody })) json(res, 404, {});
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const create = async (body: Record<string, unknown> = {}) => {
    const response = await fetch(`${base}/api/bots/${bot.id}/tasks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const patch = async (threadId: string, body: Record<string, unknown>, botId = bot.id) => {
    const response = await fetch(`${base}/api/bots/${botId}/tasks/${threadId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const createTask = async (body: Record<string, unknown>) => {
    const response = await fetch(`${base}/api/tasks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { store, bot, sent, create, patch, createTask };
}

describe("POST /api/bots/:id/tasks with one main chat", () => {
  it("refuses a person a new chat, names the main chat and keeps the bot's threads as they were", async () => {
    const { store, bot, create } = await fixture(PERSON);
    expect(await create()).toMatchObject({ status: 409, body: { code: "main_chat_only", mainThreadId: bot.threadId } });
    expect((await create()).body.error).toContain('main chat "Chat"');
    expect(store.tasks(bot.id).map((task) => task.threadId)).toEqual([bot.threadId]);
  });

  it("refuses a person a Quick asks thread too", async () => {
    const { store, bot, create } = await fixture(PERSON);
    expect(await create({ title: "Quick asks", select: false })).toMatchObject({ status: 409, body: { code: "main_chat_only" } });
    expect(store.tasks(bot.id)).toHaveLength(1);
  });

  it("still opens a thread for a caller that is not a person", async () => {
    const { store, bot, create } = await fixture(BOT_SHELL);
    expect((await create()).status).toBe(201);
    expect(store.tasks(bot.id)).toHaveLength(2);
  });
});

describe("PATCH /api/bots/:id/tasks/:tid resolvedAt", () => {
  it("sets and clears resolvedAt and resolvedBy on a task thread, and clears closedBy on reopen", async () => {
    const { store, bot, patch } = await fixture(PERSON);
    const task = store.createTask(bot.id, "Audit inbox", false, undefined, undefined, undefined, undefined, undefined, true)!;
    store.setTaskClosedBy(bot.id, task.threadId, { botId: bot.id, name: bot.name, at: 100 });

    const resolved = await patch(task.threadId, { resolvedAt: 1_700_000_000_000 });
    expect(resolved.status).toBe(200);
    expect(resolved.body.task).toMatchObject({ threadId: task.threadId, task: true, resolvedAt: 1_700_000_000_000, resolvedBy: "person" });

    const reopened = await patch(task.threadId, { resolvedAt: null });
    expect(reopened.status).toBe(200);
    expect(store.taskByThread(bot.id, task.threadId)?.resolvedAt).toBeUndefined();
    expect(store.taskByThread(bot.id, task.threadId)?.resolvedBy).toBeUndefined();
    expect(store.taskByThread(bot.id, task.threadId)?.closedBy).toBeUndefined();
  });

  it("refuses resolvedAt on non-task threads and invalid values with 400", async () => {
    const { store, bot, patch } = await fixture(PERSON);
    const plain = store.createTask(bot.id, "Older chat", false)!;
    expect((await patch(bot.threadId, { resolvedAt: 1_700_000_000_000 })).status).toBe(400);
    expect((await patch(plain.threadId, { resolvedAt: 1_700_000_000_000 })).status).toBe(400);
    const task = store.createTask(bot.id, "Deck", false, undefined, undefined, undefined, undefined, undefined, true)!;
    expect((await patch(task.threadId, { resolvedAt: -1 })).status).toBe(400);
    expect((await patch(task.threadId, { resolvedAt: "soon" })).status).toBe(400);
  });
});

describe("POST /api/tasks", () => {
  it("creates a non-selected task on the default bot, sends the first message, and does not move the main chat", async () => {
    const { store, bot, sent, createTask } = await fixture(PERSON);
    const mainBefore = bot.threadId;

    const created = await createTask({ text: "Prepare the Q4 deck", title: "Q4 deck" });
    expect(created.status).toBe(201);
    const threadId = String(created.body.threadId);
    expect(created.body).toEqual({ botId: bot.id, threadId });
    expect(threadId).not.toBe(mainBefore);
    expect(store.bot(bot.id)!.threadId).toBe(mainBefore);
    expect(store.taskByThread(bot.id, threadId)).toMatchObject({ task: true, title: "Q4 deck" });
    expect(sent).toEqual([{ botId: bot.id, threadId, text: "Prepare the Q4 deck" }]);

    const nonTasks = store.tasks(bot.id).filter((task) => !isTaskThread(task));
    expect(mainThread(nonTasks, store.bot(bot.id)!.mainThreadChoice ?? store.bot(bot.id)!.threadId)).toBe(mainBefore);
  });

  it("returns 400 on empty text, 404 on unknown bot, and 403 for service loopback", async () => {
    const { createTask } = await fixture(PERSON);
    expect((await createTask({ text: "   " })).status).toBe(400);
    expect((await createTask({ text: "Build report", botId: "missing-bot" })).status).toBe(404);

    const shell = await fixture(BOT_SHELL);
    expect((await shell.createTask({ text: "Not a person" })).status).toBe(403);
    expect(requiredScope("POST", "/api/tasks")).toBe("client");
    expect(serviceAllowed("POST", "/api/tasks")).toBe(false);
  });
});
