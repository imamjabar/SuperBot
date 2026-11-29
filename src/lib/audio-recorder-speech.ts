// Records the microphone at 16 kHz mono, trims leading/trailing silence, encodes a WAV clip, and POSTs it to a server
// transcription route. Shared by Fish Audio and server-side Whisper bridges under the SpeechBridge contract.
import { api, ApiError } from "@/state/api";
import { t } from "./i18n";

export type SpeechStartOptions = { endpointMs?: number; maxMs?: number };
export type SpeechBridge = Required<
  Pick<NonNullable<Window["ogb"]>, "speechStop" | "speechFinish" | "onSpeechTranscript" | "onSpeechEnd">
> & { speechStart(options?: SpeechStartOptions): Promise<void> };
export type SpeechPhase = "idle" | "opening" | "starting" | "listening" | "transcribing";
export type UploadSpeechBridge = SpeechBridge & {
  onSpeechPhase(cb: (phase: SpeechPhase) => void): () => void;
  getLevel(): number;
};

type Line = Parameters<Parameters<SpeechBridge["onSpeechTranscript"]>[0]>[0];
type End = Parameters<Parameters<SpeechBridge["onSpeechEnd"]>[0]>[0];

export const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 1024;
const FRAME_MS = (FRAME_SAMPLES / SAMPLE_RATE) * 1000;
const SPEECH_RMS = 0.015;
const SPEECH_FRAMES = 3;
const LEAD_MS = 400;
const TAIL_MS = 400;
const CALL_TURN_MAX_MS = 60_000;
const MANUAL_MAX_MS = 5 * 60_000;
const UPLOAD_TIMEOUT_MS = 70_000;

export function rms(frame: Float32Array): number {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / (frame.length || 1));
}

export type Heard = "waiting" | "speaking" | "done";

/** `endpointMs` set: quiet that long after speech ends the turn. Unset: only the cap ends it. */
export function createEndpointer(endpointMs: number | undefined, frameMs = FRAME_MS, manualMaxMs = MANUAL_MAX_MS) {
  const cap = endpointMs === undefined ? manualMaxMs : CALL_TURN_MAX_MS;
  let loud = 0;
  let quiet = 0;
  let elapsed = 0;
  let spoke = false;
  return (level: number): Heard => {
    elapsed += frameMs;
    if (level > SPEECH_RMS) {
      loud += 1;
      quiet = 0;
      if (loud >= SPEECH_FRAMES) spoke = true;
    } else {
      loud = 0;
      if (spoke) quiet += frameMs;
    }
    if (elapsed >= cap || (endpointMs !== undefined && spoke && quiet >= endpointMs)) return "done";
    return spoke ? "speaking" : "waiting";
  };
}

/** Keeps the last LEAD_MS before speech starts and, once it does, everything up to a short tail after the last loud frame. */
export function createClip(frameMs = FRAME_MS) {
  const lead = Math.ceil(LEAD_MS / frameMs) + SPEECH_FRAMES;
  const tail = Math.ceil(TAIL_MS / frameMs);
  let frames: Float32Array[] = [];
  let spoke = false;
  let lastLoud = -1;
  return {
    push(frame: Float32Array, level: number, heard: Heard) {
      frames.push(frame);
      if (!spoke && heard === "waiting" && frames.length > lead) frames = frames.slice(-lead);
      if (heard !== "waiting") spoke = true;
      if (level > SPEECH_RMS) lastLoud = frames.length - 1;
    },
    get spoke() {
      return spoke;
    },
    frames: () => (spoke ? frames.slice(0, lastLoud + 1 + tail) : []),
  };
}

export function encodeWav(frames: Float32Array[], rate = SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const samples = frames.reduce((n, frame) => n + frame.length, 0);
  const out = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (at: number, value: string) => [...value].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, samples * 2, true);
  let at = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      const clamped = Math.max(-1, Math.min(1, sample));
      out.setInt16(at, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      at += 2;
    }
  }
  return new Uint8Array(out.buffer);
}

type Mic = { stream: MediaStream; context: AudioContext; source: MediaStreamAudioSourceNode; processor: ScriptProcessorNode };
type Session =
  | { phase: "idle" }
  | { phase: "opening" }
  | { phase: "starting"; abort: AbortController }
  | { phase: "listening"; mic: Mic; clip: ReturnType<typeof createClip> }
  | { phase: "transcribing"; abort: AbortController };

function release(mic: Mic) {
  mic.processor.onaudioprocess = null;
  mic.source.disconnect();
  mic.processor.disconnect();
  for (const track of mic.stream.getTracks()) track.stop();
  void mic.context.close().catch(() => {});
}

function micFailure(error: unknown): End {
  const name = (error as { name?: string } | null)?.name;
  if (name === "NotAllowedError") return { code: 1, reason: "microphone-blocked", message: t("call.live.micBlocked") };
  if (name === "NotFoundError") return { code: 1, reason: "microphone-missing", message: t("call.live.micMissing") };
  return { code: 1, reason: "microphone-failed" };
}

export interface UploadSpeechBridgeOptions {
  getDeviceId?: () => string;
  getLanguage?: () => string;
  warmEndpoint?: string;
}

