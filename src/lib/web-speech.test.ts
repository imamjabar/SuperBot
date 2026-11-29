// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webSpeech, webSpeechAvailable } from "./web-speech";

type Result = { isFinal: boolean; 0: { transcript: string } };
let made: FakeRecognizer[] = [];
class FakeRecognizer {
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: Result[] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  constructor() { made.push(this); }
  start() { this.started = true; }
  stop() { this.onend?.(); }
  abort() { this.onend?.(); }
}
const said = (...parts: [string, boolean][]) => parts.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } }));

beforeEach(() => {
  made = [];
  vi.stubGlobal("webkitSpeechRecognition", FakeRecognizer);
});
afterEach(() => vi.unstubAllGlobals());

describe("the browser's speech recognizer", () => {
  it("is offered only where the browser has one", () => {
    expect(webSpeechAvailable()).toBe(true);
    vi.unstubAllGlobals();
    expect(webSpeechAvailable()).toBe(false);
  });

  it("hands the composer the whole dictation so far, finished phrases and the one still being heard", async () => {
    const lines: { text?: string; partial?: boolean }[] = [];
    const off = webSpeech.onSpeechTranscript((line) => lines.push(line));
    await webSpeech.speechStart();
    const recognizer = made[0]!;
    expect(recognizer.continuous).toBe(true);
    expect(recognizer.interimResults).toBe(true);
    recognizer.onresult!({ results: said(["tolong rapikan", true], [" inbox say", false]) });
    recognizer.onresult!({ results: said(["tolong rapikan", true], [" inbox saya", true]) });
    expect(lines).toEqual([{ text: "tolong rapikan inbox say", partial: true }, { text: "tolong rapikan inbox saya", partial: false }]);
    off();
    await webSpeech.speechStop();
  });

  it("ends quietly when nothing was said, and with a way forward when the microphone is refused", async () => {
    const ends: { code: number | null; reason?: string; message?: string }[] = [];
    const off = webSpeech.onSpeechEnd((info) => ends.push(info));
    await webSpeech.speechStart();
    made[0]!.onerror!({ error: "no-speech" });
    made[0]!.onend!();
    await webSpeech.speechStart();
    made[1]!.onerror!({ error: "not-allowed" });
    made[1]!.onend!();
    expect(ends[0]).toEqual({ code: 0 });
    expect(ends[1]).toMatchObject({ code: 1, reason: "speech-not-authorized" });
    expect(ends[1]!.message).toContain("microphone");
    off();
  });

  it("tells a browser without a speech service (Dia, Arc, Brave) apart from a refused microphone", async () => {
    const ends: { code: number | null; reason?: string; message?: string }[] = [];
    const off = webSpeech.onSpeechEnd((info) => ends.push(info));
    await webSpeech.speechStart();
    made[0]!.onerror!({ error: "network" });
    made[0]!.onend!();
    expect(ends[0]).toMatchObject({ code: 1, reason: "network" });
    expect(ends[0]!.message).toContain("Chrome, Edge or Safari");
    off();
  });

  it("listens in a regional language a bare browser language names, and falls back to English when that is not supported", async () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("id");
    const ends: unknown[] = [];
    const off = webSpeech.onSpeechEnd((info) => ends.push(info));
    await webSpeech.speechStart();
    expect(made[0]!.lang).toBe("id-ID");
    made[0]!.onerror!({ error: "language-not-supported" });
    made[0]!.onend!();
    expect(made[1]!.lang).toBe("en-US");
    expect(made[1]!.started).toBe(true);
    expect(ends).toEqual([]);
    off();
    await webSpeech.speechStop();
  });
});
