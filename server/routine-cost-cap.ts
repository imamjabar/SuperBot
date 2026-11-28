// Per-run cost cap for unattended scheduled/event routine runs: stops a run cleanly once its cost passes
// 3x the median cost of that routine's last <=10 priced runs (starting once it has at least 3 priced runs).
import type { RoutineRun } from "./routines.ts";

export const COST_CAP_MIN_RUNS = 3;
export const COST_CAP_SAMPLE_SIZE = 10;
export const COST_CAP_MULTIPLIER = 3;
export const COST_CAP_STOP_REASON = "cost_cap" as const;
export const COST_CAP_LABEL = "Stopped: cost cap";

export function isCostCapExempt(run: Pick<RoutineRun, "manual" | "triggerSource">): boolean {
  if (run.manual) return true;
  const source = run.triggerSource ?? "schedule";
  return source !== "schedule" && source !== "webhook" && source !== "startup";
}

export function medianCostUsd(values: readonly number[]): number | null {
  const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid]! : (valid[mid - 1]! + valid[mid]!) / 2;
}

/** 3x the median cost of the routine's last <=10 priced finished runs, or null until 3 priced runs exist. */
export function routineCostCapUsd(
  runs: readonly Pick<RoutineRun, "id" | "routineId" | "cost" | "finishedAt" | "createdAt" | "status">[],
  routineId: string,
  excludeRunId?: string,
): { capUsd: number; medianUsd: number; sampleSize: number } | null {
  const priced = runs
    .filter((run) =>
      run.routineId === routineId
      && run.id !== excludeRunId
      && run.finishedAt !== undefined
      && ["completed", "failed", "cancelled"].includes(run.status)
      && typeof run.cost === "number"
      && Number.isFinite(run.cost)
      && run.cost > 0,
    )
    .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt) || b.createdAt - a.createdAt)
    .slice(0, COST_CAP_SAMPLE_SIZE)
    .map((run) => run.cost!);
  if (priced.length < COST_CAP_MIN_RUNS) return null;
  const medianUsd = medianCostUsd(priced);
  if (medianUsd === null) return null;
  return { capUsd: medianUsd * COST_CAP_MULTIPLIER, medianUsd, sampleSize: priced.length };
}

export function shouldStopForCostCap(
  run: Pick<RoutineRun, "id" | "routineId" | "manual" | "triggerSource">,
  currentCostUsd: number | null | undefined,
  runs: readonly Pick<RoutineRun, "id" | "routineId" | "cost" | "finishedAt" | "createdAt" | "status">[],
): { exceeded: false } | { exceeded: true; capUsd: number; medianUsd: number; costUsd: number } {
  if (isCostCapExempt(run)) return { exceeded: false };
  if (typeof currentCostUsd !== "number" || !Number.isFinite(currentCostUsd) || currentCostUsd <= 0) return { exceeded: false };
  const cap = routineCostCapUsd(runs, run.routineId, run.id);
  if (!cap || currentCostUsd <= cap.capUsd) return { exceeded: false };
  return { exceeded: true, capUsd: cap.capUsd, medianUsd: cap.medianUsd, costUsd: currentCostUsd };
}
