// Automatic safety guard for routines: pauses after 3 identical normalized failures or 3 consecutive connected-app
// sign-out failures, and schedules an exponential recheck ladder when a run answers "Not yet" / "Belum".
import type { Routine, RoutineRun } from "./routines.ts";

export const GUARD_FAILURE_STREAK = 3;
export const NOT_YET_DELAYS_MIN: readonly number[] = [15, 30, 60, 120, 240];

/** Manual runs are never counted by the failure guard or the Not-yet recheck ladder. */
export function isGuardExempt(run: Pick<RoutineRun, "manual" | "triggerSource">): boolean {
  return run.manual === true || run.triggerSource === "manual";
}

/** Strips per-attempt noise (timestamps, UUIDs, request ids, durations) while keeping status codes and error words. */
export function normalizeRoutineError(error: string | undefined | null): string {
  if (!error) return "";
  return error
    .toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:z|[+-]\d{2}:?\d{2})?)?\b/g, "<ts>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<uuid>")
    .replace(/\b(?:req|trace|run|job|id)[_:=#-][a-z0-9_-]{4,}\b/g, "<id>")
    .replace(/\b[0-9a-f]{12,}\b/g, "<hex>")
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds|min|minutes)\b/g, "<dur>")
    .replace(/\s+/g, " ")
    .trim();
}

const KNOWN_APPS: ReadonlyArray<{ pattern: RegExp; key: string; label: string }> = [
  { pattern: /\bgoogle\s+calendar\b|\bgooglecalendar\b/i, key: "google calendar", label: "Google Calendar" },
  { pattern: /\bgoogle\s+drive\b/i, key: "google drive", label: "Google Drive" },
  { pattern: /\bgoogle\s+sheets?\b/i, key: "google sheets", label: "Google Sheets" },
  { pattern: /\bgmail\b/i, key: "gmail", label: "Gmail" },
  { pattern: /\bgithub\b/i, key: "github", label: "GitHub" },
  { pattern: /\bslack\b/i, key: "slack", label: "Slack" },
  { pattern: /\bnotion\b/i, key: "notion", label: "Notion" },
  { pattern: /\blinear\b/i, key: "linear", label: "Linear" },
  { pattern: /\bjira\b/i, key: "jira", label: "Jira" },
  { pattern: /\bhubspot\b/i, key: "hubspot", label: "HubSpot" },
  { pattern: /\bsalesforce\b/i, key: "salesforce", label: "Salesforce" },
  { pattern: /\boutlook\b/i, key: "outlook", label: "Outlook" },
  { pattern: /\bdiscord\b/i, key: "discord", label: "Discord" },
  { pattern: /\btelegram\b/i, key: "telegram", label: "Telegram" },
  { pattern: /\bshopify\b/i, key: "shopify", label: "Shopify" },
  { pattern: /\bairtable\b/i, key: "airtable", label: "Airtable" },
  { pattern: /\btrello\b/i, key: "trello", label: "Trello" },
  { pattern: /\basana\b/i, key: "asana", label: "Asana" },
  { pattern: /\bstripe\b/i, key: "stripe", label: "Stripe" },
];

const SIGNED_OUT_SIGNAL = /\b(?:sign(?:ed)?[\s-]?out|log(?:ged)?[\s-]?out|reconnect|disconnected|not\s+authenticated|unauthori[sz]ed|401|token\s+(?:has\s+)?expired|expired\s+(?:token|session|credential)|auth(?:entication)?\s+(?:expired|failed|required))\b/i;
const BOT_AI_SIGNED_OUT = /\bthis bot'?s ai\b/i;

