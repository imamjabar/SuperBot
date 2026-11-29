import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailCheckStatus } from "../../shared/email";
import { EmailCheckSetting, formatEmailCheckLastWeek } from "./EmailCheckSetting";

const fixture = vi.hoisted(() => ({ values: [] as unknown[], index: 0, api: vi.fn() }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const index = fixture.index++;
    if (!(index in fixture.values)) fixture.values[index] = initial;
    return [fixture.values[index], (next: unknown) => { fixture.values[index] = next; }];
  },
  useEffect: () => {},
}));
vi.mock("@/state/store", () => ({ api: fixture.api }));

type Node = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const nodes = (value: ReactNode): Node[] =>
  Children.toArray(value).flatMap((child) => (isValidElement(child) ? [child as Node, ...nodes((child as Node).props.children)] : []));

function render(props: Parameters<typeof EmailCheckSetting>[0]) {
  let tree: ReactNode = null;
  function Capture() {
    fixture.index = 0;
    tree = EmailCheckSetting(props);
    return tree;
  }
  const html = renderToStaticMarkup(createElement(Capture));
  const all = nodes(tree);
  return {
    html,
    toggle: all.find((node) => node.props["data-testid"] === "email-check-toggle"),
    interval: all.find((node) => node.props["data-testid"] === "email-check-interval"),
  };
}

const sample = (overrides: Partial<EmailCheckStatus> = {}): EmailCheckStatus => ({
  enabled: false,
  everyMinutes: 30,
  account: "me@example.com",
  lastWeek: { checks: 96, aiRuns: 4, costUsd: 0.12 },
  ...overrides,
});

beforeEach(() => {
  fixture.values = [];
  fixture.api.mockReset().mockResolvedValue(sample({ enabled: true }));
});

describe("EmailCheckSetting", () => {
  it("shows plain-words cost note, interval choices, and last-7-days stats", () => {
    const view = render({ variant: "embedded", initialStatus: sample() });
    expect(view.html).toContain("Check my email on a schedule");
    expect(view.html).toContain("Checks run without AI. Only when new mail needs you does your bot read it, which uses AI credits.");
    expect(view.html).toContain("Last 7 days: 96 checks, 4 used AI ($0.12)");
    expect(view.html).toContain("Every 15 min");
    expect(view.html).toContain("Every 30 min");
    expect(view.html).toContain("Every hour");
    expect(view.html).toContain("Every 2 hours");
  });

  it("shows an en-dash when no runs in the last 7 days are priced", () => {
    expect(formatEmailCheckLastWeek({ checks: 12, aiRuns: 0, costUsd: null })).toBe("Last 7 days: 12 checks, 0 used AI (–)");
    expect(formatEmailCheckLastWeek({ checks: 1, aiRuns: 1, costUsd: null })).toBe("Last 7 days: 1 check, 1 used AI (–)");
  });

  it("hides the Routines card when no email account is connected and the setting is off", () => {
    const hidden = render({ variant: "card", initialStatus: sample({ account: undefined, enabled: false }) });
    expect(hidden.html).toBe("");

    fixture.values = [];
    const shown = render({ variant: "card", initialStatus: sample({ account: "me@example.com", enabled: false }) });
    expect(shown.html).toContain("me@example.com");
    expect(shown.html).toContain("Check my email on a schedule");
  });

  it("sends PUT /api/email-check on toggle and interval change", async () => {
    const view = render({ variant: "embedded", initialStatus: sample() });
    (view.toggle!.props.onClick as () => void)();
    await Promise.resolve();
    expect(fixture.api).toHaveBeenCalledWith("/api/email-check", { method: "PUT", body: JSON.stringify({ enabled: true }) });

    fixture.values = [];
    fixture.api.mockClear();
    const view2 = render({ variant: "embedded", initialStatus: sample({ enabled: true }) });
    (view2.interval!.props.onChange as (event: { target: { value: string } }) => void)({ target: { value: "60" } });
    await Promise.resolve();
    expect(fixture.api).toHaveBeenCalledWith("/api/email-check", { method: "PUT", body: JSON.stringify({ everyMinutes: 60 }) });
  });
});
