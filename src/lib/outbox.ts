import { useSyncExternalStore } from "react";
import type { Attachment } from "./composer-attachments.ts";
import { setFailedSendBackend, type ComposerSendTarget } from "./drafts.ts";

export type OutboxTarget = ComposerSendTarget;

export type OutboxStatus = "waiting" | "sending" | "failed";

export interface OutboxEntry {
  id: string;
  sendId: string;
  draftId: string;
  threadId: string;
  target?: OutboxTarget;
  text: string;
  requestText: string;
  attachments: Attachment[];
  replyToId?: string;
  channelMode?: "chat" | "goal";
  mentions?: string[];
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  status: OutboxStatus;
  lastError?: string;
}

export interface OutboxEnqueueInput {
  sendId: string;
  draftId: string;
  threadId: string;
  target?: OutboxTarget;
  text: string;
  requestText: string;
  attachments?: readonly Attachment[];
  replyToId?: string;
  channelMode?: "chat" | "goal";
  mentions?: string[];
  initialAttempts?: number;
  lastError?: string;
}

export const OUTBOX_DB_NAME = "superbot-outbox";
export const OUTBOX_STORE_NAME = "entries";
export const OUTBOX_MAX_ATTEMPTS = 6;
export const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const OUTBOX_BASE_BACKOFF_MS = 2_000;
export const OUTBOX_MAX_BACKOFF_MS = 5 * 60 * 1_000;

export function outboxBackoffMs(attempts: number): number {
  const step = Math.max(0, attempts - 1);
  return Math.min(OUTBOX_MAX_BACKOFF_MS, OUTBOX_BASE_BACKOFF_MS * 2 ** Math.min(step, 10));
}

export function shouldGiveUpOutbox(
  entry: Pick<OutboxEntry, "createdAt" | "attempts">,
  now: number,
): boolean {
  return entry.attempts >= OUTBOX_MAX_ATTEMPTS || now - entry.createdAt >= OUTBOX_MAX_AGE_MS;
}

export function isRetryableSendError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; status?: unknown };
  if (candidate.name === "AbortError") return false;
  if (typeof candidate.status === "number") {
    return candidate.status === 408 || candidate.status === 425 || candidate.status === 429 || candidate.status >= 500;
  }
  return candidate.name === "TimeoutError" || error instanceof TypeError;
}

export function durableOutboxAttachments(attachments: readonly Attachment[] | undefined): Attachment[] {
  if (!attachments?.length) return [];
  return attachments.flatMap((attachment): Attachment[] => {
    if (attachment.kind === "image") {
      if (!attachment.path || attachment.uploading) return [];
      return [{
        kind: "image",
        id: attachment.id,
        path: attachment.path,
        name: attachment.name,
        size: attachment.size,
        mime: attachment.mime,
      }];
    }
    if (attachment.kind === "file") {
      if (!attachment.path) return [];
      return [{
        kind: "file",
        id: attachment.id,
        path: attachment.path,
        name: attachment.name,
        size: attachment.size,
      }];
    }
    return [attachment];
  });
}

export function sortOutboxEntries(entries: readonly OutboxEntry[]): OutboxEntry[] {
  return [...entries].sort((a, b) => a.createdAt - b.createdAt || a.sendId.localeCompare(b.sendId));
}

/** Picks at most one due waiting entry per idle thread while preserving head-of-line order. */
export function selectDueOutboxEntries(
  entries: readonly OutboxEntry[],
  inFlightThreads: ReadonlySet<string>,
  now: number,
): { due: OutboxEntry[]; expired: OutboxEntry[] } {
  const ordered = sortOutboxEntries(entries);
  const expired: OutboxEntry[] = [];
  const headByThread = new Map<string, OutboxEntry>();

  for (const entry of ordered) {
    if (entry.status !== "waiting") continue;
    if (shouldGiveUpOutbox(entry, now)) {
      expired.push(entry);
      continue;
    }
    if (!headByThread.has(entry.threadId)) {
      headByThread.set(entry.threadId, entry);
    }
  }

  const due: OutboxEntry[] = [];
  for (const [threadId, head] of headByThread) {
    if (inFlightThreads.has(threadId)) continue;
    if (head.nextAttemptAt <= now) due.push(head);
  }
  return { due, expired };
}

