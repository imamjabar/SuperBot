import { useState } from "react";
import { ArrowLeft, Check, ChevronDown, Square } from "lucide-react";
import { BotAvatar } from "@/components/Avatar";
import { useCaptionChrome } from "@/components/DesktopCapabilities";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { localizedTaskTitle } from "@/lib/task-title";
import {
  consumeTaskReturnOrigin,
  patchTaskResolved,
  taskDisplayState,
  taskUpdateCount,
} from "@/lib/tasks";
import { openBot, openBotThread, useStore, type Bot, type Task } from "@/state/store";
import { TaskBriefSheet } from "./TaskBriefSheet";

export function TaskHeader({ bot, task }: { bot: Bot; task: Task }) {
  const { state, dispatch } = useStore();
  const { dragProps, noDragStyle } = useCaptionChrome();
  const [briefOpen, setBriefOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const displayState = taskDisplayState(task);
  const resolved = displayState === "resolved";
  const updates = taskUpdateCount(task);
  const title = localizedTaskTitle(task.title);

  const statusText = displayState === "needs-input"
    ? t("tasks.status.needsInput")
    : resolved
      ? t("tasks.status.resolved")
      : t("tasks.status.working");
  const updatesText = updates === 1
    ? t("tasks.updates.one")
    : updates > 1
      ? t("tasks.updates.many", { count: updates })
      : null;

  const handleBack = () => {
    const origin = consumeTaskReturnOrigin(task.threadId);
    if (origin.kind === "chat") {
      const target = state.bots.find((candidate) => candidate.id === origin.botId);
      if (target) {
        if (origin.threadId && origin.threadId !== task.threadId) {
          openBotThread(dispatch, target, origin.threadId);
        } else {
          openBot(dispatch, target);
        }
        return;
      }
    }
    dispatch({ type: "showTasks" });
  };

  const handleToggleResolved = async () => {
    if (pending) return;
    setPending(true);
    try {
      await patchTaskResolved(bot.id, task.threadId, resolved ? null : Date.now(), dispatch);
    } catch (error) {
      dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <div
        {...dragProps}
        data-testid="task-header"
        className="flex items-center justify-between gap-2 px-4 py-2.5 md:px-5"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2" style={noDragStyle}>
          <button
            type="button"
            data-testid="task-header-back"
            onClick={handleBack}
            aria-label={t("tasks.back")}
            title={t("tasks.back")}
            className="flex size-9 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink"
          >
            <ArrowLeft size={18} aria-hidden="true" />
          </button>

          <button
            type="button"
            data-testid="task-header-title"
            onClick={() => setBriefOpen(true)}
            aria-label={t("tasks.brief.open")}
            title={t("tasks.brief.open")}
            className="group flex min-w-0 flex-1 flex-col items-start rounded-xl px-2 py-1 text-left hover:bg-ink/[0.04]"
          >
            <span className="flex w-full min-w-0 items-center gap-1.5">
              <span className="min-w-0 truncate text-body-sm font-semibold leading-5 text-ink">
                {title}
              </span>
              <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-ink-tertiary group-hover:text-ink-secondary" />
            </span>
            <span className="flex w-full min-w-0 items-center gap-1.5 text-caption leading-4 text-ink-secondary">
              <span className={cn(displayState === "needs-input" && "font-medium text-warning")}>
                {statusText}
              </span>
              {updatesText && (
                <>
                  <span aria-hidden="true" className="text-ink-tertiary">·</span>
                  <span className="truncate">{updatesText}</span>
                </>
              )}
              <span aria-hidden="true" className="text-ink-tertiary">·</span>
              <span className="inline-flex min-w-0 items-center gap-1 text-ink-tertiary">
                <BotAvatar bot={bot} size={13} animated={false} />
                <span className="truncate">{bot.name}</span>
              </span>
            </span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5" style={noDragStyle}>
          {(task.busy || task.waitingForTeammates) && (
            <button
              type="button"
              onClick={() => dispatch({ type: "interrupt", botId: bot.id, threadId: task.threadId })}
              aria-label={t("chat.stopTurn")}
              title={t("chat.stopTurn")}
              className="flex size-8 items-center justify-center rounded-full border border-hairline/50 bg-raised/70 text-ink-secondary hover:bg-raised hover:text-ink"
            >
              <Square size={11} className="fill-current" />
            </button>
          )}
          <button
            type="button"
            data-testid="task-resolve-toggle"
            disabled={pending}
            aria-busy={pending || undefined}
            onClick={() => { void handleToggleResolved(); }}
            aria-label={resolved ? t("tasks.action.reopen") : t("tasks.action.resolve")}
            title={resolved ? t("tasks.action.reopen") : t("tasks.action.resolve")}
            className={cn(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-small font-medium transition-colors disabled:opacity-50",
              resolved
                ? "border-accent/40 bg-accent/10 text-accent hover:bg-accent/15"
                : "border-hairline/60 bg-card text-ink hover:bg-raised",
            )}
          >
            <Check size={14} aria-hidden="true" />
            <span className="max-sm:hidden">
              {resolved ? t("tasks.action.reopen") : t("tasks.action.resolve")}
            </span>
          </button>
        </div>
      </div>

      <TaskBriefSheet
        open={briefOpen}
        onClose={() => setBriefOpen(false)}
        bot={bot}
        task={task}
      />
    </>
  );
}
