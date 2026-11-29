export interface SelectionRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SizeLike {
  width: number;
  height: number;
}

export interface ViewportLike {
  width: number;
  height: number;
  topInset?: number;
  bottomInset?: number;
}

export interface PillPlacement {
  left: number;
  top: number;
  placement: "above" | "below";
}

export const SELECTION_PILL_MARGIN = 8;
export const SELECTION_PILL_GAP = 8;

/** Places the "Ask about this" pill above or below the selection, clamped strictly inside the viewport. */
export function placeSelectionPill(
  selectionRect: SelectionRectLike,
  pill: SizeLike,
  viewport: ViewportLike,
  options: { margin?: number; gap?: number } = {},
): PillPlacement {
  const margin = options.margin ?? SELECTION_PILL_MARGIN;
  const gap = options.gap ?? SELECTION_PILL_GAP;
  const topInset = viewport.topInset ?? 0;
  const bottomInset = viewport.bottomInset ?? 0;

  const minLeft = margin;
  const maxLeft = Math.max(minLeft, viewport.width - margin - pill.width);
  const centeredLeft = selectionRect.left + selectionRect.width / 2 - pill.width / 2;
  const left = Math.min(maxLeft, Math.max(minLeft, centeredLeft));

  const minTop = topInset + margin;
  const maxTop = Math.max(minTop, viewport.height - bottomInset - margin - pill.height);

  const aboveTop = selectionRect.top - gap - pill.height;
  const belowTop = selectionRect.bottom + gap;

  if (aboveTop >= minTop) {
    return { left, top: Math.min(maxTop, aboveTop), placement: "above" };
  }
  if (belowTop <= maxTop) {
    return { left, top: Math.max(minTop, belowTop), placement: "below" };
  }

  const roomAbove = selectionRect.top - minTop;
  const roomBelow = viewport.height - bottomInset - margin - selectionRect.bottom;
  if (roomAbove >= roomBelow) {
    return { left, top: minTop, placement: "above" };
  }
  return { left, top: maxTop, placement: "below" };
}

export function isAskSelectionShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "l";
}

export function formatQuotedReplyText(quote: string | undefined, text: string): string {
  const cleanQuote = quote?.trim();
  if (!cleanQuote) return text;
  const quotedBlock = cleanQuote
    .split(/\r?\n/)
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  const cleanText = text.trim();
  return cleanText ? `${quotedBlock}\n\n${cleanText}` : quotedBlock;
}

const EXCLUDED_ANCESTOR =
  'button, [role="button"], [data-code-plate], .chat-code-actions, input, textarea, select, [contenteditable], [aria-hidden="true"], [data-reply-quote]';

function closestElement(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

export interface BotReplySelection {
  messageId: string;
  text: string;
  rect: SelectionRectLike;
}

export function captureBotReplySelection(
  viewport: HTMLElement,
  selection: Selection | null,
): BotReplySelection | null {
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  if (range.collapsed) return null;

  const startEl = closestElement(range.startContainer);
  const endEl = closestElement(range.endContainer);
  if (!startEl || !endEl) return null;
  if (!viewport.contains(startEl) || !viewport.contains(endEl)) return null;
  if (startEl.closest(EXCLUDED_ANCESTOR) || endEl.closest(EXCLUDED_ANCESTOR)) return null;

  const startRow = startEl.closest<HTMLElement>("[data-swipe-reply-id]");
  const endRow = endEl.closest<HTMLElement>("[data-swipe-reply-id]");
  if (!startRow || startRow !== endRow) return null;
  if (startRow.dataset.swipeReplySide !== "incoming") return null;

  const messageId = startRow.dataset.swipeReplyId;
  if (!messageId) return null;

  const text = selection.toString().trim();
  if (!text) return null;

  const rect = range.getBoundingClientRect();
  const fallback = range.getClientRects().item(0);
  const box = rect.width > 0 || rect.height > 0 ? rect : fallback;
  if (!box || (box.width === 0 && box.height === 0)) return null;

  return {
    messageId,
    text,
    rect: {
      left: box.left,
      top: box.top,
      right: box.right,
      bottom: box.bottom,
      width: box.width,
      height: box.height,
    },
  };
}
