import { isOptimisticMessage } from "@/lib/transcript-cache";
import type { Bot, Message } from "./store";

export interface ThreadSnapshot {
  messages: Message[];
  hasMore?: boolean;
  activeLeafId?: string | null;
  pinnedMessageId?: string;
}

export interface SwitchedFromSnapshot extends ThreadSnapshot {
  threadId: string;
}

const MAX_CACHED_THREADS = 8;
const cache = new Map<string, ThreadSnapshot>();

export function rememberThread(
  bot: Pick<Bot, "threadId" | "messages" | "hasMore" | "activeLeafId" | "pinnedMessageId" | "awaitingThreadSnapshot"> | undefined,
): void {
  if (!bot?.threadId || bot.awaitingThreadSnapshot || bot.messages.length === 0) return;
  const messages = bot.messages.filter((message) => !isOptimisticMessage(message));
  if (messages.length === 0) return;
  const activeLeafId = bot.activeLeafId && isOptimisticMessage({ id: bot.activeLeafId })
    ? undefined
    : bot.activeLeafId;
  cache.delete(bot.threadId);
  cache.set(bot.threadId, {
    messages,
    hasMore: bot.hasMore,
    activeLeafId,
    pinnedMessageId: bot.pinnedMessageId,
  });
  while (cache.size > MAX_CACHED_THREADS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

export function recallThread(threadId: string): ThreadSnapshot | undefined {
  const snapshot = cache.get(threadId);
  if (!snapshot) return undefined;
  cache.delete(threadId);
  cache.set(threadId, snapshot);
  return snapshot;
}

export function forgetThread(threadId: string): void {
  cache.delete(threadId);
}

export function clearThreadSwitchCache(): void {
  cache.clear();
}

export function applyOptimisticSwitch(bot: Bot, threadId: string, optimistic?: ThreadSnapshot): Bot {
  if (!optimistic || bot.threadId === threadId) return { ...bot, switchingTo: threadId };
  return {
    ...bot,
    switchingTo: threadId,
    awaitingThreadSnapshot: true,
    switchedFrom: bot.switchedFrom ?? {
      threadId: bot.threadId,
      messages: bot.messages,
      hasMore: bot.hasMore,
      activeLeafId: bot.activeLeafId,
      pinnedMessageId: bot.pinnedMessageId,
    },
    threadId,
    messages: optimistic.messages,
    hasMore: optimistic.hasMore,
    activeLeafId: optimistic.activeLeafId,
    pinnedMessageId: optimistic.pinnedMessageId,
  };
}

export function revertFailedSwitch(bot: Bot, threadId: string): Bot {
  if (bot.switchingTo !== threadId) return bot;
  if (!bot.switchedFrom) return { ...bot, switchingTo: undefined };
  return {
    ...bot,
    ...bot.switchedFrom,
    switchedFrom: undefined,
    switchingTo: undefined,
    awaitingThreadSnapshot: false,
  };
}
