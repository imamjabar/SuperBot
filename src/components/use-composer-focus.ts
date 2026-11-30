import { useCallback, useEffect, useRef, type RefObject } from "react";
import { composerShouldRefocus, composerTakesFocusOnOpen, replyTargetTakesFocus } from "@/lib/composer-attachments";

const TOUCH_SCREEN = "(hover: none) and (pointer: coarse)";

function focusAtEnd(input: HTMLTextAreaElement | null) {
  if (!input || input.disabled || !composerTakesFocusOnOpen(document.activeElement, input)) return;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

export function useComposerFocus(inputRef: RefObject<HTMLTextAreaElement | null>, caret: number, replyToId: string | null) {
  const caretRef = useRef(0);
  caretRef.current = caret;
  const escapeBlurs = useRef(0);
  const refocusInput = useCallback((escapesBefore: number) => {
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (escapeBlurs.current !== escapesBefore || !input || input.disabled || !composerShouldRefocus(document.activeElement, input)) return;
      const at = Math.min(caretRef.current, input.value.length);
      input.focus();
      input.setSelectionRange(at, at);
    });
  }, [inputRef]);
  // Touch screens are skipped: focusing there pops the on-screen keyboard over the conversation.
  useEffect(() => {
    if (window.matchMedia?.(TOUCH_SCREEN).matches) return;
    const frame = requestAnimationFrame(() => focusAtEnd(inputRef.current));
    return () => cancelAnimationFrame(frame);
  }, [inputRef]);
  const focusedReplyRef = useRef(replyToId);
  useEffect(() => {
    const previous = focusedReplyRef.current;
    focusedReplyRef.current = replyToId;
    if (!replyTargetTakesFocus(previous, replyToId)) return;
    if (window.matchMedia?.(TOUCH_SCREEN).matches) return;
    const frame = requestAnimationFrame(() => focusAtEnd(inputRef.current));
    return () => cancelAnimationFrame(frame);
  }, [replyToId, inputRef]);
  return { escapeBlurs, refocusInput };
}
