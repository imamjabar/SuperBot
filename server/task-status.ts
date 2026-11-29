import type { Coordinator, HandoffView } from "./coordinator.ts";
import type { Store, TaskPatch, TaskRecord } from "./store.ts";

const TERMINAL_HANDOFF = new Set<HandoffView["status"]>(["completed", "failed", "cancelled"]);

export function isTaskThread(task: Pick<TaskRecord, "task" | "openedBy"> | null | undefined): boolean {
  return task?.task === true || task?.openedBy?.reportsBack === true;
}

export function hasLiveReportingAssignment(
  coordinator: Pick<Coordinator, "active" | "node">,
  botId: string,
  threadId: string,
): boolean {
  return coordinator.active().some((node) => {
    if (node.botId !== botId || node.threadId !== threadId || node.groupId || !node.parentId || node.reply === "none") return false;
    const parent = coordinator.node(node.parentId);
    return Boolean(parent && !TERMINAL_HANDOFF.has(parent.status) && !parent.groupId && parent.threadId !== threadId);
  });
}

export function shouldResolveReportedJob(
  child: Pick<HandoffView, "groupId" | "status" | "question" | "cards" | "threadId">,
  task: Pick<TaskRecord, "task" | "openedBy" | "activity"> | undefined,
  problem: string | undefined,
  awaitingAnswer: boolean,
  activeDirect: boolean,
): boolean {
  if (child.groupId || child.status !== "completed" || problem) return false;
  if (!task || !isTaskThread(task) || !task.openedBy?.reportsBack) return false;
  if (child.question !== undefined || (child.cards && child.cards.length > 0)) return false;
  if (awaitingAnswer || activeDirect || task.activity === "waiting-on-you") return false;
  return true;
}

export function settleReportedChildTask(
  store: Pick<Store, "bot" | "taskByThread" | "setTaskClosedBy" | "patchTask">,
  coordinator: Pick<Coordinator, "activeDirect" | "awaitingAnswer">,
  child: Pick<HandoffView, "botId" | "threadId" | "groupId" | "status" | "question" | "cards">,
  parent: Pick<HandoffView, "botId">,
  problem: string | undefined,
  now: () => number = Date.now,
): void {
  const childTask = store.taskByThread(child.botId, child.threadId);
  if (!childTask) return;
  const activeDirect = coordinator.activeDirect(child.threadId);
  if (!child.groupId && child.status === "completed" && !problem && !childTask.closedBy && !activeDirect
    && childTask.openedBy?.kind === "work" && childTask.openedBy.botId === parent.botId) {
    store.setTaskClosedBy(child.botId, child.threadId,
      { botId: parent.botId, name: store.bot(parent.botId)?.name ?? childTask.openedBy.name, at: now() });
  }
  if (shouldResolveReportedJob(child, childTask, problem, coordinator.awaitingAnswer(child.threadId), activeDirect)) {
    store.patchTask(child.botId, child.threadId, { resolvedAt: now(), resolvedBy: "bot" });
  }
}

export function onTurnStartedForTask(
  store: Pick<Store, "taskByThread" | "setTaskClosedBy" | "patchTask">,
  botId: string,
  threadId: string,
  clearUnread: boolean,
): void {
  store.setTaskClosedBy(botId, threadId, null);
  const task = store.taskByThread(botId, threadId);
  const reopen = task && (task.resolvedAt !== undefined || task.resolvedBy !== undefined)
    ? { resolvedAt: undefined, resolvedBy: undefined }
    : {};
  if (clearUnread || "resolvedAt" in reopen) {
    store.patchTask(botId, threadId, { ...(clearUnread ? { unread: false } : {}), ...reopen });
  }
}

export type ResolvedAtPatchResult =
  | { ok: true; patch: Pick<TaskPatch, "resolvedAt" | "resolvedBy">; reopen: boolean }
  | { ok: false; status: 400; error: string };

export function parseResolvedAtPatch(
  raw: unknown,
  task: Pick<TaskRecord, "task" | "openedBy"> | undefined,
): ResolvedAtPatchResult {
  if (!isTaskThread(task)) {
    return { ok: false, status: 400, error: "resolvedAt is only valid on task threads" };
  }
  if (raw === null) {
    return { ok: true, patch: { resolvedAt: undefined, resolvedBy: undefined }, reopen: true };
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return { ok: true, patch: { resolvedAt: raw, resolvedBy: "person" }, reopen: false };
  }
  return { ok: false, status: 400, error: "resolvedAt must be a timestamp, or null to reopen" };
}