/** Returns the connected app key + display name when an error reports that app signed out, or null otherwise. */
export function extractSignedOutApp(error: string | undefined | null): { key: string; label: string } | null {
  if (!error || !SIGNED_OUT_SIGNAL.test(error) || BOT_AI_SIGNED_OUT.test(error)) return null;
  for (const app of KNOWN_APPS) {
    if (app.pattern.test(error)) return { key: app.key, label: app.label };
  }
  const generic = /(?:connected app\s+|couldn't read\s+|cannot read\s+|reconnect\s+)([A-Za-z][A-Za-z0-9 &_-]{1,30}?)(?:\s*(?:\.|,|is\b|has\b|signed\b|logged\b|token\b|in connected apps|$))/i.exec(error)
    ?? /\b([A-Za-z][A-Za-z0-9_-]{1,24})\s+(?:is\s+)?(?:signed out|logged out|disconnected|token expired)\b/i.exec(error);
  if (!generic) return null;
  const label = generic[1]!.trim();
  if (!label || /^(?:it|the|this|that|your|my|an|a|bot|ai)$/i.test(label)) return null;
  return { key: label.toLowerCase(), label };
}

export type FailureGuardVerdict =
  | { pause: false }
  | { pause: true; reason: "signed_out"; app: string; notice: string }
  | { pause: true; reason: "same_error"; normalizedError: string; notice: string };

/** Evaluates whether the routine's 3 newest non-manual finished runs should auto-pause the routine. */
export function evaluateFailureGuard(
  routine: Pick<Routine, "id" | "name" | "enabled" | "guardResetAt">,
  runs: readonly RoutineRun[],
  triggeringRun: RoutineRun,
): FailureGuardVerdict {
  if (!routine.enabled || isGuardExempt(triggeringRun) || triggeringRun.status !== "failed") return { pause: false };
  const floor = routine.guardResetAt ?? 0;
  const finished = runs
    .filter((run) =>
      run.routineId === routine.id
      && !isGuardExempt(run)
      && (run.status === "completed" || run.status === "failed")
      && (run.finishedAt ?? run.createdAt) >= floor,
    )
    .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt) || b.createdAt - a.createdAt);
  const newest = finished.slice(0, GUARD_FAILURE_STREAK);
  if (newest.length < GUARD_FAILURE_STREAK || !newest.every((run) => run.status === "failed")) {
    return { pause: false };
  }

  const apps = newest.map((run) => extractSignedOutApp(run.error));
  if (apps[0] && apps.every((app) => app?.key === apps[0]!.key)) {
    const label = apps[0].label;
    return {
      pause: true,
      reason: "signed_out",
      app: label,
      notice: `Paused "${routine.name}" after ${GUARD_FAILURE_STREAK} runs reported ${label} signed out. Reconnect ${label} in Connected apps, then resume the routine.`,
    };
  }

  const normalized = newest.map((run) => normalizeRoutineError(run.error));
  if (normalized[0] && normalized.every((value) => value === normalized[0])) {
    const sample = (triggeringRun.error ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
    return {
      pause: true,
      reason: "same_error",
      normalizedError: normalized[0],
      notice: `Paused "${routine.name}" after ${GUARD_FAILURE_STREAK} runs failed with the same error: ${sample}`,
    };
  }
  return { pause: false };
}

const NOT_YET_PREFIX = /^\s*(?:[*_"'`]+\s*)?(?:not\s+yet|belum)(?=$|[\s.,!?:;—–\-)"'*_`])/i;

/** True when the run's answer starts with "Not yet" (case-insensitive) or its Indonesian equivalent "Belum". */
export function isNotYetAnswer(output: string | undefined | null): boolean {
  return typeof output === "string" && NOT_YET_PREFIX.test(output);
}

export type NotYetVerdict =
  | { action: "none" }
  | { action: "recheck"; delayMs: number; delayMinutes: number; nextAttempt: number; attention: string }
  | { action: "give_up"; notice: string };

/** Evaluates the 15/30/60/120/240 min recheck ladder for a completed run whose answer starts with "Not yet" / "Belum". */
export function evaluateNotYetGuard(
  routine: Pick<Routine, "name" | "enabled"> | undefined,
  run: Pick<RoutineRun, "routineName" | "manual" | "triggerSource" | "status" | "output" | "notYetAttempt">,
): NotYetVerdict {
  if (isGuardExempt(run) || run.status !== "completed" || !isNotYetAnswer(run.output)) return { action: "none" };
  if (routine && !routine.enabled) return { action: "none" };
  const attempt = run.notYetAttempt ?? 0;
  if (attempt < NOT_YET_DELAYS_MIN.length) {
    const delayMinutes = NOT_YET_DELAYS_MIN[attempt]!;
    return {
      action: "recheck",
      delayMinutes,
      delayMs: delayMinutes * 60_000,
      nextAttempt: attempt + 1,
      attention: `Rechecking in ${delayMinutes} min (not ready yet)`,
    };
  }
  return {
    action: "give_up",
    notice: `Gave up rechecking "${routine?.name ?? run.routineName}" after ${NOT_YET_DELAYS_MIN.length} follow-up checks still reported not ready.`,
  };
}
