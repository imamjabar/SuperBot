import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties } from "react";
import { Check, Copy, X } from "lucide-react";
import { popoverClosesOnKey } from "@/hooks/use-popover-dismiss";
import { cn } from "@/lib/cn";
import { useCopyFeedback } from "@/lib/copy-text";
import { t } from "@/lib/i18n";

const SELECTABLE_STYLE = {
  userSelect: "text",
  WebkitUserSelect: "text",
  WebkitTouchCallout: "default",
} as CSSProperties;

/** innerText puts every cell of a table on its own line; a row reads as one line instead. */
function readableText(node: HTMLElement): string {
  if (node instanceof HTMLTableElement) {
    return [...node.rows].map((row) => [...row.cells].map((cell) => (cell.innerText ?? "").trim()).join(" · ")).join("\n");
  }
  if (!node.querySelector("table")) return (node.innerText ?? "").trim();
  return [...node.children]
    .filter((child): child is HTMLElement => child instanceof HTMLElement && !child.hidden)
    .map(readableText)
    .filter(Boolean)
    .join("\n\n");
}

export function extractBubbleText(row: HTMLElement | null, fallback: string): string {
  if (!row) return fallback;
  const all = [...row.querySelectorAll<HTMLElement>("[data-chat-bubble]")];
  const top = all.filter((node) => !all.some((other) => other !== node && other.contains(node)));
  const parts = top.map(readableText).filter(Boolean);
  return parts.length ? parts.join("\n\n") : fallback;
}

export function SelectTextSheet({
  text,
  returnFocus,
  onClose,
}: {
  text: string;
  returnFocus: HTMLElement | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const hintId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const closeHandlerRef = useRef(onClose);
  closeHandlerRef.current = onClose;
  const returnFocusRef = useRef(returnFocus);
  returnFocusRef.current = returnFocus;
  const { state: copyState, copy } = useCopyFeedback(text);

  useLayoutEffect(() => {
    closeRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!popoverClosesOnKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      closeHandlerRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (returnFocusRef.current?.isConnected) returnFocusRef.current.focus();
    };
  }, []);

  const copyLabel = t(
    copyState === "copied" ? "chat.copyMessageDone"
    : copyState === "failed" ? "chat.copyMessageFailed"
    : "chat.copyMessage",
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={hintId}
      data-testid="select-text-sheet"
      className="fixed inset-0 z-[70] flex flex-col bg-app text-ink"
      style={{
        paddingTop: "env(safe-area-inset-top, 0px)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
      }}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline/50 px-4 py-3">
        <h2 id={titleId} className="min-w-0 truncate text-body font-medium text-ink">
          {t("chat.selectText")}
        </h2>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={!text.trim()}
            onClick={copy}
            aria-label={copyLabel}
            className={cn(
              "inline-flex min-h-[40px] items-center gap-1.5 rounded-full px-3 text-body-sm font-medium text-ink transition-colors hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-not-allowed disabled:opacity-50",
              copyState === "copied" && "text-success",
              copyState === "failed" && "text-danger",
            )}
          >
            {copyState === "copied" ? <Check size={16} aria-hidden="true" />
              : copyState === "failed" ? <X size={16} aria-hidden="true" />
              : <Copy size={16} aria-hidden="true" />}
            <span>{copyLabel}</span>
          </button>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            title={t("common.close")}
            className="inline-flex size-10 items-center justify-center rounded-full text-ink-secondary transition-colors hover:bg-raised hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      <p id={hintId} className="shrink-0 border-b border-hairline/30 bg-panel px-5 py-2 text-caption text-ink-secondary">
        {t("chat.selectTextHint")}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div
          dir="auto"
          data-testid="select-text-body"
          className="chat-text select-text whitespace-pre-wrap [overflow-wrap:anywhere] px-5 py-4 text-body leading-relaxed text-ink"
          style={SELECTABLE_STYLE}
        >
          {text}
        </div>
      </div>
    </div>
  );
}
