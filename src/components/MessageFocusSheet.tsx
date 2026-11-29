import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { REACTIONS } from "../../shared/reactions";
import { popoverClosesOnKey } from "@/hooks/use-popover-dismiss";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { reducedMotion } from "@/lib/onboarding";
import { MENU_SEPARATOR } from "./menu-recipe";
import type { MessageMenuItem, MessagePressReact } from "./MessageActions";
import { reactionLabel } from "./Reactions";

export type Rect = { top: number; left: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Point = { top: number; left: number };

export type FocusPlacement = {
  spotlight: Rect;
  sheet: Point;
  bar: Point | null;
  mode: "below" | "above" | "pinned";
};

export type PlaceOptions = {
  side?: "bot" | "user";
  rtl?: boolean;
  safeTop?: number;
  safeBottom?: number;
};

const EDGE = 8;
const GAP = 8;
const PINNED_BOTTOM = 16;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

export function placeFocus(
  bubble: Rect,
  sheet: Size,
  bar: Size | null,
  viewport: Size,
  options: PlaceOptions = {},
): FocusPlacement {
  const { side = "bot", rtl = false, safeTop = 0, safeBottom = 0 } = options;
  const minLeft = EDGE;
  const maxRight = Math.max(EDGE, viewport.width - EDGE);
  const minTop = EDGE + safeTop;
  const maxBottom = Math.max(minTop, viewport.height - EDGE - safeBottom);

  const spotLeft = clamp(bubble.left, minLeft, maxRight);
  const spotRight = clamp(bubble.left + bubble.width, spotLeft, maxRight);
  const spotWidth = Math.max(0, spotRight - spotLeft);

  const rawTop = clamp(bubble.top, minTop, maxBottom);
  const rawBottom = clamp(bubble.top + bubble.height, rawTop, maxBottom);

  const alignEnd = (side === "user") !== rtl;
  const alignX = (width: number) => {
    const ideal = alignEnd ? spotRight - width : spotLeft;
    return clamp(ideal, minLeft, Math.max(minLeft, maxRight - width));
  };

  const sheetLeft = alignX(sheet.width);
  const barLeft = bar ? alignX(bar.width) : 0;

  if (rawBottom + GAP + sheet.height <= maxBottom) {
    const spotlight: Rect = { top: rawTop, left: spotLeft, width: spotWidth, height: Math.max(0, rawBottom - rawTop) };
    return {
      spotlight,
      sheet: { top: rawBottom + GAP, left: sheetLeft },
      bar: bar ? { top: Math.max(minTop, spotlight.top - GAP - bar.height), left: barLeft } : null,
      mode: "below",
    };
  }

  const aboveReserve = bar ? bar.height + GAP : 0;
  if (rawTop - GAP - aboveReserve - sheet.height >= minTop) {
    const spotlight: Rect = { top: rawTop, left: spotLeft, width: spotWidth, height: Math.max(0, rawBottom - rawTop) };
    const barTop = bar ? spotlight.top - GAP - bar.height : 0;
    const sheetTop = bar ? barTop - GAP - sheet.height : spotlight.top - GAP - sheet.height;
    return {
      spotlight,
      sheet: { top: sheetTop, left: sheetLeft },
      bar: bar ? { top: barTop, left: barLeft } : null,
      mode: "above",
    };
  }

  const sheetTop = Math.max(minTop, viewport.height - PINNED_BOTTOM - safeBottom - sheet.height);
  const pinnedBottom = Math.min(rawBottom, Math.max(minTop, sheetTop - GAP));
  const pinnedTop = Math.min(rawTop, pinnedBottom);
  const spotlight: Rect = { top: pinnedTop, left: spotLeft, width: spotWidth, height: Math.max(0, pinnedBottom - pinnedTop) };
  return {
    spotlight,
    sheet: { top: sheetTop, left: sheetLeft },
    bar: bar ? { top: Math.max(minTop, spotlight.top - GAP - bar.height), left: barLeft } : null,
    mode: "pinned",
  };
}

export function moveMenuFocus(
  container: HTMLElement | null,
  event: KeyboardEvent<HTMLElement>,
  onTab?: () => void,
) {
  const items = [...(container?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? [])];
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === "ArrowDown" ? (index < 0 ? 0 : index + 1)
    : event.key === "ArrowUp" ? (index < 0 ? items.length - 1 : index - 1)
    : event.key === "Home" ? 0
    : event.key === "End" ? items.length - 1
    : null;
  if (next === null || !items.length) {
    if (event.key === "Tab") onTab?.();
    return;
  }
  event.preventDefault();
  items[(next + items.length) % items.length]?.focus();
}

/** A reply drawn without a bubble background would touch the ring. */
const HALO = 8;
function measureBubble(row: HTMLElement | null): Rect {
  if (!row) return { top: EDGE, left: EDGE, width: 0, height: 0 };
  const bubbles = [...row.querySelectorAll<HTMLElement>("[data-chat-bubble]")];
  const targets = bubbles.length ? bubbles : [row];
  let top = Infinity;
  let left = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const node of targets) {
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0 && targets.length > 1) continue;
    top = Math.min(top, rect.top);
    left = Math.min(left, rect.left);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!Number.isFinite(top)) {
    const rect = row.getBoundingClientRect();
    return { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
  }
  return { top: top - HALO, left: left - HALO, width: Math.max(0, right - left) + 2 * HALO, height: Math.max(0, bottom - top) + 2 * HALO };
}