export function nextOutboxWakeAt(
  entries: readonly OutboxEntry[],
  inFlightThreads: ReadonlySet<string>,
): number | null {
  const headByThread = new Map<string, OutboxEntry>();
  for (const entry of sortOutboxEntries(entries)) {
    if (entry.status !== "waiting") continue;
    if (!headByThread.has(entry.threadId)) headByThread.set(entry.threadId, entry);
  }
  let earliest: number | null = null;
  for (const [threadId, head] of headByThread) {
    if (inFlightThreads.has(threadId)) continue;
    if (earliest === null || head.nextAttemptAt < earliest) earliest = head.nextAttemptAt;
  }
  return earliest;
}

export function recordOutboxAttemptFailure(
  entry: OutboxEntry,
  now: number,
  errorMessage?: string,
  retryable = true,
): OutboxEntry {
  const attempts = entry.attempts + 1;
  if (!retryable || shouldGiveUpOutbox({ createdAt: entry.createdAt, attempts }, now)) {
    return {
      ...entry,
      attempts,
      status: "failed",
      nextAttemptAt: 0,
      lastError: errorMessage,
    };
  }
  return {
    ...entry,
    attempts,
    status: "waiting",
    nextAttemptAt: now + outboxBackoffMs(attempts),
    lastError: errorMessage,
  };
}

export interface OutboxPersistence {
  getAll(): Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  delete(sendId: string): Promise<void>;
  clear(): Promise<void>;
}

