// A routine as a person, a bot or an import asked for it, checked and cleaned before RoutineManager keeps it.
import { approvalModeFor, type ApprovalMode } from "../shared/approval-mode.ts";
import { runsOnce } from "../shared/limit-reset.ts";
import type { RoutineProbeConfig } from "../shared/routines.ts";
import { cleanAttachments, cleanTimeoutMinutes } from "./routine-attachments.ts";
import { loadChecks, loadModelSelection } from "./routine-load.ts";
import { PROBE_KINDS } from "./routine-probes.ts";
import { cleanSchedule } from "./routine-schedules.ts";
import type { ModelSelection } from "../shared/wire.ts";
import type { Routine, RoutineInput } from "./routines.ts";
import { userErrorThrown } from "./user-errors.ts";

type Refusal = { status: number; error: string };

/** What a routine's model is held to: the checks a bot's own model change gets. */
export interface RoutineModelChecks {
  check(raw: unknown): { ok: true; selection: ModelSelection } | ({ ok: false } & Refusal);
  bot(botId: string): (Parameters<typeof approvalModeFor>[0] & { modelSelection: ModelSelection }) | null | undefined;
  engineSwitchNeedsAsk(mode: ApprovalMode, from: ModelSelection, to: ModelSelection): boolean;
}

export const ROUTINE_MODEL_PERMISSIONS = "That model runs on another engine, which can't keep this bot's permission level. Choose a model on the bot's own engine, or change the bot's permissions first.";

/** A run's thread keeps its bot's permission level, so its model may change engines only where a bot's own model change could
 * without dropping to Ask: a Custom grant never leaves its engine, and Auto-accept edits stops at an engine without it. */
function keepsPermissions(checks: Pick<RoutineModelChecks, "bot" | "engineSwitchNeedsAsk">, botId: string, selection: ModelSelection): boolean {
  const bot = checks.bot(botId);
  return !bot || !checks.engineSwitchNeedsAsk(approvalModeFor(bot), bot.modelSelection, selection);
}

/** Checks a requested routine model the way a bot's is checked, and leaves the checked form in the body. A move to another bot
 * checks the model the routine already has against that bot. */
export function routineModelRefusal(body: unknown, checks: RoutineModelChecks, existing?: Pick<Routine, "botId" | "modelSelection">): Refusal | null {
  const fields = body && typeof body === "object" ? body as { modelSelection?: unknown; botId?: unknown } : {};
  if (fields.modelSelection == null && fields.botId === undefined) return null;
  let selection = fields.modelSelection === null ? undefined : existing?.modelSelection;
  if (fields.modelSelection != null) {
    const checked = checks.check(fields.modelSelection);
    if (!checked.ok) return { status: checked.status, error: checked.error };
    selection = (body as { modelSelection: ModelSelection }).modelSelection = checked.selection;
  }
  const botId = typeof fields.botId === "string" ? fields.botId : existing?.botId;
  return selection && botId && !keepsPermissions(checks, botId, selection) ? { status: 400, error: ROUTINE_MODEL_PERMISSIONS } : null;
}

/** The model a run opens its thread on: the routine's own, unless its bot's permissions changed since so that it no longer may. */
export function routineThreadModel(routine: Pick<Routine, "botId" | "modelSelection"> | undefined,
  checks: Pick<RoutineModelChecks, "bot" | "engineSwitchNeedsAsk">): ModelSelection | undefined {
  return routine?.modelSelection && keepsPermissions(checks, routine.botId, routine.modelSelection) ? routine.modelSelection : undefined;
}

const GITHUB_REPO = /^[\w.-]+\/[\w.-]+$/;
const GITHUB_BRANCH = /^[\w./-]{1,100}$/;

export function cleanProbe(value: RoutineInput["probe"]): RoutineProbeConfig | undefined {
  if (value == null) return undefined;
  if (typeof value !== "object") throw new Error("Enter an http or https URL to watch");
  const rawUrl = typeof value.url === "string" ? value.url.trim() : "";
  if (!rawUrl || rawUrl.length > 2048) throw new Error("Enter an http or https URL to watch");
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { throw new Error("Enter an http or https URL to watch"); }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
    throw new Error("Enter an http or https URL without credentials");
  }
  const selector = typeof value.selector === "string" ? value.selector.trim() : undefined;
  if (selector !== undefined && (selector.length > 256 || /[\r\n\0]/.test(selector))) {
    throw new Error("Choose a valid CSS selector");
  }
  return { url: rawUrl, ...(selector ? { selector } : {}) };
}

