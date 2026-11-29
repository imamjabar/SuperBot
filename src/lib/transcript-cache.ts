import type { Bot, Group, Message } from "@/state/store";

export const TRANSCRIPT_CACHE_DB_NAME = "superbot-transcript-cache";
export const TRANSCRIPT_CACHE_STORE_THREADS = "threads";
export const TRANSCRIPT_CACHE_STORE_META = "meta";

export const TRANSCRIPT_CACHE_MAX_MESSAGES = 200;
export const TRANSCRIPT_CACHE_TOTAL_BYTES = 32 * 1024 * 1024;
export const TRANSCRIPT_CACHE_THREAD_BYTES = 512 * 1024;
export const TRANSCRIPT_CACHE_TOOL_OUTPUT_BYTES = 2 * 1024;

const WORKSPACE_KEY_STORAGE = "omb-transcript-cache-workspace";
const encoder = new TextEncoder();

export interface CachedThreadRecord {
  threadId: string;
  messages: Message[];
  hasMore?: boolean;
  activeLeafId?: string | null;
  updatedAt: number;
  lastOpenedAt: number;
  bytes: number;
}

export interface OfflineShellSnapshot {
  bots: Bot[];
  groups: Group[];
  sections: string[];
  savedAt: number;
}

export function utf8Bytes(value: string): number {
  return encoder.encode(value).length;
}

export function clipUtf8String(value: string, maxBytes: number): { text: string; clipped: boolean } {
  if (utf8Bytes(value) <= maxBytes) return { text: value, clipped: false };
  if (maxBytes <= 0) return { text: "", clipped: value.length > 0 };
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (utf8Bytes(value.slice(0, mid)) <= maxBytes) low = mid;
    else high = mid - 1;
  }
  // Avoid cutting in the middle of a UTF-16 surrogate pair.
  if (low > 0 && low < value.length) {
    const code = value.charCodeAt(low - 1);
    if (code >= 0xd800 && code <= 0xdbff) low -= 1;
  }
  return { text: value.slice(0, low), clipped: true };
}

export function isOptimisticMessage(message: Pick<Message, "id">): boolean {
  return message.id.startsWith("optimistic-");
}

export function sanitizeMessageForCache(message: Message): Message {
  const output = message.tool?.output;
  if (typeof output !== "string") return message;
  const { text, clipped } = clipUtf8String(output, TRANSCRIPT_CACHE_TOOL_OUTPUT_BYTES);
  if (!clipped) return message;
  return {
    ...message,
    tool: {
      ...message.tool!,
      output: text,
      clipped: true,
    },
  };
}

function recordBytes(record: Omit<CachedThreadRecord, "bytes">): number {
  return utf8Bytes(JSON.stringify(record));
}

export function prepareCachedThreadRecord(
  input: {
    threadId: string;
    messages: readonly Message[];
    hasMore?: boolean;
    activeLeafId?: string | null;
    now: number;
    lastOpenedAt?: number;
  },
  limits: {
    maxMessages?: number;
    maxThreadBytes?: number;
  } = {},
): CachedThreadRecord | null {
  const maxMessages = limits.maxMessages ?? TRANSCRIPT_CACHE_MAX_MESSAGES;
  const maxThreadBytes = limits.maxThreadBytes ?? TRANSCRIPT_CACHE_THREAD_BYTES;

  const filtered = input.messages
    .filter((message) => !isOptimisticMessage(message))
    .slice(-maxMessages)
    .map(sanitizeMessageForCache);

  const base = {
    threadId: input.threadId,
    hasMore: input.hasMore,
    activeLeafId: input.activeLeafId,
    updatedAt: input.now,
    lastOpenedAt: input.lastOpenedAt ?? input.now,
  };

  let start = 0;
  let candidate = filtered;
  let bytes = recordBytes({ ...base, messages: candidate });

  if (bytes > maxThreadBytes) {
    // Binary search the smallest prefix drop that fits within maxThreadBytes.
    let low = 1;
    let high = filtered.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const slice = filtered.slice(mid);
      if (recordBytes({ ...base, messages: slice }) <= maxThreadBytes) high = mid;
      else low = mid + 1;
    }
    start = low;
    candidate = filtered.slice(start);
    bytes = recordBytes({ ...base, messages: candidate });
  }

  if (bytes > maxThreadBytes) {
    // Even an empty-message envelope wouldn't fit (e.g. tiny custom limit).
    if (candidate.length === 0) return null;
    candidate = [];
    bytes = recordBytes({ ...base, messages: candidate });
    if (bytes > maxThreadBytes) return null;
  }

  const droppedAny = start > 0 || input.messages.filter((m) => !isOptimisticMessage(m)).length > maxMessages;
  return {
    ...base,
    messages: candidate,
    hasMore: input.hasMore || droppedAny ? true : undefined,
    bytes,
  };
}

