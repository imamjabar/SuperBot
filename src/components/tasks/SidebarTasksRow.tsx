import { useMemo } from "react";
import { ListTodo } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { isTaskThread } from "@/lib/job-threads";
import type { SidebarDensity } from "@/lib/sidebar-preferences";
import { needsInputTaskCount } from "@/lib/tasks";
import { useStore } from "@/state/store";

export function SidebarTasksRow({
  density,
  rail = false,
  simpleDesk = false,
}: {
  density: SidebarDensity;
  rail?: boolean;
  simpleDesk?: boolean;
}) {
  const { state, dispatch } = useStore();
  const iconsOnly = density === "icons";
  const needsInput = useMemo(() => needsInputTaskCount(state.bots), [state.bots]);
  const currentBot = state.activeView === "chat"
    ? state.bots.find((candidate) => candidate.id === state.selectedId)
    : undefined;
  const viewingTask = Boolean(
    currentBot && isTaskThread(currentBot.tasks?.find((task) => task.threadId === currentBot.threadId)),
  );
  const active = state.activeView === "tasks" || viewingTask;
  const label = t("tasks.nav");
  const ariaLabel = needsInput > 0
    ? `${label}, ${t("tasks.badge.needsInput", { count: needsInput })}`
    : label;

  return (
    <div className={cn(iconsOnly ? "flex justify-center pb-1" : simpleDesk ? "px-3 pb-1.5" : "px-2 pb-1.5")}>
      <button
        type="button"
        data-sidebar-nav="tasks"
        onClick={() => dispatch({ type: "showTasks" })}
        aria-label={ariaLabel}
        title={iconsOnly ? label : undefined}
        aria-current={active ? "page" : undefined}
        className={cn(
          "relative flex items-center rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus",
          rail
            ? "size-9 shrink-0 justify-center"
            : iconsOnly
              ? "size-[46px] shrink-0 justify-center"
              : "min-h-9 w-full gap-3 px-3 py-1.5 text-left",
          active ? "bg-raised text-ink" : "text-ink hover:bg-raised/50",
        )}
      >
        <ListTodo size={iconsOnly && !rail ? 20 : 18} aria-hidden="true" className={active ? "text-accent" : "text-ink-secondary"} />
        {!iconsOnly && (
          <span className="flex-1 truncate text-body-sm font-medium leading-5">{label}</span>
        )}
        {needsInput > 0 && (
          <span
            data-testid="tasks-needs-input-badge"
            className={cn(
              "inline-flex min-w-5 items-center justify-center rounded-full bg-warning px-1.5 py-0.5 text-[11px] font-semibold leading-none tabular-nums text-white",
              iconsOnly && (rail ? "absolute -right-0.5 -top-0.5 min-w-4 px-1 text-[10px]" : "absolute right-1 top-1 min-w-4 px-1 text-[10px]"),
            )}
          >
            {needsInput}
          </span>
        )}
      </button>
    </div>
  );
}
