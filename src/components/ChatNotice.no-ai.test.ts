// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";

vi.mock("@/state/store", () => ({
  useStore: () => ({ state: { instances: [] }, dispatch: vi.fn() }),
}));
vi.mock("@/components/onboarding/welcome-ai", () => ({
  useWelcomeAi: () => null,
}));
vi.mock("@/components/onboarding/ConnectAi", async () => {
  const { createElement: h } = await import("react");
  return {
    ConnectAiDialog: ({ onClose }: { onClose: () => void }) =>
      h("div", { "data-connect-ai": "", role: "dialog", onClick: onClose }),
  };
});

const { ChatNotice } = await import("./ChatErrorBanner");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("ChatNotice no-ai action", () => {
  it("keeps the no_ai message text, adds one primary Connect an AI button, and opens ConnectAiDialog", async () => {
    const line = "Connect an AI in Settings → AI before sending a message.";
    await act(async () => {
      root.render(createElement(ChatNotice, { notice: { kind: "no-ai", botName: null, text: line } }));
    });
    const statuses = host.querySelectorAll('[role="status"]');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.textContent).toContain(line);

    const button = host.querySelector<HTMLButtonElement>("[data-no-ai-connect]");
    expect(button).not.toBeNull();
    expect(button!.textContent).toBe("Connect an AI");
    expect(button!.className).toContain("ui-button-primary");
    expect(host.querySelector("[data-connect-ai]")).toBeNull();

    await act(async () => { button!.click(); });
    await act(async () => {});
    expect(host.querySelector("[data-connect-ai]")).not.toBeNull();

    // Closing the dialog unmounts it cleanly.
    await act(async () => { host.querySelector<HTMLElement>("[data-connect-ai]")!.click(); });
    expect(host.querySelector("[data-connect-ai]")).toBeNull();
  });

  it("does not show the Connect an AI button on ordinary note notices", async () => {
    await act(async () => {
      root.render(createElement(ChatNotice, { notice: { kind: "note", botName: null, text: "Connected. Say hi to SuperBot." } }));
    });
    expect(host.querySelector("[data-no-ai-connect]")).toBeNull();
  });
});
