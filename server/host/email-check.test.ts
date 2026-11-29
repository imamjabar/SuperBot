import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { AppConfig } from "../config.ts";
import type { EmailHeader, ReadSession } from "../connected-reads.ts";
import { openGuard } from "../email/client.ts";
import { EmailStore, type EmailAccount } from "../email/store.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createEmailCheckRoutes } from "../routes/email-check.ts";
import { RoutineManager, type RoutineRun } from "../routines.ts";
import { addServerLinePacks } from "../server-lines.ts";
import { Store } from "../store.ts";
import { lastWeekStats } from "./email-check.ts";
import { createProactive, WATCH_NAME } from "./proactive.ts";

const ownerAuth: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const guestAuth: RequestAuth = { kind: "loopback", scopes: ["client"], trust: "service" };
const DAY_MS = 24 * 60 * 60 * 1_000;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const builtInAccount: EmailAccount = {
  address: "owner@selfhosted.example",
  username: "owner@selfhosted.example",
  password: "fake-password",
  imap: { host: "imap.selfhosted.example", port: 993, secure: true },
  connectedAt: 1_000,
};

function setup(options: {
  team?: boolean;
  composioConfigured?: boolean;
  composioServices?: Record<string, { connected: boolean }>;
  builtInEmail?: boolean;
  builtInInbox?: EmailHeader[];
  now?: () => number;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omb-email-check-"));
  dirs.push(dir);
  const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
  const chief = store.createBot({ name: "Chief" });
  store.setChiefOfStaff(chief.id);
  const emailStore = new EmailStore(dir);
  if (options.builtInEmail) emailStore.put(builtInAccount);
  let busy = false;
  let nowMs = options.now ? options.now() : 1_700_000_000_000;
  const now = options.now ?? (() => nowMs);
  let routines: RoutineManager | null = null;
  const ownedIds: string[] = [];

  const builtInSession = (acc: EmailAccount): ReadSession => ({
    async events() { throw new Error("no calendar"); },
    async commits() { throw new Error("no github"); },
    async address() { return acc.address; },
    async emails() { return { emails: options.builtInInbox ?? [], more: false }; },
    async message() { return null; },
    async thread() { return []; },
    async close() {},
  });

  const make = () => createProactive({
    store,
    cfg: {} as AppConfig,
    dataDir: dir,
    team: options.team ?? false,
    routines: () => routines,
    composio: {
      configured: () => options.composioConfigured ?? false,
      connectedServices: async () => options.composioServices ?? {},
      relayMcp: async () => ({ status: 200, bytes: new TextEncoder().encode("{}"), transportSessionId: "s" }),
    },
    email: { store: emailStore, guard: openGuard, session: builtInSession },
    registry: { get: () => ({ driverKind: "claudeAgent", adapter: {} as never }) },
    mainThread: (botId) => store.bot(botId)?.threadId,
    threadBusy: () => busy,
    notify: () => {},
    engineName: () => "Claude",
    needsYou: () => [],
    hostTimeZone: () => "UTC",
    decide: () => {},
    stale: () => false,
    release: () => {},
    owned: (routine) => { ownedIds.push(routine.id); },
    now,
  });

  let proactive = make();
  routines = new RoutineManager({
    file: join(dir, "routines.json"),
    botState: () => "ready",
    createTask: () => ({ threadId: "t" }),
    startTurn: async () => {},
    checks: proactive.checks,
    now,
  });
  const thread = () => store.bot(chief.id)!.threadId;
  const suggestionCards = () => store.messagesFor(thread()).filter((m) => m.setupSuggestion?.kind === "emailCheck");
  return {
    store,
    chief,
    emailStore,
    ownedIds,
    thread,
    suggestionCards,
    routines: () => routines!,
    get proactive() { return proactive; },
    restart: () => { proactive = make(); },
    setBusy: (value: boolean) => { busy = value; },
    advance: (ms: number) => { nowMs += ms; },
    now,
  };
}

describe("scheduled email check setting", () => {
  it("starts off by default and is never auto-created for built-in Email", () => {
    const s = setup({ builtInEmail: true });
    expect(s.proactive.ensureWatch()).toBeNull();
    expect(s.routines().listRoutines()).toEqual([]);
    expect(s.proactive.emailCheck.status()).toEqual({
      enabled: false,
      everyMinutes: 30,
      account: builtInAccount.address,
      lastWeek: { checks: 0, aiRuns: 0, costUsd: null },
    });
  });

  it("turning it ON creates one briefing routine with mail+runs (and calendar only when Composio Calendar is connected)", async () => {
    const mailOnly = setup({ builtInEmail: true });
    const res = await mailOnly.proactive.emailCheck.update({ enabled: true, everyMinutes: 30 });
    expect(res.ok).toBe(true);
    const list = mailOnly.routines().listRoutines();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      name: WATCH_NAME,
      botId: mailOnly.chief.id,
      enabled: true,
      checks: ["mail", "runs"],
      access: "read-and-draft",
      deliver: "brief",
      schedule: { type: "interval", everyMinutes: 30 },
    });
    expect(mailOnly.ownedIds).toEqual([list[0]!.id]);

    const withCal = setup({
      builtInEmail: true,
      composioConfigured: true,
      composioServices: { googlecalendar: { connected: true } },
    });
    const res2 = await withCal.proactive.emailCheck.update({ enabled: true, everyMinutes: 60 });
    expect(res2.ok).toBe(true);
    expect(withCal.routines().listRoutines()[0]).toMatchObject({
      checks: ["calendar", "mail", "runs"],
      access: "read-and-draft",
      deliver: "brief",
      schedule: { type: "interval", everyMinutes: 60 },
    });
  });

  it("turning it OFF pauses the routine without deleting it, preserves edits, and interval changes update the schedule", async () => {
    const s = setup({ builtInEmail: true });
    await s.proactive.emailCheck.update({ enabled: true, everyMinutes: 30 });
    const created = s.routines().listRoutines()[0]!;
    s.routines().update(created.id, { name: "My inbox watch", prompt: "Custom instructions" });

    const off = await s.proactive.emailCheck.update({ enabled: false });
    expect(off.ok && off.status.enabled).toBe(false);
    expect(s.routines().listRoutines()).toHaveLength(1);
    expect(s.routines().listRoutines()[0]).toMatchObject({
      id: created.id,
      name: "My inbox watch",
      prompt: "Custom instructions",
      enabled: false,
    });

    const intervalChange = await s.proactive.emailCheck.update({ everyMinutes: 120 });
    expect(intervalChange.ok && intervalChange.status).toMatchObject({ enabled: false, everyMinutes: 120 });
    expect(s.routines().listRoutines()[0]!.schedule).toMatchObject({ type: "interval", everyMinutes: 120 });

    const onAgain = await s.proactive.emailCheck.update({ enabled: true });
    expect(onAgain.ok && onAgain.status).toMatchObject({ enabled: true, everyMinutes: 120 });
    expect(s.routines().listRoutines()).toHaveLength(1);
    expect(s.routines().listRoutines()[0]).toMatchObject({
      id: created.id,
      name: "My inbox watch",
      prompt: "Custom instructions",
      enabled: true,
      schedule: { type: "interval", everyMinutes: 120 },
    });
  });

  it("reads OFF when the routine is paused or deleted in Routines", async () => {
    const s = setup({ builtInEmail: true });
    await s.proactive.emailCheck.update({ enabled: true, everyMinutes: 15 });
    const routine = s.routines().listRoutines()[0]!;
    expect(s.proactive.emailCheck.status()).toMatchObject({ enabled: true, everyMinutes: 15 });

    s.routines().update(routine.id, { enabled: false });
    expect(s.proactive.emailCheck.status()).toMatchObject({ enabled: false, everyMinutes: 15 });

    s.routines().remove(routine.id);
    expect(s.proactive.emailCheck.status()).toMatchObject({ enabled: false, everyMinutes: 15 });
  });
});

