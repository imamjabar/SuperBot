import type { ReactNode } from "react";
import { ChevronLeft, Server } from "lucide-react";
import { useStore, type InstanceInfo } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { hasSavedApiKey } from "@/lib/engine-setup-state";
import { providerName } from "../EngineLibrary";
import { EngineUpdateNotice, EngineWarningNotice } from "../EngineSetup";
import type { AccountGroup } from "../EngineAccounts";
import { InstanceProviderMark } from "../ProviderIcons";
import { SIMPLE_CARD } from "../SettingsPrimitives";
import { BuiltInReplyWait, LmStudioServer, OtherOpenAiCompatServers } from "../OpenAiCompatServers";
import { CompatForm } from "../onboarding/ConnectAiCompat";
import { keyForInstance } from "../keys/key-catalog";
import { KeyRow } from "../keys/KeyRow";
import { AnthropicEveryClaudeBot, OpenAiCompatUrl, OpenCodeProviderKeys } from "../keys/KeyPanels";
import { isLmStudioInstance, isMidSetup, providerSubtitle, rowTitle, type AiTarget } from "./ai-catalog";

export function SimpleAiDetail({
  target,
  mode,
  backLabel,
  backAriaLabel,
  onBack,
  onConnected,
  instance,
  group,
  groupAccounts,
  ready,
  renderEngine,
  renderAdvanced,
}: {
  target: AiTarget;
  mode: "detail" | "setup";
  backLabel: string;
  backAriaLabel: string;
  onBack: () => void;
  onConnected?: (instanceId?: string) => void;
  instance?: InstanceInfo;
  group: AccountGroup | null;
  groupAccounts?: readonly InstanceInfo[];
  ready: boolean;
  renderEngine: (instance: InstanceInfo, bare?: boolean) => ReactNode;
  renderAdvanced?: (instance: InstanceInfo) => ReactNode;
}) {
  const { state } = useStore();
  const remote = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  const isLmStudio = target.kind === "lmStudio";
  const keyId = instance ? keyForInstance(instance.instanceId) : undefined;
  const midSetup = Boolean(instance && !ready && isMidSetup(instance, groupAccounts));
  const isAddedCompat = Boolean(
    instance && instance.driverKind === "openai-compat" && instance.instanceId.startsWith("openai-compat-"),
  );
  const title = isLmStudio
    ? "LM Studio"
    : instance
      ? rowTitle(instance, group, groupAccounts)
      : target.instanceId;
  const subtitle = isLmStudio
    ? t("settings.simple.ai.hintLocal")
    : instance
      ? mode === "detail"
        ? providerSubtitle(instance, ready, groupAccounts)
        : providerName(instance)
      : "";

  return (
    <div data-ai-detail={isLmStudio ? "lmStudio" : target.instanceId} data-ai-detail-mode={mode} className="flex flex-col gap-4">
      <div>
        <button
          type="button"
          data-ai-back=""
          onClick={onBack}
          aria-label={backAriaLabel}
          className="inline-flex min-h-9 max-sm:min-h-[44px] cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-body-sm text-ink-secondary transition-colors hover:bg-ink/[0.06] hover:text-ink motion-reduce:transition-none"
        >
          <ChevronLeft size={15} aria-hidden="true" />
          <span>{backLabel}</span>
        </button>
      </div>

      <div className="flex items-center gap-3 px-1">
        <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-hairline/40 bg-inset">
          {instance ? <InstanceProviderMark instance={instance} size={24} /> : <Server size={20} className="text-ink-secondary" />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-body font-medium text-ink">{title}</h3>
          {subtitle && (
            <p className={cn("truncate text-small leading-[18px]", midSetup ? "text-warning" : "text-ink-secondary")}>
              {subtitle}
            </p>
          )}
        </div>
        {(ready || midSetup) && (
          <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-caption", ready ? "bg-success/10 text-success" : "bg-warning/10 text-warning")}>
            <span aria-hidden="true" className={cn("size-1.5 rounded-full", ready ? "bg-success" : "bg-warning")} />
            {ready ? t("onboarding.engines.ready") : t("settings.simple.ai.signInNeeded")}
          </span>
        )}
      </div>

      <div className={cn(SIMPLE_CARD, "px-4 py-4")}>
        {isLmStudio ? (
          <LmStudioServer heading={false} />
        ) : instance ? (
          instance.instanceId === "openaiCompat" && mode === "setup" ? (
            <CompatForm onConnected={() => onConnected?.("openaiCompat")} className="mx-0 mb-0" />
          ) : instance.instanceId === "openaiCompat" ? (
            <div className="flex flex-col gap-4">
              {!remote && <KeyRow id="openaiCompat" bare className="px-0 pb-0" />}
              {!remote && (
                <div className="flex flex-col gap-4 border-t border-hairline/40 pt-4">
                  <OpenAiCompatUrl />
                  <BuiltInReplyWait />
                  <OtherOpenAiCompatServers />
                </div>
              )}
              {instance.snapshot.update && <EngineUpdateNotice update={instance.snapshot.update} instance={instance} quiet />}
              {instance.snapshot.warning && <EngineWarningNotice warning={instance.snapshot.warning} />}
              {renderAdvanced?.(instance)}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {renderEngine(instance, true)}
              {!remote && instance.access === "api" && keyId && keyId !== "openaiCompat" && ready && !hasSavedApiKey(instance) && (
                <KeyRow id={keyId} bare className="px-0 pb-0" />
              )}
              {!remote && keyId === "anthropic" && state.config?.anthropic?.configured && (
                <div className="border-t border-hairline/40 pt-3">
                  <AnthropicEveryClaudeBot />
                </div>
              )}
              {!remote && keyId === "opencodeGo" && (
                <div className="border-t border-hairline/40 pt-3">
                  <div className="mb-1.5 text-small font-medium text-ink">{t("keys.opencode.otherProviders.title")}</div>
                  <OpenCodeProviderKeys />
                </div>
              )}
              {!remote && isAddedCompat && (
                <>
                  {isLmStudioInstance(instance) && (
                    <div className="border-t border-hairline/40 pt-3">
                      <LmStudioServer heading={false} />
                    </div>
                  )}
                  <div className="border-t border-hairline/40 pt-3">
                    <OtherOpenAiCompatServers />
                  </div>
                </>
              )}
            </div>
          )
        ) : null}
      </div>
    </div>
  );
}
