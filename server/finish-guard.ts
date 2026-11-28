import type { ToolCallEvidence } from "./claim-check.ts";
import { needsInputQuestion } from "./runtime-coordinator.ts";

export const MAX_PLAN_CARRY_ONS = 6;
export const MAX_OTHER_CARRY_ONS = 2;

export interface PlanSnapshot {
  openCount: number;
  doneCount: number;
  total: number;
  openSteps: string[];
}

export interface FinishGuardState {
  planCarryOns: number;
  otherCarryOns: number;
  lastOpenPlanSteps?: number;
}

export type FinishGuardReason = "open-plan" | "announced-next-step" | "continue-check";

export type FinishGuardDecision =
  | { action: "done" }
  | { action: "carry-on"; reason: FinishGuardReason; note: string; nextState: FinishGuardState };

export interface FinishGuardInput {
  enabled: boolean;
  ok: boolean;
  stopped: boolean;
  newUserMessageArrived: boolean;
  waitingOnHuman?: boolean;
  reply: string;
  userPrompt?: string;
  tools: readonly ToolCallEvidence[];
  toolRanAfterReply?: boolean;
  state?: FinishGuardState;
}

const PLAN_TOOL = /(?:^|[:_])(?:todowrite|todo_write|update_plan|plan_write|write_plan)$/i;
const ACP_PLAN_TITLE = /^Plan:\s*(\d+)\s+of\s+(\d+)\s+done(?:\s+—\s+(?:next:\s*)?(.+))?$/i;
const CLOSED_STATUS = new Set(["completed", "done", "cancelled", "canceled", "skipped"]);

const FENCED_CODE = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`\n]+`/g;
const URL_PATTERN = /https?:\/\/\S+/gi;

const CONDITIONAL_OR_OFFER = /\b(?:if you|when you|once you|unless you|after you|let me know|would you like|do you want|want me to|kalau (?:kamu|anda|mau)|jika (?:kamu|anda|perlu)|beri tahu|kabari)\b/i;

const ANNOUNCED_NEXT_STEP = new RegExp(
  [
    "^(?:(?:now|next|first|okay|ok|alright|great|sure|got it|understood)[,:\\s-]+)*let me\\s+(?:check|look|read|open|inspect|run|test|verify|search|find|fetch|pull|edit|update|fix|write|create|build|start|do|see|investigate|dig|review|grab|try|send|save|deploy|push|commit|install)\\b",
    "^(?:(?:now|next|first|okay|ok|alright|great|sure)[,:\\s-]+)*i(?:'ll| will|'m going to| am going to)\\s+(?:now\\s+)?(?:check|look|read|open|inspect|run|test|verify|search|find|fetch|pull|edit|update|fix|write|create|build|start|proceed|continue|move on|investigate|review|try|send|save|deploy|push|commit|install)\\b",
    "^(?:(?:now|next)[,:\\s-]+)*(?:going to|time to|starting to|proceeding to|moving on to)\\s+[a-z]",
    "^(?:checking|looking into|reading|inspecting|running|testing|searching|fetching|updating|fixing|investigating)\\b[^.?!\\n]{0,80}(?:\\.\\.\\.|…|:)$",
    "^(?:(?:sekarang|selanjutnya|berikutnya|baik|oke|ok|siap)[,:\\s-]+)*(?:saya|aku)\\s+(?:akan|mau)\\s+(?:cek|periksa|lihat|baca|buka|jalankan|tes|uji|cari|ambil|ubah|edit|perbaiki|tulis|buat|mulai|lanjut(?:kan)?|kirim|simpan|pasang|install|coba|telusuri)\\b",
    "^(?:(?:sekarang|selanjutnya|baik|oke)[,:\\s-]+)*(?:mari|biar)\\s+(?:saya|aku|kita)\\s+(?:cek|periksa|lihat|baca|buka|jalankan|cari|ubah|perbaiki|buat|lanjut(?:kan)?|coba)\\b",
    "^(?:sedang|lagi)\\s+(?:mengecek|memeriksa|melihat|membaca|mencari|menjalankan|memperbaiki)\\b[^.?!\\n]{0,80}(?:\\.\\.\\.|…|:)$",
  ].join("|"),
  "i",
);

