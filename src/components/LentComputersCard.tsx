import { useEffect, useState } from "react";
import { Laptop, Monitor, TerminalSquare } from "lucide-react";
import { api, useStore } from "@/state/store";
import { sharedComputersEnabled } from "@/lib/feature-flags";
import { t } from "@/lib/i18n";
import { Card } from "./SettingsPrimitives";

export interface LentComputerItem {
  id: string;
  name: string;
  platform: "darwin" | "win32" | "linux" | null;
  online: boolean;
  busy?: boolean;
  lent?: boolean;
  lastSeenAt: number;
  lastUsedAt?: number | null;
  scopes: {
    folders: number;
    terminal: boolean;
    screen: boolean;
    internet?: boolean;
    chrome?: boolean;
  };
}

interface SharedComputersResponse {
  known?: LentComputerItem[];
}

const REFRESH_MS = 30_000;

export function formatRelativeSeen(lastSeenAt: number, now: number = Date.now()): string {
  const diffMs = Math.max(0, now - lastSeenAt);
  if (diffMs < 60_000) return t("settings.lentComputers.justNow");
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 60) return t("settings.lentComputers.minutesAgo", { count: minutes });
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 24) return t("settings.lentComputers.hoursAgo", { count: hours });
  const days = Math.round(diffMs / 86_400_000);
  return t("settings.lentComputers.daysAgo", { count: days });
}

export function lentComputerSummary(item: LentComputerItem, now: number = Date.now()): string {
  const status = item.online
    ? t("settings.lentComputers.online")
    : Number.isFinite(item.lastSeenAt) && item.lastSeenAt > 0
      ? t("settings.lentComputers.offlineLastSeen", { ago: formatRelativeSeen(item.lastSeenAt, now) })
      : t("settings.lentComputers.offline");
  const parts = [item.name, status];
  if (item.scopes.terminal) parts.push(t("settings.lentComputers.terminal"));
  if (item.scopes.folders === 1) parts.push(t("settings.lentComputers.folderOne"));
  else if (item.scopes.folders > 1) parts.push(t("settings.lentComputers.foldersMany", { count: item.scopes.folders }));
  if (item.scopes.screen) parts.push(t("settings.lentComputers.screen"));
  return parts.join(" · ");
}

export function PlatformIcon({ platform }: { platform: LentComputerItem["platform"] }) {
  if (platform === "darwin") return <Laptop size={16} className="shrink-0 text-ink-secondary" aria-hidden="true" />;
  if (platform === "linux") return <TerminalSquare size={16} className="shrink-0 text-ink-secondary" aria-hidden="true" />;
  return <Monitor size={16} className="shrink-0 text-ink-secondary" aria-hidden="true" />;
}

export function useLentComputers(): { enabled: boolean; items: LentComputerItem[] } {
  const { state } = useStore();
  const enabled = sharedComputersEnabled(state.config);
  const [items, setItems] = useState<LentComputerItem[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const load = () => {
      void api<SharedComputersResponse>("/api/shared-computers")
        .then((response) => {
          if (active && Array.isArray(response?.known)) setItems(response.known);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [enabled]);

  return { enabled, items };
}

export function LentComputersCard() {
  const { enabled, items } = useLentComputers();
  if (!enabled) return null;

  const now = Date.now();
  return (
    <Card title={t("settings.lentComputers.title")}>
      {items.length === 0 ? (
        <p className="text-small leading-relaxed text-ink-secondary">
          {t("settings.lentComputers.empty")}
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-2.5 text-body-sm text-ink">
              <PlatformIcon platform={item.platform} />
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${item.online ? "bg-success" : "bg-ink-secondary/40"}`}
              />
              <span className="min-w-0 truncate">{lentComputerSummary(item, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
