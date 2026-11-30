import { peerName } from "../peer-roster.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const JOB_TOOL_NAMES = new Set(["assignment_status", "report_progress", "job_notes", "update_task"]);

function jsonRecord(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const STATUS_WORDS: Record<string, string> = {
  queued: "queued, not started yet",
  running: "running",
  needs_input: "waiting on the person",
  waiting: "waiting on its own hand-offs",
  resume: "wrapping up (its hand-offs settled)",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
};
const RESULT_HEAD = 2_000;

function assignmentLine(a: Json): string {
  const id = typeof a.id === "string" && a.id ? a.id : "?";
  const who = typeof a.botName === "string" && a.botName ? `@${peerName(a.botName)}`
    : typeof a.botId === "string" && a.botId ? a.botId : "a teammate";
  const status = String(a.status ?? "unknown");
  const outcome = typeof a.outcome === "string" && a.outcome && a.outcome !== "done" && a.outcome !== status ? ` (${a.outcome})` : "";
  const detail = typeof a.outcomeDetail === "string" && a.outcomeDetail.trim() ? `: ${a.outcomeDetail.trim()}`
    : typeof a.waiting === "string" && a.waiting ? `: ${a.waiting}` : "";
  return `${id} → ${who}: ${STATUS_WORDS[status] ?? status}${outcome}${detail}`;
}

function renderAssignmentStatus(r: Json, id: string): string {
  const raw = jsonRecord(r.assignment) ? r.assignment : r;
  const a: Json = { id, ...raw, botName: raw.botName ?? r.toBotName };
  const lines = [`Assignment ${assignmentLine(a)}`];
  const question = typeof a.question === "string" ? a.question.trim() : "";
  if (question && (a.status === "needs_input" || a.outcome === "needs_input")) {
    lines.push(`It is parked on a question for the person: ${JSON.stringify(question)}. Nothing moves until the person answers it in that thread; tell them and do not keep checking.`);
  }
  const result = typeof a.result === "string" ? a.result.trim() : "";
  if (result) lines.push(`Result${result.length > RESULT_HEAD ? " (first part)" : ""}: ${result.slice(0, RESULT_HEAD)}`);
  const children = Array.isArray(r.children) ? r.children.filter(jsonRecord) : [];
  if (children.length) lines.push("Its own hand-offs:", ...children.map((child) => `- ${assignmentLine(child)}`));
  const settled = a.status === "completed" || a.status === "failed" || a.status === "cancelled" || a.status === "done";
  if (!settled) lines.push(`It is not settled. ${r.sentElsewhere === true ? "It was sent from another of your chats, so its result returns there and does not resume you here" : "Its result resumes you on its own"}; do not wait on it in this turn.`);
  return lines.join("\n");
}

export function handoffIds(r: Json): string[] {
  const receipts = Array.isArray(r.receipts) ? r.receipts.filter(jsonRecord) : [];
  return receipts.map((receipt) => receipt.requestId).filter((id): id is string => typeof id === "string" && id.trim().length > 0);
}

export async function callJobTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const { botId: BOT_ID, threadId: THREAD_ID } = context;
  const { api, apiResponse } = context.client;
  if (name === "assignment_status") {
    const id = args.id === undefined || args.id === null || args.id === "" ? "" : String(args.id).trim();
    if (id && !/^[\w-]{4,64}$/.test(id)) {
      return { text: 'assignment_status takes an optional "id" (the assignment id from a coordinate_bots receipt or list_threads) and an optional "wait_ms" (0-240000). Omit id to list every outstanding assignment of this conversation.', isError: true };
    }
    if (args.wait_ms !== undefined && (typeof args.wait_ms !== "number" || !Number.isFinite(args.wait_ms) || args.wait_ms < 0)) {
      return { text: "assignment_status wait_ms must be a whole number of milliseconds from 0 to 240000.", isError: true };
    }
    const waitMs = Math.min(Math.trunc(Number(args.wait_ms) || 0), 240_000);
    const query = new URLSearchParams();
    if (id) query.set("id", id);
    if (waitMs > 0) query.set("wait_ms", String(waitMs));
    const { ok, status, body: r } = await apiResponse(`/api/internal/assignment-status${query.size ? `?${query.toString()}` : ""}`);
    if (!ok) {
      const why = status === 404 ? `No assignment ${id || "(none given)"} is known here: check the id against your coordinate_bots receipt or list_threads.`
        : status === 403 ? `Assignment ${id} can't be read here: ${String(r.error ?? "only the conversation that sent it can read it")}.`
        : String(r.error ?? `HTTP ${status}`);
      // An id this turn sent is an instruction to finish the turn, not a failed call that ends it.
      if (r.sentThisTurn === true) return { text: why };
      return { text: why, isError: true };
    }
    if (id) return { text: renderAssignmentStatus(r, id) };
    const outstanding = Array.isArray(r.outstanding) ? r.outstanding.filter(jsonRecord) : [];
    if (!outstanding.length) return { text: "Nothing outstanding: no assignment of this conversation is still open." };
    return {
      text: `Outstanding assignments of this conversation (${outstanding.length}):\n${outstanding.map((a) => `- ${assignmentLine(a)}`).join("\n")}\nEach resumes you when it settles; do not wait on them in this turn.`,
    };
  }
  if (name === "report_progress") {
    const message = String(args.message ?? "").trim();
    if (!message) return { text: "report_progress needs message: one to three sentences for the person.", isError: true };
    const r = await api("/api/internal/threads/progress", { method: "POST", body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, message }) });
    if (r.error) return { text: String(r.error), isError: true };
    return { text: "Posted to the person's chat. Carry on with the job; your final answer still goes back by itself." };
  }
  if (name === "job_notes") {
    const { add, read, find } = args;
    if (add === undefined && read === undefined && find === undefined) {
      return { text: "job_notes needs add (rows to add), read (true), or find (search text).", isError: true };
    }
    const r = await api("/api/internal/threads/notes", { method: "POST", body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, ...(add !== undefined ? { add } : {}), ...(read !== undefined ? { read } : {}), ...(find !== undefined ? { find } : {}) }) });
    if (r.error) return { text: String(r.error), isError: true };
    return { text: JSON.stringify(r) };
  }
  if (name === "update_task") {
    const { summary, steps, update } = args;
    if (summary === undefined && steps === undefined && update === undefined) {
      return { text: "update_task needs at least one of summary, steps, or update.", isError: true };
    }
    const r = await api("/api/internal/threads/brief", {
      method: "POST",
      body: JSON.stringify({
        fromBotId: BOT_ID,
        fromThreadId: THREAD_ID,
        ...(summary !== undefined ? { summary } : {}),
        ...(steps !== undefined ? { steps } : {}),
        ...(update !== undefined ? { update } : {}),
      }),
    });
    if (r.error) return { text: String(r.error), isError: true };
    return { text: "Task updated." };
  }
  return { text: `Unknown job tool: ${name}`, isError: true };
}
