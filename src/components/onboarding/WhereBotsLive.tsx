import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft, FolderPlus, Laptop, Loader2, Server, X } from "lucide-react";
import { formatLendingError, isNotSignedInError, saveBotHomeChoice } from "@/lib/bot-home";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

type SavedEnvironment = Awaited<ReturnType<NonNullable<NonNullable<Window["ogb"]>["environments"]>["state"]>>["environments"][number];

const CHOICE_CARD =
  "flex flex-col items-start gap-2 rounded-[22px] border-[0.5px] border-ink/10 bg-composer p-5 text-left transition-colors hover:border-ink/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 [:root[data-skin=daylight]_&]:shadow-[0_2px_8px_-1px_rgb(0_0_0/0.05),0_1px_2px_rgb(0_0_0/0.03)]";

export function WhereBotsLive({
  onLocal,
  onCancel,
}: {
  onLocal: () => void;
  onCancel?: () => void;
}) {
  const environmentsBridge = window.ogb?.environments;
  const sharingBridge = window.ogb?.computerSharing;
  const [step, setStep] = useState<"choose" | "server">("choose");
  const [servers, setServers] = useState<SavedEnvironment[]>([]);
  const [loadingServers, setLoadingServers] = useState(false);
  const [address, setAddress] = useState("");
  const [lendThisMac, setLendThisMac] = useState(true);
  const [folders, setFolders] = useState<DesktopSharedFolder[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mounted.current = true;
    root.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (step !== "server" || !environmentsBridge) return;
    let active = true;
    setLoadingServers(true);
    void environmentsBridge
      .state()
      .then((state) => {
        if (active && mounted.current) {
          setServers(state.environments.filter((entry) => entry.kind !== "local"));
        }
      })
      .catch(() => {
        if (active && mounted.current) setServers([]);
      })
      .finally(() => {
        if (active && mounted.current) setLoadingServers(false);
      });
    return () => {
      active = false;
    };
  }, [step, environmentsBridge]);

  const chooseLocal = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await saveBotHomeChoice("local");
      if (mounted.current) onLocal();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const pickFolder = async () => {
    if (busy || !sharingBridge) return;
    setError("");
    try {
      const picked = await sharingBridge.chooseFolder();
      if (mounted.current && picked) {
        setFolders((current) => (current.some((entry) => entry.path === picked.path || entry.id === picked.id) ? current : [...current, picked]));
      }
    } catch (cause) {
      if (mounted.current) setError(formatLendingError(cause));
    }
  };

  const connectToServer = async (target: { id: string; origin?: string; url?: string }) => {
    if (!environmentsBridge) return;
    if (lendThisMac && sharingBridge) {
      const grant = { folders, terminal: true, computer: false };
      try {
        const granted = await sharingBridge.save(target.id, grant);
        if (granted === null) return;
      } catch (cause) {
        if (!isNotSignedInError(cause) || !sharingBridge.queue) throw cause;
        await sharingBridge.queue(target.id, grant);
      }
    }
    await saveBotHomeChoice("remote");
    const pairingUrl = target.url && target.origin && target.url !== target.origin ? target.url : undefined;
    if (pairingUrl) await environmentsBridge.switch(target.id, pairingUrl);
    else await environmentsBridge.switch(target.id);
  };

  const connectSaved = async (entry: SavedEnvironment) => {
    if (busy || !environmentsBridge) return;
    setBusy(true);
    setError("");
    try {
      await connectToServer({ id: entry.id, origin: entry.origin });
    } catch (cause) {
      if (mounted.current) setError(formatLendingError(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const connectAddress = async () => {
    const trimmed = address.trim();
    if (busy || !trimmed || !environmentsBridge) return;
    setBusy(true);
    setError("");
    try {
      if (environmentsBridge.saveFromLink) {
        const saved = await environmentsBridge.saveFromLink(trimmed);
        if (!saved) return;
        await connectToServer(saved);
      } else {
        await saveBotHomeChoice("remote");
        await environmentsBridge.addFromLink(trimmed);
      }
    } catch (cause) {
      if (mounted.current) setError(formatLendingError(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    if (step === "server") {
      event.preventDefault();
      setStep("choose");
      setError("");
    } else if (onCancel) {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-labelledby="where-bots-live-title"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      data-where-bots-live={step}
      className="fixed inset-0 z-[60] flex overflow-y-auto bg-app outline-none"
    >
      <div className="mx-auto my-auto flex w-full max-w-[560px] flex-col gap-6 px-6 py-10">
        {(step === "server" || onCancel) && (
          <div className="flex items-center justify-between">
            {step === "server" ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setStep("choose");
                  setError("");
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-small text-ink-secondary transition-colors hover:bg-control hover:text-ink disabled:opacity-50"
              >
                <ArrowLeft size={15} aria-hidden="true" />
                {t("whereBotsLive.back")}
              </button>
            ) : (
              <span />
            )}
            {onCancel && (
              <button
                type="button"
                disabled={busy}
                aria-label={t("common.close")}
                onClick={onCancel}
                className="rounded-lg p-1.5 text-ink-secondary transition-colors hover:bg-control hover:text-ink disabled:opacity-50"
              >
                <X size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        )}

        {step === "choose" ? (
          <div className="flex flex-col items-center gap-8 text-center">
            <h1 id="where-bots-live-title" className="text-[28px] font-normal leading-[34px] tracking-[-0.02em] text-ink">
              {t("whereBotsLive.title")}
            </h1>
            <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2" role="group" aria-labelledby="where-bots-live-title">
              <button
                type="button"
                disabled={busy}
                data-choice="local"
                onClick={() => void chooseLocal()}
                className={CHOICE_CARD}
              >
                <span className="flex size-10 items-center justify-center rounded-full bg-inset text-ink">
                  <Laptop size={20} aria-hidden="true" />
                </span>
                <span className="text-body font-medium text-ink">{t("whereBotsLive.local.title")}</span>
                <span className="text-small leading-relaxed text-ink-secondary">{t("whereBotsLive.local.desc")}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                data-choice="remote"
                onClick={() => {
                  setError("");
                  setStep("server");
                }}
                className={CHOICE_CARD}
              >
                <span className="flex size-10 items-center justify-center rounded-full bg-inset text-ink">
                  <Server size={20} aria-hidden="true" />
                </span>
                <span className="text-body font-medium text-ink">{t("whereBotsLive.remote.title")}</span>
                <span className="text-small leading-relaxed text-ink-secondary">{t("whereBotsLive.remote.desc")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-5 text-left">
            <h1 id="where-bots-live-title" className="text-center text-[28px] font-normal leading-[34px] tracking-[-0.02em] text-ink">
              {t("whereBotsLive.serverStep.title")}
            </h1>

            {loadingServers && (
              <p role="status" className="text-center text-small text-ink-secondary">
                {t("whereBotsLive.loadingServers")}
              </p>
            )}

            {servers.length > 0 && (
              <div className="rounded-[22px] border-[0.5px] border-ink/10 bg-composer p-4">
                <p className="mb-2 text-caption font-medium text-ink-secondary">{t("whereBotsLive.savedServers")}</p>
                <ul className="divide-y divide-hairline/40">
                  {servers.map((entry) => (
                    <li key={entry.id} className="flex items-center gap-3 py-2.5 first:pt-1 last:pb-1">
                      <Server size={18} aria-hidden="true" className="shrink-0 text-ink-secondary" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-small font-medium text-ink">{entry.name}</div>
                        {entry.origin && <div className="break-all text-caption text-ink-secondary">{entry.origin}</div>}
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={t("whereBotsLive.connectTo", { name: entry.name })}
                        onClick={() => void connectSaved(entry)}
                        className="ui-button ui-button-pill ui-button-primary shrink-0 px-4 py-1.5 text-small disabled:opacity-50"
                      >
                        {t("whereBotsLive.connect")}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <form
              className="flex flex-col gap-3 rounded-[22px] border-[0.5px] border-ink/10 bg-composer p-4"
              onSubmit={(event) => {
                event.preventDefault();
                void connectAddress();
              }}
            >
              <label className="flex flex-col gap-1.5 text-caption font-medium text-ink-secondary">
                {t("whereBotsLive.addressLabel")}
                <input
                  value={address}
                  disabled={busy}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder="https://superbot.example.ts.net"
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded-xl border border-hairline/40 bg-inset px-3 py-2 text-body-sm font-normal text-ink outline-none placeholder:text-ink-tertiary focus:border-accent/50"
                />
              </label>
              <button
                type="submit"
                disabled={busy || !address.trim()}
                className={cn("ui-button ui-button-pill ui-button-primary flex w-fit items-center gap-2 px-5 py-2 text-small disabled:opacity-50")}
              >
                {busy && <Loader2 size={14} aria-hidden="true" className="animate-spin" />}
                {t("whereBotsLive.connect")}
              </button>
            </form>

            <div className="flex flex-col gap-3 rounded-[22px] border-[0.5px] border-ink/10 bg-composer p-4">
              <label className="flex items-start gap-2.5 text-small leading-relaxed text-ink">
                <input
                  type="checkbox"
                  checked={lendThisMac}
                  disabled={busy}
                  onChange={(event) => setLendThisMac(event.target.checked)}
                  className="mt-1 shrink-0"
                />
                <span>{t("whereBotsLive.lend.label")}</span>
              </label>

              {lendThisMac && (
                <div className="flex flex-col gap-2 pl-6">
                  {folders.length > 0 ? (
                    <ul className="flex flex-wrap gap-1.5">
                      {folders.map((folder) => (
                        <li
                          key={folder.id}
                          className="inline-flex items-center gap-1.5 rounded-full border border-hairline/50 bg-inset px-2.5 py-1 text-caption text-ink"
                        >
                          <span className="max-w-[200px] truncate">{folder.name}</span>
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={t("whereBotsLive.lend.removeFolder", { name: folder.name })}
                            onClick={() => setFolders((current) => current.filter((entry) => entry.id !== folder.id))}
                            className="rounded-full p-0.5 text-ink-secondary hover:bg-control hover:text-ink"
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-caption text-ink-secondary">{t("whereBotsLive.lend.terminalOnly")}</p>
                  )}
                  {sharingBridge && (
                    <button
                      type="button"
                      disabled={busy || folders.length >= 20}
                      onClick={() => void pickFolder()}
                      className="flex w-fit items-center gap-1.5 rounded-lg border border-hairline/40 px-3 py-1.5 text-caption text-ink transition-colors hover:bg-control disabled:opacity-50"
                    >
                      <FolderPlus size={14} aria-hidden="true" />
                      {t("whereBotsLive.lend.chooseFolders")}
                    </button>
                  )}
                </div>
              )}
            </div>

            {error && (
              <p role="alert" className="text-small leading-relaxed text-danger">
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
