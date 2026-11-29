// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REACTIONS, type Reaction } from "../../shared/reactions";
import { setLocale, t } from "@/lib/i18n";
import { MESSAGE_ROW, MessageActions } from "./MessageActions";
import { placeFocus } from "./MessageFocusSheet";
import { extractBubbleText } from "./SelectTextSheet";

describe("placeFocus", () => {
  const viewport = { width: 390, height: 844 };
  const sheet = { width: 240, height: 220 };
  const bar = { width: 280, height: 52 };

  it("places the sheet below the bubble and the reaction bar above when both fit", () => {
    const bubble = { top: 180, left: 16, width: 260, height: 90 };
    const result = placeFocus(bubble, sheet, bar, viewport, { side: "bot" });
    expect(result.mode).toBe("below");
    expect(result.spotlight).toEqual(bubble);
    expect(result.sheet).toEqual({ top: 278, left: 16 });
    expect(result.bar).toEqual({ top: 120, left: 16 });
  });

  it("places the sheet above the bubble when it does not fit below, without overlapping the reaction bar", () => {
    const bubble = { top: 680, left: 16, width: 260, height: 80 };
    const withBar = placeFocus(bubble, sheet, bar, viewport, { side: "bot" });
    expect(withBar.mode).toBe("above");
    expect(withBar.spotlight).toEqual(bubble);
    expect(withBar.bar).toEqual({ top: 620, left: 16 });
    expect(withBar.sheet).toEqual({ top: 392, left: 16 });
    expect(withBar.sheet.top + sheet.height).toBeLessThan(withBar.bar!.top);

    const withoutBar = placeFocus(bubble, sheet, null, viewport, { side: "bot" });
    expect(withoutBar.mode).toBe("above");
    expect(withoutBar.bar).toBeNull();
    expect(withoutBar.sheet).toEqual({ top: 452, left: 16 });
  });

  it("pins the sheet to the bottom with safe-area margin and clamps the spotlight above it", () => {
    const bubble = { top: 160, left: 16, width: 320, height: 560 };
    const result = placeFocus(bubble, sheet, bar, viewport, { side: "bot", safeBottom: 20 });
    expect(result.mode).toBe("pinned");
    expect(result.sheet).toEqual({ top: 844 - 16 - 20 - 220, left: 16 });
    expect(result.spotlight.top).toBe(160);
    expect(result.spotlight.top + result.spotlight.height).toBe(result.sheet.top - 8);
    expect(result.bar).toEqual({ top: 100, left: 16 });
  });

  it("clamps a tall bubble overflowing both edges and places the reaction bar at the top edge", () => {
    const bubble = { top: -150, left: 16, width: 340, height: 1400 };
    const result = placeFocus(bubble, sheet, bar, viewport, { side: "bot", safeTop: 12, safeBottom: 20 });
    expect(result.mode).toBe("pinned");
    expect(result.spotlight.top).toBe(20);
    expect(result.sheet.top).toBe(844 - 16 - 20 - 220);
    expect(result.spotlight.top + result.spotlight.height).toBe(result.sheet.top - 8);
    expect(result.bar).toEqual({ top: 20, left: 16 });
  });

  it("aligns bot bubbles to start, user bubbles to end, clamps inside viewport, and mirrors in RTL", () => {
    const botBubble = { top: 180, left: 20, width: 200, height: 80 };
    const botPlaced = placeFocus(botBubble, sheet, bar, viewport, { side: "bot" });
    expect(botPlaced.sheet.left).toBe(20);
    expect(botPlaced.bar!.left).toBe(20);

    const userBubble = { top: 180, left: 170, width: 200, height: 80 };
    const userPlaced = placeFocus(userBubble, sheet, bar, viewport, { side: "user" });
    expect(userPlaced.sheet.left).toBe(370 - 240);
    expect(userPlaced.bar!.left).toBe(370 - 280);

    const edgeBubble = { top: 180, left: 320, width: 60, height: 80 };
    const clamped = placeFocus(edgeBubble, sheet, bar, viewport, { side: "bot" });
    expect(clamped.sheet.left).toBe(viewport.width - 8 - sheet.width);
    expect(clamped.bar!.left).toBe(viewport.width - 8 - bar.width);

    const rtlBot = placeFocus(userBubble, sheet, bar, viewport, { side: "bot", rtl: true });
    expect(rtlBot.sheet.left).toBe(370 - 240);
    const rtlUser = placeFocus(botBubble, sheet, bar, viewport, { side: "user", rtl: true });
    expect(rtlUser.sheet.left).toBe(20);
  });
});

