import type { ConfigStatus } from "@/state/store";
import { desktopCapabilitiesNow } from "./desktop";
import { fishSpeech, type SpeechBridge } from "./fish-speech";
import { webSpeech } from "./web-speech";

/** The speech bridge this computer listens through: the page's own Fish Audio or browser listener, or the desktop app's helper. */
export function speechBridge(): SpeechBridge | Window["ogb"] {
  const { engine } = desktopCapabilitiesNow().dictation;
  return engine === "fish-audio" ? fishSpeech : engine === "web-speech" ? webSpeech : globalThis.window?.ogb;
}

export function fishListeningReady(config: ConfigStatus | null | undefined): boolean {
  if (!config) return false;
  const entry = config.savedKeys?.fishAudioKey;
  if (entry) return Boolean(entry.configured);
  return Boolean(config.tts?.provider === "fish" && config.tts.configured);
}

/** Whether speech can be heard here: the engine is there and, through Fish Audio, so is a saved key. */
export function listensHere(capabilities: DesktopCapabilities, config: ConfigStatus | null | undefined): boolean {
  return capabilities.dictation.available && (capabilities.dictation.engine !== "fish-audio" || fishListeningReady(config));
}
