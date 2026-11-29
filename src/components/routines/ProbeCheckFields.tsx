import { Globe } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { Select } from "../Select";

export type RoutineProbeKind = "page" | "feed" | "price";
export type RoutineCheck = "calendar" | "mail" | "runs" | "github" | RoutineProbeKind;
export interface RoutineProbeConfig {
  url: string;
  selector?: string;
}

const PROBE_KINDS: readonly RoutineProbeKind[] = ["page", "feed", "price"];

export type ProbeSelection = "" | RoutineProbeKind;

export function initialProbeSelection(checks: readonly RoutineCheck[] | undefined): ProbeSelection {
  return PROBE_KINDS.find((kind) => checks?.includes(kind)) ?? "";
}

export function probePatchForSave(
  existingChecks: readonly RoutineCheck[] | undefined,
  kind: ProbeSelection,
  url: string,
  selector: string,
  allow: boolean,
): { checks?: RoutineCheck[] | null; probe?: RoutineProbeConfig | null } {
  const nonProbe = (existingChecks ?? []).filter((check) => !(PROBE_KINDS as readonly string[]).includes(check));
  if (!allow || !kind) {
    const hadProbe = (existingChecks ?? []).some((check) => (PROBE_KINDS as readonly string[]).includes(check));
    if (!hadProbe) return {};
    return { checks: nonProbe.length ? nonProbe : null, probe: null };
  }
  const trimmedUrl = url.trim();
  const trimmedSelector = selector.trim();
  return {
    checks: [...nonProbe, kind],
    probe: { url: trimmedUrl, ...(kind === "page" && trimmedSelector ? { selector: trimmedSelector } : {}) },
  };
}

export function isProbeDraftInvalid(kind: ProbeSelection, url: string, allow: boolean): boolean {
  if (!allow || !kind) return false;
  const trimmed = url.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol !== "http:" && parsed.protocol !== "https:";
  } catch {
    return true;
  }
}

export function ProbeCheckFields({
  kind,
  url,
  selector,
  onKindChange,
  onUrlChange,
  onSelectorChange,
  indented = false,
}: {
  kind: ProbeSelection;
  url: string;
  selector: string;
  onKindChange: (kind: ProbeSelection) => void;
  onUrlChange: (url: string) => void;
  onSelectorChange: (selector: string) => void;
  indented?: boolean;
}) {
  const invalid = isProbeDraftInvalid(kind, url, true);
  return (
    <div className={cn("rounded-xl border border-hairline/40 bg-inset/40 px-3.5 py-3", indented && "ml-8")}>
      <div className="flex items-start gap-2.5">
        <Globe size={16} className="mt-0.5 shrink-0 text-ink-secondary" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <label className="flex flex-wrap items-center justify-between gap-2 text-small font-medium text-ink">
            <span>{t("routines.probe.label")}</span>
            <Select
              aria-label={t("routines.probe.label")}
              value={kind}
              onChange={(event) => onKindChange(event.target.value as ProbeSelection)}
            >
              <option value="">{t("routines.probe.none")}</option>
              <option value="page">{t("routines.checks.page")}</option>
              <option value="feed">{t("routines.checks.feed")}</option>
              <option value="price">{t("routines.checks.price")}</option>
            </Select>
          </label>
          <p className="text-micro leading-relaxed text-ink-secondary">{t("routines.probe.help")}</p>
          {kind && (
            <div className="space-y-2 pt-1">
              <label className="block text-caption text-ink-secondary">
                {t("routines.probe.urlLabel")}
                <input
                  type="url"
                  value={url}
                  onChange={(event) => onUrlChange(event.target.value)}
                  placeholder={t("routines.probe.urlPlaceholder")}
                  aria-label={t("routines.probe.urlLabel")}
                  className="mt-1 w-full rounded-lg border border-hairline/50 bg-inset px-3 py-2 text-small text-ink outline-none placeholder:text-ink-tertiary focus:border-accent"
                />
              </label>
              {kind === "page" && (
                <label className="block text-caption text-ink-secondary">
                  {t("routines.probe.selectorLabel")}
                  <input
                    type="text"
                    value={selector}
                    onChange={(event) => onSelectorChange(event.target.value)}
                    placeholder={t("routines.probe.selectorPlaceholder")}
                    aria-label={t("routines.probe.selectorLabel")}
                    className="mt-1 w-full rounded-lg border border-hairline/50 bg-inset px-3 py-2 font-mono text-small text-ink outline-none placeholder:text-ink-tertiary focus:border-accent"
                  />
                </label>
              )}
              {invalid && <div className="text-micro text-danger">{t("routines.probe.urlInvalid")}</div>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
