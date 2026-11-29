// Local AppTriggerBroker for built-in Email accounts: persists trigger bindings in DATA_DIR (0600, atomic write,
// zod-parsed), manages IMAP IDLE connections through watch.ts, and serves long-poll events to AppTriggerManager.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import { EMAIL_SLUG } from "../../shared/email.ts";
import { writeFileAtomic } from "../atomic.ts";
import { BrokerError, type AppTriggerBroker, type BrokerEvent, type BrokerInventory, type BrokerTriggerType } from "../app-trigger-broker.ts";
import type { EmailGuard } from "./client.ts";
import type { EmailAccount } from "./store.ts";
import { createEmailWatcher, type EmailWatcherDeps, type WatchMailEvent } from "./watch.ts";

export const EMAIL_NEW_MESSAGE = "EMAIL_NEW_MESSAGE";
export const EMAIL_EVENT_BROKER_FILE = "email-event-broker.json";
const MAX_QUEUED_EVENTS = 500;
const POLL_BATCH_LIMIT = 50;

export const EMAIL_NEW_MESSAGE_TYPE: BrokerTriggerType = {
  slug: EMAIL_NEW_MESSAGE,
  toolkit: EMAIL_SLUG,
  name: "New email",
  description: "Fires when a new message arrives in your connected mailbox.",
  type: "instant",
  config: {
    type: "object",
    properties: {
      mailbox: { type: "string", description: "Mailbox folder to watch. Default INBOX.", default: "INBOX" },
      from: { type: "string", description: "Only emails whose sender contains this text." },
    },
  },
  payload: {
    type: "object",
    properties: {
      id: { type: "string" },
      from: { type: "string" },
      subject: { type: "string" },
      date: { type: "string" },
      preview: { type: "string" },
      mailbox: { type: "string" },
      account: { type: "string" },
      threadId: { type: "string" },
    },
  },
};

const triggerRecordSchema = z.object({
  triggerId: z.string().min(1).max(200),
  slug: z.literal(EMAIL_NEW_MESSAGE),
  connectedAccountId: z.string().min(1).max(320),
  mailbox: z.string().min(1).max(200),
  from: z.string().max(320).optional(),
  enabled: z.boolean(),
  createdAt: z.number().finite().nonnegative(),
});

const storeFileSchema = z.object({
  version: z.literal(1),
  lastSeq: z.number().int().nonnegative().default(0),
  triggers: z.array(triggerRecordSchema).default([]),
});

type TriggerRecord = z.infer<typeof triggerRecordSchema>;

export interface EmailEventBrokerDeps {
  dataDir: string;
  store: {
    list(): readonly EmailAccount[];
    get(address: string): EmailAccount | null;
  };
  guard: EmailGuard;
  connect?: EmailWatcherDeps["connect"];
  sleep?: EmailWatcherDeps["sleep"];
  now?: () => number;
  log?: (line: string) => void;
}

const sameAddress = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const sameMailbox = (a: string, b: string) =>
  (a.toLowerCase() === "inbox" && b.toLowerCase() === "inbox") || a === b;

