import { useEffect, useRef, useState } from "react";

const SAMPLE_INTERVAL_MS = 33;
const STATIC_FALLBACK_LEVEL = 0.3;

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

function zeroHistory(bars: number): number[] {
  return Array.from({ length: bars }, () => 0);
}

interface MicSamplerOptions {
  active: boolean;
  deviceId?: string;
  readLevel?: () => number;
  reducedMotion?: boolean;
  onSample: (level: number) => void;
  onReset: () => void;
}

function useMicSampler({
  active,
  deviceId = "",
  readLevel,
  reducedMotion = false,
  onSample,
  onReset,
}: MicSamplerOptions): boolean {
  const [available, setAvailable] = useState(true);
  const sampleRef = useRef(onSample);
  sampleRef.current = onSample;
  const resetRef = useRef(onReset);
  resetRef.current = onReset;

  useEffect(() => {
    if (!active) {
      setAvailable(true);
      resetRef.current();
      return;
    }

    if (reducedMotion) {
      setAvailable(true);
      sampleRef.current(readLevel ? clamp01(readLevel()) : STATIC_FALLBACK_LEVEL);
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => {});
    };

    const startLoop = (sample: () => number) => {
      let lastTick = -1;
      const tick = (now: number) => {
        if (cancelled) return;
        if (lastTick < 0 || now - lastTick >= SAMPLE_INTERVAL_MS) {
          lastTick = now;
          sampleRef.current(clamp01(sample()));
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    };

    if (readLevel) {
      setAvailable(true);
      startLoop(readLevel);
      return () => {
        cancelled = true;
        cleanup();
        resetRef.current();
      };
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof AudioContext === "undefined"
    ) {
      setAvailable(false);
      resetRef.current();
      return;
    }

    const openAnalyser = async () => {
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia(
            deviceId ? { audio: { deviceId: { exact: deviceId } } } : { audio: true },
          );
        } catch (err) {
          const name = (err as { name?: string } | null)?.name;
          if (deviceId && (name === "OverconstrainedError" || name === "NotFoundError")) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } else {
            throw err;
          }
        }
        if (cancelled) {
          cleanup();
          return;
        }
        context = new AudioContext();
        const source = context.createMediaStreamSource(stream);
        if (typeof context.createAnalyser !== "function") {
          setAvailable(false);
          cleanup();
          return;
        }
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Float32Array(analyser.fftSize);
        setAvailable(true);
        startLoop(() => {
          analyser.getFloatTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) sum += data[i]! * data[i]!;
          return Math.sqrt(sum / (data.length || 1)) * 6;
        });
      } catch {
        if (!cancelled) {
          setAvailable(false);
          resetRef.current();
        }
      }
    };

    void openAnalyser();
    return () => {
      cancelled = true;
      cleanup();
      resetRef.current();
    };
  }, [active, deviceId, readLevel, reducedMotion]);

  return available;
}

export function useMicLevel(
  active: boolean,
  deviceId = "",
  readLevel?: () => number,
): { level: number; available: boolean } {
  const [level, setLevel] = useState(0);
  const available = useMicSampler({
    active,
    deviceId,
    readLevel,
    onSample: setLevel,
    onReset: () => setLevel(0),
  });
  return { level, available };
}

export function useMicLevelHistory({
  active,
  bars,
  deviceId = "",
  readLevel,
  reducedMotion = false,
}: {
  active: boolean;
  bars: number;
  deviceId?: string;
  readLevel?: () => number;
  reducedMotion?: boolean;
}): { levels: number[]; available: boolean } {
  const [levels, setLevels] = useState<number[]>(() => zeroHistory(bars));
  const available = useMicSampler({
    active,
    deviceId,
    readLevel,
    reducedMotion,
    onSample: (next) => {
      if (reducedMotion) {
        setLevels(Array.from({ length: bars }, () => next));
      } else {
        setLevels((prev) => (bars <= 1 ? [next] : [...prev.slice(1 - bars), next]));
      }
    },
    onReset: () => setLevels(zeroHistory(bars)),
  });
  return { levels, available };
}
