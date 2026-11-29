import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { emailGateDone } from "@/lib/analytics";
import { myDefaultBot, setWelcomingBot, useViewerEmail } from "@/lib/default-bot";
import { firstReplyPending } from "@/lib/corner-popup";
import { launchDialogShown, markLaunchDialog } from "@/lib/launch-dialogs";
import { welcomeDue, welcomeFinishedThisLaunch, type WelcomeViewer } from "@/lib/onboarding";
import { useStore, type Bot } from "@/state/store";
import { lazyComponent } from "./lazy-component";

const MausBotWelcomeCard = lazyComponent(async () => (await import("./MausBotWelcome")).MausBotWelcomeCard);

/** Once per person and place, never over the first-run welcome or its tour. */
export function mausBotWelcomeDue(input: { bot: Pick<Bot, "welcomed" | "hidden"> | undefined; onboardingDue: boolean; welcomeOpen: boolean; tourOpen: boolean }): boolean {
  return Boolean(input.bot && !input.bot.welcomed && !input.bot.hidden && !input.onboardingDue && !input.welcomeOpen && !input.tourOpen);
}

/** SuperBot's first-launch card is due now (mausBotWelcomeDue), and, like the product-updates
 * question, waits for the first reply (unknown until the bots load), for a launch after the one whose welcome finished, and
 * for a launch the notices queue has not already used. The notices queue asks this too, so the card goes first. */
export function useMausBotWelcomeDue(viewer: WelcomeViewer | null): { bot: Bot | undefined; due: boolean } {
  const { state } = useStore();
  const bot = myDefaultBot(state.bots, useViewerEmail());
  // The app tour runs only when Settings starts it; one never taken does not hold this back.
  const touring = state.tourOpen;
  const onboardingDue = !viewer || welcomeDue(state.config, {
    remoteClient: window.ogb?.remoteClient?.active === true, legacyDone: emailGateDone(), canSave: viewer.canSave,
  });
  const due = Boolean(state.config) && mausBotWelcomeDue({ bot, onboardingDue, welcomeOpen: state.welcomeOpen, tourOpen: touring })
    && firstReplyPending(state) === false && !welcomeFinishedThisLaunch() && launchDialogShown() !== "notices";
  return { bot, due };
}

export function MausBotWelcome({ viewer }: { viewer: WelcomeViewer | null }) {
  const { state } = useStore();
  const { bot, due: ready } = useMausBotWelcomeDue(viewer);
  const [shownFor, setShownFor] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);
  const due = !closed && ready;
  useEffect(() => {
    if (!due || !bot) return;
    markLaunchDialog("mausbot");
    setShownFor(bot.id);
  }, [due, bot]);
  useEffect(() => {
    if (!shownFor || closed) return;
    setWelcomingBot(shownFor);
    return () => setWelcomingBot(null);
  }, [shownFor, closed]);
  const shown = shownFor && !closed ? state.bots.find((candidate) => candidate.id === shownFor) : undefined;
  if (!shown) return null;
  return createPortal(<MausBotWelcomeCard bot={shown} onClose={() => setClosed(true)} />, document.body);
}
