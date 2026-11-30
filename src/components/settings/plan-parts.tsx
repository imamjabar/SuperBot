import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { SettingRow } from "../SettingsPrimitives";
import { fetchTraces, formatCost, usagePeriodRange } from "@/lib/usage-trace";

export function SpentRow({ place }: { place: string }) {
  const [cost, setCost] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void fetchTraces(usagePeriodRange("week")).then((list) => { if (alive) setCost(list.totals.costUsd); }).catch(() => { if (alive) setCost(undefined); });
    return () => { alive = false; };
  }, []);
  return <div data-plan-spent="" className="contents">
    <SettingRow title={t("settings.plan.spent", { place })}>
      {cost === undefined ? null : <span className="text-[13px] leading-5 text-ink-secondary">{spentWeekText(cost)}</span>}
    </SettingRow>
  </div>;
}

/** "Estimated $4.20 this week", or "Nothing yet this week" while nothing is known or spent: never a dash for a number. */
export function spentWeekText(cost: number | null): string {
  return cost == null || !Number.isFinite(cost) || cost <= 0 ? t("settings.plan.spentNothing") : t("settings.plan.spentWeek", { cost: formatCost(cost) });
}