const CONTINUE_CHECK = new RegExp(
  [
    "^(?:(?:would you like|do you want)\\s+me\\s+to|(?:want\\s+me\\s+to)|(?:shall|should|can|may)\\s+(?:i|we))\\s+(?:continue|proceed|go on|keep going|carry on|go ahead|move on|do the rest|finish(?:\\s+(?:the\\s+rest|it|up|this))?)(?:\\s+(?:with\\s+)?(?:the\\s+rest|this|now|from\\s+here|to\\s+the\\s+next\\s+step))?\\s*\\?$",
    "^(?:ready\\s+to\\s+)?(?:continue|proceed|keep\\s+going|go\\s+ahead)\\s*\\?$",
    "^(?:apakah\\s+)?(?:(?:mau|ingin|perlu|boleh|bisa)\\s+)?(?:(?:saya|aku|kita)\\s+)?(?:lanjut|lanjutkan|teruskan)(?:\\s+(?:saja|aja|sekarang|ke\\s+langkah\\s+berikutnya|sisanya|tidak|nggak|gak|kah))?\\s*\\?$",
  ].join("|"),
  "i",
);

const USER_ASKED_TO_PAUSE = new RegExp(
  [
    "\\b(?:plan\\s+first|only\\s+(?:plan|outline|propose|draft|step\\s*1)|just\\s+(?:plan|outline|propose|draft)|ask\\s+(?:me\\s+)?(?:first|before)|wait\\s+for\\s+(?:my\\s+)?(?:ok|approval|confirmation|review)|let\\s+me\\s+review\\s+(?:first|before)|don'?t\\s+(?:edit|change|apply|execute|run|send|implement)\\s+yet|stop\\s+after\\s+step)\\b",
    "\\b(?:rencana(?:kan)?\\s+dulu|buat\\s+rencana\\s+saja|tanya\\s+dulu|konfirmasi\\s+dulu|tunggu\\s+persetujuan|jangan\\s+langsung|hanya\\s+langkah\\s+pertama|cuma\\s+rencana)\\b",
  ].join("|"),
  "i",
);

function parsePlanEntries(input: string | undefined): PlanSnapshot | null {
  if (!input) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    return null;
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? (["todos", "plan", "steps", "items", "entries"]
        .map((key) => (parsed as Record<string, unknown>)[key])
        .find(Array.isArray) as unknown[] | undefined)
      : undefined;
  if (!list || list.length === 0) return null;
  const openSteps: string[] = [];
  let doneCount = 0;
  let total = 0;
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const label = [record.content, record.step, record.title, record.text, record.task]
      .find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim();
    const status = typeof record.status === "string" ? record.status.toLowerCase().trim() : "";
    if (!label && !status) continue;
    total += 1;
    if (CLOSED_STATUS.has(status)) {
      doneCount += 1;
    } else {
      openSteps.push((label ?? "remaining step").slice(0, 80));
    }
  }
  if (total === 0) return null;
  return { openCount: total - doneCount, doneCount, total, openSteps };
}

export function extractOpenPlanSteps(tools: readonly ToolCallEvidence[]): PlanSnapshot | null {
  let latest: PlanSnapshot | null = null;
  for (const tool of tools) {
    if (tool.ok === false) continue;
    const acpMatch = ACP_PLAN_TITLE.exec(tool.name.trim());
    if (acpMatch) {
      const fromJson = parsePlanEntries(tool.input);
      if (fromJson) {
        latest = fromJson;
      } else {
        const doneCount = Number(acpMatch[1]);
        const total = Number(acpMatch[2]);
        const openCount = Math.max(0, total - doneCount);
        const focus = acpMatch[3]?.trim();
        latest = { openCount, doneCount, total, openSteps: openCount > 0 && focus ? [focus] : [] };
      }
      continue;
    }
    if (PLAN_TOOL.test(tool.name.trim())) {
      const parsed = parsePlanEntries(tool.input);
      if (parsed) latest = parsed;
    }
  }
  return latest;
}

function stripNonProse(text: string): string {
  return text.replace(FENCED_CODE, " ").replace(INLINE_CODE, " ").replace(URL_PATTERN, " ");
}

function splitSentences(text: string): string[] {
  return stripNonProse(text)
    .split(/\n+|(?<=[.!?…])\s+/)
    .map((part) => part.replace(/^[\s\-*•>]+/, "").replace(/[*_~]+/g, "").trim())
    .filter(Boolean);
}

