import { useEffect, useState } from "react";
import {
  shouldShowUploadRing,
  UPLOAD_RING_DELAY_MS,
  UPLOAD_RING_MIN_BYTES,
} from "@/lib/upload-progress";

export function useUploadRingVisible(
  bytes: number,
  startedAt: number | undefined,
  uploading: boolean | undefined,
): boolean {
  const active = Boolean(uploading);
  const immediate = active && bytes >= UPLOAD_RING_MIN_BYTES;
  const [delayed, setDelayed] = useState(() =>
    shouldShowUploadRing({
      bytes,
      elapsedMs: startedAt ? Math.max(0, Date.now() - startedAt) : 0,
      uploading: active,
    }),
  );

  useEffect(() => {
    if (!active) {
      setDelayed(false);
      return;
    }
    if (immediate) {
      setDelayed(true);
      return;
    }
    const elapsed = startedAt ? Math.max(0, Date.now() - startedAt) : 0;
    const remaining = Math.max(0, UPLOAD_RING_DELAY_MS - elapsed);
    if (remaining === 0) {
      setDelayed(true);
      return;
    }
    setDelayed(false);
    const timer = setTimeout(() => setDelayed(true), remaining);
    return () => clearTimeout(timer);
  }, [active, immediate, startedAt]);

  return immediate || delayed;
}

export function UploadProgressRing({
  percent,
  size = 34,
}: {
  percent: number;
  size?: number;
}) {
  const clamped = Math.min(99, Math.max(0, Math.floor(percent)));
  const stroke = 2.5;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - clamped / 100);

  return (
    <span
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      className="relative inline-flex items-center justify-center rounded-full bg-black/70 text-white shadow-sm"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.25}
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          className="transition-[stroke-dashoffset] duration-150"
        />
      </svg>
      <span className="absolute text-[9px] font-semibold tabular-nums leading-none">
        {clamped}%
      </span>
    </span>
  );
}
