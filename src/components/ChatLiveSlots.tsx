import { useEffect, useState, type RefObject } from "react";
import type { CitationAttachment } from "@/lib/citations";
import { useLiveMedia } from "@/lib/live-call-media";
import { useStore, type Bot } from "@/state/store";
import { lazyComponent } from "./lazy-component";

const LazyLiveCallBar = lazyComponent(async () => (await import("./LiveCallBar")).LiveCallBar);
const LazyCitationSelectionToolbar = lazyComponent(
  async () => (await import("./CitationUI")).CitationSelectionToolbar,
);

export const AutomationCaption = lazyComponent(async () => (await import("./RoutineRunCard")).AutomationCaption);
export const RoutineRunRow = lazyComponent(async () => (await import("./RoutineRunCard")).RoutineRunRow);
export const CallRecordRow = lazyComponent(async () => (await import("./CallRecordRow")).CallRecordRow);
export const SentCitations = lazyComponent(async () => (await import("./CitationUI")).SentCitations);
export const VoiceNoteBubble = lazyComponent(async () => (await import("./VoiceNoteBubble")).VoiceNoteBubble);
export const RawMarkdownView = lazyComponent(async () => (await import("./RawMarkdownToggle")).RawMarkdownView);
export const PublishedPageCard = lazyComponent(async () => (await import("./PublishedPageCard")).PublishedPageCard);
export const SetupOffer = lazyComponent(async () => (await import("./SetupOffer")).SetupOffer);
export const SavedStepsChip = lazyComponent(async () => (await import("./SavedStepsChip")).SavedStepsChip);
export const ChatFindBar = lazyComponent(async () => (await import("./ChatFindBar")).ChatFindBar);
export const ConnectorCard = lazyComponent(async () => (await import("./ConnectorCard")).ConnectorCard);
export const SecretRequestCard = lazyComponent(async () => (await import("./SecretRequestCard")).SecretRequestCard);
export const SignInRequestCard = lazyComponent(async () => (await import("./SignInRequestCard")).SignInRequestCard);
export const InboxCardSlot = lazyComponent(async () => (await import("./inbox/InboxCard")).InboxCardSlot);
export const BubbleEditor = lazyComponent(async () => (await import("./BubbleEditor")).BubbleEditor);
export const AttachmentGallery = lazyComponent(async () => (await import("./AttachmentGallery")).AttachmentGallery);
export const BotActivityPicker = lazyComponent(async () => (await import("./TaskPicker")).BotActivityPicker);

export function LiveCallBarSlot({ bot }: { bot: Bot }) {
  const { state } = useStore();
  const media = useLiveMedia();
  if (!state.liveCall && media.phase === "idle") return null;
  return <LazyLiveCallBar bot={bot} />;
}

export function CitationSelectionSlot({
  viewportRef,
  onAdd,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  onAdd: (citation: CitationAttachment) => void;
}) {
  const [engaged, setEngaged] = useState(false);
  useEffect(() => {
    if (engaged) return;
    const onSelect = () => {
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
      const root = viewportRef.current;
      if (root && sel.anchorNode && root.contains(sel.anchorNode)) setEngaged(true);
    };
    document.addEventListener("selectionchange", onSelect);
    return () => document.removeEventListener("selectionchange", onSelect);
  }, [engaged, viewportRef]);
  if (!engaged) return null;
  return <LazyCitationSelectionToolbar viewportRef={viewportRef} onAdd={onAdd} />;
}