export interface ThreadBudgetSummary {
  threadId: string;
  lastOpenedAt: number;
  bytes: number;
}

/** Returns threadIds to evict (oldest lastOpenedAt first) so total cache bytes stay <= maxTotalBytes. */
export function planTranscriptEvictions(
  existing: readonly ThreadBudgetSummary[],
  incoming: { threadId: string; bytes: number },
  maxTotalBytes = TRANSCRIPT_CACHE_TOTAL_BYTES,
): string[] {
  const others = existing
    .filter((record) => record.threadId !== incoming.threadId)
    .sort((a, b) => a.lastOpenedAt - b.lastOpenedAt || a.threadId.localeCompare(b.threadId));

  let total = incoming.bytes + others.reduce((sum, item) => sum + item.bytes, 0);
  const evict: string[] = [];
  for (const item of others) {
    if (total <= maxTotalBytes) break;
    evict.push(item.threadId);
    total -= item.bytes;
  }
  return evict;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bRecord, key)) return false;
    if (!sameValue(aRecord[key], bRecord[key])) return false;
  }
  return true;
}

export function sameTranscriptMessage(a: Message, b: Message): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.role !== b.role ||
    a.kind !== b.kind ||
    a.at !== b.at ||
    a.text !== b.text ||
    a.parentId !== b.parentId ||
    a.replyToId !== b.replyToId ||
    a.sendId !== b.sendId ||
    a.turnCompletedAt !== b.turnCompletedAt ||
    a.queued !== b.queued ||
    a.queueId !== b.queueId
  ) {
    return false;
  }
  return sameValue(a, b);
}

/** Merges a server page over cached/existing messages, reusing unchanged Message references so memoized rows skip re-render. */
export function mergeTranscriptMessages(
  previous: readonly Message[],
  incoming: readonly Message[],
): Message[] {
  if (previous.length === 0) return incoming as Message[];
  const byId = new Map<string, Message>();
  for (const message of previous) byId.set(message.id, message);

  const confirmedSendIds = new Set<string>();
  const incomingIds = new Set<string>();
  const merged: Message[] = [];

  for (const next of incoming) {
    incomingIds.add(next.id);
    if (next.sendId) confirmedSendIds.add(next.sendId);
    const prev = byId.get(next.id);
    merged.push(prev && sameTranscriptMessage(prev, next) ? prev : next);
  }

  // Keep any in-flight optimistic messages whose sendId hasn't arrived from the server yet.
  for (const prev of previous) {
    if (!isOptimisticMessage(prev)) continue;
    if (incomingIds.has(prev.id)) continue;
    if (prev.sendId && confirmedSendIds.has(prev.sendId)) continue;
    merged.push(prev);
  }

  if (
    merged.length === previous.length &&
    merged.every((message, index) => message === previous[index])
  ) {
    return previous as Message[];
  }
  return merged;
}

export interface TranscriptCacheStorage {
  getThread(threadId: string): Promise<CachedThreadRecord | null>;
  listSummaries(): Promise<ThreadBudgetSummary[]>;
  putThread(record: CachedThreadRecord): Promise<void>;
  deleteThreads(threadIds: readonly string[]): Promise<void>;
  getMeta<T>(key: string): Promise<T | null>;
  putMeta<T>(key: string, value: T): Promise<void>;
  clearAll(): Promise<void>;
}

