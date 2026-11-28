import { useEffect, useRef, useState, type RefObject } from "react";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { isStandalonePwa, pullRefreshState, shouldStartPullRefresh } from "@/lib/pull-to-refresh";
import { GESTURE_LOCK_PX } from "@/lib/transcript-gestures";

const IGNORED_PULL_SELECTOR = 'input, textarea, select, [contenteditable="true"]';

export interface PullToRefreshVisual {
  offset: number;
  armed: boolean;
  progress: number;
  refreshing: boolean;
}

const IDLE: PullToRefreshVisual = { offset: 0, armed: false, progress: 0, refreshing: false };

export function usePullToRefresh({
  scrollRef,
  onRefresh,
  enabled = isStandalonePwa(),
}: {
  scrollRef: RefObject<HTMLElement | null>;
  onRefresh?: () => Promise<void> | void;
  enabled?: boolean;
}): PullToRefreshVisual {
  const [visual, setVisual] = useState<PullToRefreshVisual>(IDLE);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const refreshingRef = useRef(false);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!enabled || !scroller) return;

    let startX = 0;
    let startY = 0;
    let tracking = false;
    let lockedDown = false;
    let armed = false;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      if (event.target instanceof Element && event.target.closest(IGNORED_PULL_SELECTOR)) return;
      const touch = event.touches[0]!;
      if (!shouldStartPullRefresh({
        scrollTop: scroller.scrollTop,
        clientX: touch.clientX,
        standalone: enabled,
        refreshing: refreshingRef.current,
      })) return;
      startX = touch.clientX;
      startY = touch.clientY;
      tracking = true;
      lockedDown = false;
      armed = false;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!tracking || refreshingRef.current) return;
      if (event.touches.length !== 1 || scroller.scrollTop > 0) {
        tracking = false;
        lockedDown = false;
        setVisual(IDLE);
        return;
      }
      const touch = event.touches[0]!;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!lockedDown) {
        if (Math.hypot(dx, dy) < GESTURE_LOCK_PX) return;
        if (dy <= 0 || Math.abs(dx) >= dy) {
          tracking = false;
          return;
        }
        lockedDown = true;
      }

      if (event.cancelable) event.preventDefault();
      const next = pullRefreshState(dy);
      armed = next.armed;
      setVisual({ ...next, refreshing: false });
    };

    const onEnd = (commit: boolean) => {
      if (!tracking) return;
      const shouldRun = commit && lockedDown && armed && !refreshingRef.current && Boolean(onRefreshRef.current);
      tracking = false;
      lockedDown = false;
      armed = false;
      if (!shouldRun) {
        setVisual(IDLE);
        return;
      }
      refreshingRef.current = true;
      setVisual({ offset: 48, armed: true, progress: 1, refreshing: true });
      void Promise.resolve(onRefreshRef.current?.()).finally(() => {
        refreshingRef.current = false;
        setVisual(IDLE);
      });
    };

    const onTouchEnd = () => onEnd(true);
    const onTouchCancel = () => onEnd(false);

    scroller.addEventListener("touchstart", onTouchStart, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: false });
    scroller.addEventListener("touchend", onTouchEnd, { passive: true });
    scroller.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      scroller.removeEventListener("touchstart", onTouchStart);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("touchend", onTouchEnd);
      scroller.removeEventListener("touchcancel", onTouchCancel);
    };
  }, [scrollRef, enabled]);

  return visual;
}

export function PullToRefreshIndicator({
  state,
  underGlassTop = false,
}: {
  state: PullToRefreshVisual;
  underGlassTop?: boolean;
}) {
  if (!state.refreshing && state.offset <= 2) return null;
  const label = state.refreshing
    ? t("pullRefresh.refreshing")
    : state.armed
      ? t("pullRefresh.release")
      : t("pullRefresh.pull");
  const translateY = Math.max(0, state.offset - 36);
  return (
    <div
      role="status"
      aria-live="polite"
      data-pull-refresh={state.refreshing ? "refreshing" : state.armed ? "armed" : "pulling"}
      className="pointer-events-none absolute inset-x-0 z-20 flex justify-center motion-reduce:transition-none"
      style={{
        top: underGlassTop ? "calc(var(--glass-top, 0px) + 6px)" : "6px",
        transform: `translate3d(0, ${translateY.toFixed(1)}px, 0)`,
        opacity: state.refreshing ? 1 : Math.min(1, state.progress * 1.25),
      }}
    >
      <div
        className={cn(
          "flex items-center gap-1.5 rounded-full border border-hairline/40 bg-card/95 px-3 py-1.5 text-caption font-medium shadow-lg backdrop-blur-sm",
          state.armed || state.refreshing ? "text-accent" : "text-ink-secondary",
        )}
      >
        <RefreshCw
          size={13}
          aria-hidden="true"
          className={cn(state.refreshing && "animate-spin motion-reduce:animate-none")}
          style={state.refreshing ? undefined : { transform: `rotate(${Math.round(state.progress * 180)}deg)` }}
        />
        <span>{label}</span>
      </div>
    </div>
  );
}
