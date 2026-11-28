export const IOS_DEFAULT_BODY_PX = 17;
export const IOS_TEXT_SCALE_MIN = 85;
export const IOS_TEXT_SCALE_MAX = 135;

export interface PlatformInfo {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
}

export function isIosPlatform(
  nav: PlatformInfo | undefined = typeof navigator !== "undefined" ? navigator : undefined,
): boolean {
  if (!nav) return false;
  if (/iPhone|iPad|iPod/i.test(nav.userAgent ?? "")) return true;
  // iPadOS 13+ Safari reports platform "MacIntel" with multi-touch.
  return nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
}

export function iosTextScalePercent(measuredPx: number): number {
  if (!Number.isFinite(measuredPx) || measuredPx <= 0) return 100;
  const raw = (measuredPx / IOS_DEFAULT_BODY_PX) * 100;
  const clamped = Math.min(IOS_TEXT_SCALE_MAX, Math.max(IOS_TEXT_SCALE_MIN, raw));
  return Math.round(clamped * 100) / 100;
}

export function readIosDynamicTypePx(doc: Document = document): number | null {
  const host = doc.body ?? doc.documentElement;
  if (!host || typeof getComputedStyle !== "function") return null;
  const probe = doc.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;top:-9999px;font:-apple-system-body;";
  host.appendChild(probe);
  try {
    const px = Number.parseFloat(getComputedStyle(probe).fontSize);
    return Number.isFinite(px) && px > 0 ? px : null;
  } finally {
    probe.remove();
  }
}

export function applyIosTextScale(
  doc: Document = document,
  nav: PlatformInfo | undefined = typeof navigator !== "undefined" ? navigator : undefined,
): number | null {
  if (!isIosPlatform(nav)) return null;
  const measured = readIosDynamicTypePx(doc);
  if (measured === null) return null;
  const percent = iosTextScalePercent(measured);
  const root = doc.documentElement;
  root.style.fontSize = `${percent}%`;
  root.style.setProperty("--ios-text-scale", String(Math.round((percent / 100) * 1000) / 1000));
  root.setAttribute("data-ios-text-scale", "");
  return percent;
}

export function installIosTextScale(): () => void {
  if (typeof document === "undefined" || !isIosPlatform()) return () => {};
  const apply = () => { applyIosTextScale(); };
  apply();
  const onVisible = () => {
    if (document.visibilityState === "visible") apply();
  };
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
  };
}
