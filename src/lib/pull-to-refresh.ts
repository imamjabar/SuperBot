import { isLeftEdgeTouch, rubberBandCapped } from "./transcript-gestures";

export const PULL_REFRESH_THRESHOLD_PX = 72;
export const PULL_REFRESH_MAX_PX = 108;
const PULL_DAMPING = 0.65;

export function isStandalonePwa(
  win: { matchMedia?: (query: string) => { matches: boolean } } | undefined = typeof window !== "undefined" ? window : undefined,
  nav: { standalone?: boolean } | undefined = typeof navigator !== "undefined" ? (navigator as { standalone?: boolean }) : undefined,
): boolean {
  if (nav?.standalone === true) return true;
  return Boolean(win?.matchMedia?.("(display-mode: standalone)").matches);
}

export function shouldStartPullRefresh({
  scrollTop,
  clientX,
  standalone,
  refreshing,
}: {
  scrollTop: number;
  clientX: number;
  standalone: boolean;
  refreshing: boolean;
}): boolean {
  return standalone && !refreshing && scrollTop <= 0 && !isLeftEdgeTouch(clientX);
}

export function pullRefreshState(
  dy: number,
  threshold = PULL_REFRESH_THRESHOLD_PX,
  max = PULL_REFRESH_MAX_PX,
): { offset: number; armed: boolean; progress: number } {
  if (!Number.isFinite(dy) || dy <= 0) return { offset: 0, armed: false, progress: 0 };
  const knee = threshold * PULL_DAMPING;
  const offset = rubberBandCapped(dy * PULL_DAMPING, knee, max);
  return {
    offset,
    armed: dy >= threshold,
    progress: Math.min(1, dy / threshold),
  };
}
