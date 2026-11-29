import { useEffect } from "react";
import { Check, Loader2, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { useDictationPrefs } from "@/lib/dictation-prefs";
import { t } from "@/lib/i18n";
import { imeComposing } from "@/lib/send-key";
import { useMediaQuery } from "@/lib/use-media-query";
import { useMicLevelHistory } from "@/lib/use-mic-level";

export const DICTATION_WAVEFORM_BARS = 16;
const MIN_BAR_PX = 3;
const DESKTOP_MAX_BAR_PX = 28;
const COMPACT_MAX_BAR_PX = 22;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function barHeightPx(level: number, compact = false): number {
  const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  const maxPx = compact ? COMPACT_MAX_BAR_PX : DESKTOP_MAX_BAR_PX;
  return Math.round(MIN_BAR_PX + Math.sqrt(clamped) * (maxPx - MIN_BAR_PX));
}

export interface DictationBarProps {
  recording: boolean;
  starting: boolean;
  transcribing: boolean;
  liveTranscript: string;
  readLevel?: () => number;
  compact?: boolean;
  onCancel: () => void;
  onFinish: () => void;
}

export function DictationBar({
  recording,
  starting,
  transcribing,
  liveTranscript,
  readLevel,
  compact = false,
  onCancel,
  onFinish,
}: DictationBarProps) {
  const { deviceId } = useDictationPrefs();
  const reducedMotion = useMediaQuery(REDUCED_MOTION_QUERY);
  const busy = starting || transcribing;
  const listening = recording && !busy;
  const { levels, available } = useMicLevelHistory({
    active: listening,
    bars: DICTATION_WAVEFORM_BARS,
    deviceId,
    readLevel,
    reducedMotion,
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (imeComposing(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
        return;
      }
      if (
        event.key === "Enter" &&
        listening &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !(event.target instanceof HTMLButtonElement)
      ) {
        event.preventDefault();
        onFinish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [listening, onCancel, onFinish]);

  const statusLabel = starting
    ? t("composer.dictation.starting")
    : transcribing
      ? t("composer.dictation.transcribing")
      : liveTranscript || t("composer.placeholder.listening");
  const showingLiveText = listening && Boolean(liveTranscript);
  const buttonSize = compact ? "size-7" : "size-8";

  return (
    <div
      data-dictation-bar
      className={cn(
        "flex min-w-0 flex-1 items-center",
        compact ? "min-h-7 gap-2" : "min-h-8 gap-2.5 px-1",
      )}
    >
      <div
        role="status"
        aria-live="polite"
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2",
          compact ? "text-body-sm leading-5" : "text-body leading-6",
        )}
      >
        {busy && (
          <Loader2
            size={compact ? 14 : 15}
            aria-hidden
            className={cn("shrink-0 text-ink-tertiary", !reducedMotion && "animate-spin")}
          />
        )}
        <span
          dir="auto"
          className={cn(
            "min-w-0 truncate",
            showingLiveText
              ? "text-ink"
              : cn("italic text-ink-tertiary", busy && !reducedMotion && "animate-pulse"),
          )}
        >
          {statusLabel}
        </span>
      </div>

      {listening && (
        available ? (
          <div
            aria-hidden
            data-dictation-waveform
            data-reduced-motion={reducedMotion ? "true" : undefined}
            className={cn(
              "flex shrink-0 items-center",
              compact ? "h-[22px] gap-[3px]" : "h-7 gap-[3px]",
            )}
          >
            {levels.map((level, index) => (
              <span
                key={index}
                data-waveform-bar
                className="w-[3px] rounded-full bg-ink/85"
                style={{ height: `${barHeightPx(level, compact)}px` }}
              />
            ))}
          </div>
        ) : (
          <span
            aria-hidden
            data-dictation-pulse
            data-reduced-motion={reducedMotion ? "true" : undefined}
            className={cn(
              "size-2 shrink-0 rounded-full bg-accent",
              !reducedMotion && "animate-pulse",
            )}
          />
        )
      )}

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onCancel}
          aria-label={t("composer.dictation.cancel")}
          title={t("composer.dictation.cancel")}
          className={cn(
            "flex shrink-0 items-center justify-center rounded-lg border border-hairline/50 text-ink-secondary hover:bg-raised hover:text-ink",
            buttonSize,
          )}
        >
          <X size={15} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          type="button"
          onClick={onFinish}
          disabled={busy}
          aria-label={t("composer.dictation.finish")}
          title={t("composer.dictation.finish")}
          className={cn(
            "flex shrink-0 items-center justify-center rounded-lg bg-ink text-app hover:opacity-90 disabled:opacity-40",
            buttonSize,
          )}
        >
          <Check size={15} strokeWidth={2} aria-hidden />
        </button>
      </div>
    </div>
  );
}