export function isContinueCheckQuestion(reply: string): boolean {
  if (!reply.trim() || needsInputQuestion(reply) !== undefined) return false;
  const sentences = splitSentences(reply);
  if (!sentences.length) return false;
  const last = sentences[sentences.length - 1]!;
  if (!CONTINUE_CHECK.test(last)) return false;
  // A real question just before "Shall I continue?" still needs the person's answer.
  const earlierQuestions = sentences.slice(Math.max(0, sentences.length - 4), -1).some((line) => line.endsWith("?") && !CONTINUE_CHECK.test(line));
  return !earlierQuestions;
}

export function endsWithRealQuestion(reply: string): boolean {
  if (!reply.trim()) return false;
  if (needsInputQuestion(reply) !== undefined) return true;
  const sentences = splitSentences(reply);
  if (!sentences.length) return false;
  const last = sentences[sentences.length - 1]!;
  if (!last.endsWith("?")) return false;
  return !isContinueCheckQuestion(reply);
}

export function userAskedToPause(prompt: string | undefined): boolean {
  return Boolean(prompt && USER_ASKED_TO_PAUSE.test(prompt));
}

export function hasAnnouncedNextStep(reply: string, toolRanAfterReply = false): boolean {
  if (toolRanAfterReply || !reply.trim()) return false;
  const sentences = splitSentences(reply);
  if (!sentences.length) return false;
  const last = sentences[sentences.length - 1]!;
  if (last.endsWith("?") || CONDITIONAL_OR_OFFER.test(last)) return false;
  return ANNOUNCED_NEXT_STEP.test(last);
}

function carryOnNote(reason: FinishGuardReason, plan?: PlanSnapshot | null): string {
  if (reason === "open-plan" && plan) {
    const preview = plan.openSteps.slice(0, 3).join("; ");
    return `[SuperBot: your plan still has ${plan.openCount} open step${plan.openCount === 1 ? "" : "s"}${preview ? ` (${preview})` : ""}. Carry on and finish them now, updating your plan as you complete each step, or say plainly if you are blocked or need input.]`;
  }
  if (reason === "announced-next-step") {
    return "[SuperBot: your last reply announced a next step without running it. Carry on and do it now, or say plainly what blocked you.]";
  }
  return "[SuperBot: the person already asked for the whole job — do not pause to ask whether to continue. Carry on and finish it now, unless you need a specific decision or missing information.]";
}

export function evaluateFinishGuard(input: FinishGuardInput): FinishGuardDecision {
  if (!input.enabled || !input.ok || input.stopped || input.newUserMessageArrived || input.waitingOnHuman) {
    return { action: "done" };
  }
  if (!input.reply.trim() || endsWithRealQuestion(input.reply)) {
    return { action: "done" };
  }

  const state: FinishGuardState = input.state ?? { planCarryOns: 0, otherCarryOns: 0 };
  const plan = extractOpenPlanSteps(input.tools);

  if (plan && plan.openCount > 0) {
    const madeProgress = state.lastOpenPlanSteps === undefined || plan.openCount < state.lastOpenPlanSteps;
    if (madeProgress && state.planCarryOns < MAX_PLAN_CARRY_ONS) {
      return {
        action: "carry-on",
        reason: "open-plan",
        note: carryOnNote("open-plan", plan),
        nextState: { ...state, planCarryOns: state.planCarryOns + 1, lastOpenPlanSteps: plan.openCount },
      };
    }
    return { action: "done" };
  }

  // If a prior plan carry-on ran and this turn emitted no plan update, no step was closed.
  if (state.planCarryOns > 0 && state.lastOpenPlanSteps !== undefined && !plan) {
    return { action: "done" };
  }

  if (hasAnnouncedNextStep(input.reply, input.toolRanAfterReply)) {
    if (state.otherCarryOns < MAX_OTHER_CARRY_ONS) {
      return {
        action: "carry-on",
        reason: "announced-next-step",
        note: carryOnNote("announced-next-step"),
        nextState: { ...state, otherCarryOns: state.otherCarryOns + 1 },
      };
    }
    return { action: "done" };
  }

  if (isContinueCheckQuestion(input.reply) && !userAskedToPause(input.userPrompt)) {
    if (state.otherCarryOns < MAX_OTHER_CARRY_ONS) {
      return {
        action: "carry-on",
        reason: "continue-check",
        note: carryOnNote("continue-check"),
        nextState: { ...state, otherCarryOns: state.otherCarryOns + 1 },
      };
    }
  }

  return { action: "done" };
}
