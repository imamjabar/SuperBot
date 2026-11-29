import { useEffect, useRef, type RefObject } from "react";
import { reducedMotion } from "@/lib/onboarding";
import {
  decideGestureAxis,
  isLeftEdgeTouch,
  replySwipeState,
  timeRevealOffset,
  type GestureAxis,
  type ReplySwipeSide,
} from "@/lib/transcript-gestures";

const IGNORED_SELECTOR = 'input, textarea, select, [contenteditable="true"], pre, [data-reply-table]';
const SETTLE_MS = 260;

function shouldIgnoreTarget(target: EventTarget | null, scroller: HTMLElement): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest(IGNORED_SELECTOR)) return true;
  let node: HTMLElement | null = target instanceof HTMLElement ? target : target.parentElement;
  while (node && node !== scroller) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX = getComputedStyle(node).overflowX;
      if (overflowX === "auto" || overflowX === "scroll") return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function useTranscriptGestures({
  scrollRef,
  transcriptRef,
  onReplyById,
}: {
  scrollRef: RefObject<HTMLElement | null>;
  transcriptRef: RefObject<HTMLElement | null>;
  onReplyById: (messageId: string) => void;
}): void {
  const onReplyRef = useRef(onReplyById);
  onReplyRef.current = onReplyById;

  useEffect(() => {
    const scroller = scrollRef.current;
    const transcript = transcriptRef.current;
    if (!scroller || !transcript) return;
    if (!window.matchMedia?.("(hover: none), (pointer: coarse)").matches) return;

    type ActiveGesture = {
      startX: number;
      startY: number;
      axis: GestureAxis;
      replyRow: HTMLElement | null;
      replyId: string | null;
      replySide: ReplySwipeSide;
      armed: boolean;
    };

    let active: ActiveGesture | null = null;
    let timeSettleTimer: ReturnType<typeof setTimeout> | null = null;
    let replySettleTimer: ReturnType<typeof setTimeout> | null = null;
    let settlingReplyRow: HTMLElement | null = null;

    const clearTimeReveal = () => {
      if (timeSettleTimer) {
        clearTimeout(timeSettleTimer);
        timeSettleTimer = null;
      }
      transcript.removeAttribute("data-time-reveal");
      transcript.style.removeProperty("--time-reveal");
      transcript.style.removeProperty("--time-reveal-opacity");
    };

    const clearReplyRow = (row: HTMLElement | null) => {
      if (!row) return;
      row.removeAttribute("data-reply-swipe");
      row.style.removeProperty("--reply-swipe");
      row.style.removeProperty("--reply-progress");
    };

    const settleTimeReveal = () => {
      if (reducedMotion()) {
        clearTimeReveal();
        return;
      }
      transcript.setAttribute("data-time-reveal", "settling");
      transcript.style.setProperty("--time-reveal", "0px");
      transcript.style.setProperty("--time-reveal-opacity", "0");
      timeSettleTimer = setTimeout(clearTimeReveal, SETTLE_MS);
    };

    const settleReplyRow = (row: HTMLElement) => {
      if (replySettleTimer) {
        clearTimeout(replySettleTimer);
        replySettleTimer = null;
      }
      if (settlingReplyRow && settlingReplyRow !== row) clearReplyRow(settlingReplyRow);
      if (reducedMotion()) {
        clearReplyRow(row);
        settlingReplyRow = null;
        return;
      }
      settlingReplyRow = row;
      row.setAttribute("data-reply-swipe", "settling");
      row.style.setProperty("--reply-swipe", "0px");
      row.style.setProperty("--reply-progress", "0");
      replySettleTimer = setTimeout(() => {
        clearReplyRow(row);
        if (settlingReplyRow === row) settlingReplyRow = null;
        replySettleTimer = null;
      }, SETTLE_MS);
    };

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      if (isLeftEdgeTouch(touch.clientX)) return;
      if (shouldIgnoreTarget(event.target, scroller)) return;

      const bubble = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-chat-bubble]") : null;
      const replyRow = bubble?.closest<HTMLElement>("[data-swipe-reply-id]") ?? null;
      const replyId = replyRow?.getAttribute("data-swipe-reply-id") ?? null;
      const replySide: ReplySwipeSide = replyRow?.getAttribute("data-swipe-reply-side") === "outgoing" ? "outgoing" : "incoming";

      active = {
        startX: touch.clientX,
        startY: touch.clientY,
        axis: "undecided",
        replyRow,
        replyId,
        replySide,
        armed: false,
      };
    };

    const finish = (commitReply: boolean) => {
      if (!active) return;
      const current = active;
      active = null;
      if (current.axis === "left-times") {
        settleTimeReveal();
      } else if (current.axis === "right-reply" && current.replyRow) {
        if (commitReply && current.armed && current.replyId) {
          onReplyRef.current(current.replyId);
        }
        settleReplyRow(current.replyRow);
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      if (!active) return;
      if (event.touches.length !== 1) {
        finish(false);
        return;
      }
      const touch = event.touches[0]!;
      const dx = touch.clientX - active.startX;
      const dy = touch.clientY - active.startY;

      if (active.axis === "undecided") {
        const axis = decideGestureAxis({ dx, dy, canReply: Boolean(active.replyRow && active.replyId) });
        if (axis === "undecided") return;
        active.axis = axis;
        if (axis === "vertical") {
          active = null;
          return;
        }
        if (axis === "left-times" && timeSettleTimer) {
          clearTimeout(timeSettleTimer);
          timeSettleTimer = null;
        }
        if (axis === "right-reply" && active.replyRow && settlingReplyRow === active.replyRow && replySettleTimer) {
          clearTimeout(replySettleTimer);
          replySettleTimer = null;
        }
      }

      if (active.axis === "left-times") {
        if (event.cancelable) event.preventDefault();
        const offset = timeRevealOffset(dx);
        transcript.setAttribute("data-time-reveal", "dragging");
        transcript.style.setProperty("--time-reveal", `${offset.toFixed(1)}px`);
        transcript.style.setProperty("--time-reveal-opacity", Math.min(1, offset / 40).toFixed(2));
        return;
      }

      if (active.axis === "right-reply" && active.replyRow) {
        if (event.cancelable) event.preventDefault();
        const { offset, armed, progress } = replySwipeState(dx, active.replySide);
        if (armed && !active.armed) {
          active.armed = true;
          navigator.vibrate?.(10);
        } else if (!armed && active.armed) {
          active.armed = false;
        }
        active.replyRow.setAttribute("data-reply-swipe", armed ? "armed" : "dragging");
        active.replyRow.style.setProperty("--reply-swipe", `${offset.toFixed(1)}px`);
        active.replyRow.style.setProperty("--reply-progress", progress.toFixed(2));
      }
    };

    const onTouchEnd = () => finish(true);
    const onTouchCancel = () => finish(false);

    scroller.addEventListener("touchstart", onTouchStart, { passive: true });
    scroller.addEventListener("touchmove", onTouchMove, { passive: false });
    scroller.addEventListener("touchend", onTouchEnd, { passive: true });
    scroller.addEventListener("touchcancel", onTouchCancel, { passive: true });

    return () => {
      scroller.removeEventListener("touchstart", onTouchStart);
      scroller.removeEventListener("touchmove", onTouchMove);
      scroller.removeEventListener("touchend", onTouchEnd);
      scroller.removeEventListener("touchcancel", onTouchCancel);
      clearTimeReveal();
      clearReplyRow(settlingReplyRow);
      if (replySettleTimer) clearTimeout(replySettleTimer);
    };
  }, [scrollRef, transcriptRef]);
}