describe("extractBubbleText", () => {
  it("joins top-level bubble innerText with blank lines, ignores nested bubbles, and falls back when empty", () => {
    const row = document.createElement("div");
    const first = document.createElement("div");
    first.setAttribute("data-chat-bubble", "");
    Object.defineProperty(first, "innerText", { value: "First paragraph", configurable: true });
    const nested = document.createElement("div");
    nested.setAttribute("data-chat-bubble", "simple");
    Object.defineProperty(nested, "innerText", { value: "First paragraph", configurable: true });
    first.append(nested);
    const second = document.createElement("div");
    second.setAttribute("data-chat-bubble", "");
    Object.defineProperty(second, "innerText", { value: "Second paragraph", configurable: true });
    row.append(first, second);

    expect(extractBubbleText(row, "fallback")).toBe("First paragraph\n\nSecond paragraph");

    const emptyRow = document.createElement("div");
    const emptyBubble = document.createElement("div");
    emptyBubble.setAttribute("data-chat-bubble", "");
    Object.defineProperty(emptyBubble, "innerText", { value: "   ", configurable: true });
    emptyRow.append(emptyBubble);
    expect(extractBubbleText(emptyRow, "fallback copy")).toBe("fallback copy");
  });
});

describe("MessageFocusSheet and SelectTextSheet DOM flow", () => {
  let host: HTMLDivElement;
  let scroller: HTMLDivElement;
  let root: Root;
  let picked: string[];
  let reacted: Reaction[];
  let originalVibrate: Navigator["vibrate"] | undefined;
  let originalClipboard: Clipboard | undefined;
  let vibrateMock: ReturnType<typeof vi.fn>;

  const body = () => host.querySelector<HTMLElement>("p")!;
  const overlay = () => document.body.querySelector<HTMLElement>('[data-testid="message-focus-overlay"]');
  const menuItems = () => [...document.body.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
  const dialog = () => document.body.querySelector<HTMLElement>('[data-testid="select-text-sheet"]');

  const touch = (type: string, target: Element) =>
    act(async () => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch" }));
    });

  async function mount(withReact = true) {
    await act(async () => {
      root.render(
        createElement("div", { [MESSAGE_ROW]: "" },
          createElement("div", { "data-chat-bubble": "" }, createElement("p", null, "Long message to inspect")),
          createElement(MessageActions, {
            side: "bot",
            press: {
              onReply: () => picked.push("reply"),
              copy: "Long message to inspect",
              ...(withReact ? { react: { mine: "👍", react: (emoji: Reaction) => reacted.push(emoji) } } : {}),
            },
            menu: [
              { key: "pin", icon: null, label: "Pin message", onSelect: () => picked.push("pin") },
            ],
          }),
        ),
      );
    });
  }

  beforeEach(() => {
    setLocale("en");
    picked = [];
    reacted = [];
    originalVibrate = navigator.vibrate;
    originalClipboard = navigator.clipboard;
    vibrateMock = vi.fn(() => true);
    Object.defineProperty(navigator, "vibrate", { value: vibrateMock, configurable: true, writable: true });
    scroller = document.createElement("div");
    scroller.style.overflowY = "auto";
    host = document.createElement("div");
    scroller.append(host);
    document.body.append(scroller);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    scroller.remove();
    if (originalVibrate === undefined) {
      delete (navigator as { vibrate?: Navigator["vibrate"] }).vibrate;
    } else {
      Object.defineProperty(navigator, "vibrate", { value: originalVibrate, configurable: true, writable: true });
    }
    if (originalClipboard === undefined) {
      delete (navigator as { clipboard?: Clipboard }).clipboard;
    } else {
      Object.defineProperty(navigator, "clipboard", { value: originalClipboard, configurable: true, writable: true });
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens the portal focus sheet on long-press with spotlight, reaction bar, scroll lock, and menu navigation", async () => {
    vi.useFakeTimers();
    await mount(true);

    await touch("pointerdown", body());
    await act(async () => { vi.advanceTimersByTime(500); });

    const portal = overlay();
    expect(portal).not.toBeNull();
    expect(host.contains(portal)).toBe(false);
    expect(document.body.contains(portal)).toBe(true);
    expect(vibrateMock).toHaveBeenCalledTimes(1);
    expect(vibrateMock).toHaveBeenCalledWith(8);
    expect(scroller.style.overflow).toBe("hidden");

    const spotlight = portal!.querySelector<HTMLElement>('[data-testid="message-focus-spotlight"]');
    expect(spotlight?.className).toContain("pointer-events-none");
    expect(spotlight?.style.boxShadow).toContain("200vmax");

    const menu = portal!.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.className).toContain("bg-menu");
    expect(menu.className).not.toContain("popover-surface");
    expect(menu.querySelector('[role="separator"]')).not.toBeNull();
    expect(menuItems().map((item) => item.textContent)).toEqual(["Reply", "Copy message", "Select text", "Pin message"]);
    expect(document.activeElement).toBe(menuItems()[0]);

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement).toBe(menuItems()[1]);

    await act(async () => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement).toBe(menuItems()[3]);

    const reactions = [...portal!.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')];
    expect(reactions).toHaveLength(REACTIONS.length);
    expect(reactions[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(reactions[1]?.getAttribute("aria-pressed")).toBe("false");

    await act(async () => { reactions[2]!.click(); });
    expect(reacted).toEqual(["❤️"]);
    expect(overlay()).toBeNull();
    expect(scroller.style.overflowY).toBe("auto");
  });

  it("opens SelectTextSheet with message text, hint, copy action, and returns focus on Escape", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await mount(false);
    expect(host.querySelector('[role="toolbar"]')).toBeNull();

    const more = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    more.focus();

    await touch("pointerdown", body());
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(overlay()?.querySelector('[role="toolbar"]')).toBeNull();

    const selectItem = menuItems().find((item) => item.textContent === "Select text")!;
    await act(async () => { selectItem.click(); });

    expect(overlay()).toBeNull();
    const sheet = dialog();
    expect(sheet).not.toBeNull();
    expect(sheet?.getAttribute("role")).toBe("dialog");
    expect(sheet?.getAttribute("aria-modal")).toBe("true");
    expect(sheet?.textContent).toContain(t("chat.selectTextHint"));
    expect(sheet?.querySelector('[data-testid="select-text-body"]')?.textContent).toContain("Long message to inspect");

    const copyButton = sheet!.querySelector<HTMLButtonElement>(`button[aria-label="${t("chat.copyMessage")}"]`)!;
    await act(async () => { copyButton.click(); });
    expect(writeText).toHaveBeenCalledWith("Long message to inspect");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("closes the focus sheet when tapping outside or pressing Escape", async () => {
    vi.useFakeTimers();
    await mount(false);

    await touch("pointerdown", body());
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(overlay()).not.toBeNull();

    await act(async () => { overlay()!.click(); });
    expect(overlay()).toBeNull();
    expect(scroller.style.overflowY).toBe("auto");

    await touch("pointerdown", body());
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(overlay()).not.toBeNull();
    expect(scroller.style.overflow).toBe("hidden");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(overlay()).toBeNull();
    expect(scroller.style.overflowY).toBe("auto");
  });
});
