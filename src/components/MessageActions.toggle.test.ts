// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { MESSAGE_ROW, MessageActions, PRESS_MENU } from "./MessageActions";

let host: HTMLDivElement;
let root: Root;

const row = () => host.querySelector<HTMLElement>(`[${MESSAGE_ROW}]`)!;
const body = () => host.querySelector<HTMLElement>("p")!;
const tray = () => host.querySelector<HTMLElement>('[data-testid="message-actions"]')!;
const shown = () => tray().dataset.shown === "true";
const more = () => tray().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
const items = () => [...document.body.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];

const pointer = (type: string, target: Element, pointerType: string) =>
  act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: type !== "pointerenter" && type !== "pointerleave", pointerType }));
  });

let picked: string[] = [];

async function render(forceOpen = false, press = false) {
  await act(async () => {
    root.render(
      createElement("div", { [MESSAGE_ROW]: "" },
        createElement("div", { "data-chat-bubble": "" }, createElement("p", null, "an answer"), createElement("a", { href: "https://example.test" }, "a link"), createElement("video", { "data-media": "" })),
        createElement("span", { "data-outside": "" }, "gap"),
        createElement(MessageActions, {
          side: "bot",
          forceOpen,
          contextItems: [{ key: "reply", icon: null, label: "Reply", onSelect: () => picked.push("reply") }],
          ...(press ? { press: { onReply: () => picked.push("reply"), copy: "an answer" } } : {}),
          menu: [
            { key: "pin", icon: null, label: "Pin message", onSelect: () => picked.push("pin") },
            { key: "raw", icon: null, label: "Show raw markdown", onSelect: () => picked.push("raw") },
          ],
          children: createElement("button", { type: "button" }, "copy"),
        }),
      ),
    );
  });
}

beforeEach(() => {
  setLocale("en");
  picked = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("message actions row", () => {
  it("shows while the pointer is over the message and hides when it leaves", async () => {
    await render();
    expect(shown()).toBe(false);
    await pointer("pointerenter", row(), "mouse");
    expect(shown()).toBe(true);
    await pointer("pointerleave", row(), "mouse");
    expect(shown()).toBe(false);
  });

  it("does not treat a touch passing over as a hover", async () => {
    await render();
    await pointer("pointerenter", row(), "touch");
    expect(shown()).toBe(false);
  });

  it("shows on a tap of the message and hides on the next", async () => {
    await render();
    await pointer("pointerdown", body(), "touch");
    await pointer("pointerup", body(), "touch");
    expect(shown()).toBe(true);
    await pointer("pointerdown", body(), "touch");
    await pointer("pointerup", body(), "touch");
    expect(shown()).toBe(false);
  });

  it("shows on a long press of the message", async () => {
    vi.useFakeTimers();
    await render();
    await pointer("pointerdown", body(), "touch");
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(shown()).toBe(true);
  });

  it("opens Reply, Copy and Select text before the rest of the menu on a long press, not on a link's", async () => {
    vi.useFakeTimers();
    await render(false, true);
    expect(row().hasAttribute(PRESS_MENU)).toBe(true);
    await pointer("pointerdown", host.querySelector("a")!, "touch");
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(items()).toHaveLength(0);
    await pointer("pointerup", host.querySelector("a")!, "touch");
    await pointer("pointerdown", body(), "touch");
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(items().map((item) => item.textContent)).toEqual(["Reply", "Copy message", "Select text", "Pin message", "Show raw markdown"]);
    expect(more().getAttribute("aria-expanded")).toBe("false");
    await act(async () => items()[0]!.click());
    expect(picked).toEqual(["reply"]);
    expect(items()).toHaveLength(0);
  });

  it("opens the full-screen Select text dialog and closes it on Escape", async () => {
    vi.useFakeTimers();
    await render(false, true);
    await pointer("pointerdown", body(), "touch");
    await act(async () => { vi.advanceTimersByTime(500); });
    await act(async () => items().find((item) => item.textContent === "Select text")!.click());
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("an answer");
    expect(row().hasAttribute("data-selecting")).toBe(false);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("closes the press focus sheet when tapping outside the sheet", async () => {
    vi.useFakeTimers();
    await render(false, true);
    await pointer("pointerdown", body(), "touch");
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(items().length).toBeGreaterThan(0);
    const overlay = document.body.querySelector<HTMLElement>('[data-testid="message-focus-overlay"]')!;
    await act(async () => { overlay.click(); });
    expect(items()).toHaveLength(0);
  });

  it("does not reveal actions after a canceled touch at the same position", async () => {
    vi.useFakeTimers();
    await render();
    await pointer("pointerdown", body(), "touch");
    await pointer("pointercancel", body(), "touch");
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(shown()).toBe(false);
    await pointer("pointerup", body(), "touch");
    expect(shown()).toBe(false);
  });

  it("opens the more menu with the moved actions and closes it on a pick", async () => {
    await render();
    await pointer("pointerenter", row(), "mouse");
    expect(items()).toHaveLength(0);
    await act(async () => more().click());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(items().map((item) => item.textContent)).toEqual(["Pin message", "Show raw markdown"]);
    await pointer("pointerleave", row(), "mouse");
    expect(shown()).toBe(true);
    await act(async () => items()[0]!.click());
    expect(picked).toEqual(["pin"]);
    expect(items()).toHaveLength(0);
  });

  it("closes the menu on Escape", async () => {
    await render();
    await act(async () => more().click());
    expect(items()).toHaveLength(2);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(items()).toHaveLength(0);
  });

  const rightClick = async (target: Element) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 });
    await act(async () => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  };

  it("opens the menu with the inline actions first on a right-click of the bubble", async () => {
    await render();
    expect(await rightClick(body())).toBe(true);
    expect(items().map((item) => item.textContent)).toEqual(["Reply", "Pin message", "Show raw markdown"]);
    await act(async () => items()[0]!.click());
    expect(picked).toEqual(["reply"]);
    await act(async () => more().click());
    expect(items().map((item) => item.textContent)).toEqual(["Pin message", "Show raw markdown"]);
  });

  it("leaves the native menu for a selection or a right-click beside the bubble", async () => {
    await render();
    expect(await rightClick(host.querySelector("[data-outside]")!)).toBe(false);
    window.getSelection()!.selectAllChildren(body());
    expect(await rightClick(body())).toBe(false);
    window.getSelection()!.removeAllRanges();
    expect(items()).toHaveLength(0);
  });

  it("leaves the native menu for a video in the bubble, which offers Save and Open", async () => {
    await render();
    expect(await rightClick(host.querySelector("[data-media]")!)).toBe(false);
    expect(items()).toHaveLength(0);
  });

  it("keeps a row that must stay reachable out", async () => {
    await render(true);
    expect(shown()).toBe(true);
    await pointer("pointerleave", row(), "mouse");
    expect(shown()).toBe(true);
  });
});
