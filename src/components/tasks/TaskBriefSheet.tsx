import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCw, X } from "lucide-react";
import { BotAvatar } from "@/components/Avatar";
import { MENU_HEADING, MENU_STROKE } from "@/components/menu-recipe";
import { cn } from "@/lib/cn";
import { activeLocale, t } from "@/lib/i18n";
import { localizedTaskTitle } from "@/lib/task-title";
import {
  fetchTaskJob,
  formatBriefTime,
  helperJobNodes,
  taskRecency,
  type TaskJobNode,
} from "@/lib/tasks";
import type { LocaleKey } from "@/locales";
import { useStore, type Bot, type Task } from "@/state/store";
import { TaskStepIcon } from "./TaskStatusIcon";

function WavyDivider() {
  return (
    <svg
      viewBox="0 0 360 10"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="my-4 h-2.5 w-full text-hairline"
    >
      <path
        d="M0 5 Q 15 1, 30 5 T 60 5 T 90 5 T 120 5 T 150 5 T 180 5 T 210 5 T 240 5 T 270 5 T 300 5 T 330 5 T 360 5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
      />
    </svg>
  );
}

function helperStatusTone(status: TaskJobNode["status"]): string {
  if (status === "needs_input") return "text-warning";
  if (status === "running" || status === "resume") return "text-accent";
  if (status === "completed") return "text-success";
  if (status === "failed") return "text-danger";
  return "text-ink-tertiary";
}

function helperStatusLabel(status: TaskJobNode["status"]): string {
  const key = `tasks.helperStatus.${status}` as LocaleKey;
  return t(key);
}

