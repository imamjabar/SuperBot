import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appEventCatalog } from "../app-event-catalog.ts";
import { createAppTriggerHost } from "../app-trigger-host.ts";
import { AppTriggerManager } from "../app-triggers.ts";
import { openGuard } from "./client.ts";
import { createEmailEventBroker, EMAIL_EVENT_BROKER_FILE, EMAIL_NEW_MESSAGE } from "./event-broker.ts";
import type { ReadImapMessage } from "./reads.ts";
import { EmailStore, type EmailAccount } from "./store.ts";
import { createEmailWatcher, INITIAL_BACKOFF_MS, MAX_BACKOFF_MS, MAX_EVENTS_PER_WAKE, type WatchImapClient, type WatchMailEvent } from "./watch.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const account: EmailAccount = {
  address: "owner@selfhosted.example",
  username: "owner@selfhosted.example",
  password: "super-secret-imap-password",
  imap: { host: "imap.selfhosted.example", port: 993, secure: true },
  connectedAt: 1_000,
};

function makeFakeWatchClient(initial: ReadImapMessage[], uidValidity = 42n) {
  const emitter = new EventEmitter();
  const messages = [...initial];
  let closed = false;
  let loggedOut = false;

  const client: WatchImapClient = {
    get mailbox() {
      return { exists: messages.length, uidValidity };
    },
    async getMailboxLock() {
      return { release: () => {} };
    },
    async search(query) {
      const uidSpec = typeof query.uid === "string" ? query.uid : undefined;
      if (uidSpec) {
        const start = Number(uidSpec.split(":")[0]);
        const matching = messages.filter((msg) => msg.uid >= start).map((msg) => msg.uid);
        // Simulate RFC 3501 quirk where UID n:* returns the highest UID even if < n.
        if (!matching.length && messages.length) return [Math.max(...messages.map((msg) => msg.uid))];
        return matching;
      }
      return messages.map((msg) => msg.uid);
    },
    async *fetch(range) {
      const wanted = Array.isArray(range) ? new Set(range) : null;
      for (const msg of messages) {
        if (!wanted || wanted.has(msg.uid)) yield msg;
      }
    },
    on(event, listener) {
      emitter.on(event, listener as (...args: unknown[]) => void);
    },
    off(event, listener) {
      emitter.off(event, listener);
    },
    async logout() {
      loggedOut = true;
      closed = true;
    },
    close() {
      closed = true;
    },
  };

  return {
    client,
    isClosed: () => closed || loggedOut,
    listening: () => emitter.listenerCount("exists") > 0,
    push(...incoming: ReadImapMessage[]) {
      const prevCount = messages.length;
      messages.push(...incoming);
      emitter.emit("exists", { path: "INBOX", count: messages.length, prevCount });
    },
    emitExists() {
      emitter.emit("exists", { path: "INBOX", count: messages.length, prevCount: messages.length });
    },
    drop() {
      emitter.emit("close");
    },
  };
}

const mail = (uid: number, from: string, subject: string, body: string, at: number): ReadImapMessage => ({
  uid,
  envelope: {
    from: [{ address: from }],
    subject,
    date: new Date(at),
    messageId: `<m${uid}@x.test>`,
  },
  internalDate: new Date(at),
  headers: Buffer.from(`Message-ID: <m${uid}@x.test>\r\n`),
  source: Buffer.from(`Content-Type: text/plain\r\n\r\n${body}`),
});