export function createIndexedDbOutboxPersistence(dbName = OUTBOX_DB_NAME): OutboxPersistence {
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = indexedDB.open(dbName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(OUTBOX_STORE_NAME)) {
            const store = db.createObjectStore(OUTBOX_STORE_NAME, { keyPath: "sendId" });
            store.createIndex("by_thread", "threadId", { unique: false });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => {
          dbPromise = null;
          resolve(null);
        };
      } catch {
        dbPromise = null;
        resolve(null);
      }
    });
    return dbPromise;
  };

  return {
    async getAll(): Promise<OutboxEntry[]> {
      const db = await openDb();
      if (!db) return [];
      return new Promise<OutboxEntry[]>((resolve) => {
        try {
          const tx = db.transaction(OUTBOX_STORE_NAME, "readonly");
          const req = tx.objectStore(OUTBOX_STORE_NAME).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as OutboxEntry[]) : []);
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    },
    async put(entry: OutboxEntry): Promise<void> {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(OUTBOX_STORE_NAME, "readwrite");
          tx.objectStore(OUTBOX_STORE_NAME).put(entry);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
    async delete(sendId: string): Promise<void> {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(OUTBOX_STORE_NAME, "readwrite");
          tx.objectStore(OUTBOX_STORE_NAME).delete(sendId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
    async clear(): Promise<void> {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(OUTBOX_STORE_NAME, "readwrite");
          tx.objectStore(OUTBOX_STORE_NAME).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
  };
}

export interface OutboxEngineDeps {
  persistence: OutboxPersistence;
  send?: (entry: OutboxEntry) => Promise<void>;
  isOnline?: () => boolean;
  now?: () => number;
  scheduleTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  cancelTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface OutboxEngine {
  setSender(sender: ((entry: OutboxEntry) => Promise<void>) | undefined): void;
  hydrate(): Promise<void>;
  enqueue(input: OutboxEnqueueInput): OutboxEntry;
  enqueueFailed(input: OutboxEnqueueInput): OutboxEntry;
  acknowledge(sendId: string): boolean;
  remove(idOrSendId: string): boolean;
  retryNow(idOrSendId: string): boolean;
  onReconnect(): void;
  flush(): Promise<void>;
  clear(): Promise<void>;
  entries(): OutboxEntry[];
  waitingForThread(threadId: string): OutboxEntry[];
  failedForDraft(draftId: string): OutboxEntry[];
  subscribe(listener: () => void): () => void;
  version(): number;
}

export function createOutboxEngine(deps: OutboxEngineDeps): OutboxEngine {
  const now = deps.now ?? Date.now;
  const isOnline = deps.isOnline ?? (() => globalThis.navigator?.onLine !== false);
  const scheduleTimer = deps.scheduleTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimer = deps.cancelTimer ?? ((timer) => clearTimeout(timer));

  let sender = deps.send;
  const items = new Map<string, OutboxEntry>();
  const inFlightThreads = new Set<string>();
  const listeners = new Set<() => void>();
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;
  let hydrated = false;
  let versionCounter = 0;

  const emit = () => {
    versionCounter += 1;
    for (const listener of listeners) listener();
  };

  const clearWake = () => {
    if (wakeTimer !== null) {
      cancelTimer(wakeTimer);
      wakeTimer = null;
    }
  };

  const hasSender = () => sender !== undefined;

  const reschedule = () => {
    clearWake();
    if (!hasSender() || !isOnline()) return;
    const nextAt = nextOutboxWakeAt([...items.values()], inFlightThreads);
    if (nextAt === null) return;
    const delay = Math.max(0, nextAt - now());
    wakeTimer = scheduleTimer(() => {
      wakeTimer = null;
      void flush();
    }, delay);
  };

  const persistPut = (entry: OutboxEntry) => {
    void deps.persistence.put(entry).catch(() => undefined);
  };

  const persistDelete = (sendId: string) => {
    void deps.persistence.delete(sendId).catch(() => undefined);
  };

  const flush = async (): Promise<void> => {
    const currentNow = now();
    const { due, expired } = selectDueOutboxEntries([...items.values()], inFlightThreads, currentNow);
    let changed = false;

    for (const entry of expired) {
      const failed: OutboxEntry = { ...entry, status: "failed", nextAttemptAt: 0 };
      items.set(entry.sendId, failed);
      persistPut(failed);
      changed = true;
    }

    if (!sender || !isOnline()) {
      if (changed) emit();
      reschedule();
      return;
    }

    const runs: Promise<void>[] = [];
    for (const entry of due) {
      if (inFlightThreads.has(entry.threadId)) continue;
      inFlightThreads.add(entry.threadId);
      const sending: OutboxEntry = { ...entry, status: "sending" };
      items.set(entry.sendId, sending);
      changed = true;
      const runSend = sender;
      runs.push(
        (async () => {
          try {
            await runSend(sending);
            if (items.delete(entry.sendId)) {
              persistDelete(entry.sendId);
              emit();
            }
          } catch (error) {
            const current = items.get(entry.sendId);
            if (current) {
              const message = error instanceof Error ? error.message : String(error);
              const updated = recordOutboxAttemptFailure(
                current,
                now(),
                message,
                isRetryableSendError(error),
              );
              items.set(entry.sendId, updated);
              persistPut(updated);
              emit();
            }
          } finally {
            inFlightThreads.delete(entry.threadId);
            reschedule();
            // Advance immediately to the next waiting item in this thread if one is due.
            if (isOnline() && hasSender()) {
              const next = selectDueOutboxEntries([...items.values()], inFlightThreads, now());
              if (next.due.some((candidate) => candidate.threadId === entry.threadId)) {
                void flush();
              }
            }
          }
        })(),
      );
    }

    if (changed) emit();
    reschedule();
    if (runs.length > 0) await Promise.all(runs);
  };

  const hydrate = async (): Promise<void> => {
    if (hydrated) return;
    hydrated = true;
    const saved = await deps.persistence.getAll();
    const currentNow = now();
    let changed = false;
    for (const entry of saved) {
      if (!entry?.sendId || items.has(entry.sendId)) continue;
      // A previous tab may have closed mid-flight: resume sending rows as waiting.
      const normalized: OutboxEntry = entry.status === "sending"
        ? { ...entry, status: "waiting", nextAttemptAt: Math.min(entry.nextAttemptAt || currentNow, currentNow) }
        : entry;
      if (normalized.status === "waiting" && shouldGiveUpOutbox(normalized, currentNow)) {
        const failed: OutboxEntry = { ...normalized, status: "failed", nextAttemptAt: 0 };
        items.set(failed.sendId, failed);
        persistPut(failed);
      } else {
        items.set(normalized.sendId, normalized);
      }
      changed = true;
    }
    if (changed) emit();
    reschedule();
    if (isOnline() && sender) void flush();
  };

  const enqueue = (input: OutboxEnqueueInput): OutboxEntry => {
    const existing = items.get(input.sendId);
    if (existing) return existing;
    const currentNow = now();
    const attempts = Math.max(0, input.initialAttempts ?? 0);
    const giveUp = shouldGiveUpOutbox({ createdAt: currentNow, attempts }, currentNow);
    const entry: OutboxEntry = {
      id: input.sendId,
      sendId: input.sendId,
      draftId: input.draftId,
      threadId: input.threadId,
      target: input.target,
      text: input.text,
      requestText: input.requestText,
      attachments: durableOutboxAttachments(input.attachments),
      replyToId: input.replyToId,
      channelMode: input.channelMode,
      mentions: input.mentions,
      createdAt: currentNow,
      attempts,
      nextAttemptAt: giveUp ? 0 : attempts > 0 ? currentNow + outboxBackoffMs(attempts) : currentNow,
      status: giveUp ? "failed" : "waiting",
      lastError: input.lastError,
    };
    items.set(entry.sendId, entry);
    persistPut(entry);
    emit();
    reschedule();
    if (entry.status === "waiting" && entry.nextAttemptAt <= currentNow && isOnline() && sender) {
      void flush();
    }
    return entry;
  };

  const enqueueFailed = (input: OutboxEnqueueInput): OutboxEntry => {
    const currentNow = now();
    const entry: OutboxEntry = {
      id: input.sendId,
      sendId: input.sendId,
      draftId: input.draftId,
      threadId: input.threadId,
      target: input.target,
      text: input.text,
      requestText: input.requestText,
      attachments: durableOutboxAttachments(input.attachments),
      replyToId: input.replyToId,
      channelMode: input.channelMode,
      mentions: input.mentions,
      createdAt: currentNow,
      attempts: Math.max(OUTBOX_MAX_ATTEMPTS, input.initialAttempts ?? OUTBOX_MAX_ATTEMPTS),
      nextAttemptAt: 0,
      status: "failed",
      lastError: input.lastError,
    };
    items.set(entry.sendId, entry);
    persistPut(entry);
    emit();
    return entry;
  };

  const remove = (idOrSendId: string): boolean => {
    const existed = items.delete(idOrSendId);
    if (!existed) return false;
    persistDelete(idOrSendId);
    emit();
    reschedule();
    return true;
  };

  const acknowledge = (sendId: string): boolean => {
    if (!sendId || !items.has(sendId)) return false;
    return remove(sendId);
  };

  const retryNow = (idOrSendId: string): boolean => {
    const existing = items.get(idOrSendId);
    if (!existing || existing.status === "sending") return false;
    const currentNow = now();
    const retried: OutboxEntry = {
      ...existing,
      createdAt: currentNow,
      attempts: 0,
      nextAttemptAt: currentNow,
      status: "waiting",
      lastError: undefined,
    };
    items.set(retried.sendId, retried);
    persistPut(retried);
    emit();
    reschedule();
    if (isOnline() && sender) void flush();
    return true;
  };

  const onReconnect = () => {
    if (!isOnline()) return;
    const currentNow = now();
    let changed = false;
    for (const [key, entry] of items) {
      if (entry.status !== "waiting") continue;
      if (shouldGiveUpOutbox(entry, currentNow)) {
        const failed: OutboxEntry = { ...entry, status: "failed", nextAttemptAt: 0 };
        items.set(key, failed);
        persistPut(failed);
        changed = true;
      } else if (entry.nextAttemptAt > currentNow) {
        const ready: OutboxEntry = { ...entry, nextAttemptAt: currentNow };
        items.set(key, ready);
        persistPut(ready);
        changed = true;
      }
    }
    if (changed) emit();
    void flush();
  };

  const clear = async (): Promise<void> => {
    clearWake();
    inFlightThreads.clear();
    const hadItems = items.size > 0;
    items.clear();
    await deps.persistence.clear();
    if (hadItems) emit();
  };

  return {
    setSender(next) {
      sender = next;
      if (sender && isOnline()) void flush();
    },
    hydrate,
    enqueue,
    enqueueFailed,
    acknowledge,
    remove,
    retryNow,
    onReconnect,
    flush,
    clear,
    entries: () => sortOutboxEntries([...items.values()]),
    waitingForThread: (threadId: string) =>
      sortOutboxEntries([...items.values()].filter((entry) => entry.threadId === threadId && entry.status !== "failed")),
    failedForDraft: (draftId: string) =>
      sortOutboxEntries([...items.values()].filter((entry) => entry.draftId === draftId && entry.status === "failed")),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => versionCounter,
  };
}

export const outbox = createOutboxEngine({
  persistence: createIndexedDbOutboxPersistence(),
});

// Clean cutover: register the persisted outbox as the single backing store for failed sends.
setFailedSendBackend({
  list: (draftId) => outbox.failedForDraft(draftId),
  add: (draftId, input) =>
    outbox.enqueueFailed({
      draftId,
      sendId: input.sendId,
      text: input.text,
      requestText: input.requestText,
      attachments: input.attachments,
      target: input.target,
      replyToId: input.replyToId,
      threadId: input.threadId,
      channelMode: input.channelMode,
      mentions: input.mentions,
    }),
  remove: (_draftId, failedId) => {
    outbox.remove(failedId);
  },
  subscribe: (listener) => outbox.subscribe(listener),
  version: () => outbox.version(),
});

const EMPTY_OUTBOX: OutboxEntry[] = [];
const threadSnapshotCache = new Map<string, { version: number; list: OutboxEntry[] }>();
const draftFailedCache = new Map<string, { version: number; list: OutboxEntry[] }>();

export function useOutboxWaiting(threadId: string): OutboxEntry[] {
  const getSnapshot = () => {
    if (!threadId) return EMPTY_OUTBOX;
    const version = outbox.version();
    const cached = threadSnapshotCache.get(threadId);
    if (cached && cached.version === version) return cached.list;
    const list = outbox.waitingForThread(threadId);
    threadSnapshotCache.set(threadId, { version, list });
    return list;
  };
  return useSyncExternalStore(outbox.subscribe, getSnapshot, () => EMPTY_OUTBOX);
}

export function useOutboxFailed(draftId: string): OutboxEntry[] {
  const getSnapshot = () => {
    if (!draftId) return EMPTY_OUTBOX;
    const version = outbox.version();
    const cached = draftFailedCache.get(draftId);
    if (cached && cached.version === version) return cached.list;
    const list = outbox.failedForDraft(draftId);
    draftFailedCache.set(draftId, { version, list });
    return list;
  };
  return useSyncExternalStore(outbox.subscribe, getSnapshot, () => EMPTY_OUTBOX);
}

export function acknowledgeOutboxMessages(messages: readonly { sendId?: string; id: string }[] | undefined): void {
  if (!messages?.length) return;
  for (const message of messages) {
    if (message.sendId && !message.id.startsWith("optimistic-")) {
      outbox.acknowledge(message.sendId);
    }
  }
}

export function clearOutbox(): Promise<void> {
  return outbox.clear();
}
