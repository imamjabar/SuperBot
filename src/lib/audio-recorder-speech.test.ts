import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/api")>()),
  api: sent.api,
}));

import { createUploadSpeechBridge } from "./audio-recorder-speech";

const loud = () => new Float32Array(1024).fill(0.2);

describe("createUploadSpeechBridge device and language options", () => {
  let process: ((frame: Float32Array) => void) | undefined;
  let getUserMedia: ReturnType<typeof vi.fn>;

  class FakeProcessor {
    onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null = null;
    connect() {
      process = (frame) => this.onaudioprocess?.({ inputBuffer: { getChannelData: () => frame } });
    }
    disconnect() {}
  }

  class FakeAudioContext {
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { return new FakeProcessor(); }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  }

  beforeEach(() => {
    process = undefined;
    sent.api.mockReset();
    getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop() {} }] }));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    vi.stubGlobal("AudioContext", FakeAudioContext);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens getUserMedia with the chosen exact deviceId and passes language to the server", async () => {
    sent.api.mockResolvedValueOnce({ text: "selamat pagi" });
    const bridge = createUploadSpeechBridge("/api/tts/transcribe", {
      getDeviceId: () => "usb-mic-1",
      getLanguage: () => "id",
    });
    const lines: unknown[] = [];
    const off = bridge.onSpeechTranscript((line) => lines.push(line));

    await bridge.speechStart();
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        deviceId: { exact: "usb-mic-1" },
      },
    });

    for (let i = 0; i < 4; i += 1) process!(loud());
    await bridge.speechFinish();
    await vi.waitFor(() => expect(lines).toEqual([{ partial: false, text: "selamat pagi" }]));

    expect(sent.api).toHaveBeenCalledWith(
      "/api/tts/transcribe?language=id",
      expect.objectContaining({ method: "POST", headers: { "content-type": "audio/wav" } }),
    );
    off();
  });

  it("falls back to the default microphone when the saved device is gone", async () => {
    const missing = Object.assign(new Error("device gone"), { name: "OverconstrainedError" });
    getUserMedia
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ getTracks: () => [{ stop() {} }] });

    const bridge = createUploadSpeechBridge("/api/tts/transcribe", {
      getDeviceId: () => "unplugged-mic",
      getLanguage: () => "auto",
    });

    await bridge.speechStart();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia.mock.calls[0]![0]).toEqual({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        deviceId: { exact: "unplugged-mic" },
      },
    });
    expect(getUserMedia.mock.calls[1]![0]).toEqual({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    await bridge.speechStop();
  });

  it("exposes the live microphone level while listening and resets it when stopped", async () => {
    const bridge = createUploadSpeechBridge("/api/tts/transcribe");
    expect(bridge.getLevel()).toBe(0);

    await bridge.speechStart();
    process!(new Float32Array(1024).fill(0.1));
    expect(bridge.getLevel()).toBeCloseTo(0.6, 5);

    process!(loud());
    expect(bridge.getLevel()).toBe(1);

    await bridge.speechStop();
    expect(bridge.getLevel()).toBe(0);
  });
});
