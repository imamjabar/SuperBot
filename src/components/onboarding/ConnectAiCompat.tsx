import { useState, type FormEvent } from "react";
import { ChevronDown, Globe, LoaderCircle } from "lucide-react";
import { Select } from "@/components/Select";
import { cn } from "@/lib/cn";
import { DEFAULT_BOT_NAME, myDefaultBot, useViewerEmail } from "@/lib/default-bot";
import { t } from "@/lib/i18n";
import { api, useStore, type ConfigStatus, type InstanceInfo } from "@/state/store";

export const COMPAT_PRESETS = [
  { id: "openrouter", label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { id: "groq", label: "Groq", url: "https://api.groq.com/openai/v1" },
  { id: "deepseek", label: "DeepSeek", url: "https://api.deepseek.com/v1" },
  { id: "ollama", labelKey: "onboarding.compat.chip.ollama" as const, url: "http://localhost:11434/v1" },
] as const;

const LOCAL_PLACEHOLDER_KEY = "local";
const FIELD = "w-full rounded-lg border border-hairline/40 bg-panel px-2.5 py-1.5 text-small text-ink placeholder:text-ink-tertiary focus:border-accent focus:outline-none";

interface ModelOption {
  id: string;
  label: string;
}

type ModelsResponse =
  | { ok: true; models: ModelOption[] }
  | { ok: false; reason: "invalid_url" | "invalid_key" | "rejected" | "unreachable" | "unexpected"; status?: number };

function validHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function isLocalCompatUrl(raw: string): boolean {
  try {
    const host = new URL(raw.trim()).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.startsWith("127.");
  } catch {
    return false;
  }
}

function checkErrorMessage(reason: Extract<ModelsResponse, { ok: false }>["reason"]): string {
  switch (reason) {
    case "rejected": return t("onboarding.compat.error.rejected");
    case "invalid_url": return t("onboarding.compat.error.invalidUrl");
    case "unexpected": return t("onboarding.compat.error.unexpected");
    case "invalid_key": return t("onboarding.compat.error.rejected");
    case "unreachable": return t("onboarding.compat.error.unreachable");
  }
}

export function CompatForm({ onConnected, className = "mx-4 mb-3.5" }: { onConnected?: () => void; className?: string }) {
  const { state, dispatch } = useStore();
  const viewerEmail = useViewerEmail();
  const [url, setUrl] = useState(state.config?.openaiCompat?.url ?? "");
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [emptyList, setEmptyList] = useState(false);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const local = isLocalCompatUrl(url);
  const busy = checking || saving;

  const pickPreset = (presetUrl: string) => {
    setUrl(presetUrl);
    setModels([]);
    setEmptyList(false);
    setError(null);
  };

  const checkModels = async () => {
    if (busy) return;
    const normalized = validHttpUrl(url);
    if (!normalized) {
      setError(t("onboarding.compat.error.invalidUrl"));
      return;
    }
    setChecking(true);
    setError(null);
    setEmptyList(false);
    try {
      const trimmedKey = key.trim();
      const result = await api<ModelsResponse>("/api/openai-compat/models", {
        method: "POST",
        body: JSON.stringify({ url: normalized, ...(trimmedKey ? { key: trimmedKey } : {}) }),
      });
      if (!result.ok) {
        setModels([]);
        setError(checkErrorMessage(result.reason));
        return;
      }
      if (result.models.length > 0) {
        setModels(result.models);
        if (!model.trim() || !result.models.some((item) => item.id === model.trim())) {
          setModel(result.models[0]!.id);
        }
      } else {
        setModels([]);
        setEmptyList(true);
      }
    } catch {
      setModels([]);
      setError(t("onboarding.compat.error.unreachable"));
    } finally {
      setChecking(false);
    }
  };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const normalized = validHttpUrl(url);
    if (!normalized) {
      setError(t("onboarding.compat.error.invalidUrl"));
      return;
    }
    const trimmedKey = key.trim();
    const isLocal = isLocalCompatUrl(normalized);
    if (!trimmedKey && !isLocal) {
      setError(t("onboarding.compat.error.keyRequired"));
      return;
    }
    const trimmedModel = model.trim();
    if (!trimmedModel) {
      setError(t("onboarding.compat.error.modelRequired"));
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const effectiveKey = trimmedKey || LOCAL_PLACEHOLDER_KEY;
      const config = await api<ConfigStatus>("/api/config", {
        method: "PUT",
        body: JSON.stringify({
          openaiCompat: {
            url: normalized,
            key: effectiveKey,
            model: trimmedModel,
          },
        }),
      });
      if (config) dispatch({ type: "configStatus", config });

      const refreshed = await api<{ instances?: InstanceInfo[] }>("/api/instances?fresh=1", {
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (Array.isArray(refreshed?.instances)) {
        dispatch({ type: "instances", instances: refreshed.instances });
      }

      const bots = state.bots ?? [];
      const defaultBot = myDefaultBot(bots, viewerEmail) ?? bots.find((candidate) => candidate.defaultBot);
      if (defaultBot) {
        await api(`/api/bots/${encodeURIComponent(defaultBot.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ modelSelection: { instanceId: "openaiCompat", model: trimmedModel } }),
        }).catch(() => {});
      }

      setKey("");
      const botName = defaultBot?.name || DEFAULT_BOT_NAME;
      dispatch({
        type: "notice",
        notice: { kind: "note", botName: null, text: t("onboarding.compat.connected", { name: botName }) },
      });
      onConnected?.();
    } catch {
      setError(t("onboarding.compat.error.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void connect(event)} data-compat-form="" className={cn("flex flex-col gap-3 rounded-xl bg-inset p-3", className)}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="compat-base-url" className="text-caption font-medium text-ink">{t("onboarding.compat.baseUrl")}</label>
        <input
          id="compat-base-url"
          type="url"
          data-compat-url=""
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            setModels([]);
            setEmptyList(false);
          }}
          placeholder="https://openrouter.ai/api/v1"
          spellCheck={false}
          disabled={busy}
          className={cn(FIELD, "font-mono")}
        />
        <div className="flex flex-wrap gap-1.5">
          {COMPAT_PRESETS.map((preset) => {
            const label = "labelKey" in preset ? t(preset.labelKey) : preset.label;
            const active = url.trim().replace(/\/+$/, "") === preset.url;
            return (
              <button
                key={preset.id}
                type="button"
                data-compat-chip={preset.id}
                disabled={busy}
                onClick={() => pickPreset(preset.url)}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-caption transition-colors",
                  active
                    ? "border-accent bg-accent/15 text-ink"
                    : "border-hairline/40 bg-panel text-ink-secondary hover:bg-ink/[0.04] hover:text-ink",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="compat-api-key" className="text-caption font-medium text-ink">{t("onboarding.compat.apiKey")}</label>
          <span className="text-caption text-ink-secondary">{t("onboarding.compat.apiKeyOptional")}</span>
        </div>
        <input
          id="compat-api-key"
          type="password"
          data-compat-key=""
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder={local ? t("onboarding.compat.apiKeyOptional") : "sk-…"}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          className={cn(FIELD, "font-mono")}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="compat-model" className="text-caption font-medium text-ink">{t("onboarding.compat.model")}</label>
          <button
            type="button"
            data-compat-check=""
            disabled={busy || !url.trim()}
            onClick={() => void checkModels()}
            className="ui-button h-7 px-2.5 text-caption"
          >
            {checking && <LoaderCircle size={12} aria-hidden="true" className="animate-spin" />}
            {checking ? t("onboarding.compat.checking") : t("onboarding.compat.check")}
          </button>
        </div>
        {models.length > 0 ? (
          <Select
            id="compat-model"
            size="sm"
            data-compat-model-select=""
            value={model}
            onChange={(event) => setModel(event.target.value)}
            disabled={busy}
            className="w-full"
          >
            {models.map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </Select>
        ) : (
          <input
            id="compat-model"
            type="text"
            data-compat-model-input=""
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder={t("onboarding.compat.modelPlaceholder")}
            spellCheck={false}
            disabled={busy}
            className={cn(FIELD, "font-mono")}
          />
        )}
        {emptyList && <p data-compat-empty="" className="text-caption text-ink-secondary">{t("onboarding.compat.noModels")}</p>}
      </div>

      {error && <p role="alert" data-compat-error="" className="text-caption text-danger">{error}</p>}

      <button
        type="submit"
        data-compat-connect=""
        disabled={busy}
        className="ui-button ui-button-primary self-start"
      >
        {saving && <LoaderCircle size={13} aria-hidden="true" className="animate-spin" />}
        {saving ? t("onboarding.compat.connecting") : t("onboarding.compat.connect")}
      </button>
    </form>
  );
}

export function ConnectAiCompatRow({ open, onToggle, onConnected }: {
  open: boolean;
  onToggle: () => void;
  onConnected?: () => void;
}) {
  return (
    <div>
      <button
        type="button"
        data-compat-toggle=""
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-ink/[0.04] focus-visible:outline-offset-[-2px]"
      >
        <span className="flex size-[18px] shrink-0 items-center justify-center text-ink-secondary">
          <Globe size={16} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1 truncate text-body-sm text-ink">{t("onboarding.compat.row")}</span>
        <ChevronDown size={14} className={cn("shrink-0 text-ink-secondary transition-transform duration-200", open && "rotate-180")} />
      </button>
      {open && <CompatForm onConnected={onConnected} />}
    </div>
  );
}
