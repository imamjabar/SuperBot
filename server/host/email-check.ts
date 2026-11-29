import { z } from "zod";

import {
  DEFAULT_EMAIL_CHECK_MINUTES,
  EMAIL_CHECK_INTERVALS,
  type EmailCheckInterval,
  type EmailCheckStatus,
} from "../../shared/email.ts";
import type { RoutineCheck } from "../../shared/routines.ts";
import type { EmailAccount } from "../email/store.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import type { Routine, RoutineManager, RoutineRun } from "../routines.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import type { BotRecord, Store } from "../store.ts";
import { WATCH_INSTRUCTIONS, WATCH_NAME } from "./default-watch.ts";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1_000;
const MINUTE_MS = 60_000;

export const emailCheckIntervalSchema = z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(120)]);

export const emailCheckRecordSchema = z.object({
  everyMinutes: emailCheckIntervalSchema.optional(),
  everEnabled: z.boolean().optional(),
  suggestion: z.object({
    at: z.number().finite().nonnegative(),
    threadId: z.string().max(512),
    messageId: z.string().max(512),
    answer: z.enum(["enabled", "notNow"]).optional(),
  }).optional(),
});
export type EmailCheckRecord = z.infer<typeof emailCheckRecordSchema>;

export interface EmailCheckWatchState {
  routineId?: string;
  createdAt?: number;
  handed?: Record<string, string>;
  emailCheck?: EmailCheckRecord;
}

export interface EmailCheckDeps {
  store: Pick<Store, "appendMessage" | "patchMessage" | "messagesFor" | "patchTask">;
  team: boolean;
  frozen?: () => boolean;
  owner(): BotRecord | null;
  routines(): RoutineManager | null;
  owned(routine: Routine): void;
  builtInAccount(): EmailAccount | null;
  address(): string | undefined;
  calendarConnected(): Promise<boolean>;
  checkCount(routineId: string, sinceMs: number): number;
  watchRecord(): EmailCheckWatchState;
  remember(next: EmailCheckWatchState): void;
  mainThread(botId: string): string | undefined;
  threadBusy(botId: string, threadId: string): boolean;
  language?: (threadId: string) => string | undefined;
  now?: () => number;
}

const isMailBrief = (routine: Routine): boolean =>
  routine.target === "bot" && routine.deliver === "brief" && Boolean(routine.checks?.includes("mail"));

const isEmailCheckInterval = (value: number): value is EmailCheckInterval =>
  (EMAIL_CHECK_INTERVALS as readonly number[]).includes(value);

export function runUsedAi(
  run: Pick<RoutineRun, "status" | "startedAt" | "threadId" | "checkKey" | "cost" | "report">,
): boolean {
  if (run.status === "skipped" || run.status === "missed" || run.status === "queued") return false;
  const priced = typeof run.cost === "number" && Number.isFinite(run.cost) && run.cost > 0;
  if (run.report?.state === "quiet" && run.startedAt === undefined && run.threadId === undefined && run.checkKey === undefined && !priced) {
    return false;
  }
  return run.startedAt !== undefined || run.threadId !== undefined || run.checkKey !== undefined || (typeof run.cost === "number" && Number.isFinite(run.cost));
}

export function lastWeekStats(input: {
  routineId: string | undefined;
  checkedAt?: number;
  runs: readonly RoutineRun[];
  checkCount(routineId: string, sinceMs: number): number;
  now: number;
}): EmailCheckStatus["lastWeek"] {
  if (!input.routineId) return { checks: 0, aiRuns: 0, costUsd: null };
  const cutoff = input.now - SEVEN_DAYS_MS;
  const recent = input.runs.filter((run) => {
    if (run.routineId !== input.routineId) return false;
    const at = run.finishedAt ?? run.startedAt ?? run.createdAt;
    return at >= cutoff && at <= input.now;
  });
  const ai = recent.filter(runUsedAi);
  const priced = ai
    .map((run) => run.cost)
    .filter((cost): cost is number => typeof cost === "number" && Number.isFinite(cost) && cost > 0);
  const recorded = input.checkCount(input.routineId, cutoff);
  const seenCheck = input.checkedAt !== undefined && input.checkedAt >= cutoff && input.checkedAt <= input.now ? 1 : 0;
  return {
    checks: Math.max(recorded, ai.length, seenCheck),
    aiRuns: ai.length,
    costUsd: priced.length > 0 ? Number(priced.reduce((sum, cost) => sum + cost, 0).toFixed(6)) : null,
  };
}

