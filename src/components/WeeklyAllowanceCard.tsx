import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { formatUsd } from "@/lib/usage";
import { api, useStore, type ConfigStatus } from "@/state/store";
import { Card } from "./SettingsPrimitives";

export function WeeklyAllowanceCard() {
  const { state, dispatch } = useStore();
  const saved = state.config?.budgets;
  const weekly = saved?.weekly ?? null;
  const [limit, setLimit] = useState(saved?.weeklyUsd === undefined ? "" : String(saved.weeklyUsd));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLimit(saved?.weeklyUsd === undefined ? "" : String(saved.weeklyUsd));
  }, [saved?.weeklyUsd]);

  const save = async () => {
    if (saving) return;
    const weeklyUsd = limit.trim() === "" ? 0 : Number(limit);
    if (!Number.isFinite(weeklyUsd) || weeklyUsd < 0) {
      setError(t("usage.weekly.invalid"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const status: ConfigStatus = await api("/api/config", {
        method: "PUT",
        body: JSON.stringify({ budgets: { weeklyUsd } }),
      });
      dispatch({ type: "configStatus", config: status });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const tone = !weekly ? "quiet" : weekly.exceeded ? "danger" : weekly.warn ? "warning" : "quiet";
  return (
    <Card title={t("usage.weekly.title")} subtitle={t("usage.weekly.subtitle")}>
      {weekly ? (
        <div className="mb-4">
          <div className="mb-1 flex items-baseline justify-between text-small">
            <span className={cn(tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-ink")}>
              {weekly.exceeded ? t("usage.weekly.reached") : weekly.warn ? t("usage.weekly.nearing") : t("usage.weekly.within")}
            </span>
            <span className="tabular-nums text-ink-secondary">
              {t("usage.budget.spent", { spent: formatUsd(weekly.spentUsd), cap: formatUsd(weekly.weeklyUsd), percent: String(weekly.percent) })}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-inset" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, weekly.percent)}>
            <div className={cn("h-full rounded-full", tone === "danger" ? "bg-danger" : tone === "warning" ? "bg-warning" : "bg-accent")} style={{ width: `${Math.min(100, weekly.percent)}%` }} />
          </div>
        </div>
      ) : (
        <p className="mb-4 text-small text-ink-secondary">{t("usage.weekly.none")}</p>
      )}
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label className="flex flex-col gap-1 text-caption text-ink-secondary">
          {t("usage.weekly.field")}
          <input
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
            inputMode="decimal"
            placeholder="0"
            aria-label={t("usage.weekly.field")}
            disabled={saving}
            className="w-32 rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-small tabular-nums text-ink focus:outline-none disabled:opacity-50"
          />
        </label>
        <button type="submit" disabled={saving} className="flex items-center gap-1.5 rounded-lg bg-raised px-3 py-2 text-small text-ink hover:bg-raised-hover disabled:opacity-50">
          {saving && <Loader2 size={13} className="animate-spin" />}{t("common.save")}
        </button>
      </form>
      <p className="mt-2 text-caption leading-relaxed text-ink-secondary">{t("usage.weekly.hint")}</p>
      {error && <p role="alert" className="mt-2 text-caption text-danger">{error}</p>}
    </Card>
  );
}
