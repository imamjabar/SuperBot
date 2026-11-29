const TERMINAL_HANDOFF = new Set(["completed", "failed", "cancelled"]);
export function isTaskThread(task) {
    return task?.task === true || task?.openedBy?.reportsBack === true;
}
export function hasLiveReportingAssignment(coordinator, botId, threadId) {
    return coordinator.active().some((node) => {
        if (node.botId !== botId || node.threadId !== threadId || node.groupId || !node.parentId || node.reply === "none")
            return false;
        const parent = coordinator.node(node.parentId);
        return Boolean(parent && !TERMINAL_HANDOFF.has(parent.status) && !parent.groupId && parent.threadId !== threadId);
    });
}
export function shouldResolveReportedJob(child, task, problem, awaitingAnswer, activeDirect) {
    if (child.groupId || child.status !== "completed" || problem)
        return false;
    if (!task || !isTaskThread(task) || !task.openedBy?.reportsBack)
        return false;
    if (child.question !== undefined || (child.cards && child.cards.length > 0))
        return false;
    if (awaitingAnswer || activeDirect || task.activity === "waiting-on-you")
        return false;
    return true;
}
export function settleReportedChildTask(store, coordinator, child, parent, problem, now = Date.now) {
    const childTask = store.taskByThread(child.botId, child.threadId);
    if (!childTask)
        return;
    const activeDirect = coordinator.activeDirect(child.threadId);
    if (!child.groupId && child.status === "completed" && !problem && !childTask.closedBy && !activeDirect
        && childTask.openedBy?.kind === "work" && childTask.openedBy.botId === parent.botId) {
        store.setTaskClosedBy(child.botId, child.threadId, { botId: parent.botId, name: store.bot(parent.botId)?.name ?? childTask.openedBy.name, at: now() });
    }
    if (shouldResolveReportedJob(child, childTask, problem, coordinator.awaitingAnswer(child.threadId), activeDirect)) {
        store.patchTask(child.botId, child.threadId, { resolvedAt: now(), resolvedBy: "bot" });
    }
}
export function onTurnStartedForTask(store, botId, threadId, clearUnread) {
    store.setTaskClosedBy(botId, threadId, null);
    const task = store.taskByThread(botId, threadId);
    const reopen = task && (task.resolvedAt !== undefined || task.resolvedBy !== undefined)
        ? { resolvedAt: undefined, resolvedBy: undefined }
        : {};
    if (clearUnread || "resolvedAt" in reopen) {
        store.patchTask(botId, threadId, { ...(clearUnread ? { unread: false } : {}), ...reopen });
    }
}
export function parseResolvedAtPatch(raw, task) {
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
