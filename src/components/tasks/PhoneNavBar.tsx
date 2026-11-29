import { useEffect, useMemo, useState } from "react";
import { ListTodo, MessageCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { isTaskThread } from "@/lib/job-threads";
import { computeKeyboardInset } from "@/lib/keyboard-inset";
import { needsInputTaskCount } from "@/lib/tasks";
import { openBot, useStore } from "@/state/store";

function isEditableElement(node: Element | null): boolean {
  if (!node) return false;
  if (node instanceof HTMLTextAreaElement) return true;
  if (node instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "submit", "reset", "file"].includes(node.type);
  }
  return node.getAttribute("contenteditable") === "true";
}

function useKeyboardOrComposerActive(inChatOrTask: boolean): boolean {
  const [focused, setFocused] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    const syncFocus = () => {
      const active = document.activeElement;
      if (!isEditableElement(active)) {
        setFocused(false);
        return;
      }
      const inComposer = Boolean(active?.closest('[data-tour="composer"], main'));
      setFocused(inChatOrTask && inComposer);
    };
    const onFocusOut = () => {
      setTimeout(syncFocus, 0);
    };
    syncFocus();
    document.addEventListener("focusin", syncFocus);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", syncFocus);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [inChatOrTask]);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncViewport = () => {
      const inset = computeKeyboardInset({
        innerHeight: window.innerHeight,
        viewportHeight: vv.height,
        offsetTop: vv.offsetTop,
        scale: vv.scale,
      });
      setKeyboardOpen(inset > 0);
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    return () => vv.removeEventListener("resize", syncViewport);
  }, []);

  return focused || keyboardOpen;
}

export function PhoneNavBar({ onOpenChatDrawer }: { onOpenChatDrawer?: () => void }) {
  const { state, dispatch } = useStore();
  const currentBot = state.bots.find((candidate) => candidate.id === state.selectedId) ?? state.bots[0];
  const inTaskView = state.activeView === "chat" && Boolean(
    currentBot && isTaskThread(currentBot.tasks?.find((task) => task.threadId === currentBot.threadId)),
  );
  const hidden = useKeyboardOrComposerActive(state.activeView === "chat");
  const needsInput = useMemo(() => needsInputTaskCount(state.bots), [state.bots]);

  if (hidden) return null;

  const tasksActive = state.activeView === "tasks" || inTaskView;
  const chatActive = !tasksActive;

  const openChat = () => {
    if (inTaskView && currentBot) {
      openBot(dispatch, currentBot);
      return;
    }
    if (state.activeView !== "chat") {
      dispatch({ type: "showChat" });
      return;
    }
    onOpenChatDrawer?.();
  };

  return (
    <nav
      data-testid="phone-nav-bar"
      aria-label={t("tasks.title")}
      className="flex shrink-0 items-center border-t border-hairline/60 bg-app px-2 pb-[env(safe-area-inset-bottom)] pt-1 md:hidden"
    >
      <button
        type="button"
        data-testid="phone-nav-chat"
        aria-current={chatActive ? "page" : undefined}
        onClick={openChat}
        className={cn(
          "flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-micro font-medium transition-colors",
          chatActive ? "text-accent" : "text-ink-secondary hover:text-ink",
        )}
      >
        <MessageCircle size={20} aria-hidden="true" />
        <span>{t("tasks.nav.chat")}</span>
      </button>

      <button
        type="button"
        data-testid="phone-nav-tasks"
        aria-current={tasksActive ? "page" : undefined}
        aria-label={needsInput > 0 ? `${t("tasks.nav")}, ${t("tasks.badge.needsInput", { count: needsInput })}` : t("tasks.nav")}
        onClick={() => dispatch({ type: "showTasks" })}
        className={cn(
          "relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-micro font-medium transition-colors",
          tasksActive ? "text-accent" : "text-ink-secondary hover:text-ink",
        )}
      >
        <span className="relative flex items-center justify-center">
          <ListTodo size={20} aria-hidden="true" />
          {needsInput > 0 && (
            <span
              data-testid="phone-tasks-badge"
              className="absolute -right-3 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-warning px-1 py-0.5 text-[10px] font-semibold leading-none tabular-nums text-white"
            >
              {needsInput}
            </span>
          )}
        </span>
        <span>{t("tasks.nav")}</span>
      </button>
    </nav>
  );
}
