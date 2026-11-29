// The browser's own speech recognizer, for the web page where neither the Mac helper nor Fish Audio listens. Chrome sends
// the audio to Google's servers and Safari to Apple's; neither lets the page choose the microphone or detect the language,
// so the recognizer listens in the browser's language.
import type { SpeechBridge } from "./fish-speech";
import { t } from "./i18n";

type Line = Parameters<Parameters<SpeechBridge["onSpeechTranscript"]>[0]>[0];
type End = Parameters<Parameters<SpeechBridge["onSpeechEnd"]>[0]>[0];

interface Recognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognizerClass = new () => Recognizer;

function recognizerClass(): RecognizerClass | undefined {
  if (typeof window === "undefined") return undefined;
  const scope = window as unknown as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

export function webSpeechAvailable(): boolean {
  return recognizerClass() !== undefined;
}

const PERMISSION_ERRORS: Record<string, true> = { "not-allowed": true, "service-not-allowed": true, "audio-capture": true };
const QUIET_ERRORS: Record<string, true> = { "no-speech": true, aborted: true };

function createWebSpeech(): SpeechBridge {
  const lines = new Set<(line: Line) => void>();
  const ends = new Set<(info: End) => void>();
  let current: Recognizer | null = null;
  let failure: End | null = null;
  const emitEnd = (info: End) => { for (const cb of ends) cb(info); };

  const start = async (options?: { endpointMs?: number }) => {
    const Recognition = recognizerClass();
    if (!Recognition) throw new Error("speech recognition unavailable");
    current?.abort();
    const recognizer = new Recognition();
    recognizer.lang = navigator.language || "en-US";
    recognizer.continuous = options?.endpointMs === undefined;
    recognizer.interimResults = true;
    failure = null;
    recognizer.onresult = ({ results }) => {
      let text = "";
      let partial = false;
      for (let i = 0; i < results.length; i += 1) {
        text += results[i][0].transcript;
        if (!results[i].isFinal) partial = true;
      }
      const line = { text: text.trim(), partial };
      for (const cb of lines) cb(line);
    };
    recognizer.onerror = ({ error }) => {
      if (QUIET_ERRORS[error]) return;
      failure = PERMISSION_ERRORS[error]
        ? { code: 1, reason: "speech-not-authorized", message: t("composer.dictation.browserPermission") }
        : { code: 1, reason: error, message: t("composer.dictation.failed") };
    };
    recognizer.onend = () => {
      if (current !== recognizer) return;
      current = null;
      emitEnd(failure ?? { code: 0 });
    };
    current = recognizer;
    recognizer.start();
  };

  return {
    speechStart: start,
    speechStop: async () => { current?.stop(); },
    speechFinish: async () => { current?.stop(); },
    onSpeechTranscript: (cb) => { lines.add(cb); return () => { lines.delete(cb); }; },
    onSpeechEnd: (cb) => { ends.add(cb); return () => { ends.delete(cb); }; },
  };
}

export const webSpeech = createWebSpeech();
