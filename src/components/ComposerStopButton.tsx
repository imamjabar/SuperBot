import { Square } from "lucide-react";
import { cn } from "@/lib/cn";
import type { BotButton } from "@/lib/bot-button";
import { t } from "@/lib/i18n";
import { SIMPLE_CONTROL } from "./composer-simple";

export function ComposerStopButton({ simpleDock, inSlot, look, onStop }: { simpleDock: boolean; inSlot: boolean; look: BotButton; onStop: () => void }) {
  return (
    <button
      onClick={onStop}
      aria-label={t("chat.stopTurn")}
      data-composer-stop={simpleDock ? (inSlot ? "slot" : "beside") : undefined}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full",
        !simpleDock ? "size-8 text-ink-secondary hover:bg-raised hover:text-ink"
          : inSlot ? cn("size-7", look.className)
          : SIMPLE_CONTROL,
      )}
      style={inSlot ? look.style : undefined}
      title={t("chat.stop")}
    >
      <Square size={simpleDock ? 10 : 14} className="fill-current" />
    </button>
  );
}
