import { z } from "zod";
import { checkUnbackedClaims } from "../claim-check.js";
import { evaluateFinishGuard } from "../finish-guard.js";
/** The `turnGuards` section of config.json. Enabled by default when unset. */
export const turnGuardsConfigSchema = z.object({
    /** On unless false: checks unbacked completion claims and unfinished turns. */
    enabled: z.boolean().optional(),
}).strict();
export function turnGuardsEnabled(cfg) {
    return cfg.turnGuards?.enabled !== false;
}
export function extractTurnEvidence(messages, turnId, requestMessageId) {
    let lastReplyIndex = -1;
    let lastToolIndex = -1;
    let reply = "";
    const tools = [];
    for (let i = 0; i < messages.length; i += 1) {
        const message = messages[i];
        if (message.turnId !== turnId)
            continue;
        if (message.role === "bot" && message.kind === "text" && message.text?.trim()) {
            reply = message.text;
            lastReplyIndex = i;
        }
        else if (message.role === "bot" && message.kind === "activity" && message.tool?.itemId !== undefined) {
            tools.push({
                name: message.tool.name,
                ok: message.tool.ok === true,
                input: message.tool.input,
                summary: message.tool.summary,
            });
            lastToolIndex = i;
        }
    }
    const userMessage = requestMessageId
        ? messages.find((message) => message.id === requestMessageId)
        : messages.findLast((message) => message.role === "user" && message.kind === "text");
    return {
        reply,
        userPrompt: userMessage?.text,
        tools,
        toolRanAfterReply: lastReplyIndex >= 0 && lastToolIndex > lastReplyIndex,
    };
}
export function createTurnGuards(deps) {
    const byThread = new Map();
    const schedule = deps.schedule ?? ((fn) => { setImmediate(fn); });
    const log = (line) => (deps.log ?? console.info)(line);
    function forget(threadId) {
        byThread.delete(threadId);
    }
    function onTurnSettled(ctx) {
        if (!deps.enabled() || !ctx.ok || ctx.stopped || ctx.internal || ctx.routine || ctx.goal || ctx.coordinated || ctx.waitingOnHuman || !ctx.turnId) {
            byThread.delete(ctx.threadId);
            return false;
        }
        if (deps.hasQueuedUserMessage(ctx.botId, ctx.threadId)) {
            byThread.delete(ctx.threadId);
            return false;
        }
        const requestKey = ctx.requestMessageId ?? ctx.turnId;
        const prev = byThread.get(ctx.threadId);
        const state = prev && prev.requestKey === requestKey
            ? prev
            : { requestKey, claimChecks: 0, finish: { planCarryOns: 0, otherCarryOns: 0 } };
        const evidence = extractTurnEvidence(deps.messagesFor(ctx.threadId), ctx.turnId, ctx.requestMessageId);
        if (!evidence.reply.trim()) {
            byThread.delete(ctx.threadId);
            return false;
        }
        let note = null;
        let label = "";
        if (state.claimChecks < 1) {
            const claim = checkUnbackedClaims({ reply: evidence.reply, tools: evidence.tools });
            if (claim) {
                state.claimChecks += 1;
                note = claim.note;
                label = `claim-check:${claim.unbacked.map((c) => c.kind).join(",")}`;
            }
        }
        if (!note) {
            const decision = evaluateFinishGuard({
                enabled: true,
                ok: ctx.ok,
                stopped: ctx.stopped,
                newUserMessageArrived: false,
                waitingOnHuman: ctx.waitingOnHuman,
                reply: evidence.reply,
                userPrompt: evidence.userPrompt,
                tools: evidence.tools,
                toolRanAfterReply: evidence.toolRanAfterReply,
                state: state.finish,
            });
            if (decision.action === "carry-on") {
                state.finish = decision.nextState;
                note = decision.note;
                label = `finish-guard:${decision.reason}`;
            }
        }
        if (!note) {
            byThread.delete(ctx.threadId);
            return false;
        }
        byThread.set(ctx.threadId, state);
        const followUp = note;
        schedule(() => {
            if (!deps.enabled() || !deps.isStillCurrent(ctx.botId, ctx.threadId, ctx.generation) || deps.isStopped(ctx.threadId) || deps.isBusy(ctx.botId, ctx.threadId)) {
                byThread.delete(ctx.threadId);
                deps.onFallbackSettle(ctx.threadId);
                return;
            }
            if (deps.hasQueuedUserMessage(ctx.botId, ctx.threadId)) {
                byThread.delete(ctx.threadId);
                deps.onFallbackSettle(ctx.threadId);
                return;
            }
            log(`[turn-guards] ${label}: thread=${ctx.threadId}`);
            void deps.continueTurn(ctx.botId, ctx.threadId, followUp, ctx.requestMessageId).catch(() => {
                byThread.delete(ctx.threadId);
                deps.onFallbackSettle(ctx.threadId);
            });
        });
        return true;
    }
    return { onTurnSettled, forget };
}