export function TaskBriefSheet({
  open,
  onClose,
  bot,
  task,
}: {
  open: boolean;
  onClose: () => void;
  bot: Bot;
  task: Task;
}) {
  const { state } = useStore();
  const [helpers, setHelpers] = useState<TaskJobNode[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const locale = activeLocale();

  const loadJob = useCallback(async () => {
    setRefreshing(true);
    try {
      const view = await fetchTaskJob(task.threadId);
      setHelpers(helperJobNodes(view.nodes ?? [], bot.id, task.threadId));
    } catch {
      // Keep the last known helper list when a background refresh fails.
    } finally {
      setRefreshing(false);
    }
  }, [bot.id, task.threadId]);

  useEffect(() => {
    if (!open) return;
    void loadJob();
  }, [open, loadJob]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  const brief = task.brief;
  const title = localizedTaskTitle(task.title);
  const updatedAt = brief?.updatedAt ?? taskRecency(task);
  const steps = brief?.steps ?? [];
  const updates = brief?.updates ?? [];

  const content = (
    <div
      className="fixed inset-0 z-50 flex items-end justify-end bg-black/40 md:items-stretch"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="task-brief-sheet"
        className={cn(
          "flex w-full flex-col overflow-hidden border-hairline/60 bg-menu text-ink shadow-2xl",
          "max-md:max-h-[85vh] max-md:rounded-t-2xl max-md:border-t",
          "md:h-full md:w-[420px] md:max-w-[90vw] md:rounded-l-2xl md:border-l",
        )}
      >
        <div className="flex justify-center pt-2 md:hidden" aria-hidden="true">
          <span className="h-1 w-9 rounded-full bg-ink/20" />
        </div>

        <div className="flex items-start justify-between gap-2 border-b border-hairline/50 px-5 pb-3 pt-4">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-body font-semibold text-ink">{title}</h2>
            {updatedAt > 0 && (
              <p className="mt-0.5 text-caption text-ink-tertiary">
                {t("tasks.brief.lastUpdated", { time: formatBriefTime(updatedAt, locale) })}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="task-brief-refresh"
              onClick={() => { void loadJob(); }}
              disabled={refreshing}
              aria-label={t("tasks.brief.refresh")}
              title={t("tasks.brief.refresh")}
              className="flex size-8 items-center justify-center rounded-full text-ink-secondary hover:bg-ink/[0.06] hover:text-ink disabled:opacity-60"
            >
              <RefreshCw size={15} strokeWidth={MENU_STROKE} className={cn(refreshing && "animate-spin")} />
            </button>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label={t("tasks.brief.close")}
              title={t("tasks.brief.close")}
              className="flex size-8 items-center justify-center rounded-full text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
            >
              <X size={16} strokeWidth={MENU_STROKE} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {brief?.summary && (
            <p className="mb-4 text-body-sm leading-relaxed text-ink">{brief.summary}</p>
          )}

          <section aria-label={t("tasks.brief.whatBotIsDoing", { name: bot.name })}>
            <h3 className={cn(MENU_HEADING, "px-0 pt-0")}>
              {t("tasks.brief.whatBotIsDoing", { name: bot.name })}
            </h3>
            {steps.length > 0 ? (
              <ol className="mt-1.5 space-y-2.5">
                {steps.map((step, index) => (
                  <li key={`${step.title}-${index}`} className="flex items-start gap-2.5">
                    <TaskStepIcon state={step.state} />
                    <div className="min-w-0 flex-1">
                      <div className={cn("text-small leading-snug", step.state === "done" ? "text-ink-secondary" : "font-medium text-ink")}>
                        {step.title}
                      </div>
                      {step.detail && (
                        <p className="mt-0.5 text-caption leading-snug text-ink-secondary">
                          {step.detail}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-1 text-caption text-ink-tertiary">{t("tasks.brief.empty")}</p>
            )}
          </section>

          <WavyDivider />

          <section aria-label={t("tasks.brief.decisionsAndUpdates")}>
            <h3 className={cn(MENU_HEADING, "px-0 pt-0")}>
              {t("tasks.brief.decisionsAndUpdates")}
            </h3>
            {updates.length > 0 ? (
              <ul className="mt-1.5 space-y-2">
                {updates.map((update, index) => (
                  <li key={`${update.at}-${index}`} className="flex items-start gap-2 text-small leading-snug">
                    <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-ink-tertiary" />
                    <span className="min-w-0 flex-1 text-ink">{update.text}</span>
                    <span className="shrink-0 tabular-nums text-micro text-ink-tertiary">
                      {formatBriefTime(update.at, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-caption text-ink-tertiary">{t("tasks.brief.noUpdates")}</p>
            )}
          </section>

          {helpers.length > 0 && (
            <>
              <WavyDivider />
              <section aria-label={t("tasks.brief.helpers")} data-testid="task-brief-helpers">
                <h3 className={cn(MENU_HEADING, "px-0 pt-0")}>{t("tasks.brief.helpers")}</h3>
                <ul className="mt-1.5 space-y-2">
                  {helpers.map((node) => {
                    const helperBot = state.bots.find((candidate) => candidate.id === node.botId);
                    const stepText = node.threadTitle || node.question || node.result || "";
                    return (
                      <li
                        key={node.id}
                        className="flex items-start gap-2.5 rounded-lg border border-hairline/40 bg-app/60 px-3 py-2"
                      >
                        {helperBot ? (
                          <span className="mt-0.5 shrink-0">
                            <BotAvatar bot={helperBot} size={20} animated={false} />
                          </span>
                        ) : (
                          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-raised text-micro font-medium text-ink-secondary">
                            {node.botName.slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-small font-medium text-ink">{node.botName}</span>
                            <span className={cn("shrink-0 text-micro font-medium", helperStatusTone(node.status))}>
                              {helperStatusLabel(node.status)}
                            </span>
                          </div>
                          {stepText && (
                            <p className="mt-0.5 line-clamp-2 text-caption text-ink-secondary">{stepText}</p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" && typeof Node !== "undefined" && document.body instanceof Node
    ? createPortal(content, document.body)
    : content;
}
