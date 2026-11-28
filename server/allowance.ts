// Weekly spend allowance across all turns, counted per Monday-start week in the host time zone.
// At 80% and 100% posts one notification each per week; at >=100% holds scheduled and event routine runs while chats keep working.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import type { AppConfig } from "./config.ts";
import { hostTimeZone } from "./turn-clock.ts";
import { readUsage, usageRowKey } from "./usage-ledger.ts";

export const WEEKLY_ALLOWANCE_WAITING = "Waiting: weekly allowance reached";
const WEEKLY_ALERTS_FILE = "weekly-alerts.json";
const CACHE_MS = 15_000;
const WARN_PERCENT = 80;

export interface WeekWindow {
  /** Monday date YYYY-MM-DD in the host time zone. */
  week: string;
  /** Exact epoch ms of Monday 00:00:00.000 in the host time zone. */
  startMs: number;
  /** Exact epoch ms of next Monday 00:00:00.000 in the host time zone. */
  nextWeekStartMs: number;
  timeZone: string;
}

export interface WeeklyAllowanceState {
  week: string;
  weeklyUsd: number;
  spentUsd: number;
  percent: number;
  warn: boolean;
  exceeded: boolean;
  nextWeekAt: number;
}

export type WeeklyAlert = "warn" | "reached";

interface WeeklyAlertMarks {
  week: string;
  weeklyUsd: number;
  warn?: true;
  reached?: true;
}

const WEEKDAY_OFFSET: Record<string, number> = {
  Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6,
};

function localParts(atMs: number, timeZone: string) {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(atMs);
  const get = (type: Intl.DateTimeFormatPartTypes) => formatted.find((entry) => entry.type === type)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: get("weekday"),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    second: Number(get("second")),
  };
}

/** Exact UTC epoch ms for local midnight (00:00:00.000) on calendar date (year, month, day) in `timeZone`. */
function localMidnightMs(year: number, month: number, day: number, timeZone: string): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const p = localParts(guess, timeZone);
    const seenAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const diff = seenAsUtc - targetAsUtc;
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

/** Computes the Monday-start week window in `timeZone` containing `now`. */
export function weekWindow(now: Date = new Date(), timeZone: string = hostTimeZone()): WeekWindow {
  let tz = timeZone;
  let parts: ReturnType<typeof localParts>;
  try {
    parts = localParts(now.getTime(), tz);
  } catch {
    tz = "UTC";
    parts = localParts(now.getTime(), tz);
  }
  const offset = WEEKDAY_OFFSET[parts.weekday] ?? 0;
  const mondayCal = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - offset));
  const mYear = mondayCal.getUTCFullYear();
  const mMonth = mondayCal.getUTCMonth() + 1;
  const mDay = mondayCal.getUTCDate();
  const nextMondayCal = new Date(Date.UTC(mYear, mMonth - 1, mDay + 7));
  const week = `${mYear}-${String(mMonth).padStart(2, "0")}-${String(mDay).padStart(2, "0")}`;
  return {
    week,
    startMs: localMidnightMs(mYear, mMonth, mDay, tz),
    nextWeekStartMs: localMidnightMs(nextMondayCal.getUTCFullYear(), nextMondayCal.getUTCMonth() + 1, nextMondayCal.getUTCDate(), tz),
    timeZone: tz,
  };
}

const costOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

const cache = new Map<string, { at: number; week: string; tz: string; fileUsd: number; keys: Set<string> }>();
const unwritten = new Map<string, Map<string, { atMs: number; costUsd: number }>>();
const memoryMarks = new Map<string, WeeklyAlertMarks>();

export function weekToDateSpend(dataDir: string, now: Date = new Date(), timeZone: string = hostTimeZone()): number {
  const win = weekWindow(now, timeZone);
  let read = cache.get(dataDir);
  if (!read || read.week !== win.week || read.tz !== win.timeZone || now.getTime() - read.at >= CACHE_MS) {
    const rows = readUsage(dataDir, { from: new Date(win.startMs), to: now });
    read = {
      at: now.getTime(),
      week: win.week,
      tz: win.timeZone,
      fileUsd: rows.reduce((sum, row) => sum + costOf(row.costUsd), 0),
      keys: new Set(rows.map(usageRowKey)),
    };
    cache.set(dataDir, read);
  }
  let pending = 0;
  for (const [key, entry] of unwritten.get(dataDir) ?? []) {
    if (entry.atMs >= win.startMs && entry.atMs <= now.getTime() && !read.keys.has(key)) pending += entry.costUsd;
  }
  return read.fileUsd + pending;
}

