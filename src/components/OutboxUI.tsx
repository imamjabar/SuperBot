import { Clock, FileText, Image as ImageIcon, Pencil, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { splitTranscriptAttachments } from "@/lib/composer-attachments";
import { splitTranscriptCitations } from "@/lib/citations";
import { outbox, useOutboxFailed, useOutboxWaiting, type OutboxEntry } from "@/lib/outbox";
import { SIMPLE_BUBBLE_TEXT, SIMPLE_USER_BUBBLE, SIMPLE_USER_BUBBLE_MAX } from "./chat-bubble";

export function OutboxChatRows({
  threadId,
  simple = false,
  bubbleStyle,
}: {
  threadId: string;
  simple?: boolean;
  bubbleStyle?: React.CSSProperties;
}) {
  const entries = useOutboxWaiting(threadId);
  if (entries.length === 0) return null;
  return (
    <>
      {entries.map((entry) => {
        const cited = splitTranscriptCitations(entry.requestText);
        const parsed = splitTranscriptAttachments(cited.display);
        const displayText = parsed.display || entry.text.trim();
        const imageCount = parsed.images.length || entry.attachments.filter((a) => a.kind === "image").length;
        const fileCount = parsed.files.length || entry.attachments.filter((a) => a.kind === "file").length;
        return (
          <div
            key={entry.sendId}
            data-outbox-row={entry.sendId}
            className="flex w-full flex-col items-end opacity-80"
          >
            <div
              className={cn(
                "w-fit whitespace-pre-wrap [overflow-wrap:anywhere] text-ink",
                simple
                  ? cn(SIMPLE_USER_BUBBLE_MAX, SIMPLE_BUBBLE_TEXT, SIMPLE_USER_BUBBLE, bubbleStyle && "user-bubble-colored antialiased")
                  : cn("max-w-[min(var(--chat-bubble-max),var(--chat-bubble-pct))] rounded-2xl bg-bubble-user px-4 py-2.5 text-body leading-relaxed", bubbleStyle && "user-bubble-colored"),
              )}
              style={bubbleStyle}
            >
              {displayText && <div dir="auto" className="chat-text">{displayText}</div>}
              {(imageCount > 0 || fileCount > 0) && (
                <div className={cn("flex flex-wrap gap-1.5 text-micro text-ink-secondary", displayText && "mt-1.5")}>
                  {imageCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-ink/10 px-2 py-0.5">
                      <ImageIcon size={11} aria-hidden="true" />
                      {imageCount}
                    </span>
                  )}
                  {fileCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-ink/10 px-2 py-0.5">
                      <FileText size={11} aria-hidden="true" />
                      {fileCount}
                    </span>
                  )}
                </div>
              )}
            </div>
            <div
              role="status"
              className="mt-1 flex items-center gap-1.5 px-1 text-micro text-ink-tertiary"
            >
              <Clock size={11} aria-hidden="true" className={entry.status === "sending" ? "animate-pulse" : undefined} />
              <span>{t("composer.outbox.waiting")}</span>
              <button
                type="button"
                onClick={() => outbox.remove(entry.sendId)}
                aria-label={t("composer.outbox.cancelAria")}
                className="rounded px-1 py-0.5 text-ink-tertiary hover:bg-raised hover:text-ink"
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}

export function OutboxFailedStrip({
  draftId,
  onRetry,
  onEdit,
}: {
  draftId: string;
  onRetry: (entry: OutboxEntry) => void;
  onEdit: (entry: OutboxEntry) => void;
}) {
  const failedSends = useOutboxFailed(draftId);
  if (failedSends.length === 0) return null;
  return (
    <>
      {failedSends.map((failed) => (
        <div
          key={failed.id}
          data-outbox-failed={failed.sendId}
          className="mb-2 flex items-center gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-small text-danger"
        >
          <span className="min-w-0 flex-1 truncate">
            {t("composer.failed.notSent", {
              text: failed.text.trim() || t("composer.failed.attachment"),
            })}
          </span>
          <button
            type="button"
            onClick={() => onEdit(failed)}
            className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 font-medium hover:bg-danger/10"
          >
            <Pencil size={12} aria-hidden="true" />
            {t("composer.failed.edit")}
          </button>
          <button
            type="button"
            onClick={() => onRetry(failed)}
            className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 font-medium hover:bg-danger/10"
          >
            <RotateCcw size={12} aria-hidden="true" />
            {t("chat.retry")}
          </button>
          <button
            type="button"
            onClick={() => outbox.remove(failed.id)}
            aria-label={t("composer.failed.dismissAria")}
            title={t("composer.failed.dismiss")}
            className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-danger/10"
          >
            <X size={13} strokeWidth={2.5} />
          </button>
        </div>
      ))}
    </>
  );
}
