import { atLeast } from "../../shared/bot-access.js";
import { viewersDefaultBot } from "../../shared/default-bot.js";
import { refusalFor } from "../host/bot-access-gate.js";
import { messageTextRefusal } from "../message-text.js";
import { PASS } from "./table.js";
export function createTaskCreateRoutes(deps) {
    return async ({ req, res, path, method, auth, json, readBody }) => {
        if (path !== "/api/tasks" || method !== "POST")
            return PASS;
        if (auth.kind === "loopback" && auth.trust === "service") {
            return json(res, 403, { error: "Only a person's session can create a task." });
        }
        const body = await readBody(req);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return json(res, 400, { error: "body must be a JSON object" });
        }
        const textRefused = messageTextRefusal(body.text);
        if (textRefused)
            return json(res, 400, { error: textRefused });
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text)
            return json(res, 400, { error: "text required" });
        if (body.botId !== undefined && typeof body.botId !== "string") {
            return json(res, 400, { error: "botId must be a string" });
        }
        if (body.title !== undefined && typeof body.title !== "string") {
            return json(res, 400, { error: "title must be a string" });
        }
        const visible = deps.visibleFor?.(auth);
        const bot = body.botId !== undefined
            ? (() => {
                const found = deps.store.bot(body.botId);
                return found && (!visible || visible.bot(found.id)) ? found : undefined;
            })()
            : viewersDefaultBot(deps.store.bots.filter((candidate) => !candidate.hidden && (!visible || visible.bot(candidate.id))), auth.kind === "session" ? auth.session.email : undefined);
        if (!bot)
            return json(res, 404, { error: "no such bot" });
        if (visible && !atLeast(visible.level(bot.id), "chat")) {
            return json(res, 403, { error: refusalFor(bot.name, "chat") });
        }
        if (deps.phoneSecretSubmissions.hasBot(bot.id)) {
            return json(res, 409, { error: "this bot is securely saving a credential — try again when it finishes" });
        }
        const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
        const task = deps.store.createTask(bot.id, title, false, undefined, undefined, undefined, undefined, undefined, true);
        if (!task)
            return json(res, 500, { error: "couldn't create that task" });
        if (auth.kind === "session")
            deps.threadStarters.set(task.threadId, deps.actorKey(auth));
        try {
            await deps.send(auth, bot.id, task.threadId, text);
            return json(res, 201, { botId: bot.id, threadId: task.threadId });
        }
        catch (error) {
            deps.store.deleteTask(bot.id, task.threadId);
            const refused = error;
            if (typeof refused?.status === "number") {
                return json(res, refused.status, refused.body && typeof refused.body === "object"
                    ? refused.body
                    : { error: error instanceof Error ? error.message : String(error) });
            }
            throw error;
        }
    };
}