describe("one-time scheduled email check suggestion", () => {
  it("is posted once via serverLine when built-in Email is connected, never repeated across restarts", () => {
    addServerLinePacks({
      id: { "server.emailCheckSuggestion.text": "Saya bisa memeriksa email kamu setiap 30 menit." },
    });
    const s = setup({ builtInEmail: true });
    s.setBusy(true);
    expect(s.proactive.ensureWatch()).toBeNull();
    expect(s.suggestionCards()).toEqual([]);

    s.setBusy(false);
    expect(s.proactive.ensureWatch()).toBeNull();
    expect(s.suggestionCards()).toHaveLength(1);
    expect(s.suggestionCards()[0]).toMatchObject({
      role: "bot",
      kind: "text",
      text: "I can check your email every 30 minutes and tell you when something needs you. Checks without new mail don't use AI; reading new mail does. Turn it on?",
      setupSuggestion: { kind: "emailCheck" },
    });
    expect(s.store.taskByThread(s.chief.id, s.thread())?.unread).toBe(true);

    expect(s.proactive.ensureWatch()).toBeNull();
    s.restart();
    expect(s.proactive.ensureWatch()).toBeNull();
    expect(s.suggestionCards()).toHaveLength(1);
    expect(s.routines().listRoutines()).toEqual([]);
  });

  it("Not now is remembered forever while the setting remains usable", async () => {
    const s = setup({ builtInEmail: true });
    s.proactive.ensureWatch();
    const card = s.suggestionCards()[0]!;

    const refused = await s.proactive.emailCheck.answerSuggestion(s.thread(), card.id, "notNow", guestAuth);
    expect(refused).toEqual({ outcome: "refused" });

    const kept = await s.proactive.emailCheck.answerSuggestion(s.thread(), card.id, "notNow", ownerAuth);
    expect(kept).toEqual({ outcome: "kept" });
    expect(s.suggestionCards()[0]!.setupSuggestion).toEqual({ kind: "emailCheck", answer: "notNow" });
    expect(s.routines().listRoutines()).toEqual([]);

    s.restart();
    s.proactive.ensureWatch();
    expect(s.suggestionCards()).toHaveLength(1);

    const enabledLater = await s.proactive.emailCheck.update({ enabled: true, everyMinutes: 60 });
    expect(enabledLater.ok && enabledLater.status.enabled).toBe(true);
    expect(s.routines().listRoutines()).toHaveLength(1);
  });

  it("Turn on enables the setting at 30 minutes and marks the suggestion enabled", async () => {
    const s = setup({ builtInEmail: true });
    s.proactive.ensureWatch();
    const card = s.suggestionCards()[0]!;

    const result = await s.proactive.emailCheck.answerSuggestion(s.thread(), card.id, "enable", ownerAuth);
    expect(result.outcome).toBe("kept");
    expect(s.suggestionCards()[0]!.setupSuggestion).toEqual({ kind: "emailCheck", answer: "enabled" });
    expect(s.routines().listRoutines()).toHaveLength(1);
    expect(s.routines().listRoutines()[0]).toMatchObject({
      enabled: true,
      checks: ["mail", "runs"],
      access: "read-and-draft",
      deliver: "brief",
      schedule: { type: "interval", everyMinutes: 30 },
    });
  });

  it("is never posted once the setting has been turned on, and never on a team workspace", async () => {
    const personal = setup({ builtInEmail: true });
    await personal.proactive.emailCheck.update({ enabled: true, everyMinutes: 30 });
    await personal.proactive.emailCheck.update({ enabled: false });
    personal.routines().remove(personal.routines().listRoutines()[0]!.id);
    personal.proactive.ensureWatch();
    expect(personal.suggestionCards()).toEqual([]);

    const team = setup({ team: true, builtInEmail: true });
    expect(team.proactive.ensureWatch()).toBeNull();
    expect(team.suggestionCards()).toEqual([]);
    const denied = await team.proactive.emailCheck.update({ enabled: true });
    expect(denied.ok).toBe(false);
    expect(team.routines().listRoutines()).toEqual([]);
  });
});