export type EmailCheckUpdateResult =
  | { ok: true; status: EmailCheckStatus }
  | { ok: false; status: number; error: string };

export type EmailCheckSuggestionAnswer =
  | { outcome: "kept"; status?: EmailCheckStatus }
  | { outcome: "refused" }
  | { outcome: "unknown" }
  | { outcome: "error"; status: number; error: string };

export function createEmailCheck(deps: EmailCheckDeps) {
  const now = deps.now ?? Date.now;

  function findRoutine(manager: RoutineManager, bot: BotRecord | null): Routine | null {
    const kept = deps.watchRecord();
    const list = manager.listRoutines();
    if (kept.routineId) {
      const tracked = list.find((routine) => routine.id === kept.routineId);
      if (tracked) return tracked;
    }
    if (!bot) return null;
    return list.find((routine) => routine.botId === bot.id && isMailBrief(routine)) ?? null;
  }

  function status(): EmailCheckStatus {
    const manager = deps.routines();
    const bot = deps.owner();
    const kept = deps.watchRecord();
    const routine = manager ? findRoutine(manager, bot) : null;
    const enabled = Boolean(!deps.team && routine && routine.enabled);
    const everyMinutes = routine?.schedule.type === "interval"
      ? routine.schedule.everyMinutes
      : kept.emailCheck?.everyMinutes ?? DEFAULT_EMAIL_CHECK_MINUTES;
    const account = deps.builtInAccount()?.address ?? deps.address();
    const lastWeek = lastWeekStats({
      routineId: routine?.id,
      checkedAt: routine?.checkedAt,
      runs: manager?.listRuns() ?? [],
      checkCount: deps.checkCount,
      now: now(),
    });
    return {
      enabled,
      everyMinutes,
      ...(account ? { account } : {}),
      lastWeek,
    };
  }

  async function update(input: { enabled?: boolean; everyMinutes?: EmailCheckInterval }): Promise<EmailCheckUpdateResult> {
    if (deps.team) return { ok: false, status: 403, error: "Scheduled email checks are only available on a personal installation." };
    if (deps.frozen?.()) return { ok: false, status: 409, error: "Your bots moved to the Cloud." };
    const manager = deps.routines();
    const bot = deps.owner();
    if (!manager || !bot) return { ok: false, status: 503, error: "No proactive bot is available yet." };

    const kept = deps.watchRecord();
    const existing = findRoutine(manager, bot);
    const fallbackMinutes = existing?.schedule.type === "interval" && isEmailCheckInterval(existing.schedule.everyMinutes)
      ? existing.schedule.everyMinutes
      : kept.emailCheck?.everyMinutes ?? DEFAULT_EMAIL_CHECK_MINUTES;
    const everyMinutes = input.everyMinutes ?? fallbackMinutes;
    const nextEnabled = input.enabled ?? Boolean(existing?.enabled);

    if (nextEnabled) {
      let routine: Routine;
      if (existing) {
        const scheduleChanged = input.everyMinutes !== undefined || existing.schedule.type !== "interval";
        const patch = {
          enabled: true,
          ...(scheduleChanged ? { schedule: { type: "interval" as const, everyMinutes, anchorAt: now() + everyMinutes * MINUTE_MS } } : {}),
        };
        routine = manager.update(existing.id, patch) ?? existing;
      } else {
        const hasCalendar = await deps.calendarConnected();
        const checks: RoutineCheck[] = hasCalendar ? ["calendar", "mail", "runs"] : ["mail", "runs"];
        routine = manager.create({
          name: WATCH_NAME,
          prompt: WATCH_INSTRUCTIONS,
          botId: bot.id,
          enabled: true,
          timeoutMinutes: 15,
          schedule: { type: "interval", everyMinutes, anchorAt: now() + everyMinutes * MINUTE_MS },
          checks,
          access: "read-and-draft",
          deliver: "brief",
        });
        deps.owned(routine);
      }

      const offer = kept.emailCheck?.suggestion;
      let suggestion = offer;
      if (offer && !offer.answer) {
        suggestion = { ...offer, answer: "enabled" };
        deps.store.patchMessage(offer.threadId, offer.messageId, { setupSuggestion: { kind: "emailCheck", answer: "enabled" } });
      }
      deps.remember({
        ...kept,
        routineId: routine.id,
        handed: { ...kept.handed, [routine.id]: bot.id },
        emailCheck: {
          ...kept.emailCheck,
          everyMinutes,
          everEnabled: true,
          ...(suggestion ? { suggestion } : {}),
        },
      });
    } else {
      if (existing) {
        const patch = {
          enabled: false,
          ...(input.everyMinutes !== undefined ? { schedule: { type: "interval" as const, everyMinutes, anchorAt: now() + everyMinutes * MINUTE_MS } } : {}),
        };
        manager.update(existing.id, patch);
      }
      deps.remember({
        ...kept,
        emailCheck: { ...kept.emailCheck, everyMinutes },
      });
    }

    return { ok: true, status: status() };
  }

  function considerSuggestion(): { posted: string } | null {
    if (deps.team || deps.frozen?.()) return null;
    if (!deps.builtInAccount()) return null;
    const kept = deps.watchRecord();
    if (kept.emailCheck?.everEnabled || kept.emailCheck?.suggestion) return null;
    const manager = deps.routines();
    const bot = deps.owner();
    if (!manager || !bot || findRoutine(manager, bot)) return null;
    const threadId = deps.mainThread(bot.id);
    if (!threadId || deps.threadBusy(bot.id, threadId)) return null;

    const language = deps.language ? deps.language(threadId) : conversationLanguage(threadId);
    const text = serverLine(language, "server.emailCheckSuggestion.text");
    const message = deps.store.appendMessage(threadId, {
      role: "bot",
      kind: "text",
      text,
      setupSuggestion: { kind: "emailCheck" },
    });
    deps.store.patchTask(bot.id, threadId, { unread: true });
    deps.remember({
      ...kept,
      emailCheck: {
        ...kept.emailCheck,
        suggestion: { at: now(), threadId, messageId: message.id },
      },
    });
    return { posted: message.id };
  }

  async function answerSuggestion(
    threadId: string,
    messageId: string,
    action: "enable" | "notNow",
    auth: RequestAuth,
  ): Promise<EmailCheckSuggestionAnswer> {
    const kept = deps.watchRecord();
    const offer = kept.emailCheck?.suggestion;
    const row = offer && offer.threadId === threadId && offer.messageId === messageId
      ? deps.store.messagesFor(threadId).find((candidate) => candidate.id === messageId)
      : undefined;
    if (!offer || !row || row.setupSuggestion?.kind !== "emailCheck") return { outcome: "unknown" };
    if (!ownerOrAdmin(auth)) return { outcome: "refused" };

    if (action === "notNow") {
      deps.remember({
        ...kept,
        emailCheck: { ...kept.emailCheck, suggestion: { ...offer, answer: "notNow" } },
      });
      deps.store.patchMessage(threadId, messageId, { setupSuggestion: { kind: "emailCheck", answer: "notNow" } });
      return { outcome: "kept" };
    }

    const result = await update({ enabled: true, everyMinutes: DEFAULT_EMAIL_CHECK_MINUTES });
    if (!result.ok) return { outcome: "error", status: result.status, error: result.error };
    return { outcome: "kept", status: result.status };
  }

  return { status, update, considerSuggestion, answerSuggestion };
}

export type EmailCheck = ReturnType<typeof createEmailCheck>;
