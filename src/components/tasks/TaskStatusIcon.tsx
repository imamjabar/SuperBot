import { Check, CheckCircle2, CircleDashed, Hand, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import type { TaskDisplayState } from "@/lib/tasks";
import type { TaskStep } from "../../../shared/task-brief";

export function HalfFilledCircleIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 1.75A6.25 6.25 0 0 0 8 14.25V1.75Z" fill="currentColor" />
    </svg>
  );
}

export function TaskStatusIcon({
  state,
  busy = false,
  size = 16,
  className,
}: {
  state: TaskDisplayState;
  busy?: boolean;
  size?: number;
  className?: string;
}) {
  if (state === "needs-input") {
    return <HalfFilledCircleIcon size={size} className={cn("shrink-0 text-warning", className)} />;
  }
  if (state === "resolved") {
    return <CheckCircle2 size={size} aria-hidden="true" className={cn("shrink-0 text-ink-tertiary", className)} />;
  }
  return (
    <Loader2
      size={size}
      aria-hidden="true"
      className={cn("shrink-0 text-ink-secondary", busy && "animate-spin text-accent", className)}
    />
  );
}

export function TaskStepIcon({ state, size = 15 }: { state: TaskStep["state"]; size?: number }) {
  if (state === "done") {
    return <Check size={size} aria-hidden="true" className="mt-0.5 shrink-0 text-success" />;
  }
  if (state === "active") {
    return <Loader2 size={size} aria-hidden="true" className="mt-0.5 shrink-0 animate-spin text-accent" />;
  }
  if (state === "waiting") {
    return <Hand size={size} aria-hidden="true" className="mt-0.5 shrink-0 text-warning" />;
  }
  return <CircleDashed size={size} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-tertiary" />;
}
