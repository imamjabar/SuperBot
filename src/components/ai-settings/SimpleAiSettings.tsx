import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { useStore, type InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useViewerEmail } from "@/lib/default-bot";
import { addedServers } from "@/lib/openai-compat-endpoints";
import { RefreshEngines } from "../EngineLibrary";
import type { AccountGroup } from "../EngineAccounts";
import { InstanceProviderMark } from "../ProviderIcons";
import { SettingsRows } from "../SettingsPrimitives";
import { KEY_CATALOG } from "../keys/key-catalog";
import { finishKeyFocus, useKeyFocus } from "../keys/key-focus";
import {
  defaultInstanceId,
  isLmStudioInstance,
  isMidSetup,
  providerSubtitle,
  resolveTargetForKey,
  rowTitle,
  SIMPLE_OTHER_KEY_SECTIONS,
  type AiTarget,
} from "./ai-catalog";
import { SimpleAiDetail } from "./SimpleAiDetail";
import { SimpleAiPicker } from "./SimpleAiPicker";

const HIGHLIGHT_MS = 1600;

type AiView =
  | { kind: "list" }
  | { kind: "detail"; target: AiTarget }
  | { kind: "picker" }
  | { kind: "setup"; target: AiTarget; from: "picker" | "list" };

export function SimpleAiSettings({
  rows,
  groups,
  groupOf,
  isReady,
  renderEngine,
  renderAdvanced,
  hiddenEngines,
  onSubViewChange,
}: {
  rows: readonly InstanceInfo[];
  groups: ReadonlyMap<AccountGroup, InstanceInfo[]>;
  groupOf: (instance: InstanceInfo) => AccountGroup | null;
  isReady: (instance: InstanceInfo) => boolean;
  renderEngine: (instance: InstanceInfo, bare?: boolean) => ReactNode;
  renderAdvanced?: (instance: InstanceInfo) => ReactNode;
  hiddenEngines: ReactNode;
  onSubViewChange?: (inSubView: boolean) => void;
}) {
  const { state } = useStore();
  const viewerEmail = useViewerEmail();
  const headingId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const savedScrollRef = useRef(0);
  const wasReadyRef = useRef(false);
  const lmStudioBeforeRef = useRef<Set<string>>(new Set());
  const highlightTimerRef = useRef<number | null>(null);

  const [view, setView] = useState<AiView>({ kind: "list" });
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const getScroller = () => rootRef.current?.closest<HTMLElement>("[data-settings-scroll]") ?? null;

  const saveScrollAndReset = useCallback(() => {
    const scroller = getScroller();
    if (!scroller) return;
    savedScrollRef.current = scroller.scrollTop;
    scroller.scrollTop = 0;
  }, []);

  const restoreScroll = useCallback(() => {
    const top = savedScrollRef.current;
    if (typeof window === "undefined") return;
    window.requestAnimationFrame(() => {
      const scroller = getScroller();
      if (scroller) scroller.scrollTop = top;
    });
  }, []);

  const goToList = useCallback((highlight?: string) => {
    setView({ kind: "list" });
    restoreScroll();
    if (highlight) {
      setHighlightedId(highlight);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedId(null);
        highlightTimerRef.current = null;
      }, HIGHLIGHT_MS);
    }
  }, [restoreScroll]);

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
  }, []);

  useEffect(() => {
    onSubViewChange?.(view.kind !== "list");
  }, [view.kind, onSubViewChange]);

  useEffect(() => () => {
    onSubViewChange?.(false);
  }, [onSubViewChange]);

  const openDetail = useCallback((target: AiTarget) => {
    if (view.kind === "list") saveScrollAndReset();
    setView({ kind: "detail", target });
  }, [view.kind, saveScrollAndReset]);

  const openPicker = useCallback(() => {
    if (view.kind === "list") saveScrollAndReset();
    setView({ kind: "picker" });
  }, [view.kind, saveScrollAndReset]);

  const openSetup = useCallback((target: AiTarget, from: "picker" | "list") => {
    if (view.kind === "list") saveScrollAndReset();
    if (target.kind === "instance") {
      const match = rows.find((entry) => entry.instanceId === target.instanceId);
      wasReadyRef.current = Boolean(match && isReady(match));
    } else {
      wasReadyRef.current = false;
      lmStudioBeforeRef.current = new Set(
        addedServers(state.instances).filter(isLmStudioInstance).map((entry) => entry.instanceId),
      );
    }
    setView({ kind: "setup", target, from });
  }, [view.kind, saveScrollAndReset, rows, isReady, state.instances]);

  const goBack = useCallback(() => {
    if (view.kind === "setup" && view.from === "picker") {
      setView({ kind: "picker" });
      return;
    }
    goToList();
  }, [view, goToList]);

  // Capture phase so sub-view Back wins before SettingsModal closes the whole dialog on Escape.
  useEffect(() => {
    if (view.kind === "list" || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="alertdialog"]')) return;
      if (document.querySelectorAll('[role="dialog"]').length > 1) return;
      if (
        event.target instanceof HTMLInputElement
        && event.target.hasAttribute("data-ai-picker-search")
        && event.target.value !== ""
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      goBack();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [view.kind, goBack]);

  // Auto-return to Your AI once a newly added provider becomes ready.
  useEffect(() => {
    if (view.kind !== "setup") return;
    if (view.target.kind === "instance") {
      const targetId = view.target.instanceId;
      const match = rows.find((entry) => entry.instanceId === targetId);
      if (match && isReady(match) && !wasReadyRef.current) {
        goToList(match.instanceId);
      }
      return;
    }
    const created = addedServers(state.instances).find(
      (entry) => isLmStudioInstance(entry) && !lmStudioBeforeRef.current.has(entry.instanceId),
    );
    if (created) goToList(created.instanceId);
  }, [view, rows, isReady, state.instances, goToList]);

  useEffect(() => {
    if (view.kind !== "detail" || view.target.kind !== "instance") return;
    const targetId = view.target.instanceId;
    if (!rows.some((entry) => entry.instanceId === targetId)) {
      goToList();
    }
  }, [view, rows, goToList]);

  // Deep links targeting an AI/server key land on that provider's detail/setup view.
  const focus = useKeyFocus();
  useEffect(() => {
    if (!focus?.row) return;
    const entry = KEY_CATALOG.find((candidate) => candidate.id === focus.row);
    if (!entry || SIMPLE_OTHER_KEY_SECTIONS.includes(entry.section)) return;
    const target = resolveTargetForKey(focus.row, rows);
    if (!target) return;
    if (target.kind === "instance") {
      const match = rows.find((candidate) => candidate.instanceId === target.instanceId);
      if (match && isReady(match)) openDetail(target);
      else openSetup(target, "list");
    } else {
      openSetup(target, "list");
    }
    finishKeyFocus(focus);
  }, [focus, rows, isReady, openDetail, openSetup]);

  const groupAccountsOf = (instance: InstanceInfo) => {
    const group = groupOf(instance);
    return group ? groups.get(group) : undefined;
  };

  if (view.kind === "picker") {
    return (
      <div ref={rootRef}>
        <SimpleAiPicker
          rows={rows}
          allInstances={state.instances}
          isReady={isReady}
          onBack={goToList}
          onSelectSetup={(target) => openSetup(target, "picker")}
          onSelectDetail={openDetail}
          hiddenEngines={hiddenEngines}
        />
      </div>
    );
  }

  if (view.kind === "detail" || view.kind === "setup") {
    const targetInstanceId = view.target.kind === "instance" ? view.target.instanceId : undefined;
    const instance = targetInstanceId
      ? rows.find((entry) => entry.instanceId === targetInstanceId)
      : undefined;
    const group = instance ? groupOf(instance) : null;
    const groupAccounts = instance ? groupAccountsOf(instance) : undefined;
    const ready = Boolean(instance && isReady(instance));
    const backToPicker = view.kind === "setup" && view.from === "picker";
    return (
      <div ref={rootRef}>
        <SimpleAiDetail
          target={view.target}
          mode={view.kind}
          backLabel={t(backToPicker ? "settings.simple.ai.add" : "settings.group.ai")}
          backAriaLabel={t(backToPicker ? "settings.simple.ai.backToPicker" : "settings.simple.ai.backToAi")}
          onBack={goBack}
          onConnected={(id) => goToList(id)}
          instance={instance}
          group={group}
          groupAccounts={groupAccounts}
          ready={ready}
          renderEngine={renderEngine}
          renderAdvanced={renderAdvanced}
        />
      </div>
    );
  }

  const yourItems = rows.filter((instance) => isReady(instance) || isMidSetup(instance, groupAccountsOf(instance)));
  const connectedCount = yourItems.filter((instance) => isReady(instance)).length;
  const defaultId = defaultInstanceId(state.bots, viewerEmail);

  return (
    <section ref={rootRef} aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2 pl-4 pr-1">
        <div className="flex items-center gap-2">
          <h3 id={headingId} className="text-caption leading-4 font-normal text-ink-secondary">
            {t("settings.simple.ai.yours")}
          </h3>
          {connectedCount > 0 && (
            <span data-ai-connected-count="" className="rounded-full bg-ink/[0.06] px-2 py-0.5 text-micro tabular-nums text-ink-secondary">
              {t("keys.section.connected", { count: connectedCount })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <RefreshEngines />
          {yourItems.length > 0 && (
            <button
              type="button"
              data-ai-add=""
              onClick={openPicker}
              className="ui-button ui-button-primary max-sm:min-h-[44px] shrink-0"
            >
              <Plus size={14} aria-hidden="true" />
              {t("settings.simple.ai.add")}
            </button>
          )}
        </div>
      </div>

      <SettingsRows>
        {yourItems.length === 0 ? (
          <div data-ai-empty="" className="flex flex-col items-start gap-3 px-4 py-4">
            <p className="text-body-sm leading-5 text-ink-secondary">{t("settings.simple.ai.empty")}</p>
            <button
              type="button"
              data-ai-add=""
              onClick={openPicker}
              className="ui-button ui-button-primary min-h-11 px-4"
            >
              <Plus size={15} aria-hidden="true" />
              {t("settings.simple.ai.add")}
            </button>
          </div>
        ) : (
          <div className="divide-y divide-hairline/40 in-data-[settings-look=simple]:divide-(--settings-edge)">
            {yourItems.map((instance) => {
              const ready = isReady(instance);
              const group = groupOf(instance);
              const accounts = groupAccountsOf(instance);
              const isDefault = Boolean(
                defaultId && (accounts ? accounts.some((a) => a.instanceId === defaultId) : instance.instanceId === defaultId),
              );
              const highlighted = highlightedId === instance.instanceId;
              return (
                <button
                  key={instance.instanceId}
                  type="button"
                  data-simple-engine={instance.instanceId}
                  data-ai-highlight={highlighted ? "" : undefined}
                  onClick={() => openDetail({ kind: "instance", instanceId: instance.instanceId })}
                  className={cn(
                    "flex min-h-11 w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-ink/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus/60 motion-reduce:transition-none",
                    highlighted && "bg-accent/10",
                  )}
                >
                  <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center">
                    <InstanceProviderMark instance={instance} size={20} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body-sm leading-5 text-ink">{rowTitle(instance, group, accounts)}</span>
                      {isDefault && (
                        <span data-ai-default="" className="shrink-0 rounded-full bg-ink/[0.06] px-2 py-0.5 text-micro text-ink-secondary">
                          {t("settings.simple.ai.default")}
                        </span>
                      )}
                    </span>
                    <span className={cn("truncate text-small leading-[18px]", ready ? "text-ink-secondary" : "text-warning")}>
                      {providerSubtitle(instance, ready, accounts)}
                    </span>
                  </span>
                  {!ready && (
                    <span className="ui-button pointer-events-none shrink-0">{t("accounts.signIn")}</span>
                  )}
                  <span
                    aria-hidden="true"
                    className={cn("size-2 shrink-0 rounded-full", ready ? "bg-success" : "bg-warning")}
                  />
                  <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-ink-secondary" />
                </button>
              );
            })}
          </div>
        )}
      </SettingsRows>
    </section>
  );
}
