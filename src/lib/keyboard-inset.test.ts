import { describe, expect, it } from "vitest";
import { computeKeyboardInset, KEYBOARD_INSET_THRESHOLD_PX, shouldUndoPageSlide } from "./keyboard-inset";

describe("computeKeyboardInset", () => {
  it("returns the occluded height when the visual viewport shrinks for a keyboard", () => {
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 508, offsetTop: 0 })).toBe(336);
  });

  it("subtracts positive offsetTop when iOS has slid the visual viewport", () => {
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 508, offsetTop: 100 })).toBe(236);
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 508, offsetTop: 336 })).toBe(0);
  });

  it("ignores minor browser toolbar changes below the keyboard threshold", () => {
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 844 - (KEYBOARD_INSET_THRESHOLD_PX - 1) })).toBe(0);
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 844 - KEYBOARD_INSET_THRESHOLD_PX })).toBe(KEYBOARD_INSET_THRESHOLD_PX);
  });

  it("returns 0 when pinch-zoomed or given invalid numbers", () => {
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 422, scale: 2 })).toBe(0);
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 508, scale: 1.01 })).toBe(336);
    expect(computeKeyboardInset({ innerHeight: Number.NaN, viewportHeight: 500 })).toBe(0);
    expect(computeKeyboardInset({ innerHeight: 844, viewportHeight: 0 })).toBe(0);
  });
});

describe("shouldUndoPageSlide", () => {
  it("requests scroll reset when the keyboard is open and the page slid", () => {
    expect(shouldUndoPageSlide({ innerHeight: 844, viewportHeight: 508, offsetTop: 120, scrollY: 0 })).toBe(true);
    expect(shouldUndoPageSlide({ innerHeight: 844, viewportHeight: 508, offsetTop: 0, scrollY: 48 })).toBe(true);
    expect(shouldUndoPageSlide({ innerHeight: 844, viewportHeight: 508, offsetTop: 336, scrollY: 0 })).toBe(true);
  });

  it("does nothing when the keyboard is closed, not slid, or pinch-zoomed", () => {
    expect(shouldUndoPageSlide({ innerHeight: 844, viewportHeight: 508, offsetTop: 0, scrollY: 0 })).toBe(false);
    expect(shouldUndoPageSlide({ innerHeight: 844, viewportHeight: 800, offsetTop: 40, scrollY: 40 })).toBe(false);
    expect(shouldUndoPageSlide({ innerHeight: 844, viewportHeight: 422, offsetTop: 100, scrollY: 0, scale: 2 })).toBe(false);
  });
});
