export const SNAPSHOT_IDLE_MS = 30 * 60_000;
export const SNAPSHOT_DELTA_MAX_CHARS = 1_500;
export const SNAPSHOT_DELTA_HEADER = "New since this chat started:";

export interface SnapshotMemoryView {
  text: string;
  rendered: string;
}

interface SessionSnapshot {
  frozenText: string;
  frozenLines: readonly string[];
  frozenRendered: string;
  optsKey: string;
  epoch: number;
  lastTurnAt: number;
}

export interface SnapshotResult {
  rendered: string;
  frozen: string;
  delta: string;
  refreshed: boolean;
  reason?: "initial" | "idle" | "invalidated" | "removed-or-edited" | "delta-overflow" | "options-changed";
}

function nonEmptyLines(text: string): string[] {
  return text.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim().length > 0);
}

function computeDelta(frozenLines: readonly string[], currentText: string): { removedOrEdited: boolean; added: string[] } {
  const currentLines = nonEmptyLines(currentText);
  const currentCounts = new Map<string, number>();
  for (const line of currentLines) currentCounts.set(line, (currentCounts.get(line) ?? 0) + 1);

  const consumed = new Map<string, number>();
  for (const line of frozenLines) {
    const have = currentCounts.get(line) ?? 0;
    const used = consumed.get(line) ?? 0;
    if (used >= have) return { removedOrEdited: true, added: [] };
    consumed.set(line, used + 1);
  }

  const remaining = new Map<string, number>(consumed);
  const added: string[] = [];
  for (const line of currentLines) {
    const skip = remaining.get(line) ?? 0;
    if (skip > 0) {
      remaining.set(line, skip - 1);
      continue;
    }
    added.push(line);
  }
  return { removedOrEdited: false, added };
}

export class MemorySnapshotStore {
  private readonly snapshots = new Map<string, SessionSnapshot>();
  private readonly epochs = new Map<string, number>();
  private readonly idleMs: number;
  private readonly maxDeltaChars: number;

  constructor(opts: { idleMs?: number; maxDeltaChars?: number } = {}) {
    this.idleMs = opts.idleMs ?? SNAPSHOT_IDLE_MS;
    this.maxDeltaChars = opts.maxDeltaChars ?? SNAPSHOT_DELTA_MAX_CHARS;
  }

  private key(botId: string, sessionId: string): string {
    return `${botId}\u0000${sessionId}`;
  }

  private epoch(botId: string): number {
    return this.epochs.get(botId) ?? 0;
  }

  invalidateBot(botId: string): void {
    this.epochs.set(botId, this.epoch(botId) + 1);
  }

  dropSession(botId: string, sessionId: string): void {
    this.snapshots.delete(this.key(botId, sessionId));
  }

  clear(): void {
    this.snapshots.clear();
    this.epochs.clear();
  }

  resolve(
    botId: string,
    sessionId: string,
    current: SnapshotMemoryView,
    opts: { optsKey?: string; now?: number } = {},
  ): SnapshotResult {
    const now = opts.now ?? Date.now();
    const optsKey = opts.optsKey ?? "";
    const k = this.key(botId, sessionId);
    const botEpoch = this.epoch(botId);
    const existing = this.snapshots.get(k);

    const freeze = (reason: SnapshotResult["reason"]): SnapshotResult => {
      const next: SessionSnapshot = {
        frozenText: current.text,
        frozenLines: nonEmptyLines(current.text),
        frozenRendered: current.rendered,
        optsKey,
        epoch: botEpoch,
        lastTurnAt: now,
      };
      this.snapshots.set(k, next);
      return { rendered: next.frozenRendered, frozen: next.frozenRendered, delta: "", refreshed: true, reason };
    };

    if (!existing) return freeze("initial");
    if (existing.epoch !== botEpoch) return freeze("invalidated");
    if (now - existing.lastTurnAt >= this.idleMs) return freeze("idle");
    if (existing.optsKey !== optsKey) return freeze("options-changed");

    if (current.text === existing.frozenText) {
      existing.lastTurnAt = now;
      return { rendered: existing.frozenRendered, frozen: existing.frozenRendered, delta: "", refreshed: false };
    }

    const diff = computeDelta(existing.frozenLines, current.text);
    if (diff.removedOrEdited) return freeze("removed-or-edited");
    if (!diff.added.length) {
      existing.lastTurnAt = now;
      return { rendered: existing.frozenRendered, frozen: existing.frozenRendered, delta: "", refreshed: false };
    }

    const delta = `${SNAPSHOT_DELTA_HEADER}\n${diff.added.join("\n")}`;
    if (delta.length > this.maxDeltaChars) return freeze("delta-overflow");

    existing.lastTurnAt = now;
    const rendered = existing.frozenRendered ? `${existing.frozenRendered}\n\n${delta}` : delta;
    return { rendered, frozen: existing.frozenRendered, delta, refreshed: false };
  }
}

export const sessionMemorySnapshots = new MemorySnapshotStore();

export function invalidateMemorySnapshots(botId: string): void {
  sessionMemorySnapshots.invalidateBot(botId);
}

export function clearMemorySnapshots(): void {
  sessionMemorySnapshots.clear();
}
