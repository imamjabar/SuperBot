import { describe, expect, it } from "vitest";
import {
  IOS_DEFAULT_BODY_PX,
  IOS_TEXT_SCALE_MAX,
  IOS_TEXT_SCALE_MIN,
  iosTextScalePercent,
  isIosPlatform,
} from "./ios-text-scale";

describe("isIosPlatform", () => {
  it("matches iPhone, iPad, iPod, and touch MacIntel (iPadOS)", () => {
    expect(isIosPlatform({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" })).toBe(true);
    expect(isIosPlatform({ userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)" })).toBe(true);
    expect(isIosPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
  });

  it("returns false on desktop macOS, Windows, Linux, and Android", () => {
    expect(isIosPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
    expect(isIosPlatform({ userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8)", platform: "Linux armv8l", maxTouchPoints: 5 })).toBe(false);
    expect(isIosPlatform({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 0 })).toBe(false);
    expect(isIosPlatform(undefined)).toBe(false);
  });
});

describe("iosTextScalePercent", () => {
  it("maps 17 px to 100% and clamps between 85% and 135%", () => {
    expect(iosTextScalePercent(IOS_DEFAULT_BODY_PX)).toBe(100);
    expect(iosTextScalePercent(14)).toBe(IOS_TEXT_SCALE_MIN);
    expect(iosTextScalePercent(10)).toBe(IOS_TEXT_SCALE_MIN);
    expect(iosTextScalePercent(20)).toBe(117.65);
    expect(iosTextScalePercent(23)).toBe(IOS_TEXT_SCALE_MAX);
    expect(iosTextScalePercent(34)).toBe(IOS_TEXT_SCALE_MAX);
  });

  it("falls back to 100% for invalid measurements", () => {
    expect(iosTextScalePercent(0)).toBe(100);
    expect(iosTextScalePercent(-12)).toBe(100);
    expect(iosTextScalePercent(Number.NaN)).toBe(100);
    expect(iosTextScalePercent(Number.POSITIVE_INFINITY)).toBe(100);
  });
});