describe("last-7-days counts and cost math", () => {
  it("counts checks without AI separately from AI runs and sums only priced runs in the last 7 days", () => {
    const now = 1_700_000_000_000;
    const mkRun = (partial: Partial<RoutineRun>): RoutineRun => ({
      id: "run-1",
      routineId: "r1",
      routineName: WATCH_NAME,
      target: "bot",
      botId: "b1",
      runOn: "maus",
      scheduledFor: now - DAY_MS,
      status: "completed",
      manual: false,
      createdAt: now - DAY_MS,
      ...partial,
    });

    const runs: RoutineRun[] = [
      mkRun({ id: "r-priced-1", startedAt: now - 2 * DAY_MS, finishedAt: now - 2 * DAY_MS + 5_000, cost: 0.05 }),
      mkRun({ id: "r-priced-2", startedAt: now - DAY_MS, finishedAt: now - DAY_MS + 5_000, cost: 0.07 }),
      mkRun({ id: "r-unpriced", startedAt: now - 3 * DAY_MS, finishedAt: now - 3 * DAY_MS + 5_000, cost: null }),
      mkRun({ id: "r-quiet", report: { state: "quiet" }, finishedAt: now - 1_000 }),
      mkRun({ id: "r-skipped", status: "skipped", finishedAt: now - 2_000 }),
      mkRun({ id: "r-old", startedAt: now - 8 * DAY_MS, finishedAt: now - 8 * DAY_MS + 5_000, cost: 9.99 }),
      mkRun({ id: "r-other", routineId: "r2", startedAt: now - 1_000, finishedAt: now - 500, cost: 5.0 }),
    ];

    expect(lastWeekStats({ routineId: "r1", runs, checkCount: () => 96, now })).toEqual({
      checks: 96,
      aiRuns: 3,
      costUsd: 0.12,
    });

    const unpricedOnly = [mkRun({ id: "u1", startedAt: now - 1_000, finishedAt: now - 500, cost: null })];
    expect(lastWeekStats({ routineId: "r1", runs: unpricedOnly, checkCount: () => 12, now })).toEqual({
      checks: 12,
      aiRuns: 1,
      costUsd: null,
    });
  });

  it("records check timestamps in routine-checks and prunes entries older than 7 days", async () => {
    const s = setup({ builtInEmail: true });
    await s.proactive.emailCheck.update({ enabled: true, everyMinutes: 30 });
    const routine = s.routines().listRoutines()[0]!;

    await s.proactive.checks.check(routine, { manual: false });
    s.advance(30 * 60_000);
    await s.proactive.checks.check(routine, { manual: false });
    expect(s.proactive.emailCheck.status().lastWeek).toEqual({ checks: 2, aiRuns: 0, costUsd: null });

    s.advance(8 * DAY_MS);
    await s.proactive.checks.check(routine, { manual: false });
    expect(s.proactive.emailCheck.status().lastWeek).toEqual({ checks: 1, aiRuns: 0, costUsd: null });
  });
});