describe("IMAP IDLE email watcher", () => {
  it("skips backlog on start, dedupes by UID, caps at 20 events per wake, and closes when last target leaves", async () => {
    const base = Date.parse("2026-11-28T12:00:00Z");
    const fake = makeFakeWatchClient([
      mail(1, "old@x.test", "Backlog 1", "old body", base - 60_000),
      mail(2, "old@x.test", "Backlog 2", "old body 2", base - 30_000),
    ]);
    const events: WatchMailEvent[] = [];
    const logs: string[] = [];
    const watcher = createEmailWatcher({
      guard: openGuard,
      onMessage: (event) => events.push(event),
      connect: async () => fake.client,
      log: (line) => logs.push(line),
      now: () => base,
    });

    watcher.sync([{ account, mailbox: "INBOX" }]);
    await vi.waitFor(() => expect(fake.listening()).toBe(true));
    expect(events).toEqual([]);

    fake.push(mail(3, "ada@x.test", "New order", "b".repeat(400), base + 1_000));
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]).toMatchObject({ uid: 3, from: "ada@x.test", subject: "New order", mailbox: "INBOX" });
    expect(events[0]!.preview.length).toBe(300);

    // Repeating exists without new UIDs emits nothing (dedupe).
    fake.emitExists();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toHaveLength(1);

    // A burst of 25 messages in one wake emits at most 20.
    const burst = Array.from({ length: 25 }, (_, i) => mail(10 + i, "burst@x.test", `Burst ${i}`, "body", base + 2_000 + i));
    fake.push(...burst);
    await vi.waitFor(() => expect(events).toHaveLength(1 + MAX_EVENTS_PER_WAKE));

    // Removing the last target closes the connection.
    watcher.sync([]);
    await vi.waitFor(() => expect(fake.isClosed()).toBe(true));
    expect(watcher.activeCount()).toBe(0);
    expect(logs.join("\n")).not.toContain(account.password);
  });

  it("reconnects with exponential backoff starting at 5s doubling up to 5m without logging passwords", async () => {
    const delays: number[] = [];
    const logs: string[] = [];
    let attempts = 0;
    const watcher = createEmailWatcher({
      guard: openGuard,
      onMessage: () => {},
      connect: async () => {
        attempts += 1;
        throw new Error(`network down ${account.password}`);
      },
      sleep: async (ms, signal) => {
        delays.push(ms);
        if (delays.length >= 8) {
          watcher.sync([]);
          return;
        }
        if (!signal.aborted) await Promise.resolve();
      },
      log: (line) => logs.push(line),
    });

    watcher.sync([{ account, mailbox: "INBOX" }]);
    await vi.waitFor(() => expect(delays.length).toBeGreaterThanOrEqual(8));
    await watcher.stopAll();
    expect(attempts).toBeGreaterThanOrEqual(8);
    expect(delays.slice(0, 8)).toEqual([
      INITIAL_BACKOFF_MS,
      10_000,
      20_000,
      40_000,
      80_000,
      160_000,
      MAX_BACKOFF_MS,
      MAX_BACKOFF_MS,
    ]);
    expect(logs.join("\n")).not.toContain(account.password);
  });
});

