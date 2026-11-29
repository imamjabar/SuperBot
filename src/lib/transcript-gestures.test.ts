import { describe, expect, it } from "vitest";
import {
  decideGestureAxis,
  GESTURE_LOCK_PX,
  isLeftEdgeTouch,
  LEFT_EDGE_GUARD_PX,
  REPLY_RUBBER_EXTRA_PX,
  REPLY_THRESHOLD_INCOMING_PX,
  REPLY_THRESHOLD_OUTGOING_PX,
  replySwipeState,
  rubberBandCapped,
  TIME_REVEAL_KNEE_PX,
  TIME_REVEAL_MAX_PX,
  timeRevealOffset,
} from "./transcript-gestures";

describe("isLeftEdgeTouch", () => {
  it("guards the left 24 px edge for iOS back swipe", () => {
    expect(isLeftEdgeTouch(0)).toBe(true);
    expect(isLeftEdgeTouch(LEFT_EDGE_GUARD_PX - 1)).toBe(true);
    expect(isLeftEdgeTouch(LEFT_EDGE_GUARD_PX)).toBe(false);
    expect(isLeftEdgeTouch(120)).toBe(false);
  });
});

describe("decideGestureAxis", () => {
  it("stays undecided below the lock distance", () => {
    expect(decideGestureAxis({ dx: 6, dy: 6, canReply: true })).toBe("undecided");
    expect(decideGestureAxis({ dx: -(GESTURE_LOCK_PX - 1), dy: 0, canReply: true })).toBe("undecided");
  });

  it("locks vertical when vertical movement meets or exceeds horizontal", () => {
    expect(decideGestureAxis({ dx: 12, dy: 12, canReply: true })).toBe("vertical");
    expect(decideGestureAxis({ dx: -10, dy: 18, canReply: true })).toBe("vertical");
  });

  it("locks left-times on horizontal left drags anywhere", () => {
    expect(decideGestureAxis({ dx: -14, dy: 3, canReply: false })).toBe("left-times");
    expect(decideGestureAxis({ dx: -14, dy: 3, canReply: true })).toBe("left-times");
  });

  it("locks right-reply only when dragging right on a replyable bubble", () => {
    expect(decideGestureAxis({ dx: 14, dy: 2, canReply: true })).toBe("right-reply");
    expect(decideGestureAxis({ dx: 14, dy: 2, canReply: false })).toBe("vertical");
  });
});

describe("rubberBandCapped and timeRevealOffset", () => {
  it("tracks 1:1 up to the knee and rubber-bands strictly below max", () => {
    expect(rubberBandCapped(0, 52, 76)).toBe(0);
    expect(rubberBandCapped(30, 52, 76)).toBe(30);
    expect(rubberBandCapped(TIME_REVEAL_KNEE_PX, TIME_REVEAL_KNEE_PX, TIME_REVEAL_MAX_PX)).toBe(TIME_REVEAL_KNEE_PX);
    const past = rubberBandCapped(120, TIME_REVEAL_KNEE_PX, TIME_REVEAL_MAX_PX);
    expect(past).toBeGreaterThan(TIME_REVEAL_KNEE_PX);
    expect(past).toBeLessThan(TIME_REVEAL_MAX_PX);
    expect(rubberBandCapped(10_000, TIME_REVEAL_KNEE_PX, TIME_REVEAL_MAX_PX)).toBeLessThanOrEqual(TIME_REVEAL_MAX_PX);
  });

  it("only slides on leftward drags and caps at 76 px", () => {
    expect(timeRevealOffset(20)).toBe(0);
    expect(timeRevealOffset(-40)).toBe(40);
    expect(timeRevealOffset(-200)).toBeGreaterThan(TIME_REVEAL_KNEE_PX);
    expect(timeRevealOffset(-200)).toBeLessThan(TIME_REVEAL_MAX_PX);
  });
});

describe("replySwipeState", () => {
  it("arms incoming bubbles at 45 px and outgoing bubbles at 60 px with rubber-band past threshold", () => {
    expect(replySwipeState(-10, "incoming")).toEqual({ offset: 0, armed: false, progress: 0 });
    expect(replySwipeState(REPLY_THRESHOLD_INCOMING_PX - 1, "incoming").armed).toBe(false);
    expect(replySwipeState(REPLY_THRESHOLD_INCOMING_PX, "incoming")).toEqual({
      offset: REPLY_THRESHOLD_INCOMING_PX,
      armed: true,
      progress: 1,
    });
    expect(replySwipeState(REPLY_THRESHOLD_OUTGOING_PX - 1, "outgoing").armed).toBe(false);
    expect(replySwipeState(REPLY_THRESHOLD_OUTGOING_PX, "outgoing")).toEqual({
      offset: REPLY_THRESHOLD_OUTGOING_PX,
      armed: true,
      progress: 1,
    });

    const over = replySwipeState(150, "incoming");
    expect(over.armed).toBe(true);
    expect(over.progress).toBe(1);
    expect(over.offset).toBeGreaterThan(REPLY_THRESHOLD_INCOMING_PX);
    expect(over.offset).toBeLessThan(REPLY_THRESHOLD_INCOMING_PX + REPLY_RUBBER_EXTRA_PX);
  });
});
