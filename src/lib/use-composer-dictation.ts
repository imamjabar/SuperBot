import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDesktopCapabilities } from "@/components/DesktopCapabilities";
import { withOpenSettings } from "@/components/OpenSystemSettings";
import { useStoreSelector } from "@/state/store-select";
import { getDictationEngineChoice, useDictationPrefs } from "./dictation-prefs";
import { t } from "./i18n";
import type { SpeechPhase } from "./fish-speech";
import {
  consumeWhisperNotice,
  effectiveDictationEngine,
  isPlainBrowserHost,
  listensHere,
  recordsClips,
  setServerWhisperAvailable,
  speechBridge,
  useServerWhisperForSession,
  whisperListeningReady,
} from "./speech";
import { webSpeech } from "./web-speech";

export function useComposerDictation({ draftId, text, onText }: {
  draftId: string;
  text: string;
  onText: (text: string) => void;
}) {
  const { capabilities } = useDesktopCapabilities();
  const config = useStoreSelector((state) => state.config);
  useDictationPrefs();
  const hasWhisper = whisperListeningReady(config);
  setServerWhisperAvailable(hasWhisper);
  const ready = listensHere(capabilities, config);
  const engine = effectiveDictationEngine(capabilities, config);
  const showMicMenu = (isPlainBrowserHost(capabilities) && hasWhisper) || engine === "server-whisper";
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [levelSource, setLevelSource] = useState<{ read: () => number } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [speechError, setSpeechError] = useState<ReactNode>(null);
  const [speechNotice, setSpeechNotice] = useState<ReactNode>(null);
  const configRef = useRef(config);
  configRef.current = config;
  const draft = useRef({ id: draftId, text });
  draft.current = { id: draftId, text };
  const session = useRef({ draftId: "", base: "" });
  const cancelSessionRef = useRef<(() => void) | null>(null);
  // Clip bridges (Fish Audio, DeepSeek, Whisper) hear the clip only at its end, so finishing must upload it.
  const finishSessionRef = useRef<(() => void) | null>(null);
  const stop = useCallback(() => {
    cancelSessionRef.current?.();
    setRecording(false);
    setStarting(false);
    setTranscribing(false);
    setLiveTranscript("");
    setLevelSource(null);
  }, []);
  const cancel = useCallback(() => {
    cancelSessionRef.current?.();
    if (session.current.draftId === draft.current.id && draft.current.text !== session.current.base) {
      draft.current.text = session.current.base;
      onText(session.current.base);
    }
    setRecording(false);
    setStarting(false);
    setTranscribing(false);
    setLiveTranscript("");
    setLevelSource(null);
  }, [onText]);

  useEffect(() => {
    if (!recording) return;
    // Chosen once per recording, so a voice change mid-recording cannot stop or insert through another bridge.
    const bridge = speechBridge(configRef.current);
    if (!bridge || session.current.draftId !== draftId) {
      setRecording(false);
      setStarting(false);
      setTranscribing(false);
      setLiveTranscript("");
      setLevelSource(null);
      return;
    }
    setSpeechError(null);
    setLiveTranscript("");
    const getLevel = "getLevel" in bridge && typeof bridge.getLevel === "function" ? bridge.getLevel as () => number : null;
    setLevelSource(getLevel ? { read: () => getLevel.call(bridge) } : null);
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
      setLiveTranscript("");
      setLevelSource(null);
    };
    cancelSessionRef.current = cancelSession;
    finishSessionRef.current = recordsClips(bridge) ? () => void bridge.speechFinish?.() : null;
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
      setLiveTranscript(line.text.trim());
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
      setLiveTranscript("");
      setLevelSource(null);
      if (code === 2) {
        setSpeechError(t("composer.dictation.macOnly"));
      } else if (code === 1) {
        // A refused permission comes with a way to the pane that grants it.
        setSpeechError(message ?? (reason === "speech-not-authorized" ? withOpenSettings(t("composer.dictation.permission"), "speech")
          : t(reason === "dictation-disabled" ? "composer.dictation.disabled"
            : reason === "speech-language-missing" ? "composer.dictation.languageMissing" : "composer.dictation.failed")));
      }
    });
    void bridge.speechStart().catch(() => {
      if (!active) return;
      cancelSession();
      setSpeechError(t("composer.dictation.failed"));
    });
    return () => {
      if (cancelSessionRef.current === cancelSession) cancelSessionRef.current = null;
      finishSessionRef.current = null;
      setLevelSource(null);
      offPhase?.();
      offTranscript();
      offEnd();
      if (active) {
        active = false;
        void bridge.speechStop();
      }
    };
  }, [recording, retryNonce, draftId, onText]);

  const finish = useCallback(() => {
    if (!recording || starting || transcribing) return;
    if (finishSessionRef.current) finishSessionRef.current();
    else stop();
  }, [recording, starting, transcribing, stop]);

  const toggle = () => {
    if (!ready || !speechBridge(config)) {
      setSpeechError(t("composer.dictation.unavailable"));
    } else if (recording) {
      finish();
    } else {
      setSpeechNotice(null);
      setLiveTranscript("");
      session.current = { draftId, base: text };
      setRecording(true);
    }
  };
  return {
    recording,
    starting,
    transcribing,
    liveTranscript,
    readLevel: levelSource?.read,
    ready,
    showMicMenu,
    usingServerWhisper: engine === "server-whisper",
    hasWebSpeech: capabilities.dictation.engine === "web-speech",
    hasWhisper,
    speechError,
    speechNotice,
    toggle,
    stop,
    cancel,
    finish,
  };
}