function findScrollParent(node: HTMLElement | null): HTMLElement | null {
  let current = node?.parentElement ?? null;
  while (current && current !== document.body && current !== document.documentElement) {
    const { overflowY, overflow } = getComputedStyle(current);
    if (/(auto|scroll|overlay)/.test(overflowY || overflow)) return current;
    current = current.parentElement;
  }
  return null;
}

function viewportSize(): Size {
  const vv = window.visualViewport;
  return { width: vv?.width ?? window.innerWidth, height: vv?.height ?? window.innerHeight };
}

export function MessageFocusSheet({
  row,
  side,
  primaryItems,
  secondaryItems,
  react,
  onClose,
}: {
  row: HTMLElement | null;
  side: "bot" | "user";
  primaryItems: readonly MessageMenuItem[];
  secondaryItems: readonly MessageMenuItem[];
  react?: MessagePressReact;
  onClose: () => void;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const noMotion = reducedMotion();
  const [visible, setVisible] = useState(noMotion);
  const [placement, setPlacement] = useState<FocusPlacement>(() =>
    placeFocus(measureBubble(row), { width: 240, height: 0 }, react ? { width: 280, height: 52 } : null, viewportSize(), { side }),
  );

  useEffect(() => {
    try { navigator.vibrate?.(8); } catch {}
  }, []);

  useEffect(() => {
    if (noMotion) return;
    const frame = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(frame);
  }, [noMotion]);

  useEffect(() => {
    const scroller = findScrollParent(row);
    if (!scroller) return;
    const prevOverflow = scroller.style.overflow;
    const prevX = scroller.style.overflowX;
    const prevY = scroller.style.overflowY;
    scroller.style.overflow = "hidden";
    return () => {
      scroller.style.overflow = prevOverflow;
      if (prevX) scroller.style.overflowX = prevX;
      if (prevY) scroller.style.overflowY = prevY;
    };
  }, [row]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!popoverClosesOnKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const hasReact = Boolean(react);

  useLayoutEffect(() => {
    const compute = () => {
      const bubble = measureBubble(row);
      const sheetBox = sheetRef.current?.getBoundingClientRect();
      const barBox = hasReact ? barRef.current?.getBoundingClientRect() : null;
      const overlayStyle = overlayRef.current ? getComputedStyle(overlayRef.current) : null;
      const safeTop = overlayStyle ? parseFloat(overlayStyle.paddingTop) || 0 : 0;
      const safeBottom = overlayStyle ? parseFloat(overlayStyle.paddingBottom) || 0 : 0;
      const rtl = row ? getComputedStyle(row).direction === "rtl" : false;
      setPlacement(placeFocus(
        bubble,
        { width: sheetBox?.width || 240, height: sheetBox?.height || 0 },
        barBox ? { width: barBox.width, height: barBox.height } : null,
        viewportSize(),
        { side, rtl, safeTop, safeBottom },
      ));
    };
    compute();
    window.addEventListener("resize", compute);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", compute);
    return () => {
      window.removeEventListener("resize", compute);
      vv?.removeEventListener("resize", compute);
    };
  }, [row, side, hasReact, primaryItems.length, secondaryItems.length]);

  useLayoutEffect(() => {
    sheetRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus({ preventScroll: true });
  }, []);

  const onBarKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const choices = [...(barRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const index = choices.indexOf(document.activeElement as HTMLButtonElement);
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    const next = event.key === forward ? index + 1 : event.key === back ? index - 1
      : event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 : null;
    if (next === null || !choices.length) return;
    event.preventDefault();
    choices[(next + choices.length) % choices.length]?.focus();
  };

  const renderItem = (item: MessageMenuItem) => (
    <button
      key={item.key}
      type="button"
      role="menuitem"
      disabled={item.disabled}
      title={item.title}
      onClick={() => {
        onClose();
        item.onSelect();
      }}
      className="flex min-h-[44px] w-full shrink-0 items-center gap-3 whitespace-nowrap rounded-xl px-3.5 py-2.5 text-start text-body text-ink hover:bg-menu-hover focus-visible:bg-menu-hover focus-visible:outline-none active:bg-menu-active disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span className="flex size-5 shrink-0 items-center justify-center text-ink-secondary [&>svg]:size-5" aria-hidden="true">{item.icon}</span>
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
    </button>
  );

  return (
    <div
      ref={overlayRef}
      data-testid="message-focus-overlay"
      className={cn(
        "fixed inset-0 z-[60] touch-none overflow-hidden",
        !noMotion && "transition-opacity duration-[120ms] motion-reduce:transition-none",
        visible ? "opacity-100" : "opacity-0",
      )}
      style={{
        paddingTop: "env(safe-area-inset-top, 0px)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
      }}
      onClick={(event) => {
        if (sheetRef.current?.contains(event.target as Node) || barRef.current?.contains(event.target as Node)) return;
        onClose();
      }}
    >
      <div
        aria-hidden="true"
        data-testid="message-focus-spotlight"
        className="pointer-events-none fixed rounded-2xl"
        style={{
          top: placement.spotlight.top,
          left: placement.spotlight.left,
          width: placement.spotlight.width,
          height: placement.spotlight.height,
          boxShadow: "0 0 0 2px var(--color-accent), 0 0 0 200vmax rgb(0 0 0 / 0.6)",
        }}
      />
      {react && placement.bar && (
        <div
          ref={barRef}
          role="toolbar"
          aria-label={t("chat.reactions")}
          onKeyDown={onBarKey}
          className="fixed flex items-center gap-0.5 rounded-full border border-hairline/50 bg-menu p-1 shadow-xl"
          style={{ top: placement.bar.top, left: placement.bar.left }}
        >
          {REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-pressed={react.mine === emoji}
              aria-label={reactionLabel(emoji)}
              title={reactionLabel(emoji)}
              onClick={() => {
                react.react(emoji);
                onClose();
              }}
              className={cn(
                "flex size-11 items-center justify-center rounded-full text-[22px] leading-none transition-transform hover:bg-menu-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus active:scale-95 motion-reduce:transition-none",
                react.mine === emoji && "bg-accent/15 ring-1 ring-accent/50",
              )}
            >
              <span aria-hidden="true">{emoji}</span>
            </button>
          ))}
        </div>
      )}
      <div
        ref={sheetRef}
        role="menu"
        aria-label={t("chat.messageActions")}
        onKeyDown={(event) => moveMenuFocus(sheetRef.current, event, onClose)}
        className="fixed flex max-h-[calc(100dvh-2rem)] min-w-[15rem] max-w-[calc(100vw-1rem)] touch-pan-y flex-col overflow-y-auto rounded-2xl border border-hairline/50 bg-menu p-1.5 shadow-xl [&_svg.lucide]:stroke-[1.5]"
        style={{ top: placement.sheet.top, left: placement.sheet.left }}
      >
        {primaryItems.map(renderItem)}
        {primaryItems.length > 0 && secondaryItems.length > 0 && <div role="separator" className={MENU_SEPARATOR} />}
        {secondaryItems.map(renderItem)}
      </div>
    </div>
  );
}
