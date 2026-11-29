import { useEffect, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useStore, type Bot, type InstanceInfo } from "@/state/store";
import type { EffortLevel } from "../../shared/wire";
import { isClaudeAccount, isCustomOnly } from "@/lib/engine-rail";
import { modelName, variantSuffix } from "@/lib/simple-model-menu";
import { withTypedModels } from "@/lib/model-choices";
import { needsCli, needsSignIn } from "@/lib/engine-setup-state";
import { InstanceProviderMark } from "./InstanceProviderMark";
import { ELEVATED_FLOAT, ELEVATED_HOVER } from "./elevated";
import { cn } from "@/lib/cn";
import { useAdvancedMode } from "@/lib/interface-mode";
import { t } from "@/lib/i18n";
import { COMPACT_SQUARE } from "@/lib/compact-chip";
import { useAiSwitch } from "@/lib/ai-switch";
import { USAGE_WARN_WIDENS, UsageBars } from "./EngineUsage";
import { lazyComponent } from "./lazy-component";

export { modelSelectionForPick } from "@/lib/model-choices";

export const SIMPLE_POPOVER_WIDTH = 300;

export function effortLabel(level: EffortLevel): string {
  return t(`model.effort.${level}` as Parameters<typeof t>[0]);
}

export const EffortRow = lazyComponent(async () => (await import("./ModelPickerControls")).EffortRow);
export const ModelVariantRow = lazyComponent(async () => (await import("./ModelPickerControls")).ModelVariantRow);

type ModelPickerProps = {
  bot: Bot;
  threadId?: string;
  className?: string;
  contained?: boolean;
  label?: ReactNode;
  size?: "sm" | "md";
};

type LoadedModelPicker = ComponentType<ModelPickerProps & { initialOpen?: boolean }>;
let loadedImpl: LoadedModelPicker | undefined;
let loadingImpl: Promise<LoadedModelPicker> | undefined;

export function preloadModelPicker(): Promise<LoadedModelPicker> {
  return (loadingImpl ??= import("./ModelPickerImpl").then(
    (mod) => (loadedImpl = mod.ModelPicker),
    (error: unknown) => {
      loadingImpl = undefined;
      throw error;
    },
  ));
}

function modelLabel(instance: InstanceInfo | undefined, model: string): string {
  return instance?.models.options.find((option) => option.id === model)?.label ?? model;
}

function modelProvider(instance: InstanceInfo | undefined, model: string): string | undefined {
  return instance?.models.options.find((option) => option.id === model)?.provider;
}

