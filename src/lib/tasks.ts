import type { Dispatch } from "react";
import type { Routine } from "@/lib/routines";
import { localizedTaskTitle } from "@/lib/task-title";
import { api, openBotThread, type Action, type Bot, type BotAnnouncement, type Message, type Task } from "@/state/store";
import { isTaskThread } from "./job-threads";

export { isTaskThread };

export type TaskStatus = "working" | "resolved";
export type TaskDisplayState = "needs-input" | "working" | "resolved";
export type TasksTab = "today" | "all";

export interface TaskEntry {
  bot: Bot;
  task: Task;
  recency: number;
  status: TaskStatus;
  needsInput: boolean;
}

export interface ScheduledEntry {
  routine: Routine;
  bot?: Bot;
}

export type TaskReturnOrigin =
  | { kind: "tasks" }
  | { kind: "chat"; botId: string; threadId: string };

export interface TaskJobNode {
  id: string;
  rootId: string;
  parentId?: string;
  depth: number;
  botId: string;
  botName: string;
  threadId: string;
  threadTitle?: string;
  groupId?: string;
  status: "queued" | "running" | "waiting" | "needs_input" | "resume" | "completed" | "failed" | "cancelled";
  outcome?: string;
  outcomeDetail?: string;
  question?: string;
  startedAt?: number;
  finishedAt?: number;
  result?: string;
}

export interface TaskJobView {
  threadId: string;
  state: string;
  reason: string;
  version: string;
  nodes: TaskJobNode[];
}

export function isListedTask(
  task: Pick<Task, "task" | "openedBy" | "routineRunId" | "archivedAt"> | null | undefined,
): boolean {
  return Boolean(task && !task.routineRunId && task.archivedAt === undefined && isTaskThread(task));
}

export function taskStatus(task: Pick<Task, "resolvedAt">): TaskStatus {
  return task.resolvedAt !== undefined ? "resolved" : "working";
}

export function taskNeedsInput(task: Pick<Task, "resolvedAt" | "activity">): boolean {
  return task.resolvedAt === undefined && task.activity === "waiting-on-you";
}

export function taskDisplayState(task: Pick<Task, "resolvedAt" | "activity">): TaskDisplayState {
  if (task.resolvedAt !== undefined) return "resolved";
  return task.activity === "waiting-on-you" ? "needs-input" : "working";
}

export function taskRecency(task: Pick<Task, "brief" | "updatedAt" | "resolvedAt" | "createdAt">): number {
  return Math.max(
    task.brief?.updatedAt ?? 0,
    task.updatedAt ?? 0,
    task.resolvedAt ?? 0,
    task.createdAt ?? 0,
  );
}

export function taskLatestUpdateText(task: Pick<Task, "brief">): string | undefined {
  const first = task.brief?.updates?.[0]?.text?.trim();
  return first || undefined;
}

export function taskUpdateCount(task: Pick<Task, "brief">): number {
  return task.brief?.updates?.length ?? 0;
}

export function isSameLocalDay(at: number, now: number): boolean {
  if (!Number.isFinite(at) || at <= 0) return false;
  const a = new Date(at);
  const b = new Date(now);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function isTodayTask(entry: Pick<TaskEntry, "status" | "recency">, now = Date.now()): boolean {
  return entry.status === "working" || isSameLocalDay(entry.recency, now);
}

export function collectTasks(bots: readonly Bot[]): TaskEntry[] {
  const entries: TaskEntry[] = [];
  for (const bot of bots) {
    if (bot.hidden) continue;
    for (const task of bot.tasks ?? []) {
      if (!isListedTask(task)) continue;
      entries.push({
        bot,
        task,
        recency: taskRecency(task),
        status: taskStatus(task),
        needsInput: taskNeedsInput(task),
      });
    }
  }
  return entries;
}

export function filterTasks(
  entries: readonly TaskEntry[],
  options: { tab: TasksTab; query?: string; now?: number },
): TaskEntry[] {
  const now = options.now ?? Date.now();
  const needle = (options.query ?? "").trim().toLowerCase();
  return entries.filter((entry) => {
    if (options.tab === "today" && !isTodayTask(entry, now)) return false;
    if (!needle) return true;
    const raw = entry.task.title.toLowerCase();
    const localized = localizedTaskTitle(entry.task.title).toLowerCase();
    return raw.includes(needle) || localized.includes(needle);
  });
}

export function sortWorkingTasks(entries: readonly TaskEntry[]): TaskEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.needsInput) - Number(a.needsInput) ||
      b.recency - a.recency ||
      a.task.threadId.localeCompare(b.task.threadId),
  );
}

export function sortResolvedTasks(entries: readonly TaskEntry[]): TaskEntry[] {
  return [...entries].sort(
    (a, b) =>
      (b.task.resolvedAt ?? b.recency) - (a.task.resolvedAt ?? a.recency) ||
      b.recency - a.recency ||
      a.task.threadId.localeCompare(b.task.threadId),
  );
}

