import { useUpdaterState, type UpdaterState } from "@/lib/updater";
import { productName } from "../lib/brand";
import { t } from "@/lib/i18n";
import { useDesktopCapabilities, windowFramed } from "./DesktopCapabilities";
import { lazyComponent } from "./lazy-component";

const LazyUpdateIndicatorBody = lazyComponent(
  async () => (await import("./UpdateIndicatorBody")).UpdateIndicatorBody,
);

export function updateIndicatorShown(state: UpdaterState | null): boolean {
  return Boolean(state && ["downloading", "preparing", "downloaded", "installing"].includes(state.status));
}

export function updateIndicatorLabel(state: UpdaterState): string {
  const app = productName();
  const version = state.version ?? "";
  if (state.status === "downloaded" || state.status === "installing") {
    return t("update.button.ready", { app, version }).replace("  ", " ").trim();
  }
  if (state.status === "preparing") return t("update.button.preparing");
  return state.percent == null
    ? t("update.button.downloadingStart")
    : t("update.button.downloading", { percent: Math.round(state.percent) });
}

/** `bar`: in the window frame's top bar, a download arrow in that bar's button look (the class given). In a framed
 * window that arrow is the only one, so the sidebar's round buttons draw nothing. */
export function UpdateIndicator({ className, bar }: { className?: string; bar?: string }) {
  const state = useUpdaterState();
  const framed = windowFramed(useDesktopCapabilities().capabilities);
  if (framed && bar === undefined) return null;
  const settled = !state || state.status === "idle" || state.status === "checking" || state.status === "handed-off";
  if (settled) return null;
  return <LazyUpdateIndicatorBody state={state} className={className} bar={bar} />;
}
