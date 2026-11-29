import type { RefObject } from "react";
import type { Bot } from "@/state/store";
import { lazyComponent } from "./lazy-component";

const LazyVoiceSetupDialog = lazyComponent(async () => (await import("./VoiceSetupDialogBody")).VoiceSetupDialog);

export function preloadVoiceSetupDialog(): Promise<unknown> {
  return LazyVoiceSetupDialog.preload().catch(() => {});
}

export function VoiceSetupDialog(props: {
  bot: Bot;
  callName: string;
  ready: boolean;
  onClose: () => void;
  onStartCall: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  return <LazyVoiceSetupDialog {...props} />;
}
