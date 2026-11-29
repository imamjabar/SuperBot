// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigStatus } from "@/state/store";
import { encodeWav, SAMPLE_RATE, type SpeechPhase } from "./audio-recorder-speech";
import { t } from "./i18n";

const fixture = vi.hoisted(() => ({
  config: { tts: { whisper: true } } as unknown as ConfigStatus | null,
  dictation: { available: true, engine: "web-speech", onDevice: false } as DesktopCapabilities["dictation"],
}));

const mockWeb = vi.hoisted(() => {
  const listeners = { line: undefined as undefined | ((line: unknown) => void), end: undefined as undefined | ((info: unknown) => void) };
  return {
    listeners,
    speechStart: vi.fn(async () => {}),
    speechStop: vi.fn(async () => {}),
    speechFinish: vi.fn(async () => {}),
    onSpeechTranscript: (cb: (line: unknown) => void) => { listeners.line = cb; return () => {}; },
    onSpeechEnd: (cb: (info: unknown) => void) => { listeners.end = cb; return () => {}; },
  };
});

const mockWhisper = vi.hoisted(() => {
  const listeners = {
    line: undefined as undefined | ((line: unknown) => void),
    end: undefined as undefined | ((info: unknown) => void),
    phase: undefined as undefined | ((phase: SpeechPhase) => void),
  };
  return {
    listeners,
    speechStart: vi.fn(async () => {}),
    speechStop: vi.fn(async () => {}),
    speechFinish: vi.fn(async () => { listeners.phase?.("transcribing"); }),
    onSpeechTranscript: (cb: (line: unknown) => void) => { listeners.line = cb; return () => {}; },
    onSpeechEnd: (cb: (info: unknown) => void) => { listeners.end = cb; return () => {}; },
    onSpeechPhase: (cb: (phase: SpeechPhase) => void) => { listeners.phase = cb; return () => {}; },
  };
});

vi.mock("./web-speech", () => ({ webSpeech: mockWeb, webSpeechAvailable: () => true }));
vi.mock("./whisper-speech", () => ({ whisperSpeech: mockWhisper }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { config: fixture.config } }) }));
vi.mock("@/components/DesktopCapabilities", async () => {
  const { initialDesktopCapabilities } = await import("./desktop");
  return {
    useDesktopCapabilities: () => ({
      capabilities: { ...initialDesktopCapabilities(), dictation: fixture.dictation },
      ready: true,
    }),
  };
});

import { cacheDesktopCapabilities, initialDesktopCapabilities } from "./desktop";
import { setDictationEngineChoice } from "./dictation-prefs";
import { listensHere, resetWhisperSession, speechBridge } from "./speech";
import { useComposerDictation } from "./use-composer-dictation";

type Dictation = ReturnType<typeof useComposerDictation>;

