import { useEffect, type Dispatch, type RefObject } from "react";
import { api } from "./api";
import type { Action, AppState, Message } from "./store";
import { outbox, type OutboxEntry } from "@/lib/outbox";

function targetForEntry(entry: OutboxEntry, state: AppState): { kind: "bot"; id: string } | { kind: "group"; id: string } | null {
  if (entry.target?.kind === "bot") return { kind: "bot", id: entry.target.botId };
  if (entry.target?.kind === "group") return { kind: "group", id: entry.target.groupId };
  const botMatch = /^bot:([^:]+):/.exec(entry.draftId);
  if (botMatch?.[1]) return { kind: "bot", id: botMatch[1] };
  const groupMatch = /^group:([^:]+):/.exec(entry.draftId);
  if (groupMatch?.[1]) return { kind: "group", id: groupMatch[1] };
  const bot = state.bots.find((candidate) => candidate.threadId === entry.threadId || candidate.tasks?.some((t) => t.threadId === entry.threadId));
  if (bot) return { kind: "bot", id: bot.id };
  const group = state.groups.find((candidate) => candidate.threadId === entry.threadId || candidate.tasks?.some((t) => t.threadId === entry.threadId));
  if (group) return { kind: "group", id: group.id };
  return null;
}

export function useOutboxBridge(
  rawDispatch: Dispatch<Action>,
  stateRef: RefObject<AppState>,
): void {
  useEffect(() => {
    outbox.setSender(async (entry) => {
      const target = targetForEntry(entry, stateRef.current);
      if (!target) throw new Error("Conversation no longer exists");
      const path = target.kind === "group"
        ? `/api/groups/${target.id}/messages`
        : `/api/bots/${target.id}/messages`;
      const body = await api<{
        threadId?: string;
        message?: Message;
        queued?: boolean;
        queueId?: string;
        reason?: string;
      }>(path, {
        method: "POST",
        body: JSON.stringify({
          text: entry.requestText,
          replyToId: entry.replyToId,
          threadId: entry.threadId,
          sendId: entry.sendId,
          ...(target.kind === "group"
            ? { mode: entry.channelMode ?? "chat" }
            : entry.channelMode === "goal"
              ? { mode: "goal" }
              : {}),
          ...(entry.mentions?.length ? { mentions: entry.mentions } : {}),
        }),
      });
      if (body?.message && typeof body.threadId === "string") {
        rawDispatch({ type: "messageAdded", threadId: body.threadId, message: body.message });
      }
      if (body?.queued && typeof body.threadId === "string" && typeof body.queueId === "string") {
        rawDispatch({
          type: "pendingQueued",
          threadId: body.threadId,
          queueId: body.queueId,
          text: entry.requestText,
          reason: body.reason === "capacity" || body.reason === "group-turn" ? body.reason : undefined,
        });
      }
    });

    void outbox.hydrate();

    const onOnline = () => outbox.onReconnect();
    const onVisible = () => {
      if (document.visibilityState === "visible") outbox.onReconnect();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      outbox.setSender(undefined);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [rawDispatch, stateRef]);
}
