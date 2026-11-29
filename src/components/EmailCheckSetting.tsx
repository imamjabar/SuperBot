import { useCallback, useEffect, useState } from "react";
import { Mail } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { formatUsd, hasFiniteCost } from "@/lib/usage";
import { api } from "@/state/store";
import {
  EMAIL_CHECK_INTERVALS,
  type EmailCheckInterval,
  type EmailCheckStatus,
} from "../../shared/email";
import { Select } from "./Select";
import { Switch } from "./SettingsPrimitives";

const INTERVAL_KEYS: Record<EmailCheckInterval, "email.check.every15" | "email.check.every30" | "email.check.every60" | "email.check.every120"> = {
  15: "email.check.every15",
  30: "email.check.every30",
  60: "email.check.every60",
  120: "email.check.every120",
};

function isEmailCheckStatus(value: unknown): value is EmailCheckStatus {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<EmailCheckStatus>;
  return typeof candidate.enabled === "boolean"
    && typeof candidate.everyMinutes === "number"
    && Boolean(candidate.lastWeek)
    && typeof candidate.lastWeek?.checks === "number"
    && typeof candidate.lastWeek?.aiRuns === "number";
}

export function formatEmailCheckLastWeek(lastWeek: EmailCheckStatus["lastWeek"]): string {
  const cost = hasFiniteCost(lastWeek.costUsd) && lastWeek.costUsd > 0 ? formatUsd(lastWeek.costUsd) : "–";
  return lastWeek.checks === 1
    ? t("email.check.lastWeekOne", { aiRuns: lastWeek.aiRuns, cost })
    : t("email.check.lastWeek", { checks: lastWeek.checks, aiRuns: lastWeek.aiRuns, cost });
}

export function EmailCheckSetting({
  variant = "embedded",
  refreshKey = 0,
  initialStatus,
}: {
  variant?: "embedded" | "card";
  refreshKey?: string | number;
  initialStatus?: EmailCheckStatus | null;
}) {
  const [status, setStatus] = useState<EmailCheckStatus | null>(initialStatus ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await api("/api/email-check");
      if (isEmailCheckStatus(answer)) setStatus(answer);
    } catch {
      // Owner-only or unavailable: stay quiet.
    }
  }, []);

  useEffect(() => {
    if (initialStatus !== undefined) return;
    void load();
  }, [load, refreshKey, initialStatus]);

  if (!status) return null;
  if (variant === "card" && !status.account && !status.enabled) return null;

  const update = async (patch: { enabled?: boolean; everyMinutes?: EmailCheckInterval }) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api("/api/email-check", { method: "PUT", body: JSON.stringify(patch) });
      if (isEmailCheckStatus(next)) setStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const hasCustomInterval = !(EMAIL_CHECK_INTERVALS as readonly number[]).includes(status.everyMinutes);

  return (
    <section
      data-email-check-setting={variant}
      aria-label={t("email.check.title")}
      className={cn(
        variant === "card"
          ? "mb-4 rounded-2xl border border-hairline/40 bg-card px-4 py-3.5"
          : "mt-2.5 rounded-xl border border-hairline/35 bg-inset/50 px-3 py-2.5",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {variant === "card" && (
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[#2f6f6d]/15 text-[#2f6f6d]" aria-hidden="true">
              <Mail size={14} />
            </span>
          )}
          <div className="min-w-0">
            <div className="text-small font-medium leading-snug text-ink">{t("email.check.title")}</div>
            {variant === "card" && status.account && (
              <div className="truncate text-caption text-ink-secondary">{status.account}</div>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <Select
            size="sm"
            variant="ghost"
            aria-label={t("email.check.interval")}
            data-testid="email-check-interval"
            disabled={busy}
            value={String(status.everyMinutes)}
            onChange={(event) => {
              const minutes = Number(event.target.value) as EmailCheckInterval;
              if ((EMAIL_CHECK_INTERVALS as readonly number[]).includes(minutes)) void update({ everyMinutes: minutes });
            }}
          >
            {hasCustomInterval && (
              <option value={String(status.everyMinutes)}>{t("email.check.everyCustom", { minutes: status.everyMinutes })}</option>
            )}
            {EMAIL_CHECK_INTERVALS.map((minutes) => (
              <option key={minutes} value={String(minutes)}>{t(INTERVAL_KEYS[minutes])}</option>
            ))}
          </Select>
          <Switch
            checked={status.enabled}
            disabled={busy}
            data-testid="email-check-toggle"
            aria-label={t("email.check.title")}
            onClick={() => void update({ enabled: !status.enabled })}
          />
        </div>
      </div>
      <p className="mt-1.5 text-caption leading-relaxed text-ink-secondary">{t("email.check.costNote")}</p>
      <p data-testid="email-check-last-week" className="mt-1 text-caption tabular-nums text-ink-secondary">
        {formatEmailCheckLastWeek(status.lastWeek)}
      </p>
      {error && <p role="alert" className="mt-1.5 text-caption text-danger">{error}</p>}
    </section>
  );
}