export function createUploadSpeechBridge(
  endpoint = "/api/tts/transcribe",
  bridgeOptions?: UploadSpeechBridgeOptions,
): UploadSpeechBridge {
  const transcriptListeners = new Set<(line: Line) => void>();
  const endListeners = new Set<(info: End) => void>();
  const phaseListeners = new Set<(phase: SpeechPhase) => void>();
  // Every start, stop and finish bumps this, so a late mic grant or upload can never speak for the next session.
  let generation = 0;
  let session: Session = { phase: "idle" };
  let warmState: { promise: Promise<void>; done: boolean } | null = null;
  let currentLevel = 0;

  const emitTranscript = (line: Line) => Array.from(transcriptListeners).forEach((fn) => fn(line));
  const emitEnd = (info: End) => Array.from(endListeners).forEach((fn) => fn(info));
  const setSession = (next: Session) => {
    const changed = session.phase !== next.phase;
    session = next;
    if (changed) Array.from(phaseListeners).forEach((fn) => fn(next.phase));
  };
  const completed = (): End => ({ code: 0, reason: "completed" });

  function teardown() {
    generation += 1;
    currentLevel = 0;
    if (session.phase === "listening") release(session.mic);
    if (session.phase === "starting" || session.phase === "transcribing") session.abort.abort();
    setSession({ phase: "idle" });
  }

  async function upload(gen: number, frames: Float32Array[], abort: AbortController) {
    try {
      if (warmState && !warmState.done) {
        setSession({ phase: "starting", abort });
        await warmState.promise;
        if (gen !== generation) return;
      }
      setSession({ phase: "transcribing", abort });
      const language = bridgeOptions?.getLanguage?.().trim();
      const target = language
        ? `${endpoint}${endpoint.includes("?") ? "&" : "?"}language=${encodeURIComponent(language)}`
        : endpoint;
      const { text } = await api<{ text?: string }>(target, {
        method: "POST",
        body: encodeWav(frames),
        headers: { "content-type": "audio/wav" },
        signal: abort.signal,
        timeoutMs: UPLOAD_TIMEOUT_MS,
      });
      if (gen !== generation) return;
      setSession({ phase: "idle" });
      // An empty final would make a call listen twice: once for it, once for the end.
      if (text?.trim()) emitTranscript({ partial: false, text });
      emitEnd(completed());
    } catch (error) {
      if (gen !== generation) return;
      setSession({ phase: "idle" });
      emitEnd({ code: 1, reason: "transcribe-failed", ...(error instanceof ApiError ? { message: error.message } : {}) });
    }
  }

  function finishCapture(gen: number) {
    if (gen !== generation || session.phase !== "listening") return;
    currentLevel = 0;
    const { mic, clip } = session;
    release(mic);
    if (!clip.spoke) {
      setSession({ phase: "idle" });
      return emitEnd(completed());
    }
    const abort = new AbortController();
    setSession({ phase: warmState && !warmState.done ? "starting" : "transcribing", abort });
    void upload(gen, clip.frames(), abort);
  }

  async function openStream(): Promise<MediaStream> {
    const baseAudio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const chosenDeviceId = bridgeOptions?.getDeviceId?.().trim() || "";
    if (!chosenDeviceId || chosenDeviceId === "default") {
      return navigator.mediaDevices.getUserMedia({ audio: baseAudio });
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: { ...baseAudio, deviceId: { exact: chosenDeviceId } },
      });
    } catch (error) {
      const name = (error as { name?: string } | null)?.name;
      if (name === "OverconstrainedError" || name === "NotFoundError") {
        return navigator.mediaDevices.getUserMedia({ audio: baseAudio });
      }
      throw error;
    }
  }

  return {
    async speechStart(options) {
      teardown();
      const gen = generation;
      setSession({ phase: "opening" });
      if (bridgeOptions?.warmEndpoint) {
        const entry = { done: false, promise: Promise.resolve() };
        entry.promise = api(bridgeOptions.warmEndpoint, { method: "POST", timeoutMs: UPLOAD_TIMEOUT_MS })
          .then(() => {})
          .catch(() => {})
          .finally(() => { entry.done = true; });
        warmState = entry;
      } else {
        warmState = null;
      }
      let stream: MediaStream | undefined;
      let mic: Mic;
      try {
        stream = await openStream();
        const context = new AudioContext({ sampleRate: SAMPLE_RATE });
        mic = { stream, context, source: context.createMediaStreamSource(stream), processor: context.createScriptProcessor(FRAME_SAMPLES, 1, 1) };
      } catch (error) {
        stream?.getTracks().forEach((track) => track.stop());
        if (gen !== generation) return;
        setSession({ phase: "idle" });
        return emitEnd(micFailure(error));
      }
      if (gen !== generation) return release(mic);
      const endpointed = options?.endpointMs !== undefined;
      const hear = createEndpointer(options?.endpointMs, FRAME_MS, options?.maxMs);
      const clip = createClip();
      let announced = false;
      mic.processor.onaudioprocess = (event) => {
        if (gen !== generation) return;
        const frame = new Float32Array(event.inputBuffer.getChannelData(0));
        const level = rms(frame);
        currentLevel = Math.min(1, level * 6);
        const heard = hear(level);
        clip.push(frame, level, heard);
        if (endpointed && !announced && heard !== "waiting") {
          announced = true;
          emitTranscript({ partial: true, text: "…" });
        }
        if (heard === "done") finishCapture(gen);
      };
      mic.source.connect(mic.processor);
      mic.processor.connect(mic.context.destination);
      void mic.context.resume().catch(() => {});
      setSession({ phase: "listening", mic, clip });
    },
    async speechStop() {
      teardown();
    },
    async speechFinish() {
      if (session.phase === "listening") return finishCapture(generation);
      if (session.phase === "opening") {
        teardown();
        emitEnd(completed());
      }
    },
    onSpeechTranscript(cb) {
      transcriptListeners.add(cb);
      return () => transcriptListeners.delete(cb);
    },
    onSpeechEnd(cb) {
      endListeners.add(cb);
      return () => endListeners.delete(cb);
    },
    onSpeechPhase(cb) {
      phaseListeners.add(cb);
      return () => phaseListeners.delete(cb);
    },
    getLevel() {
      return session.phase === "listening" ? currentLevel : 0;
    },
  };
}
