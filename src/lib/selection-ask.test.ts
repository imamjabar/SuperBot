import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import {
  captureBotReplySelection,
  formatQuotedReplyText,
  isAskSelectionShortcut,
  placeSelectionPill,
} from "./selection-ask";

describe("placeSelectionPill viewport clamping", () => {
  const pill = { width: 140, height: 32 };
  const viewport = { width: 400, height: 700 };

  it("places above the selection centered horizontally when room fits", () => {
    const placed = placeSelectionPill(
      { left: 150, top: 200, right: 250, bottom: 220, width: 100, height: 20 },
      pill,
      viewport,
    );
    expect(placed).toEqual({ left: 130, top: 160, placement: "above" });
  });

  it("flips below the selection when too close to the top edge", () => {
    const placed = placeSelectionPill(
      { left: 150, top: 20, right: 250, bottom: 40, width: 100, height: 20 },
      pill,
      viewport,
    );
    expect(placed).toEqual({ left: 130, top: 48, placement: "below" });
  });

  it("clamps left and right edges inside the viewport margin", () => {
    const farLeft = placeSelectionPill(
      { left: 2, top: 200, right: 20, bottom: 220, width: 18, height: 20 },
      pill,
      viewport,
    );
    expect(farLeft.left).toBe(8);

    const farRight = placeSelectionPill(
      { left: 370, top: 200, right: 398, bottom: 220, width: 28, height: 20 },
      pill,
      viewport,
    );
    expect(farRight.left).toBe(400 - 8 - 140);
  });

  it("clamps vertically inside viewport insets when selection spans nearly the whole screen", () => {
    const tall = placeSelectionPill(
      { left: 100, top: 10, right: 300, bottom: 690, width: 200, height: 680 },
      pill,
      { width: 400, height: 700, topInset: 50, bottomInset: 80 },
    );
    expect(tall.top).toBeGreaterThanOrEqual(58);
    expect(tall.top + pill.height).toBeLessThanOrEqual(700 - 80 - 8);
  });
});

describe("isAskSelectionShortcut & formatQuotedReplyText", () => {
  it("matches Cmd+L and Ctrl+L only without extra modifiers", () => {
    expect(isAskSelectionShortcut({ key: "l", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false })).toBe(true);
    expect(isAskSelectionShortcut({ key: "L", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false })).toBe(true);
    expect(isAskSelectionShortcut({ key: "l", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(isAskSelectionShortcut({ key: "l", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false })).toBe(false);
    expect(isAskSelectionShortcut({ key: "l", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true })).toBe(false);
  });

  it("prepends multiline selections as a markdown blockquote", () => {
    expect(formatQuotedReplyText("line one\nline two", "Why?")).toBe("> line one\n> line two\n\nWhy?");
    expect(formatQuotedReplyText(undefined, "plain")).toBe("plain");
  });
});

describe("captureBotReplySelection", () => {
  function setupDom(html: string) {
    const win = new Window();
    win.document.body.innerHTML = `<div id="viewport">${html}</div>`;
    const viewport = win.document.getElementById("viewport") as unknown as HTMLElement;
    const makeSelection = (
      node: NonNullable<ReturnType<Window["document"]["getElementById"]>>["firstChild"],
      start: number,
      end: number,
    ): Selection => {
      const range = win.document.createRange();
      range.setStart(node!, start);
      range.setEnd(node!, end);
      (range as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () =>
        ({ left: 100, top: 200, right: 200, bottom: 220, width: 100, height: 20 } as DOMRect);
      const text = (node?.textContent ?? "").slice(start, end);
      return {
        isCollapsed: start === end,
        rangeCount: 1,
        getRangeAt: () => range as unknown as Range,
        toString: () => text,
      } as unknown as Selection;
    };
    return { win, viewport, makeSelection };
  }

  it("captures text selected inside a bot reply", () => {
    const { win, viewport, makeSelection } = setupDom(
      `<div data-swipe-reply-id="m-bot" data-swipe-reply-side="incoming"><p id="p">Hello world from bot</p></div>`,
    );
    const textNode = win.document.getElementById("p")!.firstChild;
    const captured = captureBotReplySelection(viewport, makeSelection(textNode, 0, 11));
    expect(captured).toMatchObject({ messageId: "m-bot", text: "Hello world" });
  });

  it("ignores selections inside user messages and code block copy buttons", () => {
    const { win, viewport, makeSelection } = setupDom(`
      <div data-swipe-reply-id="m-user" data-swipe-reply-side="outgoing"><p id="u">My question</p></div>
      <div data-swipe-reply-id="m-bot" data-swipe-reply-side="incoming">
        <div data-code-plate><button id="copy-simple">Copy</button></div>
        <div class="chat-code-actions"><span id="copy-adv">Copy</span></div>
      </div>
    `);
    const userNode = win.document.getElementById("u")!.firstChild;
    const copySimple = win.document.getElementById("copy-simple")!.firstChild;
    const copyAdv = win.document.getElementById("copy-adv")!.firstChild;

    expect(captureBotReplySelection(viewport, makeSelection(userNode, 0, 11))).toBeNull();
    expect(captureBotReplySelection(viewport, makeSelection(copySimple, 0, 4))).toBeNull();
    expect(captureBotReplySelection(viewport, makeSelection(copyAdv, 0, 4))).toBeNull();
  });
});
