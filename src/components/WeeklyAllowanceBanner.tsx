import { AlertTriangle } from "lucide-react";

import { t } from "@/lib/i18n";
import { formatUsd } from "@/lib/usage";
import { useStore } from "@/state/store";

/** One-line warning above the chat composer when the weekly allowance is reached (chats still work; routines wait). */
export function WeeklyAllowanceBanner() {
  const { state } = useStore();
  const weekly = state.config?.budgets?.weekly;
  if (!weekly?.exceeded) return null;
  return (
    <div
      role="status"
      data-testid="weekly-allowance-warning"
      className="pointer-events-auto mx-auto mb-1.5 flex w-full max-w-[var(--chat-column-max)] items-center gap-2 rounded-lg border border-warning/35 bg-warning/10 px-3 py-1.5 text-caption text-warning"
    >
      <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
      <span className="truncate">
        {t("composer.weeklyAllowanceReached", { spent: formatUsd(weekly.spentUsd), cap: formatUsd(weekly.weeklyUsd) })}
      </span>
    </div>
  );
}