export function cleanGithub(value: RoutineInput["github"]): { repo: string; branch?: string } | undefined {
  if (value == null) return undefined;
  if (typeof value !== "object") throw new Error("Choose a GitHub repository like owner/repo");
  const repo = typeof value.repo === "string" ? value.repo.trim() : "";
  if (!GITHUB_REPO.test(repo)) throw new Error("Choose a GitHub repository like owner/repo");
  const branch = typeof value.branch === "string" ? value.branch.trim() : undefined;
  if (branch !== undefined && !GITHUB_BRANCH.test(branch)) throw new Error("Choose a valid GitHub branch");
  return { repo, ...(branch ? { branch } : {}) };
}

export function sanitizeInput(input: RoutineInput, after: number): Omit<Routine, "id" | "createdAt" | "updatedAt" | "nextRunAt"> {
  const name = String(input.name ?? "").trim().slice(0, 80);
  const prompt = String(input.prompt ?? "").trim().slice(0, 20_000);
  const botId = String(input.botId ?? "").trim();
  if (!name) throw new Error("Give the routine a name");
  if (!prompt) throw new Error("Tell the bot what to do");
  if (!botId) throw new Error("Choose a bot");
  const target = input.target ?? "bot";
  if (target !== "bot" && target !== "room-goal") throw new Error("Choose a valid routine target");
  const groupId = typeof input.groupId === "string" ? input.groupId.trim() : "";
  const runOn = input.runOn ?? "maus";
  if (runOn !== "maus" && runOn !== "cloud") throw new Error("Choose where this routine runs");
  const attachments = cleanAttachments(input.attachments);
  const timeoutMinutes = cleanTimeoutMinutes(input.timeoutMinutes);
  if (target === "room-goal" && runOn === "cloud") {
    throw new Error("Room goals can only run on this computer");
  }
  if (target === "room-goal" && attachments.length > 0) {
    throw new Error("Room goals do not support attachments yet");
  }
  if (runOn === "cloud" && attachments.length > 0) {
    throw new Error("Attachments can only run on this computer until cloud file staging is available");
  }
  const continuity = input.continuity === true;
  if (input.overlap !== undefined && input.overlap !== "skip" && input.overlap !== "queue") {
    throw new Error("Choose skip or queue for overlapping runs");
  }
  if (continuity && target === "room-goal") {
    throw new Error("Room goals do not carry continuity yet");
  }
  const sameConversation = input.sameConversation === true;
  if (sameConversation && target === "room-goal") throw new Error("Room goals do not keep one conversation");
  const modelSelection = input.modelSelection == null ? undefined : loadModelSelection(input.modelSelection);
  if (input.modelSelection != null && !modelSelection) throw new Error("Choose a model: an engine, a model id, and an effort level or a variant, not both");
  if (modelSelection && target === "room-goal") throw new Error("Room goals run on their bots' own models");
  const schedule = cleanSchedule(input.schedule, after);
  if (modelSelection && schedule.type === "limit_reset") throw new Error("A limit-reset routine continues its conversation on that conversation's model");
  if (sameConversation && schedule.type === "limit_reset") throw new Error("A limit-reset routine already continues its conversation");
  const asked = Array.isArray(input.checks) && input.checks.length === 0 ? null : input.checks;
  const checks = asked == null ? undefined : loadChecks(asked);
  if (asked != null && (!checks || checks.length !== new Set(asked).size)) throw userErrorThrown("serverError.routine.checks");
  const github = cleanGithub(input.github);
  if (checks?.includes("github") && !github?.repo) throw new Error("Choose a GitHub repository like owner/repo");
  const probe = cleanProbe(input.probe);
  if (checks?.some((check) => (PROBE_KINDS as readonly string[]).includes(check)) && !probe?.url) {
    throw new Error("Enter an http or https URL to watch");
  }
  if (checks && (target !== "bot" || runsOnce(schedule))) throw userErrorThrown("serverError.routine.checksRepeat");
  if (input.access != null && input.access !== "read-and-draft") throw userErrorThrown("serverError.routine.access");
  if (input.deliver != null && (input.deliver !== "brief" || target !== "bot")) throw userErrorThrown("serverError.routine.deliver");
  return {
    name,
    prompt,
    target,
    botId,
    groupId: target === "room-goal" && groupId ? groupId : undefined,
    runOn,
    enabled: input.enabled !== false,
    schedule,
    durationMinutes: Math.min(240, Math.max(5, Math.round(Number(input.durationMinutes) || 30))),
    ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
    attachments,
    ...(continuity ? { continuity: true } : {}),
    ...(sameConversation ? { sameConversation: true } : {}),
    ...(modelSelection ? { modelSelection } : {}),
    ...(input.overlap === "queue" ? { overlap: "queue" as const } : {}),
    ...(input.runOnStartup === true && !runsOnce(schedule) ? { runOnStartup: true } : {}),
    ...(checks ? { checks } : {}),
    ...(github ? { github } : {}),
    ...(probe ? { probe } : {}),
    ...(input.access === "read-and-draft" ? { access: "read-and-draft" as const } : {}),
    ...(input.deliver === "brief" ? { deliver: "brief" as const } : {}),
  };
}