export function ModelPicker(props: ModelPickerProps) {
  const { bot: shown, threadId, className, contained = false, label, size = "md" } = props;
  const { state, dispatch: storeDispatch } = useStore();
  const [engaged, setEngaged] = useState(false);
  const [Loaded, setLoaded] = useState<LoadedModelPicker | undefined>(() => (engaged ? loadedImpl : undefined));
  const advanced = useAdvancedMode();

  const engage = () => {
    setEngaged(true);
    if (loadedImpl) {
      setLoaded(() => loadedImpl);
    } else {
      void preloadModelPicker().then((component) => setLoaded(() => component)).catch(() => {});
    }
  };

  const { bot } = useAiSwitch({
    bot: shown,
    threadId,
    contained,
    dispatch: storeDispatch,
    setOpen: (next) => { if (next) engage(); },
  });

  useEffect(() => {
    if (!engaged || Loaded) return;
    let live = true;
    void preloadModelPicker().then((component) => {
      if (live) setLoaded(() => component);
    }).catch(() => {});
    return () => { live = false; };
  }, [engaged, Loaded]);

  if (engaged && Loaded) {
    return <Loaded {...props} initialOpen />;
  }

  const selection = bot.modelSelection;
  const instances = withTypedModels(state.instances, selection, "");
  const active = instances.find((instance) => instance.instanceId === selection.instanceId);
  const variantOption = selection.variant === undefined
    ? undefined
    : active?.models.options.find((option) => option.id === selection.model)?.variants?.find((option) => option.id === selection.variant)
      ?? { id: selection.variant, label: selection.variant };
  const selectedVariantLabel = variantOption === undefined
    ? undefined
    : variantOption.id === "default" && active?.driverKind === "opencodeGo"
      ? t("model.variant.openCodeDefault")
      : variantOption.label;
  const multipleClaudeAccounts = state.instances.filter(isClaudeAccount).length > 1;
  const showActiveAccount = (multipleClaudeAccounts && isClaudeAccount(active)) || Boolean(active?.snapshot.chatgptPlan);
  const profile = state.bots.find((candidate) => candidate.id === bot.id) ?? bot;
  const follows = threadId ? profile.tasks?.find((task) => task.threadId === threadId)?.followsBotModel : undefined;
  const currentOption = active?.models.options.find((option) => option.id === selection.model);
  const attention = !active ? undefined
    : active.policy ? t("policy.managedBy", { organization: active.policy.organizationName })
      : needsCli(active) ? t("model.setupRequired")
        : needsSignIn(active) && !isCustomOnly(active) && !currentOption?.custom ? t("model.signInRequired") : currentOption?.orgBlocked ? t("model.orgBlocked") : undefined;
  const summary = active
    ? `${active.displayName} · ${modelLabel(active, selection.model)}${
        modelProvider(active, selection.model) ? ` · ${modelProvider(active, selection.model)}` : ""
      }${selectedVariantLabel ? ` · ${selectedVariantLabel}` : selection.effort
        ? ` · ${t(advanced ? "model.effort.summary" : "model.simple.thinkingSummary", { level: effortLabel(selection.effort) })}` : ""}`
    : selection.model || t("onboarding.meet.connectAi");
  const followLine = follows === true ? `\n${t("model.followsBot", { name: profile.name })}` : follows === false ? `\n${t("model.ownModel")}` : "";
  const attentionLine = !advanced && attention ? `\n${attention}` : "";
  const busyLine = bot.busy ? `\n${t(threadId ? "model.threadBusy" : "model.busy")}` : "";

  const prefetch = () => { void preloadModelPicker().catch(() => {}); };

  const triggerProps = {
    "data-tour": "model",
    type: "button" as const,
    disabled: Boolean(bot.busy),
    onPointerEnter: prefetch,
    onFocus: prefetch,
    onClick: () => { if (!bot.busy) engage(); },
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !bot.busy) {
        event.preventDefault();
        engage();
      }
    },
    "aria-expanded": false,
    "aria-haspopup": "dialog" as const,
    title: `${summary}${followLine}${attentionLine}${busyLine}`,
  };

  const trigger = advanced ? (
    <button
      {...triggerProps}
      className={cn(
        "group flex items-center gap-1.5 rounded-full py-1 pl-2 pr-2.5 text-small text-ink disabled:cursor-not-allowed",
        contained
          ? "hover:bg-ink/[0.06] aria-expanded:bg-ink/[0.08] disabled:opacity-50 disabled:hover:bg-transparent"
          : cn(ELEVATED_FLOAT, ELEVATED_HOVER, "disabled:text-ink-tertiary disabled:hover:bg-composer"),
        !contained && active && !showActiveAccount && cn(COMPACT_SQUARE, USAGE_WARN_WIDENS),
      )}
    >
      {active && (contained
        ? <InstanceProviderMark instance={active} size={14} subtle />
        : <span className="flex shrink-0 group-disabled:opacity-50"><InstanceProviderMark instance={active} size={14} subtle /></span>)}
      {!contained && active && showActiveAccount && (
        <span data-model-account-compact className="hidden max-w-20 truncate @max-4xl/chathead:inline">{active.displayName}</span>
      )}
      <span className={cn("flex min-w-0 items-center gap-1", !contained && active && "@max-4xl/chathead:hidden")}>
        <span className="max-w-[160px] truncate">
          {active && showActiveAccount && (
            <span data-model-account className="text-ink-secondary">{active.displayName} · </span>
          )}
          {modelLabel(active, selection.model)}
          {active && modelProvider(active, selection.model) && (
            <span className="text-ink-secondary"> · {modelProvider(active, selection.model)}</span>
          )}
        </span>
        {selectedVariantLabel !== undefined ? (
          <span data-model-variant className="max-w-[120px] truncate text-ink-secondary">· {selectedVariantLabel}</span>
        ) : selection.effort && (
          <span data-model-effort className="shrink-0 text-ink-secondary">
            · {effortLabel(selection.effort)}
          </span>
        )}
      </span>
      <UsageBars engine={selection.instanceId} compact={!contained} />
      <ChevronDown
        size={12}
        className={cn(
          "text-ink-tertiary transition-transform",
          !contained && active && "@max-4xl/chathead:hidden",
        )}
      />
    </button>
  ) : (
    <button
      {...triggerProps}
      className={cn(
        "group flex items-center rounded-full text-small leading-[18px] text-ink-secondary disabled:cursor-not-allowed disabled:text-ink-tertiary",
        contained
          ? "min-w-0 max-w-[58%] transition-colors duration-150 hover:bg-ink/[0.06] hover:text-ink aria-expanded:bg-ink/[0.08] aria-expanded:text-ink disabled:hover:bg-transparent"
          : cn("shrink-0", ELEVATED_FLOAT, ELEVATED_HOVER, "hover:text-ink aria-expanded:text-ink disabled:hover:bg-composer"),
        size === "sm" ? "h-7 pl-2 pr-1.5" : "h-8 pl-2.5 pr-2",
      )}
    >
      <span className="relative mr-1.5 flex shrink-0 group-disabled:opacity-50">
        {active
          ? <InstanceProviderMark instance={active} size={14} subtle />
          : <span className="size-3.5 rounded-full bg-ink/[0.08]" aria-hidden="true" />}
        {attention && <span data-model-attention className="absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full bg-warning ring-[1.5px] ring-app" />}
      </span>
      <span className="min-w-0 max-w-[160px] truncate">{modelName(active, selection.model) || t("onboarding.meet.connectAi")}</span>
      {selection.variant !== undefined && <span className="shrink-0 whitespace-pre">{variantSuffix(active, selection.model, selection.variant)}</span>}
      <UsageBars engine={selection.instanceId} className="ml-1.5" />
      <ChevronDown size={12} strokeWidth={2} aria-hidden="true" className="ml-1 shrink-0 text-ink-tertiary group-hover:text-ink-secondary" />
    </button>
  );

  return (
    <div className={cn(contained ? "w-full" : "relative", className)}>
      {contained ? (
        <div className="flex items-center justify-between gap-4">
          {label}
          {trigger}
        </div>
      ) : (
        trigger
      )}
    </div>
  );
}
