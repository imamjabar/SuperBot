import type { ConfigStatus } from "@/state/store";
import { desktopCapabilitiesNow } from "./desktop";
import { getDictationEngineChoice } from "./dictation-prefs";
import { fishSpeech, type SpeechBridge } from "./fish-speech";
import { webSpeech } from "./web-speech";
import { whisperSpeech } from "./whisper-speech";

let sessionUsesWhisper = false;
let whisperNoticeShown = false;
let serverWhisperAvailable = false;

export function whisperListeningReady(config: ConfigStatus | null | undefined): boolean {
  return Boolean(config?.tts?.whisper);
}

export function setServerWhisperAvailable(available: boolean): void {
  serverWhisperAvailable = available;
}

export function useServerWhisperForSession(): void {
  sessionUsesWhisper = true;
}

export function consumeWhisperNotice(): boolean {
  if (whisperNoticeShown) return false;
  whisperNoticeShown = true;
  return true;
}

export function resetWhisperSession(): void {
  sessionUsesWhisper = false;
  whisperNoticeShown = false;
  serverWhisperAvailable = false;
}

export function isPlainBrowserHost(capabilities: DesktopCapabilities): boolean {
  return capabilities.host.platform === "other" && !globalThis.window?.ogb?.platform;
}

export function effectiveDictationEngine(
  capabilities: DesktopCapabilities,
  config?: ConfigStatus | null,
): DesktopCapabilities["dictation"]["engine"] {
  const { engine } = capabilities.dictation;
  if (engine === "server-whisper") return "server-whisper";
  const hasWhisper = config !== undefined ? whisperListeningReady(config) : serverWhisperAvailable;
  if (isPlainBrowserHost(capabilities)) {
    const choice = getDictationEngineChoice();
    if (choice === "server-whisper" && hasWhisper) return "server-whisper";
    if (choice === "web-speech" && engine === "web-speech") return "web-speech";
    if (hasWhisper && (engine === "none" || (engine === "web-speech" && sessionUsesWhisper))) {
      return "server-whisper";
    }
  }
  return engine;
}

/** The speech bridge this computer listens through: server Whisper, Fish Audio, browser speech, or the desktop app's helper. */
export function speechBridge(config?: ConfigStatus | null): SpeechBridge | Window["ogb"] {
  const engine = effectiveDictationEngine(desktopCapabilitiesNow(), config);
  if (engine === "server-whisper") return whisperSpeech;
  if (engine === "fish-audio") return fishSpeech;
  if (engine === "web-speech") return webSpeech;
  return globalThis.window?.ogb;
}

export function fishListeningReady(config: ConfigStatus | null | undefined): boolean {
  if (!config) return false;
  const entry = config.savedKeys?.fishAudioKey;
  if (entry) return Boolean(entry.configured);
  return Boolean(config.tts?.provider === "fish" && config.tts.configured);
}

/** Whether speech can be heard here: the engine is there and, through Fish Audio, so is a saved key. */
export function listensHere(capabilities: DesktopCapabilities, config: ConfigStatus | null | undefined): boolean {
  const engine = effectiveDictationEngine(capabilities, config);
  if (engine === "server-whisper") return whisperListeningReady(config);
  return capabilities.dictation.available && (engine !== "fish-audio" || fishListeningReady(config));
}
