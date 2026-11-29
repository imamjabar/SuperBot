import { useState, type ReactNode } from "react";
import { Check, ChevronLeft, Globe, Search, Server } from "lucide-react";
import type { InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { providerName } from "../EngineLibrary";
import { InstanceProviderMark } from "../ProviderIcons";
import { SettingsGroup, SettingsRows } from "../SettingsPrimitives";
import { buildPopularTiles, instanceMatchesQuery, type AiTarget } from "./ai-catalog";

export function SimpleAiPicker({
  rows,
  allInstances,
  isReady,
  onBack,
  onSelectSetup,
  onSelectDetail,
  hiddenEngines,
}: {
  rows: readonly InstanceInfo[];
  allInstances: readonly InstanceInfo[];
  isReady: (instance: InstanceInfo) => boolean;
  onBack: () => void;
  onSelectSetup: (target: AiTarget) => void;
  onSelectDetail: (target: AiTarget) => void;
  hiddenEngines: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const remoteActive = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  const popular = buildPopularTiles(rows, allInstances, isReady, remoteActive);
  const popularInstanceIds = new Set(popular.flatMap((tile) => tile.target.kind === "instance" ? [tile.target.instanceId] : []));
  const q = query.trim().toLowerCase();

  const listRows = q
    ? rows.filter((instance) => instanceMatchesQuery(instance, q))
    : rows.filter((instance) => !isReady(instance) && !popularInstanceIds.has(instance.instanceId));

  const lmStudioTile = popular.find((tile) => tile.id === "lmStudio");
  const showLmStudioInSearch = Boolean(
    q
    && lmStudioTile
    && lmStudioTile.target.kind === "lmStudio"
    && ["lm studio", "lmstudio", "local"].some((term) => term.includes(q) || q.includes("lm")),
  );

  return (
    <div data-ai-picker="" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div>
          <button
            type="button"
            data-ai-back=""
            onClick={onBack}
            aria-label={t("settings.simple.ai.backToAi")}
            className="inline-flex min-h-9 max-sm:min-h-[44px] cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-body-sm text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink motion-reduce:transition-none"
          >
            <ChevronLeft size={15} aria-hidden="true" />
            <span>{t("settings.group.ai")}</span>
          </button>
        </div>
        <div className="px-1">
          <h3 className="text-body font-medium text-ink">{t("settings.simple.ai.add")}</h3>
          <p className="mt-0.5 text-small leading-[18px] text-ink-secondary">{t("settings.simple.ai.addSubtitle")}</p>
        </div>
      </div>

      {popular.length > 0 && (
        <SettingsGroup label={t("settings.simple.ai.popular")}>
          <div data-ai-popular-grid="" className="grid grid-cols-1 gap-2.5 min-[480px]:grid-cols-2">
            {popular.map((tile) => (
              <button
                key={tile.id}
                type="button"
                data-ai-popular-tile={tile.id}
                data-ai-connected={tile.connected ? "true" : "false"}
                onClick={() => (tile.connected ? onSelectDetail(tile.target) : onSelectSetup(tile.target))}
                className={cn(
                  "flex min-h-[60px] cursor-pointer items-start gap-3 rounded-[12px] border-[0.5px] border-(--settings-edge) bg-menu px-3.5 py-3 text-left transition-colors hover:bg-ink/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/60 motion-reduce:transition-none",
                )}
              >
                <span aria-hidden="true" className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
                  {tile.id === "lmStudio" && !tile.instance ? (
                    <Server size={18} className="text-ink-secondary" />
                  ) : tile.id === "openaiCompat" && !tile.instance?.icon ? (
                    <Globe size={18} className="text-ink-secondary" />
                  ) : tile.instance ? (
                    <InstanceProviderMark instance={tile.instance} size={20} />
                  ) : null}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-body-sm font-medium leading-5 text-ink">{tile.name}</span>
                  <span className="truncate text-caption leading-4 text-ink-secondary">{tile.hint}</span>
                </span>
                {tile.connected && (
                  <span aria-label={t("onboarding.engines.ready")} className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-success">
                    <Check size={14} aria-hidden="true" />
                  </span>
                )}
              </button>
            ))}
          </div>
        </SettingsGroup>
      )}

      <SettingsGroup label={t("settings.simple.ai.allServices")}>
        <div className="flex min-h-9 max-sm:min-h-[44px] items-center gap-2 rounded-lg bg-ink/[0.05] px-[9px] focus-within:ring-2 focus-within:ring-focus/60">
          <Search size={15} aria-hidden="true" className="shrink-0 text-ink-secondary" />
          <input
            data-ai-picker-search=""
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !query) return;
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }}
            placeholder={t("settings.simple.ai.searchPlaceholder")}
            aria-label={t("settings.simple.ai.searchAria")}
            autoComplete="off"
            spellCheck={false}
            className="w-full min-w-0 bg-transparent text-small max-sm:text-base text-ink placeholder:text-ink-secondary focus:outline-none"
          />
        </div>

        {listRows.length === 0 && !showLmStudioInSearch ? (
          q ? (
            <p data-ai-picker-empty="" className="px-1 pt-1 text-small leading-[18px] text-ink-secondary">
              {t("settings.simple.ai.searchNone", { query: query.trim() })}
            </p>
          ) : null
        ) : (
          <SettingsRows>
            <div className="divide-y divide-hairline/40 in-data-[settings-look=simple]:divide-(--settings-edge)">
              {listRows.map((instance) => {
                const connected = isReady(instance);
                const target: AiTarget = { kind: "instance", instanceId: instance.instanceId };
                return (
                  <div
                    key={instance.instanceId}
                    data-ai-picker-row={instance.instanceId}
                    className="flex min-h-11 items-center gap-3 px-4 py-2.5"
                  >
                    <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center">
                      <InstanceProviderMark instance={instance} size={20} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-body-sm leading-5 text-ink">{instance.displayName}</span>
                      <span className="truncate text-caption leading-4 text-ink-secondary">{providerName(instance)}</span>
                    </span>
                    <button
                      type="button"
                      className="ui-button max-sm:min-h-[44px] shrink-0"
                      onClick={() => (connected ? onSelectDetail(target) : onSelectSetup(target))}
                    >
                      {t(connected ? "settings.simple.ai.manage" : "settings.simple.ai.setUp")}
                    </button>
                  </div>
                );
              })}
              {showLmStudioInSearch && (
                <div data-ai-picker-row="lmStudio" className="flex min-h-11 items-center gap-3 px-4 py-2.5">
                  <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center">
                    <Server size={18} className="text-ink-secondary" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-body-sm leading-5 text-ink">LM Studio</span>
                    <span className="truncate text-caption leading-4 text-ink-secondary">{t("settings.simple.ai.hintLocal")}</span>
                  </span>
                  <button
                    type="button"
                    className="ui-button max-sm:min-h-[44px] shrink-0"
                    onClick={() => onSelectSetup({ kind: "lmStudio" })}
                  >
                    {t("settings.simple.ai.setUp")}
                  </button>
                </div>
              )}
            </div>
          </SettingsRows>
        )}
      </SettingsGroup>

      {hiddenEngines}
    </div>
  );
}
