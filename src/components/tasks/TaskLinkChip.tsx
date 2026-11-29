import { CornerDownRight, MessageSquare } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { localizedTaskTitle } from "@/lib/task-title";
import { openTaskThread, taskDisplayState } from "@/lib/tasks";
import { useStore, type Bot, type Task } from "@/state/store";

export function TaskLinkChip({ bot, task }: { bot: Bot; task: Task }) {
  const { state, dispatch } = useStore();
  const displayState = taskDisplayState(task);
  const title = localizedTaskTitle(task.title);
  const statusLabel = displayState === "needs-input"
    ? t("tasks.status.needsInput")
    : displayState === "resolved"
      ? t("tasks.status.resolved")
      : t("tasks.status.working");

  const open = () => {
    const activeBot = state.bots.find((candidate) => candidate.id === state.selectedId);
    const origin = state.activeView === "chat" && activeBot
      ? { kind: "chat" as const, botId: activeBot.id, threadId: activeBot.threadId }
      : { kind: "tasks" as const };
    openTaskThread(dispatch, bot, task.threadId, origin);
  };

  return (
    <button
      type="button"
      data-task-chip={task.threadId}
      data-task-chip-state={displayState}
      onClick={open}
      title={`${title} · ${statusLabel}`}
      className="ui-pill max-w-full gap-1.5 text-left transition-colors hover:bg-raised-hover"
    >
      <CornerDownRight size={13} aria-hidden="true" className="shrink-0 text-ink-tertiary" />
      <MessageSquare size={13} aria-hidden="true" className="shrink-0 text-ink-secondary" />
      <span className="max-w-[320px] truncate font-medium text-ink">{title}</span>
      <span aria-hidden="true" className="shrink-0 text-ink-tertiary">·</span>
      <span
        className={cn(
          "shrink-0",
          displayState === "needs-input"
            ? "font-medium text-warning"
            : displayState === "resolved"
              ? "text-ink-tertiary"
              : "text-ink-secondary",
        )}
      >
        {statusLabel}
      </span>
    </button>
  );
}
