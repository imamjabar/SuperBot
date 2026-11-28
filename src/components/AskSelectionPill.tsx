import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { MessageSquareQuote } from "lucide-react";
import { t } from "@/lib/i18n";
import {
  captureBotReplySelection,
  isAskSelectionShortcut,
  placeSelectionPill,
  type BotReplySelection,
  type PillPlacement,
} from "@/lib/selection-ask";

function focusComposerInput(): void {
  requestAnimationFrame(() => {
    const textarea = document.querySelector<HTMLTextAreaElement>('[data-tour="composer"] textarea');
    if (!textarea || textarea.disabled) return;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  });
}

function shortcutHint(): string {
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
  return isMac ? "⌘L" : "Ctrl+L";
}

export function AskSelectionPill({
  viewportRef,
  onAsk,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  onAsk: (messageId: string, selectedText: string) => void;
}) {
  const pillRef = useRef<HTMLButtonElement>(null);
  const [captured, setCaptured] = useState<BotReplySelection | null>(null);
  const [placement, setPlacement] = useState<PillPlacement | null>(null);
  const capturedRef = useRef<BotReplySelection | null>(null);
  capturedRef.current = captured;

  const triggerAsk = useCallback(
    (selection: BotReplySelection) => {
      onAsk(selection.messageId, selection.text);
      window.getSelection()?.removeAllRanges();
      setCaptured(null);
      setPlacement(null);
      focusComposerInput();
    },
    [onAsk],
  );

  useEffect(() => {
    const update = () => {
      const viewport = viewportRef.current;
      if (!viewport) {
        setCaptured(null);
        return;
      }
      const next = captureBotReplySelection(viewport, window.getSelection());
      setCaptured(next);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape" && capturedRef.current) {
        setCaptured(null);
        return;
      }
      if (!isAskSelectionShortcut(event)) return;
      const viewport = viewportRef.current;
      const live = (viewport ? captureBotReplySelection(viewport, window.getSelection()) : null) ?? capturedRef.current;
      if (!live) return;
      event.preventDefault();
      event.stopPropagation();
      triggerAsk(live);
    };

    const viewport = viewportRef.current;
    document.addEventListener("selectionchange", update);
    viewport?.addEventListener("pointerup", update);
    viewport?.addEventListener("keyup", update);
    viewport?.addEventListener("scroll", update, { passive: true });
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("selectionchange", update);
      viewport?.removeEventListener("pointerup", update);
      viewport?.removeEventListener("keyup", update);
      viewport?.removeEventListener("scroll", update);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [viewportRef, triggerAsk]);

  useLayoutEffect(() => {
    if (!captured) {
      setPlacement(null);
      return;
    }
    const position = () => {
      const el = pillRef.current;
      const size = el
        ? { width: el.offsetWidth || 150, height: el.offsetHeight || 32 }
        : { width: 150, height: 32 };
      setPlacement(
        placeSelectionPill(captured.rect, size, {
          width: window.innerWidth,
          height: window.innerHeight,
        }),
      );
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [captured]);

  if (!captured) return null;

  const initial = placement ?? placeSelectionPill(
    captured.rect,
    { width: 150, height: 32 },
    { width: window.innerWidth, height: window.innerHeight },
  );

  return createPortal(
    <button
      ref={pillRef}
      type="button"
      data-ask-selection-pill=""
      data-placement={initial.placement}
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => triggerAsk(captured)}
      className="fixed z-50 flex items-center gap-1.5 rounded-full border border-hairline/50 bg-panel px-3 py-1.5 text-caption font-medium text-ink shadow-lg transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      style={{ left: initial.left, top: initial.top }}
    >
      <MessageSquareQuote size={13} aria-hidden="true" className="shrink-0 text-accent" />
      <span>{t("chat.askAboutThis")}</span>
      <kbd className="hidden rounded bg-ink/[0.08] px-1 py-0.5 font-sans text-[10px] text-ink-tertiary sm:inline touch:hidden">
        {shortcutHint()}
      </kbd>
    </button>,
    document.body,
  );
}