function createIndexedDbTranscriptStorage(dbName = TRANSCRIPT_CACHE_DB_NAME): TranscriptCacheStorage {
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = indexedDB.open(dbName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(TRANSCRIPT_CACHE_STORE_THREADS)) {
            const store = db.createObjectStore(TRANSCRIPT_CACHE_STORE_THREADS, { keyPath: "threadId" });
            store.createIndex("by_last_opened", "lastOpenedAt", { unique: false });
          }
          if (!db.objectStoreNames.contains(TRANSCRIPT_CACHE_STORE_META)) {
            db.createObjectStore(TRANSCRIPT_CACHE_STORE_META, { keyPath: "key" });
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
    async getThread(threadId: string): Promise<CachedThreadRecord | null> {
      const db = await openDb();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(TRANSCRIPT_CACHE_STORE_THREADS, "readonly");
          const req = tx.objectStore(TRANSCRIPT_CACHE_STORE_THREADS).get(threadId);
          req.onsuccess = () => resolve((req.result as CachedThreadRecord | undefined) ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },
    async listSummaries(): Promise<ThreadBudgetSummary[]> {
      const db = await openDb();
      if (!db) return [];
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(TRANSCRIPT_CACHE_STORE_THREADS, "readonly");
          const req = tx.objectStore(TRANSCRIPT_CACHE_STORE_THREADS).getAll();
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? (req.result as CachedThreadRecord[]) : [];
            resolve(rows.map((row) => ({
              threadId: row.threadId,
              lastOpenedAt: row.lastOpenedAt ?? row.updatedAt ?? 0,
              bytes: row.bytes ?? 0,
            })));
          };
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
    },
    async putThread(record: CachedThreadRecord): Promise<void> {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(TRANSCRIPT_CACHE_STORE_THREADS, "readwrite");
          tx.objectStore(TRANSCRIPT_CACHE_STORE_THREADS).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
    async deleteThreads(threadIds: readonly string[]): Promise<void> {
      if (threadIds.length === 0) return;
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(TRANSCRIPT_CACHE_STORE_THREADS, "readwrite");
          const store = tx.objectStore(TRANSCRIPT_CACHE_STORE_THREADS);
          for (const threadId of threadIds) store.delete(threadId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
    async getMeta<T>(key: string): Promise<T | null> {
      const db = await openDb();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(TRANSCRIPT_CACHE_STORE_META, "readonly");
          const req = tx.objectStore(TRANSCRIPT_CACHE_STORE_META).get(key);
          req.onsuccess = () => {
            const row = req.result as { key: string; value: T } | undefined;
            resolve(row ? row.value : null);
          };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },
    async putMeta<T>(key: string, value: T): Promise<void> {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(TRANSCRIPT_CACHE_STORE_META, "readwrite");
          tx.objectStore(TRANSCRIPT_CACHE_STORE_META).put({ key, value });
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
    async clearAll(): Promise<void> {
      const db = await openDb();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction([TRANSCRIPT_CACHE_STORE_THREADS, TRANSCRIPT_CACHE_STORE_META], "readwrite");
          tx.objectStore(TRANSCRIPT_CACHE_STORE_THREADS).clear();
          tx.objectStore(TRANSCRIPT_CACHE_STORE_META).clear();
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

export function createTranscriptCache(
  storage: TranscriptCacheStorage,
  options: { now?: () => number; maxTotalBytes?: number; maxThreadBytes?: number; maxMessages?: number } = {},
) {
  const now = options.now ?? Date.now;
  const maxTotalBytes = options.maxTotalBytes ?? TRANSCRIPT_CACHE_TOTAL_BYTES;
  const maxThreadBytes = options.maxThreadBytes ?? TRANSCRIPT_CACHE_THREAD_BYTES;
  const maxMessages = options.maxMessages ?? TRANSCRIPT_CACHE_MAX_MESSAGES;
  const openedAt = new Map<string, number>();
  let writeChain = Promise.resolve();

  const enqueueWrite = (task: () => Promise<void>): Promise<void> => {
    const next = writeChain.then(task, task);
    writeChain = next.catch(() => undefined);
    return next;
  };

  return {
    async readThread(threadId: string): Promise<CachedThreadRecord | null> {
      if (!threadId) return null;
      const record = await storage.getThread(threadId);
      if (!record) return null;
      const currentNow = now();
      openedAt.set(threadId, currentNow);
      if (currentNow - record.lastOpenedAt > 5_000) {
        void enqueueWrite(() => storage.putThread({ ...record, lastOpenedAt: currentNow }));
      }
      return record;
    },

    touchThread(threadId: string): void {
      if (!threadId) return;
      const currentNow = now();
      openedAt.set(threadId, currentNow);
      void enqueueWrite(async () => {
        const record = await storage.getThread(threadId);
        if (record) await storage.putThread({ ...record, lastOpenedAt: currentNow });
      });
    },

    writeThread(input: {
      threadId: string;
      messages: readonly Message[];
      hasMore?: boolean;
      activeLeafId?: string | null;
      markOpened?: boolean;
    }): Promise<void> {
      if (!input.threadId) return Promise.resolve();
      const currentNow = now();
      if (input.markOpened) openedAt.set(input.threadId, currentNow);
      return enqueueWrite(async () => {
        const existing = await storage.getThread(input.threadId);
        const lastOpenedAt = openedAt.get(input.threadId) ?? existing?.lastOpenedAt ?? currentNow;
        const prepared = prepareCachedThreadRecord(
          {
            threadId: input.threadId,
            messages: input.messages,
            hasMore: input.hasMore,
            activeLeafId: input.activeLeafId,
            now: currentNow,
            lastOpenedAt,
          },
          { maxMessages, maxThreadBytes },
        );
        if (!prepared) return;
        const summaries = (await storage.listSummaries()).map((summary) => ({
          ...summary,
          lastOpenedAt: Math.max(summary.lastOpenedAt, openedAt.get(summary.threadId) ?? 0),
        }));
        const evict = planTranscriptEvictions(summaries, prepared, maxTotalBytes);
        if (evict.length > 0) await storage.deleteThreads(evict);
        await storage.putThread(prepared);
      });
    },

    async readOfflineShell(): Promise<OfflineShellSnapshot | null> {
      return storage.getMeta<OfflineShellSnapshot>("shell");
    },

    writeOfflineShell(snapshot: { bots: readonly Bot[]; groups: readonly Group[]; sections: readonly string[] }): Promise<void> {
      // Strip messages from the shell snapshot: messages live exclusively in per-thread cache records.
      const shell: OfflineShellSnapshot = {
        bots: snapshot.bots.map(({ switchedFrom: _switchedFrom, ...bot }) => ({ ...bot, messages: [] })),
        groups: snapshot.groups.map((group) => ({ ...group, messages: [] })),
        sections: [...snapshot.sections],
        savedAt: now(),
      };
      return enqueueWrite(() => storage.putMeta("shell", shell));
    },

    clear(): Promise<void> {
      openedAt.clear();
      return enqueueWrite(() => storage.clearAll());
    },
  };
}

export const transcriptCache = createTranscriptCache(createIndexedDbTranscriptStorage());

export function clearTranscriptCache(): Promise<void> {
  return transcriptCache.clear();
}

export function workspaceCacheKey(info?: { local?: boolean; name?: string; origin?: string } | null): string {
  const origin = info?.origin ?? (typeof window !== "undefined" ? window.location?.origin ?? "" : "");
  const name = info?.name ?? "";
  const local = info?.local === false ? "remote" : "local";
  return `${local}|${origin}|${name}`;
}

/** Clears the on-device cache whenever the active workspace identity changes. */
export async function syncTranscriptCacheWorkspace(
  workspaceKey: string,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeLocalStorage(),
  clear: () => Promise<void> = clearTranscriptCache,
): Promise<boolean> {
  if (!workspaceKey) return false;
  let previous: string | null = null;
  try {
    previous = storage?.getItem(WORKSPACE_KEY_STORAGE) ?? null;
  } catch {
  }
  if (previous && previous !== workspaceKey) {
    await clear();
    try { storage?.setItem(WORKSPACE_KEY_STORAGE, workspaceKey); } catch { }
    return true;
  }
  if (!previous) {
    try { storage?.setItem(WORKSPACE_KEY_STORAGE, workspaceKey); } catch { }
  }
  return false;
}

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
