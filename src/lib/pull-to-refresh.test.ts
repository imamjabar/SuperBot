import { describe, expect, it } from "vitest";
import {
  isStandalonePwa,
  PULL_REFRESH_MAX_PX,
  PULL_REFRESH_THRESHOLD_PX,
  pullRefreshState,
  shouldStartPullRefresh,
} from "./pull-to-refresh";

describe("isStandalonePwa", () => {
  it("detects display-mode: standalone and iOS navigator.standalone", () => {
    expect(isStandalonePwa({ matchMedia: (q) => ({ matches: q === "(display-mode: standalone)" }) }, {})).toBe(true);
    expect(isStandalonePwa({ matchMedia: () => ({ matches: false }) }, { standalone: true })).toBe(true);
    expect(isStandalonePwa({ matchMedia: () => ({ matches: false }) }, { standalone: false })).toBe(false);
    expect(isStandalonePwa(undefined, undefined)).toBe(false);
  });
});

describe("shouldStartPullRefresh", () => {
  it("only allows pull to refresh in standalone mode at scrollTop 0 outside the left edge", () => {
    expect(shouldStartPullRefresh({ scrollTop: 0, clientX: 80, standalone: true, refreshing: false })).toBe(true);
    expect(shouldStartPullRefresh({ scrollTop: 1, clientX: 80, standalone: true, refreshing: false })).toBe(false);
    expect(shouldStartPullRefresh({ scrollTop: 0, clientX: 10, standalone: true, refreshing: false })).toBe(false);
    expect(shouldStartPullRefresh({ scrollTop: 0, clientX: 80, standalone: false, refreshing: false })).toBe(false);
    expect(shouldStartPullRefresh({ scrollTop: 0, clientX: 80, standalone: true, refreshing: true })).toBe(false);
  });
});

describe("pullRefreshState", () => {
  it("arms past 72 px and rubber-bands below the max travel", () => {
    expect(pullRefreshState(-10)).toEqual({ offset: 0, armed: false, progress: 0 });
    expect(pullRefreshState(PULL_REFRESH_THRESHOLD_PX - 1).armed).toBe(false);
    const atThreshold = pullRefreshState(PULL_REFRESH_THRESHOLD_PX);
    expect(atThreshold.armed).toBe(true);
    expect(atThreshold.progress).toBe(1);
    const far = pullRefreshState(400);
    expect(far.armed).toBe(true);
    expect(far.offset).toBeGreaterThan(atThreshold.offset);
    expect(far.offset).toBeLessThan(PULL_REFRESH_MAX_PX);
  });
});
