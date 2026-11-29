import { applyTaskBriefPatch } from "../task-brief.js";
import { isTaskThread } from "../task-status.js";
import { PASS } from "./table.js";
/** Only dispatch inside the internal capability gate: `botId` and `threadId` come from the caller's capability. */
export function createInternalTaskBriefRoute(deps) {
    return async ({ res, path, method, json }) => {
        if (method !== "POST" || path !== "/api/internal/threads/brief")
            return PASS;
        if (!deps.ownsThread(deps.botId, deps.threadId)) {
            return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        const task = deps.store.taskByThread(deps.botId, deps.threadId);
        if (!task || !isTaskThread(task)) {
            return json(res, 409, { error: "update_task is only available on task threads, not the main chat." });
        }
        const body = await deps.readBody();
        const applied = applyTaskBriefPatch(task.brief, body, (deps.now ?? Date.now)());
        if (!applied.ok)
            return json(res, applied.status, { error: applied.error });
        deps.store.patchTask(deps.botId, deps.threadId, { brief: applied.brief });
        return json(res, 200, { brief: applied.brief });
    };
}
