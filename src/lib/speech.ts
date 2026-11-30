import { DEEPSEEK_RECORDING_MAX_MS } from "../../shared/deepseek-voice";
import { keyEntry, savedState } from "@/components/keys/key-catalog";
import type { LocaleKey } from "@/locales";
import type { ConfigStatus } from "@/state/store";
import { desktopCapabilitiesNow } from "./desktop";
import { getDictationEngineChoice } from "./dictation-prefs";
import { fishSpeech, type SpeechBridge } from "./fish-speech";
import { webSpeech } from "./web-speech";
import { whisperSpeech } from "./whisper-speech";

let sessionUsesWhisper = false;
let whisperNoticeShown = false;
let serverWhisperAvailable = false;

/** Quiet after speech that ends the person's turn in a call, through the Mac's helper or Fish Audio alike: long enough
 * for a short thinking pause mid-sentence. */
export const CALL_ENDPOINT_MS = 1_700;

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
  return (capabilities.host?.platform ?? "other") === "other" && !globalThis.window?.ogb?.platform;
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

const deepseekSpeech: SpeechBridge = {
  ...fishSpeech,
  speechStart: (options) => fishSpeech.speechStart({ ...options, maxMs: DEEPSEEK_RECORDING_MAX_MS }),
};

/** DeepSeek voice also hears through DeepSeek, on every computer that can listen at all. */
const deepseekHears = (config: ConfigStatus | null | undefined) => config?.tts?.provider === "deepseek";

/** The person's own ElevenLabs key is saved (not the plan's included voice). */
export function ownElevenLabsKey(config: ConfigStatus | null | undefined): boolean {
  const eleven = savedState(keyEntry("elevenlabs"), config);
  return eleven.configured && !eleven.included;
}

/** The person chose to be heard through their own ElevenLabs key (Scribe), on every computer, the Mac included. */
export const scribeChosen = (config: ConfigStatus | null | undefined) =>
  config?.tts?.hearWith === "elevenlabs" && ownElevenLabsKey(config);

/** The page records and the server hears, rather than the desktop app's own helper. */
export const pageRecords = (capabilities: DesktopCapabilities) => capabilities.dictation.engine === "fish-audio";

function serverHears(capabilities: DesktopCapabilities, config: ConfigStatus | null | undefined): boolean {
  const engine = effectiveDictationEngine(capabilities, config);
  if (engine === "server-whisper" || engine === "web-speech") return false;
  return pageRecords(capabilities)
    || (capabilities.dictation.available && (deepseekHears(config) || scribeChosen(config)));
}

/** The speech bridge this computer listens through: server Whisper, browser speech, the page's own recorder (DeepSeek,
 * ElevenLabs Scribe or Fish Audio), or the desktop app's helper. */
export function speechBridge(config?: ConfigStatus | null): SpeechBridge | Window["ogb"] {
  const capabilities = desktopCapabilitiesNow();
  const engine = effectiveDictationEngine(capabilities, config);
  if (engine === "server-whisper") return whisperSpeech;
  if (engine === "web-speech") return webSpeech;
  if (capabilities.dictation.available && scribeChosen(config)) return fishSpeech;
  if (capabilities.dictation.available && deepseekHears(config)) return deepseekSpeech;
  return engine === "fish-audio" ? fishSpeech : globalThis.window?.ogb;
}

/** The page's recorder hears a clip only at its end, so stopping the mic must finish it. */
export const recordsClips = (bridge: SpeechBridge | Window["ogb"]) =>
  bridge === fishSpeech || bridge === deepseekSpeech || bridge === whisperSpeech;

/** Stops whichever bridge is listening, for a caller that cannot know which one started. */
export function stopListening(): void {
  void fishSpeech.speechStop();
  void whisperSpeech.speechStop();
  void webSpeech.speechStop();
  void globalThis.window?.ogb?.speechStop?.();
}

/** A key the server listens with: DeepSeek while it is the voice; otherwise Fish Audio, or the person's own ElevenLabs
 * key (not the plan's included voice). */
export function fishListeningReady(config: ConfigStatus | null | undefined): boolean {
  if (scribeChosen(config)) return true;
  if (deepseekHears(config)) return savedState(keyEntry("deepseek"), config).configured;
  if (savedState(keyEntry("fishAudio"), config).configured) return true;
  return ownElevenLabsKey(config);
}

/** The key this computer still needs before the server can hear it, if any. */
export function missingListenKey(
  capabilities: DesktopCapabilities,
  config: ConfigStatus | null | undefined,
): "fish" | "deepseek" | null {
  if (!serverHears(capabilities, config) || fishListeningReady(config)) return null;
  return deepseekHears(config) ? "deepseek" : "fish";
}

/** Whether speech can be heard here: the engine is there and, through the server, so is a saved key. */
export function listensHere(capabilities: DesktopCapabilities, config: ConfigStatus | null | undefined): boolean {
  if (effectiveDictationEngine(capabilities, config) === "server-whisper") return whisperListeningReady(config);
  return capabilities.dictation.available && missingListenKey(capabilities, config) === null;
}

/** The note a call shows when the desktop helper stops listening with an error. */
export function callSpeechEndNote(reason: string | undefined): LocaleKey {
  switch (reason) {
    case "helper-build-failed": return "call.turns.helperBuildFailed";
    case "dictation-disabled": return "composer.dictation.disabled";
    case "speech-not-authorized": return "call.turns.speechNotAuthorized";
    case "speech-language-missing": return "call.turns.languageMissing";
    default: return "composer.dictation.failed";
  }
}