describe("email-check routes", () => {
  it("enforces owner/admin auth and validates payloads", async () => {
    const s = setup({ builtInEmail: true });
    s.proactive.ensureWatch();
    const card = s.suggestionCards()[0]!;
    const route = createEmailCheckRoutes(s.proactive.emailCheck);

    const call = async (method: string, path: string, auth: RequestAuth, body?: unknown) => {
      let status = 0;
      let payload: unknown;
      const headers: Record<string, string> = {};
      await route({
        req: {} as never,
        res: { setHeader: (k: string, v: string) => { headers[k] = v; } } as never,
        url: new URL(`http://127.0.0.1${path}`),
        path,
        method,
        auth,
        json: (_res: unknown, code: number, data: unknown) => { status = code; payload = data; },
        readBody: async () => body,
      } as never);
      return { status, payload, headers };
    };

    expect((await call("GET", "/api/email-check", guestAuth)).status).toBe(403);
    expect((await call("GET", "/api/email-check", ownerAuth)).status).toBe(200);
    expect((await call("PUT", "/api/email-check", ownerAuth, { everyMinutes: 45 })).status).toBe(400);

    const enabled = await call("PUT", "/api/email-check", ownerAuth, { enabled: true, everyMinutes: 15 });
    expect(enabled.status).toBe(200);
    expect(enabled.payload).toMatchObject({ enabled: true, everyMinutes: 15, account: builtInAccount.address });
    expect(enabled.headers["Cache-Control"]).toBe("no-store");

    expect((await call("POST", "/api/email-check/suggestion", guestAuth, { threadId: s.thread(), messageId: card.id, action: "notNow" })).status).toBe(403);
    expect((await call("POST", "/api/email-check/suggestion", ownerAuth, { threadId: s.thread(), messageId: "missing", action: "notNow" })).status).toBe(404);
    expect((await call("POST", "/api/email-check/suggestion", ownerAuth, { threadId: s.thread(), messageId: card.id, action: "notNow" })).status).toBe(200);
  });
});
