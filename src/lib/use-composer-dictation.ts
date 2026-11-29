import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDesktopCapabilities } from "@/components/DesktopCapabilities";
import { withOpenSettings } from "@/components/OpenSystemSettings";
import { useStore } from "@/state/store";
import { getDictationEngineChoice, useDictationPrefs } from "./dictation-prefs";
import { t } from "./i18n";
import { fishSpeech, type SpeechPhase } from "./fish-speech";
import {
  consumeWhisperNotice,
  effectiveDictationEngine,
  isPlainBrowserHost,
  listensHere,
  setServerWhisperAvailable,
  speechBridge,
  useServerWhisperForSession,
  whisperListeningReady,
} from "./speech";
import { webSpeech } from "./web-speech";
import { whisperSpeech } from "./whisper-speech";

export function useComposerDictation({ draftId, text, onText }: {
  draftId: string;
  text: string;
  onText: (text: string) => void;
}) {
  const { capabilities } = useDesktopCapabilities();
  const config = useStore().state.config;
  useDictationPrefs();
  const hasWhisper = whisperListeningReady(config);
  setServerWhisperAvailable(hasWhisper);
  const ready = listensHere(capabilities, config);
  const engine = effectiveDictationEngine(capabilities, config);
  const showMicMenu = (isPlainBrowserHost(capabilities) && hasWhisper) || engine === "server-whisper";
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [speechError, setSpeechError] = useState<ReactNode>(null);
  const [speechNotice, setSpeechNotice] = useState<ReactNode>(null);
  const configRef = useRef(config);
  configRef.current = config;
  const draft = useRef({ id: draftId, text });
  draft.current = { id: draftId, text };
  const session = useRef({ draftId: "", base: "" });
  const cancel = useRef<(() => void) | null>(null);
  // Upload bridges (Fish Audio and Whisper) hear the clip only at its end, so stopping the mic must finish it.
  const finish = useRef<(() => void) | null>(null);
  const stop = useCallback(() => {
    cancel.current?.();
    setRecording(false);
    setStarting(false);
    setTranscribing(false);
  }, []);

  useEffect(() => {
    if (!recording) return;
    const bridge = speechBridge(configRef.current);
    if (!bridge || session.current.draftId !== draftId) {
      setRecording(false);
      setStarting(false);
      setTranscribing(false);
      return;
    }
    setSpeechError(null);
    const base = session.current.base;
    let lastText = base;
    let active = true;
    const cancelSession = () => {
      if (!active) return;
      active = false;
      void bridge.speechStop();
      setRecording(false);
      setStarting(false);
      setTranscribing(false);
    };
    cancel.current = cancelSession;
    const isUploadBridge = bridge === fishSpeech || bridge === whisperSpeech;
    finish.current = isUploadBridge ? () => void bridge.speechFinish?.() : null;
    const offPhase =
      "onSpeechPhase" in bridge && typeof bridge.onSpeechPhase === "function"
        ? bridge.onSpeechPhase((phase: SpeechPhase) => {
            if (!active) return;
            setStarting(phase === "starting");
            setTranscribing(phase === "transcribing");
          })
        : null;
    const offTranscript = bridge.onSpeechTranscript((line) => {
      if (!active || draft.current.id !== draftId) return;
      if (draft.current.text !== lastText) {
        cancelSession();
        return;
      }
      if (typeof line.text !== "string" || !line.text.trim()) return;
      lastText = base ? `${base}${/\s$/.test(base) ? "" : " "}${line.text}` : line.text;
      draft.current.text = lastText;
      onText(lastText);
    });
    const offEnd = bridge.onSpeechEnd(({ code, reason, message }) => {
      if (!active || draft.current.id !== draftId) return;
      if (
        code === 1 &&
        bridge === webSpeech &&
        (reason === "network" || reason === "service-not-allowed") &&
        getDictationEngineChoice() === "auto" &&
        whisperListeningReady(configRef.current)
      ) {
        active = false;
        useServerWhisperForSession();
        if (consumeWhisperNotice()) setSpeechNotice(t("composer.dictation.usingWhisper"));
        setRetryNonce((n) => n + 1);
        return;
      }
      active = false;
      setRecording(false);
      setStarting(false);
      setTranscribing(false);
      if (code === 2) {
        setSpeechError(t("composer.dictation.macOnly"));
      } else if (code === 1) {
        // A refused permission comes with a way to the pane that grants it.
        setSpeechError(message ?? (reason === "speech-not-authorized" ? withOpenSettings(t("composer.dictation.permission"), "speech")
          : t(reason === "dictation-disabled" ? "composer.dictation.disabled" : "composer.dictation.failed")));
      }
    });
    void bridge.speechStart().catch(() => {
      if (!active) return;
      cancelSession();
      setSpeechError(t("composer.dictation.failed"));
    });
    return () => {
      if (cancel.current === cancelSession) cancel.current = null;
      finish.current = null;
      offPhase?.();
      offTranscript();
      offEnd();
      if (active) {
        active = false;
        void bridge.speechStop();
      }
    };
  }, [recording, retryNonce, draftId, onText]);

  const toggle = () => {
    if (!ready || !speechBridge(config)) {
      setSpeechError(t("composer.dictation.unavailable"));
    } else if (recording) {
      if (starting || transcribing) return;
      if (finish.current) finish.current();
      else stop();
    } else {
      setSpeechNotice(null);
      session.current = { draftId, base: text };
      setRecording(true);
    }
  };
  return {
    recording,
    starting,
    transcribing,
    ready,
    showMicMenu,
    usingServerWhisper: engine === "server-whisper",
    hasWebSpeech: capabilities.dictation.engine === "web-speech",
    hasWhisper,
    speechError,
    speechNotice,
    toggle,
    stop,
  };
}
