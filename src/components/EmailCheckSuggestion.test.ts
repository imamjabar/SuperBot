import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/state/store";
import { EmailCheckSuggestion } from "./EmailCheckSuggestion";
import { richRowKind } from "./RichMessageRow";

const fixture = vi.hoisted(() => ({ values: [] as unknown[], index: 0, api: vi.fn() }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const index = fixture.index++;
    if (!(index in fixture.values)) fixture.values[index] = initial;
    return [fixture.values[index], (next: unknown) => { fixture.values[index] = next; }];
  },
}));
vi.mock("@/state/store", () => ({ api: fixture.api }));

type Node = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const nodes = (value: ReactNode): Node[] =>
  Children.toArray(value).flatMap((child) => (isValidElement(child) ? [child as Node, ...nodes((child as Node).props.children)] : []));

const message = (answer?: "enabled" | "notNow"): Message => ({
  id: "m1",
  role: "bot",
  kind: "text",
  at: 0,
  text: "I can check your email every 30 minutes and tell you when something needs you. Checks without new mail don't use AI; reading new mail does. Turn it on?",
  setupSuggestion: { kind: "emailCheck", ...(answer ? { answer } : {}) },
} as Message);

function render(of: Message) {
  let tree: ReactNode = null;
  function Capture() {
    fixture.index = 0;
    tree = EmailCheckSuggestion({ threadId: "t1", message: of });
    return tree;
  }
  const html = renderToStaticMarkup(createElement(Capture));
  const all = nodes(tree);
  return {
    html,
    enable: all.find((node) => node.props["data-testid"] === "email-check-suggestion-enable"),
    notNow: all.find((node) => node.props["data-testid"] === "email-check-suggestion-not-now"),
  };
}

beforeEach(() => {
  fixture.values = [];
  fixture.api.mockReset().mockResolvedValue({ ok: true });
});

describe("EmailCheckSuggestion", () => {
  it("renders as a plain suggestion card with Turn on and Not now", () => {
    const view = render(message());
    expect(view.html).toContain("I can check your email every 30 minutes and tell you when something needs you.");
    expect(view.html).toContain("Turn on");
    expect(view.html).toContain("Not now");
    expect(view.html).not.toContain("data-ask-card");
    expect(richRowKind(message())).toBe("widget");
  });

  it("Turn on sends enable and answered enabled hides buttons", async () => {
    (render(message()).enable!.props.onClick as () => void)();
    await Promise.resolve();
    expect(fixture.api).toHaveBeenCalledWith("/api/email-check/suggestion", {
      method: "POST",
      body: JSON.stringify({ threadId: "t1", messageId: "m1", action: "enable" }),
    });

    fixture.values = [];
    const answered = render(message("enabled"));
    expect(answered.html).toContain("Turned on — checking every 30 minutes.");
    expect(answered.enable).toBeUndefined();
    expect(answered.notNow).toBeUndefined();
  });

  it("Not now sends notNow and answered declined hides buttons", async () => {
    (render(message()).notNow!.props.onClick as () => void)();
    await Promise.resolve();
    expect(fixture.api).toHaveBeenCalledWith("/api/email-check/suggestion", {
      method: "POST",
      body: JSON.stringify({ threadId: "t1", messageId: "m1", action: "notNow" }),
    });

    fixture.values = [];
    const answered = render(message("notNow"));
    expect(answered.html).toContain("You can turn this on anytime in Settings or Routines.");
    expect(answered.enable).toBeUndefined();
    expect(answered.notNow).toBeUndefined();
  });
});
