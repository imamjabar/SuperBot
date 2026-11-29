import { useEffect, useState } from "react";
import { useStore, type Bot, type Group } from "@/state/store";

const DEFAULT_HINT = "Bots are still working: press ⌘Q again to quit";

export function anyBotWorking(
  bots: readonly Pick<Bot, "activity" | "busy" | "tasks">[],
  groups: readonly Pick<Group, "working" | "tasks">[],
): boolean {
  for (const bot of bots) {
    if (bot.activity === "working" || (bot.activity === undefined && bot.busy === true)) return true;
    if (bot.tasks?.some((task) => task.activity === "working" || (task.activity === undefined && task.busy === true))) {
      return true;
    }
  }
  for (const group of groups) {
    if (group.working === true) return true;
    if (group.tasks?.some((task) => task.working === true)) return true;
  }
  return false;
}

export function QuitGuardPill() {
  const { state } = useStore();
  const working = anyBotWorking(state.bots, state.groups);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    window.ogb?.setBotsWorking?.(working);
  }, [working]);

  useEffect(() => () => {
    window.ogb?.setBotsWorking?.(false);
  }, []);

  useEffect(() => {
    return window.ogb?.onQuitGuardHint?.((next) => {
      setHint(next?.visible ? (next.message || DEFAULT_HINT) : null);
    });
  }, []);

  if (!hint) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-quit-guard-pill
      className="pointer-events-none fixed bottom-6 left-1/2 z-[100] -translate-x-1/2 rounded-full border border-hairline bg-card/95 px-4 py-2 text-body-sm font-medium text-ink shadow-lg backdrop-blur"
    >
      {hint}
    </div>
  );
}
