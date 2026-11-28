export const GESTURE_LOCK_PX = 10;
export const LEFT_EDGE_GUARD_PX = 24;
export const TIME_REVEAL_MAX_PX = 76;
export const TIME_REVEAL_KNEE_PX = 52;
export const REPLY_THRESHOLD_INCOMING_PX = 45;
export const REPLY_THRESHOLD_OUTGOING_PX = 60;
export const REPLY_RUBBER_EXTRA_PX = 28;

export type GestureAxis = "undecided" | "vertical" | "left-times" | "right-reply";
export type ReplySwipeSide = "incoming" | "outgoing";

export function isLeftEdgeTouch(clientX: number, edgePx = LEFT_EDGE_GUARD_PX): boolean {
  return clientX < edgePx;
}

/** 1:1 up to `knee`, then C1-continuous exponential rubber-band approaching `max`. */
export function rubberBandCapped(distance: number, knee: number, max: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return 0;
  if (distance <= knee) return distance;
  const span = Math.max(1, max - knee);
  return knee + span * (1 - Math.exp(-(distance - knee) / span));
}

export function decideGestureAxis({
  dx,
  dy,
  canReply,
  lockPx = GESTURE_LOCK_PX,
}: {
  dx: number;
  dy: number;
  canReply: boolean;
  lockPx?: number;
}): GestureAxis {
  if (Math.hypot(dx, dy) < lockPx) return "undecided";
  if (Math.abs(dy) >= Math.abs(dx)) return "vertical";
  if (dx < 0) return "left-times";
  return canReply ? "right-reply" : "vertical";
}

export function timeRevealOffset(dx: number): number {
  if (dx >= 0) return 0;
  return rubberBandCapped(-dx, TIME_REVEAL_KNEE_PX, TIME_REVEAL_MAX_PX);
}

export function replyThresholdFor(side: ReplySwipeSide): number {
  return side === "outgoing" ? REPLY_THRESHOLD_OUTGOING_PX : REPLY_THRESHOLD_INCOMING_PX;
}

export function replySwipeState(dx: number, side: ReplySwipeSide): {
  offset: number;
  armed: boolean;
  progress: number;
} {
  if (dx <= 0) return { offset: 0, armed: false, progress: 0 };
  const threshold = replyThresholdFor(side);
  const offset = rubberBandCapped(dx, threshold, threshold + REPLY_RUBBER_EXTRA_PX);
  return {
    offset,
    armed: dx >= threshold,
    progress: Math.min(1, dx / threshold),
  };
}