export function groupTasks(
  entries: readonly TaskEntry[],
  options: { tab: TasksTab; query?: string; now?: number },
): { working: TaskEntry[]; resolved: TaskEntry[] } {
  const visible = filterTasks(entries, options);
  const working: TaskEntry[] = [];
  const resolved: TaskEntry[] = [];
  for (const entry of visible) {
    if (entry.status === "resolved") resolved.push(entry);
    else working.push(entry);
  }
  return {
    working: sortWorkingTasks(working),
    resolved: sortResolvedTasks(resolved),
  };
}

export function needsInputTaskCount(bots: readonly Bot[]): number {
  let count = 0;
  for (const bot of bots) {
    if (bot.hidden) continue;
    for (const task of bot.tasks ?? []) {
      if (isListedTask(task) && taskNeedsInput(task)) count += 1;
    }
  }
  return count;
}

export function scheduledRoutines(
  routines: readonly Routine[],
  bots: readonly Bot[],
  query?: string,
): ScheduledEntry[] {
  const visibleBots = new Map<string, Bot>();
  for (const bot of bots) {
    if (!bot.hidden) visibleBots.set(bot.id, bot);
  }
  const needle = (query ?? "").trim().toLowerCase();
  return routines
    .filter((routine) => {
      if (!routine.enabled) return false;
      if (routine.botId && !visibleBots.has(routine.botId)) return false;
      if (!needle) return true;
      return routine.name.toLowerCase().includes(needle);
    })
    .sort(
      (a, b) =>
        (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) ||
        a.name.localeCompare(b.name),
    )
    .map((routine) => ({ routine, bot: visibleBots.get(routine.botId) }));
}

export function helperJobNodes(
  nodes: readonly TaskJobNode[],
  ownerBotId: string,
  taskThreadId: string,
): TaskJobNode[] {
  return nodes.filter((node) => node.threadId !== taskThreadId && node.botId !== ownerBotId);
}

const PROGRESS_OR_RESULT_TOOL = /^(?:Still working|Back with|Resumed with)|replied|— failed|— cancelled/i;

export function isTaskOpenChip(
  message: Message,
  bots: readonly Pick<Bot, "id" | "tasks">[],
): boolean {
  if (message.kind !== "activity" || !message.threadRef || message.tool?.ok === false) return false;
  if (message.roomRequest?.phase === "result") return false;
  if (message.tool?.name && PROGRESS_OR_RESULT_TOOL.test(message.tool.name)) return false;
  const targetBot = bots.find((candidate) => candidate.id === message.threadRef?.botId);
  const targetTask = targetBot?.tasks?.find((candidate) => candidate.threadId === message.threadRef?.threadId);
  return isTaskThread(targetTask);
}

export function formatResolvedDate(at: number, locale: string): string {
  return new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

export function formatNextRunShort(at: number, locale: string): string {
  return new Date(at).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

export function formatBriefTime(at: number, locale: string): string {
  return new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

const returnOrigins = new Map<string, TaskReturnOrigin>();

export function setTaskReturnOrigin(threadId: string, origin: TaskReturnOrigin): void {
  returnOrigins.set(threadId, origin);
}

export function peekTaskReturnOrigin(threadId: string): TaskReturnOrigin {
  return returnOrigins.get(threadId) ?? { kind: "tasks" };
}

export function consumeTaskReturnOrigin(threadId: string): TaskReturnOrigin {
  const origin = returnOrigins.get(threadId) ?? { kind: "tasks" };
  returnOrigins.delete(threadId);
  return origin;
}

export function openTaskThread(
  dispatch: Dispatch<Action>,
  bot: Pick<Bot, "id" | "threadId">,
  threadId: string,
  origin: TaskReturnOrigin,
): void {
  setTaskReturnOrigin(threadId, origin);
  openBotThread(dispatch, bot, threadId);
}

export async function patchTaskResolved(
  botId: string,
  threadId: string,
  resolvedAt: number | null,
  dispatch: Dispatch<Action>,
  request: typeof api = api,
): Promise<{ task?: Task; bot?: BotAnnouncement }> {
  const result = await request<{ task?: Task; bot?: BotAnnouncement }>(
    `/api/bots/${botId}/tasks/${threadId}`,
    { method: "PATCH", body: JSON.stringify({ resolvedAt }) },
  );
  if (result?.bot) dispatch({ type: "botPatched", bot: result.bot });
  return result;
}

export async function createTaskFromInput(
  text: string,
  options?: { botId?: string; title?: string },
  request: typeof api = api,
): Promise<{ botId: string; threadId: string }> {
  return request<{ botId: string; threadId: string }>("/api/tasks", {
    method: "POST",
    body: JSON.stringify({
      text,
      ...(options?.botId ? { botId: options.botId } : {}),
      ...(options?.title ? { title: options.title } : {}),
    }),
  });
}

export async function fetchTaskJob(
  threadId: string,
  request: typeof api = api,
): Promise<TaskJobView> {
  return request<TaskJobView>(`/api/threads/${threadId}/job?since=0`);
}
