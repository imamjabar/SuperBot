import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";
import { formatRelativeSeen, lentComputerSummary, PlatformIcon, useLentComputers, type LentComputerItem } from "./LentComputersCard";

export function primaryLentComputer(items: readonly LentComputerItem[]): LentComputerItem | undefined {
  return [...items].sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeenAt - a.lastSeenAt)[0];
}

function statusLine(item: LentComputerItem, now: number): string {
  if (item.online) return t("settings.lentComputers.online");
  return item.lastSeenAt > 0
    ? t("settings.lentComputers.offlineLastSeen", { ago: formatRelativeSeen(item.lastSeenAt, now) })
    : t("settings.lentComputers.offline");
}

export function LentComputerStatus({ iconOnly = false, className }: { iconOnly?: boolean; className?: string }) {
  const { dispatch } = useStore();
  const { enabled, items } = useLentComputers();
  const primary = primaryLentComputer(items);
  if (!enabled || !primary) return null;
  const now = Date.now();
  const summary = items.map((item) => lentComputerSummary(item, now)).join("\n");
  const dot = <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", primary.online ? "bg-success" : "bg-ink-secondary/40")} />;
  return (
    <button
      type="button"
      data-lent-computer-status={primary.online ? "online" : "offline"}
      title={summary}
      aria-label={summary}
      onClick={() => dispatch({ type: "toggleAppSettings", section: "computer", open: true })}
      className={cn(
        "flex min-h-9 items-center gap-2 rounded-lg text-left hover:bg-control",
        iconOnly ? "relative size-9 justify-center" : "w-full px-2 py-1.5",
        className,
      )}
    >
      <PlatformIcon platform={primary.platform} />
      {iconOnly ? (
        <span className="absolute right-1.5 top-1.5">{dot}</span>
      ) : (
        <>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-small leading-[18px] text-ink">{primary.name}</span>
            <span className={cn("truncate text-caption leading-4", primary.online ? "text-success" : "text-ink-secondary")}>{statusLine(primary, now)}</span>
          </span>
          {items.length > 1 && <span className="shrink-0 text-caption tabular-nums text-ink-secondary">+{items.length - 1}</span>}
          {dot}
        </>
      )}
    </button>
  );
}