describe("server Whisper dictation bridge", () => {
  let root: Root;
  let container: HTMLDivElement;
  let dictation: Dictation;
  let typed: string[];

  const renderHook = () => {
    const onText = (text: string) => typed.push(text);
    const Probe = () => { dictation = useComposerDictation({ draftId: "d", text: "", onText }); return null; };
    flushSync(() => root.render(createElement(Probe)));
  };

  beforeEach(() => {
    localStorage.clear();
    setDictationEngineChoice("auto");
    resetWhisperSession();
    fixture.config = { tts: { whisper: true } } as unknown as ConfigStatus;
    fixture.dictation = { available: true, engine: "web-speech", onDevice: false };
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation: fixture.dictation });
    typed = [];
    vi.clearAllMocks();
    container = document.createElement("div");
    root = createRoot(container);
    renderHook();
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    localStorage.clear();
    setDictationEngineChoice("auto");
    resetWhisperSession();
    cacheDesktopCapabilities(initialDesktopCapabilities());
  });

  it("writes a valid 16 kHz mono 16-bit PCM WAV header", () => {
    const wav = encodeWav([new Float32Array([0, 0.5, -0.5, 1])], SAMPLE_RATE);
    const view = new DataView(wav.buffer);
    const fourcc = (offset: number) => String.fromCharCode(...wav.slice(offset, offset + 4));
    expect(fourcc(0)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + 8);
    expect(fourcc(8)).toBe("WAVE");
    expect(fourcc(12)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(fourcc(36)).toBe("data");
    expect(view.getUint32(40, true)).toBe(8);
  });

  it("uses server-whisper directly in a browser without SpeechRecognition when the server has Whisper", () => {
    const noWebSpeech: DesktopCapabilities = {
      ...initialDesktopCapabilities(),
      dictation: { available: false, engine: "none", onDevice: false, reasonCode: "desktop-app-required" },
    };
    cacheDesktopCapabilities(noWebSpeech);
    expect(listensHere(noWebSpeech, fixture.config)).toBe(true);
    expect(speechBridge(fixture.config)).toBe(mockWhisper);
    expect(listensHere(noWebSpeech, null)).toBe(false);
  });

  it("falls back to server-whisper and retries the same press when web-speech ends with network", () => {
    flushSync(() => dictation.toggle());
    expect(mockWeb.speechStart).toHaveBeenCalledOnce();
    expect(mockWhisper.speechStart).not.toHaveBeenCalled();

    flushSync(() => mockWeb.listeners.end!({ code: 1, reason: "network", message: t("composer.dictation.noService") }));
    expect(dictation.recording).toBe(true);
    expect(dictation.speechError).toBeNull();
    expect(dictation.speechNotice).toBe(t("composer.dictation.usingWhisper"));
    expect(mockWhisper.speechStart).toHaveBeenCalledOnce();

    flushSync(() => dictation.toggle());
    expect(mockWhisper.speechFinish).toHaveBeenCalledOnce();
    expect(dictation.transcribing).toBe(true);

    flushSync(() => mockWhisper.listeners.line!({ partial: false, text: "hello whisper" }));
    flushSync(() => mockWhisper.listeners.end!({ code: 0, reason: "completed" }));
    expect(typed).toEqual(["hello whisper"]);
    expect(dictation.recording).toBe(false);
    expect(dictation.transcribing).toBe(false);

    // Subsequent presses in the same session go straight to server-whisper without repeating the first-time note.
    flushSync(() => dictation.toggle());
    expect(mockWeb.speechStart).toHaveBeenCalledOnce();
    expect(mockWhisper.speechStart).toHaveBeenCalledTimes(2);
    expect(dictation.speechNotice).toBeNull();
  });

  it("keeps the existing no-service message when the server has no Whisper", () => {
    fixture.config = { tts: { configured: false, ready: false, voice: "" } } as unknown as ConfigStatus;
    renderHook();

    flushSync(() => dictation.toggle());
    expect(mockWeb.speechStart).toHaveBeenCalledOnce();

    flushSync(() => mockWeb.listeners.end!({ code: 1, reason: "network", message: t("composer.dictation.noService") }));
    expect(dictation.recording).toBe(false);
    expect(dictation.speechError).toBe(t("composer.dictation.noService"));
    expect(dictation.speechNotice).toBeNull();
    expect(mockWhisper.speechStart).not.toHaveBeenCalled();
  });

  it("forces server-whisper when Your server is chosen, and forces web-speech when Browser speech is chosen", () => {
    flushSync(() => setDictationEngineChoice("server-whisper"));
    expect(speechBridge(fixture.config)).toBe(mockWhisper);
    flushSync(() => dictation.toggle());
    expect(mockWhisper.speechStart).toHaveBeenCalledOnce();
    expect(mockWeb.speechStart).not.toHaveBeenCalled();
    flushSync(() => dictation.stop());

    flushSync(() => setDictationEngineChoice("web-speech"));
    expect(speechBridge(fixture.config)).toBe(mockWeb);
    flushSync(() => dictation.toggle());
    expect(mockWeb.speechStart).toHaveBeenCalledOnce();
    // Explicit Browser speech choice does not silently fall back to server-whisper on network error.
    flushSync(() => mockWeb.listeners.end!({ code: 1, reason: "network", message: t("composer.dictation.noService") }));
    expect(dictation.recording).toBe(false);
    expect(dictation.speechError).toBe(t("composer.dictation.noService"));
    expect(mockWhisper.speechStart).toHaveBeenCalledOnce();
  });
});
