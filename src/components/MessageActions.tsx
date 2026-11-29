import { Children, createContext, use, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Ellipsis, Reply, TextCursor, X } from "lucide-react";
import type { Reaction } from "../../shared/reactions";
import { popoverClosesOnKey, usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { cn } from "@/lib/cn";
import { copyText, useCopyFeedback } from "@/lib/copy-text";
import { t } from "@/lib/i18n";
import { StreamingReplyContext } from "@/state/live-reply";
import { MENU_ITEM, MENU_SHEET } from "./menu-recipe";
import { MessageFocusSheet, moveMenuFocus } from "./MessageFocusSheet";
import { extractBubbleText, SelectTextSheet } from "./SelectTextSheet";

export const ACTION_ICON = { size: 17, strokeWidth: 1.5 } as const;

export const messageActionClass =
  "inline-flex size-7 items-center justify-center rounded-full text-ink-tertiary transition-colors hover:bg-ink/10 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent";

export type MessageMenuItem = {
  key: string;
  icon: ReactNode;
  label: string;
  onSelect: () => void;
  title?: string;
  disabled?: boolean;
  /** Offered only while the chat's turn is not running. */
  idleOnly?: boolean;
  /** Greyed out while the chat's turn is running. */
  disabledWhileBusy?: boolean;
};

/** Whether the chat's turn is running, apart from the row values every message reads: a turn starting or ending
 * re-renders only the few rows that show it, not every message. */
export const ChatBusyContext = createContext(false);

export const MESSAGE_ROW = "data-message-row";

const INTERACTIVE = "a, button, input, textarea, select, summary, label, [role=button], [contenteditable=true]";
const OWN_MENU_MEDIA = "img, video, audio";
const OWN_LONG_PRESS = `${INTERACTIVE}, img, video, audio, canvas, pre, [data-reply-table]`;
const LONG_PRESS_MS = 450;
/** On a row carrying it, a touch long-press opens the message menu: styles.css stops the browser's word selection there. */
export const PRESS_MENU = "data-press-menu";

export type MessagePressReact = { mine: string | null; react: (emoji: Reaction) => void };

/** The long-press menu of a message: Reply, Copy and Select text first, then the rest of its "…" menu. */
export type MessagePress = { onReply: () => void; copy: string; react?: MessagePressReact };

function focusVisible(target: EventTarget | null): boolean {
  try {
    return target instanceof Element && target.matches(":focus-visible");
  } catch {
    return false;
  }
}

function applyBusy(list: MessageMenuItem[], busy: boolean): MessageMenuItem[] {
  if (!busy) return list;
  return list.filter((item) => !item.idleOnly).map((item) => (item.disabledWhileBusy ? { ...item, disabled: true } : item));
}

export function MessageActions({
  side,
  forceOpen = false,
  className,
  menu: items = [],
  contextItems = [],
  press: pressActions,
  children,
}: {
  side: "user" | "bot";
  forceOpen?: boolean;
  className?: string;
  menu?: MessageMenuItem[];
  /** Added before `menu` when a right-click on the bubble opens it, for the actions that are inline buttons otherwise. */
  contextItems?: MessageMenuItem[];
  press?: MessagePress;
  children?: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLElement | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState<false | "more" | "press">(false);
  const [pointAt, setPointAt] = useState<{ x: number; y: number; clientX: number; clientY: number } | null>(null);
  const [selectText, setSelectText] = useState<string | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const primaryPressItems: MessageMenuItem[] = menuOpen === "press" && pressActions ? [
    { key: "reply", icon: <Reply {...ACTION_ICON} />, label: t("chat.reply"), onSelect: pressActions.onReply },
    ...(pressActions.copy.trim() ? [{ key: "copy", icon: <Copy {...ACTION_ICON} />, label: t("chat.copyMessage"), onSelect: () => { void copyText(pressActions.copy); } }] : []),
    {
      key: "select",
      icon: <TextCursor {...ACTION_ICON} />,
      label: t("chat.selectText"),
      onSelect: () => {
        setTapped(false);
        setSelectText(extractBubbleText(rowRef.current, pressActions.copy));
      },
    },
  ] : [];
  const secondaryPressItems = menuOpen === "press"
    ? items.filter((item) => item.key !== "reply" && item.key !== "copy")
    : [];
  const desktopOffered = pointAt ? [...contextItems, ...items] : items;
  const offered = menuOpen === "press" ? [...primaryPressItems, ...secondaryPressItems] : desktopOffered;
  const pressMenu = Boolean(pressActions);
  // use() may run conditionally: a closed menu has no reason to follow the turn.
  const busy = menuOpen && offered.some((item) => item.idleOnly || item.disabledWhileBusy) ? use(ChatBusyContext) : false;
  const desktopMenu = menuOpen === "more" ? applyBusy(desktopOffered, busy) : desktopOffered;
  const pressSecondary = applyBusy(secondaryPressItems, busy);
  const [hovered, setHovered] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [menuAbove, setMenuAbove] = useState(false);
  const [menuFlipped, setMenuFlipped] = useState(false);
  const mirrored = side === "user";
  const streaming = use(StreamingReplyContext);
  const shown = !streaming && (forceOpen || menuOpen === "more" || hovered || keyboardFocus || tapped);
  // The buttons mount on the row's first hover, focus, tap or right-click; until then the "more" button is the way in.
  const [armed, setArmed] = useState(false);
  if (!armed && (shown || forceOpen)) setArmed(true);
  const drawn = armed || items.length === 0;
  const armedRef = useRef(drawn);
  armedRef.current = drawn;
  const handOff = useRef(false);
  const canPointRef = useRef(false);
  canPointRef.current = !streaming && items.length + contextItems.length > 0;

  useEffect(() => {
    const row = rootRef.current?.closest<HTMLElement>(`[${MESSAGE_ROW}]`) ?? rootRef.current;
    rowRef.current = row;
    if (!row) return;
    if (pressMenu) row.setAttribute(PRESS_MENU, "");
    let press: { x: number; y: number; at: number; timer: ReturnType<typeof setTimeout> } | null = null;
    let menuFromPress = false;
    const enter = (event: PointerEvent) => { if (event.pointerType !== "touch") setHovered(true); };
    const leave = (event: PointerEvent) => { if (event.pointerType !== "touch") setHovered(false); };
    const focusIn = (event: FocusEvent) => {
      if (!armedRef.current) {
        // Tab from above lands on "more" before the buttons ahead of it exist: focus goes on to the first of them.
        const from = event.relatedTarget;
        handOff.current = event.target === moreRef.current && !(from instanceof Node && rootRef.current && rootRef.current.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING);
        setArmed(true);
      }
      setKeyboardFocus(focusVisible(event.target));
    };
    const focusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
      setKeyboardFocus(false);
    };
    const inside = (target: EventTarget | null) => target instanceof Element && Boolean(rootRef.current?.contains(target));
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "touch" || inside(event.target)) return;
      if (press) clearTimeout(press.timer);
      const ownPress = event.target instanceof Element && event.target.closest(OWN_LONG_PRESS);
      const held = () => {
        if (pressMenu && !ownPress) {
          menuFromPress = true;
          returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          setMenuOpen("press");
          return;
        }
        setTapped(true);
      };
      press = { x: event.clientX, y: event.clientY, at: Date.now(), timer: setTimeout(held, LONG_PRESS_MS) };
    };
    const lift = (event: TouchEvent) => {
      if (!menuFromPress) return;
      menuFromPress = false;
      // The click a browser makes from this touch would land on the menu that just opened under the finger.
      event.preventDefault();
    };
    const move = (event: PointerEvent) => {
      if (!press || event.pointerType !== "touch") return;
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
        clearTimeout(press.timer);
        press = null;
      }
    };
    const cancel = () => {
      if (press) clearTimeout(press.timer);
      press = null;
      menuFromPress = false;
    };
    const up = (event: PointerEvent) => {
      if (!press || event.pointerType !== "touch") return;
      clearTimeout(press.timer);
      const quick = Date.now() - press.at < LONG_PRESS_MS;
      press = null;
      if (!quick || (event.target instanceof Element && event.target.closest(INTERACTIVE))) return;
      if (window.getSelection()?.toString()) return;
      setTapped((value) => !value);
    };
    const context = (event: MouseEvent) => {
      if ((event as Partial<PointerEvent>).pointerType === "touch") {
        if (pressMenu && !(event.target instanceof Element && event.target.closest(OWN_LONG_PRESS))) {
          event.preventDefault();
        }
        return;
      }
      if (!canPointRef.current) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest("[data-chat-bubble]") || target.closest(INTERACTIVE) || target.closest(OWN_MENU_MEDIA)) return;
      if (window.getSelection()?.toString().trim()) return;
      const box = rootRef.current?.getBoundingClientRect();
      if (!box) return;
      event.preventDefault();
      setPointAt({ x: event.clientX - box.left, y: event.clientY - box.top, clientX: event.clientX, clientY: event.clientY });
      setMenuOpen("more");
    };
    row.addEventListener("pointerenter", enter);
    row.addEventListener("pointerleave", leave);
    row.addEventListener("focusin", focusIn);
    row.addEventListener("focusout", focusOut);
    row.addEventListener("pointerdown", down);
    row.addEventListener("pointermove", move);
    row.addEventListener("pointerup", up);
    row.addEventListener("pointercancel", cancel);
    row.addEventListener("contextmenu", context);
    row.addEventListener("touchend", lift, { passive: false });
    return () => {
      if (press) clearTimeout(press.timer);
      row.removeAttribute(PRESS_MENU);
      row.removeEventListener("touchend", lift);
      row.removeEventListener("pointerenter", enter);
      row.removeEventListener("pointerleave", leave);
      row.removeEventListener("focusin", focusIn);
      row.removeEventListener("focusout", focusOut);
      row.removeEventListener("pointerdown", down);
      row.removeEventListener("pointermove", move);
      row.removeEventListener("pointerup", up);
      row.removeEventListener("pointercancel", cancel);
      row.removeEventListener("contextmenu", context);
    };
  }, [pressMenu]);

  useLayoutEffect(() => {
    if (!drawn || !handOff.current) return;
    handOff.current = false;
    rootRef.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [drawn]);

  usePopoverDismiss(tapped && !menuOpen, rowRef, () => setTapped(false));
  usePopoverDismiss(menuOpen === "more", rootRef, () => {
    setMenuOpen(false);
    if (rootRef.current?.contains(document.activeElement)) moreRef.current?.focus();
  });

  useLayoutEffect(() => {
    if (menuOpen !== "more") return;
    const menuBox = menuRef.current?.getBoundingClientRect();
    if (pointAt && menuBox) {
      setMenuAbove(pointAt.clientY + menuBox.height > window.innerHeight - 8 && pointAt.clientY - menuBox.height > 8);
      setMenuFlipped(pointAt.clientX + menuBox.width > window.innerWidth - 8 && pointAt.clientX - menuBox.width >= 8);
      menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
      return;
    }
    const more = (moreRef.current ?? rootRef.current)?.getBoundingClientRect();
    if (menuBox && more) setMenuAbove(more.bottom + 4 + menuBox.height > window.innerHeight - 8 && more.top - 4 - menuBox.height > 8);
    const rowBox = rootRef.current?.getBoundingClientRect();
    if (menuBox && rowBox) {
      const rtl = getComputedStyle(rootRef.current!).direction === "rtl";
      const fitsRight = rowBox.left + menuBox.width <= window.innerWidth - 8;
      const fitsLeft = rowBox.right - menuBox.width >= 8;
      const fitsStart = rtl ? fitsLeft : fitsRight;
      const fitsEnd = rtl ? fitsRight : fitsLeft;
      setMenuFlipped(mirrored ? !fitsEnd && fitsStart : !fitsStart && fitsEnd);
    }
    menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
  }, [menuOpen, pointAt]);

  return (
    <div
      ref={rootRef}
      className={cn(
        "relative flex items-center gap-0.5 self-end pb-0.5 transition-opacity duration-150",
        "max-sm:absolute max-sm:top-full max-sm:z-10 max-sm:-mt-1 max-sm:rounded-full max-sm:bg-menu max-sm:p-0.5 max-sm:shadow-lg",
        mirrored ? "flex-row-reverse max-sm:end-0" : "max-sm:start-0",
        shown ? "opacity-100" : "pointer-events-none opacity-0",
        className,
      )}
      data-testid="message-actions"
      inert={streaming || undefined}
      data-shown={shown ? "true" : undefined}
      onKeyDown={(event) => {
        if (menuOpen || forceOpen || !popoverClosesOnKey(event.nativeEvent) || !keyboardFocus) return;
        event.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
      }}
    >
      {drawn ? children : Children.toArray(children).map((_, index) => <span key={index} aria-hidden="true" className="size-7 shrink-0" />)}
      {items.length > 0 && (
        <button
          ref={moreRef}
          type="button"
          onClick={() => {
            setPointAt(null);
            setMenuOpen((value) => value === "more" ? false : "more");
          }}
          aria-label={t("chat.messageActions")}
          title={t("chat.messageActions")}
          aria-haspopup="menu"
          aria-expanded={menuOpen === "more"}
          aria-controls={menuOpen === "more" ? menuId : undefined}
          className={cn(messageActionClass, menuOpen === "more" && "bg-ink/10 text-ink")}
        >
          {drawn && <Ellipsis {...ACTION_ICON} aria-hidden="true" />}
        </button>
      )}
      {menuOpen === "more" && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu" data-look="menu"
          aria-label={t("chat.messageActions")}
          onKeyDown={(event) => moveMenuFocus(menuRef.current, event, () => setMenuOpen(false))}
          style={pointAt ? { left: pointAt.x, top: pointAt.y, translate: `${menuFlipped ? "-100%" : "0"} ${menuAbove ? "-100%" : "0"}` } : undefined}
          className={cn(
            "absolute z-40 min-w-52 max-w-[calc(100vw-2rem)] overflow-hidden", MENU_SHEET,
            !pointAt && (menuAbove ? "bottom-full mb-1" : "top-full mt-1"),
            !pointAt && (mirrored !== menuFlipped ? "end-0" : "start-0"),
          )}
        >
          {desktopMenu.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.title}
              onClick={() => {
                setMenuOpen(false);
                item.onSelect();
                moreRef.current?.focus();
              }}
              className={cn(MENU_ITEM, "text-start text-ink hover:bg-menu-hover focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60")}
            >
              <span className="flex size-4 shrink-0 items-center justify-center text-ink-secondary [&>svg]:size-4" aria-hidden="true">{item.icon}</span>
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </button>
          ))}
        </div>
      )}
      {menuOpen === "press" && typeof document !== "undefined" && createPortal(
        <MessageFocusSheet
          row={rowRef.current}
          side={side}
          primaryItems={primaryPressItems}
          secondaryItems={pressSecondary}
          react={pressActions?.react}
          onClose={() => setMenuOpen(false)}
        />,
        document.body,
      )}
      {selectText !== null && typeof document !== "undefined" && createPortal(
        <SelectTextSheet
          text={selectText}
          returnFocus={returnFocusRef.current && returnFocusRef.current !== document.body ? returnFocusRef.current : moreRef.current}
          onClose={() => setSelectText(null)}
        />,
        document.body,
      )}
    </div>
  );
}

export function ReplyAction({ onReply }: { onReply: () => void }) {
  return (
    <button type="button" onClick={onReply} aria-label={t("chat.replyToMessage")} title={t("chat.reply")} className={messageActionClass}>
      <Reply {...ACTION_ICON} aria-hidden="true" />
    </button>
  );
}

export function CopyButton({ text, className }: { text: string; className?: string }) {
  const { state, copy } = useCopyFeedback(text);
  const label = t(state === "copied" ? "chat.copyMessageDone" : state === "failed" ? "chat.copyMessageFailed" : "chat.copyMessage");
  return (
    <button
      onClick={copy}
      aria-label={label}
      title={label}
      className={cn(
        "rounded-md p-1.5 text-ink-secondary opacity-0 transition-opacity hover:bg-raised hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 touch:opacity-100",
        state !== "idle" && "opacity-100",
        className,
      )}
    >
      {state === "copied" ? <Check {...ACTION_ICON} className="text-success" /> : state === "failed" ? <X {...ACTION_ICON} className="text-danger" /> : <Copy {...ACTION_ICON} />}
    </button>
  );
}
