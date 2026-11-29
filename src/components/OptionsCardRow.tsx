import type { ReactNode } from "react";
import type { Bot, Message } from "@/state/store";
import { MessageBoundary } from "./MessageBoundary";
import { shouldHideOnboardingCard } from "@/lib/onboarding-card";
import { isQuestionCard } from "@/lib/question-card";
import type { Asker } from "./AskCard";
import { lazyComponent } from "./lazy-component";

const ApprovalCard = lazyComponent(async () => (await import("./ApprovalCard")).ApprovalCard);
const HelperIntro = lazyComponent(async () => (await import("./HelperIntro")).HelperIntro);
const OptionCard = lazyComponent(async () => (await import("./OptionCard")).OptionCard);
const QuestionCard = lazyComponent(async () => (await import("./QuestionCard")).QuestionCard);

export function preloadOptionsCards(): Promise<unknown> {
  return Promise.all([ApprovalCard.preload(), HelperIntro.preload(), OptionCard.preload(), QuestionCard.preload()]);
}

/**
 * Called, not mounted: a quiz that dropped out must come back as null so the transcript draws no row and no day
 * separator.
 */
function typedPast(card: Message, transcript: Message[]): boolean {
  const index = transcript.findIndex((entry) => entry.id === card.id);
  return index >= 0 && transcript.slice(index + 1).some((later) => later.role === "user" && later.kind === "text");
}

export function optionsCardRow({ message: m, transcript, botId, botName, botColor, threadId, asker }: {
  message: Message;
  transcript: Message[];
  botId: string;
  botName: string;
  botColor?: Bot["color"];
  threadId: string;
  /** The bot that asks: this conversation's, or for an inbox's copy the one that asked where it came from. */
  asker?: Asker;
}): ReactNode {
  // SuperBot's follow-up is drawn under its intro (HelperIntro), never as a row of its own.
  if (m.helperFollowup) return null;
  const card = m.helperIntro ? (
    <HelperIntro botId={botId} threadId={threadId} message={m} answered={shouldHideOnboardingCard(m, transcript)}
      followup={transcript.find((entry) => entry.helperFollowup)} />
  ) : isQuestionCard(m.card) ? (
    <QuestionCard threadId={threadId} asker={asker ?? (botColor ? { name: botName, color: botColor } : undefined)} message={m} typedPast={typedPast(m, transcript)} />
  ) : m.card?.requestId && m.card.tool ? (
    <ApprovalCard bot={{ name: botName }} message={m} threadId={threadId} />
  ) : shouldHideOnboardingCard(m, transcript) ? null : (
    <OptionCard botId={botId} threadId={threadId} message={m} />
  );
  if (!card) return null;
  return (
    <MessageBoundary fallbackText={m.card?.subtitle || m.card?.title || ""}>
      {card}
    </MessageBoundary>
  );
}
