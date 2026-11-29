// Owner/admin routes for the opt-in scheduled email check and its one-time suggestion card.
import { z } from "zod";
import { emailCheckIntervalSchema } from "../host/email-check.js";
import { ownerOrAdmin } from "../request-auth.js";
import { PASS } from "./table.js";
const ID = /^[\w-]{1,128}$/;
const putBodySchema = z.object({
    enabled: z.boolean().optional(),
    everyMinutes: emailCheckIntervalSchema.optional(),
}).strict().refine((value) => value.enabled !== undefined || value.everyMinutes !== undefined, "enabled or everyMinutes is required");
const suggestionBodySchema = z.object({
    threadId: z.string().regex(ID),
    messageId: z.string().regex(ID),
    action: z.enum(["enable", "notNow"]),
}).strict();
export function createEmailCheckRoutes(emailCheck) {
    return async ({ req, res, path, method, auth, json, readBody }) => {
        if (path !== "/api/email-check" && path !== "/api/email-check/suggestion")
            return PASS;
        if (!ownerOrAdmin(auth))
            return json(res, 403, { error: "Only the owner or an admin can manage scheduled email checks." });
        res.setHeader("Cache-Control", "no-store");
        if (path === "/api/email-check") {
            if (method === "GET")
                return json(res, 200, emailCheck.status());
            if (method === "PUT") {
                const parsed = putBodySchema.safeParse(await readBody(req, 4_096));
                if (!parsed.success)
                    return json(res, 400, { error: "Provide enabled and/or everyMinutes (15, 30, 60, or 120)." });
                const result = await emailCheck.update(parsed.data);
                if (!result.ok)
                    return json(res, result.status, { error: result.error });
                return json(res, 200, result.status);
            }
            return json(res, 405, { error: "method not allowed" });
        }
        if (method !== "POST")
            return json(res, 405, { error: "method not allowed" });
        const parsed = suggestionBodySchema.safeParse(await readBody(req, 2_048));
        if (!parsed.success)
            return json(res, 400, { error: "threadId, messageId, and action are required" });
        const answer = await emailCheck.answerSuggestion(parsed.data.threadId, parsed.data.messageId, parsed.data.action, auth);
        if (answer.outcome === "refused")
            return json(res, 403, { error: "Only the owner can answer this." });
        if (answer.outcome === "unknown")
            return json(res, 404, { error: "There is no such suggestion." });
        if (answer.outcome === "error")
            return json(res, answer.status, { error: answer.error });
        return json(res, 200, { ok: true, ...(answer.status ? { status: answer.status } : {}) });
    };
}
