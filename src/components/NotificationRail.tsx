import { Bell } from "lucide-react";
import { useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { NotificationsPanel } from "./lazy-screens";

export function NotificationRail() {
  const { state, dispatch } = useStore();
  const unread = state.notifications.reduce((count, n) => count + (n.read ? 0 : 1), 0);
  if (state.notificationsOpen) return null;
  const prefetch = () => { void NotificationsPanel.preload().catch(() => {}); };
  return (
    <aside aria-label={t("notifications.title")} className="absolute right-0 top-1/2 z-20 -translate-y-1/2 rounded-l-lg border border-r-0 border-hairline/40 bg-panel p-1 shadow-sm">
      <button
        type="button"
        onPointerEnter={prefetch}
        onFocus={prefetch}
        onClick={() => dispatch({ type: "toggleNotifications" })}
        aria-label={unread > 0 ? t("notifications.railUnread", { count: unread }) : t("notifications.title")}
        title={t("notifications.title")}
        aria-pressed={false}
        className="relative flex size-8 items-center justify-center rounded-md text-ink-secondary hover:bg-raised hover:text-ink"
      >
        <Bell size={17} />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-ink">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
    </aside>
  );
}