export function createEmailEventBroker(deps: EmailEventBrokerDeps): AppTriggerBroker & {
  start(): void;
  stop(): Promise<void>;
  sync(): void;
  activeWatchCount(): number;
} {
  const file = join(deps.dataDir, EMAIL_EVENT_BROKER_FILE);
  const now = deps.now ?? Date.now;
  let triggers: TriggerRecord[] = [];
  let lastSeq = 0;
  let started = false;
  let eventsToday = { day: "", count: 0 };
  const queue: BrokerEvent[] = [];
  const waiters = new Set<() => void>();

  if (existsSync(file)) {
    try {
      const parsed = storeFileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
      triggers = parsed.triggers;
      lastSeq = parsed.lastSeq;
    } catch {
      console.warn(`email events: ignoring unreadable ${file}; starting fresh`);
    }
  }

  function save(): void {
    mkdirSync(dirname(file), { recursive: true });
    writeFileAtomic(file, `${JSON.stringify({ version: 1, lastSeq, triggers }, null, 2)}\n`, { mode: 0o600 });
  }

  function wakeWaiters(): void {
    for (const wake of waiters) wake();
    waiters.clear();
  }

  function enqueueEvent(event: Omit<BrokerEvent, "seq">): void {
    lastSeq += 1;
    const full: BrokerEvent = { seq: lastSeq, ...event };
    queue.push(full);
    if (queue.length > MAX_QUEUED_EVENTS) queue.splice(0, queue.length - MAX_QUEUED_EVENTS);
    const day = new Date(full.receivedAt).toISOString().slice(0, 10);
    eventsToday = eventsToday.day === day ? { day, count: eventsToday.count + 1 } : { day, count: 1 };
    save();
    wakeWaiters();
  }

  function onMessage(mail: WatchMailEvent): void {
    for (const trigger of triggers) {
      if (!trigger.enabled) continue;
      if (!sameAddress(trigger.connectedAccountId, mail.account)) continue;
      if (!sameMailbox(trigger.mailbox, mail.mailbox)) continue;
      if (mail.at > 0 && mail.at < trigger.createdAt) continue;
      if (trigger.from && !mail.from.toLowerCase().includes(trigger.from.toLowerCase())) continue;
      enqueueEvent({
        id: mail.id,
        kind: "message",
        triggerId: trigger.triggerId,
        receivedAt: now(),
        event: {
          id: mail.id,
          type: EMAIL_NEW_MESSAGE,
          data: {
            id: mail.id,
            from: mail.from,
            subject: mail.subject,
            date: mail.date,
            preview: mail.preview,
            mailbox: mail.mailbox,
            account: mail.account,
            threadId: mail.threadId,
          },
        },
      });
    }
  }

  function onAuthError(address: string): void {
    enqueueEvent({
      id: `auth_${randomUUID()}`,
      kind: "account_expired",
      triggerId: null,
      receivedAt: now(),
      event: { data: { connected_account_id: address } },
    });
  }

  const watcher = createEmailWatcher({
    guard: deps.guard,
    onMessage,
    onAuthError,
    ...(deps.connect ? { connect: deps.connect } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    now,
    ...(deps.log ? { log: deps.log } : {}),
  });

  function syncWatches(): void {
    if (!started) return;
    const targets = triggers
      .filter((trigger) => trigger.enabled)
      .flatMap((trigger) => {
        const account = deps.store.get(trigger.connectedAccountId);
        return account ? [{ account, mailbox: trigger.mailbox }] : [];
      });
    watcher.sync(targets);
  }

  function toConfig(trigger: TriggerRecord): Record<string, unknown> {
    return { mailbox: trigger.mailbox, ...(trigger.from ? { from: trigger.from } : {}) };
  }

  return {
    start(): void {
      if (started) return;
      started = true;
      syncWatches();
    },

    async stop(): Promise<void> {
      started = false;
      wakeWaiters();
      await watcher.stopAll();
    },

    sync(): void {
      syncWatches();
    },

    activeWatchCount(): number {
      return watcher.activeCount();
    },

    async triggerTypes(apps) {
      const result: Record<string, { types?: BrokerTriggerType[]; error?: string }> = {};
      for (const app of apps) {
        if (app.toLowerCase() === EMAIL_SLUG) result[EMAIL_SLUG] = { types: [EMAIL_NEW_MESSAGE_TYPE] };
      }
      return result;
    },

    async triggerType(slug) {
      return slug === EMAIL_NEW_MESSAGE ? EMAIL_NEW_MESSAGE_TYPE : null;
    },

    async create(input) {
      if (input.slug !== EMAIL_NEW_MESSAGE) throw new BrokerError(`${input.slug} is not supported by the built-in Email broker.`, 400);
      const account = deps.store.get(input.connectedAccountId);
      if (!account) throw new BrokerError(`Mailbox ${input.connectedAccountId} is not connected.`, 400);
      const mailbox = typeof input.config.mailbox === "string" && input.config.mailbox.trim() ? input.config.mailbox.trim() : "INBOX";
      const from = typeof input.config.from === "string" && input.config.from.trim() ? input.config.from.trim() : undefined;
      const existing = triggers.find((trigger) =>
        trigger.slug === EMAIL_NEW_MESSAGE
        && sameAddress(trigger.connectedAccountId, account.address)
        && sameMailbox(trigger.mailbox, mailbox)
        && (trigger.from ?? "") === (from ?? ""));
      if (existing) {
        existing.enabled = true;
        save();
        started = true;
        syncWatches();
        return { triggerId: existing.triggerId };
      }
      const record: TriggerRecord = {
        triggerId: `emtr_${randomUUID()}`,
        slug: EMAIL_NEW_MESSAGE,
        connectedAccountId: account.address,
        mailbox,
        ...(from ? { from } : {}),
        enabled: true,
        createdAt: now(),
      };
      triggers.push(record);
      save();
      started = true;
      syncWatches();
      return { triggerId: record.triggerId };
    },

    async setEnabled(triggerId, enabled) {
      const trigger = triggers.find((candidate) => candidate.triggerId === triggerId);
      if (!trigger) return;
      trigger.enabled = enabled;
      save();
      syncWatches();
    },

    async remove(triggerId) {
      const before = triggers.length;
      triggers = triggers.filter((candidate) => candidate.triggerId !== triggerId);
      if (triggers.length !== before) save();
      syncWatches();
    },

    async inventory(): Promise<BrokerInventory> {
      const today = new Date(now()).toISOString().slice(0, 10);
      return {
        triggers: triggers.map((trigger) => ({
          triggerId: trigger.triggerId,
          slug: trigger.slug,
          toolkit: EMAIL_SLUG,
          connectedAccountId: trigger.connectedAccountId,
          enabled: trigger.enabled,
          remote: { state: trigger.enabled ? "enabled" : "disabled", config: toConfig(trigger) },
          dropped: {},
        })),
        unbound: [],
        limits: { plan: "desktop", eventsPerDay: 0 },
        usage: { eventsToday: eventsToday.day === today ? eventsToday.count : 0 },
      };
    },

    async poll({ after, waitS, signal }) {
      if (after > lastSeq) lastSeq = after;
      const collect = () => queue.filter((event) => event.seq > after).slice(0, POLL_BATCH_LIMIT);
      let ready = collect();
      if (ready.length || waitS <= 0 || signal?.aborted) {
        return { events: ready, cursor: ready.at(-1)?.seq ?? Math.max(after, lastSeq) };
      }
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          waiters.delete(finish);
          clearTimeout(timer);
          signal?.removeEventListener("abort", finish);
          resolve();
        };
        waiters.add(finish);
        const timer = setTimeout(finish, waitS * 1000);
        timer.unref?.();
        signal?.addEventListener("abort", finish, { once: true });
      });
      ready = collect();
      return { events: ready, cursor: ready.at(-1)?.seq ?? Math.max(after, lastSeq) };
    },

    async testEvent(triggerId, data) {
      const trigger = triggers.find((candidate) => candidate.triggerId === triggerId);
      if (!trigger) throw new BrokerError("No such email trigger.", 404);
      const id = `test_${randomUUID()}`;
      enqueueEvent({
        id,
        kind: "test",
        triggerId,
        receivedAt: now(),
        event: { id, type: EMAIL_NEW_MESSAGE, data },
      });
    },
  };
}
