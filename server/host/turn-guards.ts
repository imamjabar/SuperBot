import { z } from "zod";

import { checkUnbackedClaims, type ToolCallEvidence } from "../claim-check.ts";
import { evaluateFinishGuard, type FinishGuardState } from "../finish-guard.ts";
import type { Message } from "../store.ts";

/** The `turnGuards` section of config.json. Enabled by default when unset. */
export const turnGuardsConfigSchema = z.object({
  /** On unless false: checks unbacked completion claims and unfinished turns. */
  enabled: z.boolean().optional(),
}).strict();
export type TurnGuardsConfig = z.output<typeof turnGuardsConfigSchema>;

export function turnGuardsEnabled(cfg: { turnGuards?: TurnGuardsConfig }): boolean {
  return cfg.turnGuards?.enabled !== false;
}

interface ThreadGuardState {
  requestKey: string;
  claimChecks: number;
  finish: FinishGuardState;
}

export interface TurnGuardTurnContext {
  botId: string;
  threadId: string;
  turnId?: string;
  generation?: string;
  requestMessageId?: string;
  ok: boolean;
  stopped: boolean;
  internal: boolean;
  routine: boolean;
  goal: boolean;
  coordinated: boolean;
  waitingOnHuman: boolean;
}

export interface TurnGuardsDeps {
  enabled(): boolean;
  messagesFor(threadId: string): readonly Message[];
  hasQueuedUserMessage(botId: string, threadId: string): boolean;
  isStillCurrent(botId: string, threadId: string, generation: string | undefined): boolean;
  isStopped(threadId: string): boolean;
  isBusy(botId: string, threadId: string): boolean;
  continueTurn(botId: string, threadId: string, note: string, requestMessageId: string | undefined): Promise<unknown>;
  onFallbackSettle(threadId: string): void;
  schedule?: (fn: () => void) => void;
  log?: (line: string) => void;
}

export function extractTurnEvidence(messages: readonly Message[], turnId: string, requestMessageId?: string): {
  reply: string;
  userPrompt?: string;
  tools: ToolCallEvidence[];
  toolRanAfterReply: boolean;
} {
  let lastReplyIndex = -1;
  let lastToolIndex = -1;
  let reply = "";
  const tools: ToolCallEvidence[] = [];

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (message.turnId !== turnId) continue;
    if (message.role === "bot" && message.kind === "text" && message.text?.trim()) {
      reply = message.text;
      lastReplyIndex = i;
    } else if (message.role === "bot" && message.kind === "activity" && message.tool?.itemId !== undefined) {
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

export function createTurnGuards(deps: TurnGuardsDeps) {
  const byThread = new Map<string, ThreadGuardState>();
  const schedule = deps.schedule ?? ((fn: () => void) => { setImmediate(fn); });
  const log = (line: string) => (deps.log ?? console.info)(line);

  function forget(threadId: string): void {
    byThread.delete(threadId);
  }

  function onTurnSettled(ctx: TurnGuardTurnContext): boolean {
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
    const state: ThreadGuardState = prev && prev.requestKey === requestKey
      ? prev
      : { requestKey, claimChecks: 0, finish: { planCarryOns: 0, otherCarryOns: 0 } };

    const evidence = extractTurnEvidence(deps.messagesFor(ctx.threadId), ctx.turnId, ctx.requestMessageId);
    if (!evidence.reply.trim()) {
      byThread.delete(ctx.threadId);
      return false;
    }

    let note: string | null = null;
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

export type TurnGuards = ReturnType<typeof createTurnGuards>;
