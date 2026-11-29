import { useMemo, useRef, useState } from "react";
import { CalendarClock, Check, ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { BotAvatar } from "@/components/Avatar";
import { useCaptionChrome } from "@/components/DesktopCapabilities";
import { ChatErrorBanner } from "@/components/ChatErrorBanner";
import { MENU_STROKE } from "@/components/menu-recipe";
import { plainWhen } from "@/lib/automations";
import { cn } from "@/lib/cn";
import { activeLocale, t } from "@/lib/i18n";
import { localizedRelativeTime } from "@/lib/relative-time";
import { useRelativeNow } from "@/lib/sidebar-threads";
import { localizedTaskTitle } from "@/lib/task-title";
import {
  collectTasks,
  formatNextRunShort,
  formatResolvedDate,
  groupTasks,
  openTaskThread,
  patchTaskResolved,
  scheduledRoutines,
  taskDisplayState,
  taskLatestUpdateText,
  type ScheduledEntry,
  type TaskEntry,
  type TasksTab,
} from "@/lib/tasks";
import { useStore } from "@/state/store";
import { AddTaskBar } from "./AddTaskBar";
import { TaskStatusIcon } from "./TaskStatusIcon";

function GroupHeader({
  label,
  count,
  open,
  onToggle,
  testId,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={open}
      onClick={onToggle}
      className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-caption font-medium text-ink-secondary hover:text-ink"
    >
      {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
      <span>{label}</span>
      <span aria-hidden="true" className="text-ink-tertiary">·</span>
      <span className="tabular-nums text-ink-tertiary">{count}</span>
    </button>
  );
}

function TaskRow({
  entry,
  locale,
  now,
  pending,
  onOpen,
  onToggleResolved,
}: {
  entry: TaskEntry;
  locale: string;
  now: number;
  pending: boolean;
  onOpen: () => void;
  onToggleResolved: () => void;
}) {
  const { bot, task, recency } = entry;
  const displayState = taskDisplayState(task);
  const resolved = displayState === "resolved";
  const title = localizedTaskTitle(task.title);
  const latestUpdate = taskLatestUpdateText(task);
  const timeLabel = recency > 0 ? localizedRelativeTime(recency, locale, now) : "";
  const resolvedDate = task.resolvedAt !== undefined ? formatResolvedDate(task.resolvedAt, locale) : "";

  return (
    <div
      data-testid={`task-row-${task.threadId}`}
      data-task-row-state={displayState}
      className="group flex items-start gap-2 rounded-xl px-3 py-2.5 transition-colors hover:bg-raised/60"
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-start gap-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      >
        <span className="mt-0.5 shrink-0">
          <TaskStatusIcon state={displayState} busy={Boolean(task.busy)} size={16} />
        </span>

        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={cn("min-w-0 truncate text-body-sm font-medium leading-5", resolved ? "text-ink-secondary" : "text-ink")}>
              {title}
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              {timeLabel && (
                <span className="text-micro tabular-nums text-ink-tertiary">{timeLabel}</span>
              )}
              {task.unread && (
                <span
                  data-testid={`task-unread-${task.threadId}`}
                  aria-label={t("task.unread")}
                  className="size-2 shrink-0 rounded-full bg-accent"
                />
              )}
            </span>
          </span>

          <span className="mt-0.5 block truncate text-caption leading-4 text-ink-secondary">
            {displayState === "needs-input" ? (
              <>
                <span className="font-medium text-warning">{t("tasks.status.needsInput")}</span>
                {latestUpdate && <span className="text-ink-secondary"> · {latestUpdate}</span>}
              </>
            ) : resolved ? (
              resolvedDate ? t("tasks.resolvedOn", { date: resolvedDate }) : t("tasks.status.resolved")
            ) : (
              <>
                <span>{t("tasks.status.working")}</span>
                {latestUpdate && <span className="text-ink-secondary"> · {latestUpdate}</span>}
              </>
            )}
          </span>

          <span className="mt-1 inline-flex max-w-full items-center gap-1.5 text-micro text-ink-tertiary">
            <BotAvatar bot={bot} size={14} animated={false} />
            <span className="truncate">{bot.name}</span>
          </span>
        </span>
      </button>

      <button
        type="button"
        data-testid={`task-row-resolve-${task.threadId}`}
        disabled={pending}
        aria-busy={pending || undefined}
        onClick={(event) => {
          event.stopPropagation();
          onToggleResolved();
        }}
        aria-label={resolved ? t("tasks.action.reopen") : t("tasks.action.resolve")}
        title={resolved ? t("tasks.action.reopen") : t("tasks.action.resolve")}
        className={cn(
          "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border transition-opacity disabled:opacity-40",
          resolved
            ? "border-accent/40 bg-accent/10 text-accent opacity-80 hover:opacity-100"
            : "border-hairline/60 bg-card text-ink-secondary opacity-0 hover:bg-raised hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 max-md:opacity-80 touch:opacity-80",
        )}
      >
        <Check size={13} strokeWidth={MENU_STROKE} aria-hidden="true" />
      </button>
    </div>
  );
}

function ScheduledRow({
  entry,
  locale,
  onOpen,
}: {
  entry: ScheduledEntry;
  locale: string;
  onOpen: () => void;
}) {
  const { routine, bot } = entry;
  const schedule = plainWhen(routine.schedule);
  const next = routine.nextRunAt != null
    ? t("tasks.scheduled.nextRun", { date: formatNextRunShort(routine.nextRunAt, locale) })
    : null;
  const subtitle = next ? `${schedule} · ${next}` : schedule;

  return (
    <button
      type="button"
      data-testid={`scheduled-row-${routine.id}`}
      onClick={onOpen}
      className="flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-raised/60"
    >
      <CalendarClock size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-secondary" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body-sm font-medium leading-5 text-ink">
          {routine.name}
        </span>
        <span className="mt-0.5 block truncate text-caption leading-4 text-ink-secondary">
          {subtitle}
        </span>
        {bot && (
          <span className="mt-1 inline-flex max-w-full items-center gap-1.5 text-micro text-ink-tertiary">
            <BotAvatar bot={bot} size={14} animated={false} />
            <span className="truncate">{bot.name}</span>
          </span>
        )}
      </span>
    </button>
  );
}

export function TasksPage() {
  const { state, dispatch } = useStore();
  const { dragProps, noDragStyle } = useCaptionChrome();
  const locale = activeLocale();
  const now = useRelativeNow();

  const [tab, setTab] = useState<TasksTab>("today");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [scheduledOpen, setScheduledOpen] = useState(true);
  const [resolvedOpen, setResolvedOpen] = useState(true);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const searchInputRef = useRef<HTMLInputElement>(null);

  const allTasks = useMemo(() => collectTasks(state.bots), [state.bots]);
  const { working, resolved } = useMemo(
    () => groupTasks(allTasks, { tab, query, now }),
    [allTasks, tab, query, now],
  );
  const scheduled = useMemo(
    () => scheduledRoutines(state.routines, state.bots, query),
    [state.routines, state.bots, query],
  );

  const openSearch = () => {
    setSearchOpen(true);
    setTimeout(() => searchInputRef.current?.focus(), 0);
  };

  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
  };

  const toggleResolved = async (entry: TaskEntry) => {
    const id = entry.task.threadId;
    if (pendingIds.has(id)) return;
    setPendingIds((current) => new Set(current).add(id));
    try {
      await patchTaskResolved(
        entry.bot.id,
        id,
        entry.status === "resolved" ? null : Date.now(),
        dispatch,
      );
    } catch (error) {
      dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setPendingIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const hasContent = working.length > 0 || scheduled.length > 0 || resolved.length > 0;

  return (
    <main data-testid="tasks-page" className="relative flex h-full min-w-0 flex-1 flex-col bg-app text-ink">
      <header
        {...dragProps}
        className="shrink-0 border-b border-hairline/40 px-4 py-3 max-md:pl-14 md:px-6"
      >
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3" style={noDragStyle}>
          <div className="flex items-center gap-3">
            <h1 className="text-body font-semibold text-ink">{t("tasks.title")}</h1>
            <div role="tablist" aria-label={t("tasks.title")} className="inline-flex rounded-full bg-raised p-0.5">
              {(["today", "all"] as const).map((key) => {
                const active = tab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`tasks-tab-${key}`}
                    onClick={() => setTab(key)}
                    className={cn(
                      "rounded-full px-3 py-1 text-caption font-medium transition-colors",
                      active ? "bg-card text-ink shadow-xs" : "text-ink-secondary hover:text-ink",
                    )}
                  >
                    {t(key === "today" ? "tasks.tab.today" : "tasks.tab.all")}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            data-testid="tasks-search-toggle"
            onClick={searchOpen ? closeSearch : openSearch}
            aria-label={searchOpen ? t("tasks.search.clear") : t("tasks.search.open")}
            title={searchOpen ? t("tasks.search.clear") : t("tasks.search.open")}
            aria-expanded={searchOpen}
            className={cn(
              "flex size-8 items-center justify-center rounded-full transition-colors",
              searchOpen ? "bg-raised text-ink" : "text-ink-secondary hover:bg-raised hover:text-ink",
            )}
          >
            {searchOpen ? <X size={16} /> : <Search size={16} />}
          </button>
        </div>

        {searchOpen && (
          <div className="mx-auto mt-2.5 w-full max-w-2xl" style={noDragStyle}>
            <div className="flex h-9 items-center gap-2 rounded-full border border-hairline/70 bg-card px-3 focus-within:border-focus">
              <Search size={15} aria-hidden="true" className="shrink-0 text-ink-secondary" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => event.key === "Escape" && closeSearch()}
                placeholder={t("tasks.search.placeholder")}
                aria-label={t("tasks.search.placeholder")}
                data-testid="tasks-search-input"
                className="min-w-0 flex-1 bg-transparent text-small text-ink placeholder:text-ink-tertiary focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label={t("tasks.search.clear")}
                  className="flex size-6 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        )}
      </header>

      <ChatErrorBanner message={state.error} onDismiss={() => dispatch({ type: "error", message: null })} />

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
          {working.length > 0 && (
            <section aria-label={t("tasks.status.working")} data-testid="tasks-group-working" className="flex flex-col gap-0.5">
              {working.map((entry) => (
                <TaskRow
                  key={`${entry.bot.id}:${entry.task.threadId}`}
                  entry={entry}
                  locale={locale}
                  now={now}
                  pending={pendingIds.has(entry.task.threadId)}
                  onOpen={() => openTaskThread(dispatch, entry.bot, entry.task.threadId, { kind: "tasks" })}
                  onToggleResolved={() => { void toggleResolved(entry); }}
                />
              ))}
            </section>
          )}

          {scheduled.length > 0 && (
            <section aria-label={t("tasks.group.scheduled")} data-testid="tasks-group-scheduled" className="flex flex-col gap-0.5">
              <GroupHeader
                label={t("tasks.group.scheduled")}
                count={scheduled.length}
                open={scheduledOpen}
                onToggle={() => setScheduledOpen((open) => !open)}
                testId="tasks-scheduled-toggle"
              />
              {scheduledOpen && scheduled.map((entry) => (
                <ScheduledRow
                  key={entry.routine.id}
                  entry={entry}
                  locale={locale}
                  onOpen={() => dispatch({
                    type: "showRoutines",
                    section: "schedule",
                    view: "list",
                    routineId: entry.routine.id,
                    botId: entry.routine.botId,
                  })}
                />
              ))}
            </section>
          )}

          {resolved.length > 0 && (
            <section aria-label={t("tasks.group.resolved")} data-testid="tasks-group-resolved" className="flex flex-col gap-0.5">
              <GroupHeader
                label={t("tasks.group.resolved")}
                count={resolved.length}
                open={resolvedOpen}
                onToggle={() => setResolvedOpen((open) => !open)}
                testId="tasks-resolved-toggle"
              />
              {resolvedOpen && resolved.map((entry) => (
                <TaskRow
                  key={`${entry.bot.id}:${entry.task.threadId}`}
                  entry={entry}
                  locale={locale}
                  now={now}
                  pending={pendingIds.has(entry.task.threadId)}
                  onOpen={() => openTaskThread(dispatch, entry.bot, entry.task.threadId, { kind: "tasks" })}
                  onToggleResolved={() => { void toggleResolved(entry); }}
                />
              ))}
            </section>
          )}

          {!hasContent && (
            <p
              data-testid="tasks-empty"
              className="px-3 py-10 text-center text-small leading-relaxed text-ink-secondary"
            >
              {query.trim() ? t("tasks.emptySearch", { query: query.trim() }) : t("tasks.empty")}
            </p>
          )}
        </div>
      </div>

      <AddTaskBar />
    </main>
  );
}
