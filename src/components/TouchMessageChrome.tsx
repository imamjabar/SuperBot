import { Reply } from "lucide-react";
import { formatTime } from "@/lib/format-time";

export function TouchReplyIndicator() {
  return (
    <span
      aria-hidden="true"
      data-reply-indicator=""
      className="pointer-events-none hidden items-center justify-center rounded-full border border-hairline/40 bg-card text-ink-secondary shadow-sm"
    >
      <Reply size={14} strokeWidth={2} />
    </span>
  );
}

export function TouchTimeGutter({ at }: { at: number }) {
  return (
    <span
      aria-hidden="true"
      data-touch-time=""
      className="pointer-events-none hidden select-none whitespace-nowrap text-right text-micro tabular-nums text-ink-tertiary"
    >
      {formatTime(at)}
    </span>
  );
}