describe("local email AppTriggerBroker + AppTriggerManager", () => {
  it("enqueues a routine run via enqueueWebhook on new mail, skips backlog, persists 0600, and closes watch on remove", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-email-broker-"));
    dirs.push(dir);
    const store = new EmailStore(dir);
    store.put(account);
    let now = Date.parse("2026-11-28T14:00:00Z");
    const fake = makeFakeWatchClient([
      mail(1, "old@x.test", "Before trigger", "old", now - 60_000),
    ]);
    const broker = createEmailEventBroker({
      dataDir: dir,
      store,
      guard: openGuard,
      connect: async () => fake.client,
      now: () => now,
    });

    const enqueued: Array<{ webhookId: string; deliveryId: string; prompt: string; eventSource: string }> = [];
    const receipts = new Map<string, { id: string }>();
    const manager = new AppTriggerManager({
      file: join(dir, "app-triggers.json"),
      broker,
      service: () => ({ available: true }),
      connectedApps: async () => ({ email: { connected: true, accounts: [{ id: account.address, alias: account.address, status: "ACTIVE" }] } }),
      botState: () => "ready",
      now: () => now,
      runs: {
        enqueue: (input) => {
          const run = { id: `run-${enqueued.length + 1}` };
          enqueued.push(input);
          receipts.set(`${input.webhookId}:${input.deliveryId}`, run);
          return run;
        },
        merge: () => null,
        receipt: (triggerId, eventId) => receipts.get(`${triggerId}:${eventId}`) ?? null,
        pending: () => 0,
        cancelQueued: () => {},
      },
    });

    const trigger = await manager.create({
      botId: "chief",
      name: "Inbox alerts",
      prompt: "Summarize new mail.",
      app: "email",
      event: EMAIL_NEW_MESSAGE,
      config: { mailbox: "INBOX", from: "acme.test" },
    });
    expect(trigger.remote.state).toBe("active");
    const brokerFile = join(dir, EMAIL_EVENT_BROKER_FILE);
    expect(JSON.parse(readFileSync(brokerFile, "utf8")).triggers).toHaveLength(1);
    if (process.platform !== "win32") expect(statSync(brokerFile).mode & 0o077).toBe(0);

    // Wait for initial high-water sync, then deliver a non-matching and a matching message.
    await vi.waitFor(() => expect(fake.listening()).toBe(true));
    now += 5_000;
    fake.push(
      mail(2, "other@nope.test", "Ignored", "noise", now),
      mail(3, "billing@acme.test", "Invoice #42", "Please pay $10.", now + 100),
    );

    const poll = await manager.pollOnce(undefined, 2);
    expect(poll).toBe(1);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]).toMatchObject({ webhookId: trigger.id, eventSource: "app" });
    expect(enqueued[0]!.prompt).toContain("Invoice #42");
    expect(enqueued[0]!.prompt).toContain("UNTRUSTED APP EVENT DATA");

    // testEvent flows through poll as well.
    await manager.runNow(trigger.id);
    expect(await manager.pollOnce(undefined, 1)).toBe(1);
    expect(enqueued).toHaveLength(2);

    // Removing the last trigger stops the IMAP connection.
    await manager.remove(trigger.id);
    await vi.waitFor(() => expect(fake.isClosed()).toBe(true));
    expect((await broker.inventory()).triggers).toEqual([]);
    await broker.stop();
  });

  it("wires built-in email into AppTriggerHost service, connectedApps, and appEventCatalog", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-email-host-trigger-"));
    dirs.push(dir);
    const store = new EmailStore(dir);
    const host = createAppTriggerHost({
      file: join(dir, "app-triggers.json"),
      dataDir: dir,
      email: { store, guard: openGuard },
      store: {
        bot: () => ({ id: "chief", name: "Chief", color: "blue" }),
        messagesFor: () => [],
        appendMessage: () => ({ id: "m1" }),
        patchMessage: () => {},
      },
      connectionMode: () => "unavailable",
      connectedApps: async () => ({}),
      routines: () => ({} as never),
      webhooks: { list: () => [] } as never,
      webhookBase: () => "http://127.0.0.1:8799",
      botState: () => "ready",
      timeZone: () => "UTC",
      visibleBot: () => true,
      emit: () => {},
      audit: () => {},
    });

    expect(host.manager.service().available).toBe(false);
    store.put(account);
    expect(host.manager.service().available).toBe(true);

    const broker = createEmailEventBroker({ dataDir: dir, store, guard: openGuard });
    const catalog = await appEventCatalog({
      broker,
      connected: { email: { connected: true, accounts: [{ id: account.address, alias: account.address, status: "ACTIVE" }] } },
      bot: {},
    });
    expect(catalog.apps).toHaveLength(1);
    expect(catalog.apps[0]).toMatchObject({
      app: "email",
      name: "Email",
      accounts: [{ id: account.address, alias: account.address }],
    });
    expect(catalog.apps[0]!.events.map((e) => e.event)).toEqual([EMAIL_NEW_MESSAGE]);
  });
});