export function noteWeeklySpend(
  dataDir: string,
  row: { at: string; threadId: string; botId: string; costUsd: number | null | undefined },
  written: Promise<boolean>,
): void {
  const costUsd = costOf(row.costUsd);
  if (!costUsd) return;
  const atMs = Date.parse(row.at);
  if (!Number.isFinite(atMs)) return;
  const key = usageRowKey(row);
  const entries = unwritten.get(dataDir) ?? new Map<string, { atMs: number; costUsd: number }>();
  unwritten.set(dataDir, entries);
  entries.set(key, { atMs, costUsd });
  void written.then((landed) => {
    entries.delete(key);
    if (entries.size === 0 && unwritten.get(dataDir) === entries) unwritten.delete(dataDir);
    const read = cache.get(dataDir);
    if (landed && read && !read.keys.has(key)) {
      const win = weekWindow(new Date(read.at), read.tz);
      if (atMs >= win.startMs && atMs < win.nextWeekStartMs) {
        read.fileUsd += costUsd;
        read.keys.add(key);
      }
    }
  });
}

export function weeklyAllowanceState(
  cfg: Pick<AppConfig, "budgets">,
  dataDir: string,
  now: Date = new Date(),
  timeZone: string = hostTimeZone(),
): WeeklyAllowanceState | null {
  const weeklyUsd = cfg.budgets?.weeklyUsd;
  if (typeof weeklyUsd !== "number" || !Number.isFinite(weeklyUsd) || weeklyUsd <= 0) return null;
  const win = weekWindow(now, timeZone);
  const spentUsd = weekToDateSpend(dataDir, now, timeZone);
  const percent = Math.min(999, Math.round((spentUsd / weeklyUsd) * 100));
  return {
    week: win.week,
    weeklyUsd,
    spentUsd,
    percent,
    warn: spentUsd >= weeklyUsd * (WARN_PERCENT / 100),
    exceeded: spentUsd >= weeklyUsd,
    nextWeekAt: win.nextWeekStartMs,
  };
}

function readMarks(dataDir: string): WeeklyAlertMarks | null {
  try {
    const value: unknown = JSON.parse(readFileSync(join(dataDir, "usage", WEEKLY_ALERTS_FILE), "utf8"));
    if (typeof value !== "object" || value === null) return null;
    const marks = value as WeeklyAlertMarks;
    return typeof marks.week === "string" && typeof marks.weeklyUsd === "number" ? marks : null;
  } catch {
    return null;
  }
}

export function takeWeeklyAlert(dataDir: string, state: WeeklyAllowanceState | null): WeeklyAlert | null {
  if (!state || (!state.warn && !state.exceeded)) return null;
  const saved = readMarks(dataDir) ?? memoryMarks.get(dataDir) ?? null;
  const marks: WeeklyAlertMarks = saved && saved.week === state.week && saved.weeklyUsd === state.weeklyUsd
    ? saved
    : { week: state.week, weeklyUsd: state.weeklyUsd };
  const alert: WeeklyAlert | null = state.exceeded && !marks.reached
    ? "reached"
    : state.warn && !marks.warn && !marks.reached
      ? "warn"
      : null;
  if (!alert) return null;
  const next: WeeklyAlertMarks = { ...marks, warn: true, ...(alert === "reached" ? { reached: true as const } : {}) };
  memoryMarks.set(dataDir, next);
  try {
    mkdirSync(join(dataDir, "usage"), { recursive: true, mode: 0o700 });
    writeFileAtomic(join(dataDir, "usage", WEEKLY_ALERTS_FILE), JSON.stringify(next), { mode: 0o600 });
  } catch {
  }
  return alert;
}

function usd(value: number): string {
  return Number.isInteger(Math.round(value * 1000) / 10) ? value.toFixed(2) : value.toFixed(3);
}

export function weeklyAlertText(alert: WeeklyAlert, state: WeeklyAllowanceState): { title: string; body: string } {
  const spent = `$${state.spentUsd.toFixed(2)} of $${usd(state.weeklyUsd)} spent this week (starting ${state.week})`;
  return alert === "reached"
    ? {
      title: "Weekly allowance reached",
      body: `${spent}. Scheduled and event routines will wait until next week or until you raise the limit under Settings → Usage. Chats still work.`,
    }
    : {
      title: `Weekly spend is at ${state.percent}% of your allowance`,
      body: `${spent}. Scheduled and event routines will wait once 100% is reached.`,
    };
}

export function budgetConfigStatus(cfg: Pick<AppConfig, "budgets">, dataDir: string): Record<string, unknown> {
  const weekly = weeklyAllowanceState(cfg, dataDir);
  return {
    ...(cfg.budgets?.monthlyUsd !== undefined ? { monthlyUsd: cfg.budgets.monthlyUsd } : {}),
    ...(cfg.budgets?.warnAtPercent !== undefined ? { warnAtPercent: cfg.budgets.warnAtPercent } : {}),
    ...(cfg.budgets?.weeklyUsd !== undefined ? { weeklyUsd: cfg.budgets.weeklyUsd } : {}),
    ...(weekly ? { weekly } : {}),
  };
}

export function resetWeeklyAllowanceForTests(): void {
  cache.clear();
  unwritten.clear();
  memoryMarks.clear();
}
