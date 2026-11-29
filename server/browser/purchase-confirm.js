import { sanitizePageText } from "../browser-page-health.js";
import { sanitizeUrl } from "../browser-tool-shape.js";
import { appendDecision } from "../decision-log.js";
import { buildNotification } from "../notify.js";
import { conversationLanguage, serverLine } from "../server-lines.js";
import { turnWaitedOnPerson } from "../waiting-on-person.js";
export const PURCHASE_CONFIRM_TOOL = "browser_purchase";
export const PURCHASE_CONFIRM_HOLD_MS = 9 * 60_000;
const PURCHASE_HELD_NOTE = "This looks like a purchase, booking or payment action, so it always asks you first — even at Full access.";
export function formatPurchaseCardSubtitle(label, url, language) {
    const safeLabel = sanitizePageText(label, 120) || "purchase button";
    const safeUrl = sanitizeUrl(url) || serverLine(language, "server.purchase.thisPage");
    return serverLine(language, "server.purchase.click", { label: JSON.stringify(safeLabel), url: safeUrl });
}
/**
 * Security invariant: purchase confirmation is never bypassed by Full access, auto-approve,
 * or saved steps. Every matched click/submit waits for the person's explicit Allow tap.
 */
export function createPurchaseConfirmHost(deps) {
    const { store, outboundRequests, connectorThread, activeGroupTurnForBot, notify } = deps;
    const holdMs = deps.holdMs ?? PURCHASE_CONFIRM_HOLD_MS;
    return {
        forTurn(context) {
            return async ({ tool, label, url }) => {
                const { bot, threadId, active } = context;
                const safeLabel = sanitizePageText(label, 120) || "purchase button";
                const language = conversationLanguage(threadId);
                const summary = formatPurchaseCardSubtitle(label, url, language);
                const owner = connectorThread(bot.id, threadId);
                const held = outboundRequests.open({ botId: bot.id, threadId, tool, timeoutMs: holdMs });
                const card = store.appendMessage(threadId, {
                    role: "bot",
                    kind: "options",
                    ...(owner?.group ? { from: { botId: bot.id, name: bot.name, color: bot.color } } : {}),
                    card: {
                        title: serverLine(language, "server.purchase.title"),
                        subtitle: summary,
                        options: ["Allow", "Deny"],
                        requestId: held.requestId,
                        tool,
                        held: PURCHASE_HELD_NOTE,
                        outboundRequest: { tool: PURCHASE_CONFIRM_TOOL, app: "Browser", calls: [{ app: "Browser", label: safeLabel }] },
                    },
                });
                appendDecision(deps.dataDir, {
                    threadId,
                    requestId: held.requestId,
                    botId: bot.id,
                    botName: bot.name,
                    tool,
                    summary,
                    decision: "card-shown",
                    source: "outbound",
                });
                if (owner?.group) {
                    if (activeGroupTurnForBot(bot.id)?.threadId === threadId)
                        store.setActivity(bot.id, "waiting-on-you");
                }
                else if (store.taskByThread(bot.id, threadId)?.busy) {
                    store.setTaskActivity(bot.id, threadId, "waiting-on-you");
                }
                notify(buildNotification("approval", bot, threadId, summary, { avatarUrl: bot.avatarUrl }));
                const answer = await held.answer;
                outboundRequests.forget(held.requestId);
                if (active()) {
                    const waiting = store.bot(bot.id);
                    if (owner?.group) {
                        if (activeGroupTurnForBot(bot.id)?.threadId === threadId && turnWaitedOnPerson(waiting))
                            store.setActivity(waiting.id, "working");
                    }
                    else if (turnWaitedOnPerson(store.taskByThread(bot.id, threadId))) {
                        store.setTaskActivity(bot.id, threadId, "working");
                    }
                }
                if (answer !== "allow") {
                    if (answer === "timeout") {
                        const stale = store.messagesFor(threadId).find((message) => message.id === card.id);
                        if (stale?.card && !stale.card.answered) {
                            store.patchMessage(threadId, stale.id, { card: { ...stale.card, answered: "unavailable", dismissed: true } });
                        }
                    }
                    return {
                        allowed: false,
                        reason: answer === "timeout"
                            ? "Purchase action was not run: nobody answered the confirmation card in time. Ask the person before trying again."
                            : "Purchase action was not run: the person declined it. Do not retry it; ask them what they would like instead.",
                    };
                }
                return { allowed: true };
            };
        },
    };
}
