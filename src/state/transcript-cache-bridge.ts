import { useEffect, useRef, type Dispatch, type RefObject } from "react";
import {
  clearTranscriptCache,
  mergeTranscriptMessages,
  syncTranscriptCacheWorkspace,
  transcriptCache,
  workspaceCacheKey,
} from "@/lib/transcript-cache";
import { readLastConversation } from "@/lib/last-conversation";
import { clearOutbox } from "@/lib/outbox";
import { clearThreadSwitchCache } from "./thread-switch-cache";
import type { Action, AppState, Bot, Group, Message } from "./store";

export function applyCachedTranscript(
  state: AppState,
  action: { threadId: string; messages: Message[]; hasMore?: boolean; activeLeafId?: string | null },
): AppState {
  if (action.messages.length === 0) return state;
  let changed = false;
  const bots = state.bots.map((bot) => {
    if (bot.threadId !== action.threadId || bot.messages.length > 0) return bot;
    changed = true;
    return {
      ...bot,
      messages: action.messages,
      hasMore: action.hasMore ?? bot.hasMore,
      activeLeafId: action.activeLeafId !== undefined ? action.activeLeafId : bot.activeLeafId,
    };
  });
  const groups = state.groups.map((group) => {
    if (group.threadId !== action.threadId || group.messages.length > 0) return group;
    changed = true;
    return {
      ...group,
      messages: action.messages,
      hasMore: action.hasMore ?? group.hasMore,
    };
  });
  return changed ? { ...state, bots, groups } : state;
}

export function mergeOwnerMessages<T extends { messages: Message[]; threadId: string }>(
  previous: T | undefined,
  incoming: T,
): T {
  if (!previous || previous.threadId !== incoming.threadId || previous.messages.length === 0) return incoming;
  const merged = mergeTranscriptMessages(previous.messages, incoming.messages);
  return merged === incoming.messages ? incoming : { ...incoming, messages: merged };
}

export function useTranscriptCacheBridge(
  state: AppState,
  rawDispatch: Dispatch<Action>,
  stateRef: RefObject<AppState>,
): void {
  const hydratedOfflineRef = useRef(false);
  const lastSavedRef = useRef(new Map<string, readonly Message[]>());

  // Watch workspace identity changes and clear on-device cache on workspace switch.
  useEffect(() => {
    let alive = true;
    const syncWorkspace = async () => {
      const bridge = window.ogb?.workspaces;
      const info = bridge?.state ? await bridge.state().catch(() => null) : null;
      if (!alive) return;
      const cleared = await syncTranscriptCacheWorkspace(workspaceCacheKey(info));
      if (cleared) {
        clearThreadSwitchCache();
        await clearOutbox();
      }
    };
    void syncWorkspace();
    const off = window.ogb?.workspaces?.onChanged?.(() => {
      void syncWorkspace();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);

  // Instant startup from on-device cache (readable offline before/when /api/bots fails).
  useEffect(() => {
    if (hydratedOfflineRef.current || typeof indexedDB === "undefined") return;
    hydratedOfflineRef.current = true;
    let alive = true;
    void (async () => {
      const shell = await transcriptCache.readOfflineShell();
      if (!alive || !shell || stateRef.current.hydrated) return;
      const resumeId = readLastConversation() ?? undefined;
      const activeBot = shell.bots.find((b) => b.id === resumeId) ?? shell.bots[0];
      const activeGroup = shell.groups.find((g) => g.id === resumeId);
      const initialThreadId = activeGroup?.threadId ?? activeBot?.threadId;
      const cached = initialThreadId ? await transcriptCache.readThread(initialThreadId) : null;
      if (!alive || stateRef.current.hydrated) return;
      const bots: Bot[] = shell.bots.map((bot) =>
        cached && bot.threadId === cached.threadId
          ? { ...bot, messages: cached.messages, hasMore: cached.hasMore, activeLeafId: cached.activeLeafId ?? bot.activeLeafId }
          : bot,
      );
      const groups: Group[] = shell.groups.map((group) =>
        cached && group.threadId === cached.threadId
          ? { ...group, messages: cached.messages, hasMore: cached.hasMore }
          : group,
      );
      rawDispatch({
        type: "hydrateCached",
        bots,
        groups,
        sections: shell.sections,
        resumeId,
      });
    })();
    return () => { alive = false; };
  }, [rawDispatch, stateRef]);

  // Whenever the active chat/thread changes, immediately show cached messages if empty and touch LRU.
  const activeGroup = state.groups.find((g) => g.id === state.selectedId);
  const activeBot = activeGroup ? undefined : state.bots.find((b) => b.id === state.selectedId);
  const activeThreadId = activeGroup?.threadId ?? activeBot?.switchingTo ?? activeBot?.threadId ?? "";
  const activeMessageCount = activeGroup ? activeGroup.messages.length : (activeBot?.messages.length ?? 0);

  useEffect(() => {
    if (!activeThreadId || typeof indexedDB === "undefined") return;
    if (activeMessageCount > 0) {
      transcriptCache.touchThread(activeThreadId);
      return;
    }
    let alive = true;
    void transcriptCache.readThread(activeThreadId).then((cached) => {
      if (!alive || !cached || cached.messages.length === 0) return;
      rawDispatch({
        type: "cachedTranscriptLoaded",
        threadId: activeThreadId,
        messages: cached.messages,
        hasMore: cached.hasMore,
        activeLeafId: cached.activeLeafId,
      });
    });
    return () => { alive = false; };
  }, [activeThreadId, activeMessageCount, rawDispatch]);

  // Persist authoritative transcripts and shell metadata to IndexedDB in the background.
  useEffect(() => {
    if (!state.hydrated || typeof indexedDB === "undefined") return;
    const timer = setTimeout(() => {
      void transcriptCache.writeOfflineShell({
        bots: state.bots,
        groups: state.groups,
        sections: state.sections ?? [],
      });
      for (const bot of state.bots) {
        if (!bot.threadId || bot.awaitingThreadSnapshot || bot.messages.length === 0) continue;
        if (lastSavedRef.current.get(bot.threadId) === bot.messages) continue;
        lastSavedRef.current.set(bot.threadId, bot.messages);
        void transcriptCache.writeThread({
          threadId: bot.threadId,
          messages: bot.messages,
          hasMore: bot.hasMore,
          activeLeafId: bot.activeLeafId,
          markOpened: bot.id === state.selectedId,
        });
      }
      for (const group of state.groups) {
        if (!group.threadId || group.messages.length === 0) continue;
        if (lastSavedRef.current.get(group.threadId) === group.messages) continue;
        lastSavedRef.current.set(group.threadId, group.messages);
        void transcriptCache.writeThread({
          threadId: group.threadId,
          messages: group.messages,
          hasMore: group.hasMore,
          markOpened: group.id === state.selectedId,
        });
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [state.hydrated, state.bots, state.groups, state.sections, state.selectedId]);
}

export { clearTranscriptCache };
