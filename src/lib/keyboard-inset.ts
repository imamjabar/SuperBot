export const KEYBOARD_INSET_THRESHOLD_PX = 80;

export interface KeyboardViewportMetrics {
  innerHeight: number;
  viewportHeight: number;
  offsetTop?: number;
  scale?: number;
  threshold?: number;
}

export function computeKeyboardInset({
  innerHeight,
  viewportHeight,
  offsetTop = 0,
  scale = 1,
  threshold = KEYBOARD_INSET_THRESHOLD_PX,
}: KeyboardViewportMetrics): number {
  if (
    !Number.isFinite(innerHeight) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(offsetTop) ||
    !Number.isFinite(scale) ||
    innerHeight <= 0 ||
    viewportHeight <= 0 ||
    scale > 1.01
  ) {
    return 0;
  }
  const covered = Math.round(innerHeight - viewportHeight - Math.max(0, offsetTop));
  return covered >= threshold ? covered : 0;
}

export function shouldUndoPageSlide({
  innerHeight,
  viewportHeight,
  offsetTop = 0,
  scrollY = 0,
  scale = 1,
  threshold = KEYBOARD_INSET_THRESHOLD_PX,
}: KeyboardViewportMetrics & { scrollY?: number }): boolean {
  if (
    !Number.isFinite(innerHeight) ||
    !Number.isFinite(viewportHeight) ||
    !Number.isFinite(offsetTop) ||
    !Number.isFinite(scrollY) ||
    !Number.isFinite(scale) ||
    scale > 1.01
  ) {
    return false;
  }
  return Math.round(innerHeight - viewportHeight) >= threshold && (scrollY > 0 || offsetTop > 0);
}
