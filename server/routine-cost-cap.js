export const COST_CAP_MIN_RUNS = 3;
export const COST_CAP_SAMPLE_SIZE = 10;
export const COST_CAP_MULTIPLIER = 3;
export const COST_CAP_STOP_REASON = "cost_cap";
export const COST_CAP_LABEL = "Stopped: cost cap";
export function isCostCapExempt(run) {
    if (run.manual)
        return true;
    const source = run.triggerSource ?? "schedule";
    return source !== "schedule" && source !== "webhook" && source !== "startup";
}
export function medianCostUsd(values) {
    const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v) && v > 0).sort((a, b) => a - b);
    if (!valid.length)
        return null;
    const mid = Math.floor(valid.length / 2);
    return valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}
/** 3x the median cost of the routine's last <=10 priced finished runs, or null until 3 priced runs exist. */
export function routineCostCapUsd(runs, routineId, excludeRunId) {
    const priced = runs
        .filter((run) => run.routineId === routineId
        && run.id !== excludeRunId
        && run.finishedAt !== undefined
        && ["completed", "failed", "cancelled"].includes(run.status)
        && typeof run.cost === "number"
        && Number.isFinite(run.cost)
        && run.cost > 0)
        .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt) || b.createdAt - a.createdAt)
        .slice(0, COST_CAP_SAMPLE_SIZE)
        .map((run) => run.cost);
    if (priced.length < COST_CAP_MIN_RUNS)
        return null;
    const medianUsd = medianCostUsd(priced);
    if (medianUsd === null)
        return null;
    return { capUsd: medianUsd * COST_CAP_MULTIPLIER, medianUsd, sampleSize: priced.length };
}
export function shouldStopForCostCap(run, currentCostUsd, runs) {
    if (isCostCapExempt(run))
        return { exceeded: false };
    if (typeof currentCostUsd !== "number" || !Number.isFinite(currentCostUsd) || currentCostUsd <= 0)
        return { exceeded: false };
    const cap = routineCostCapUsd(runs, run.routineId, run.id);
    if (!cap || currentCostUsd <= cap.capUsd)
        return { exceeded: false };
    return { exceeded: true, capUsd: cap.capUsd, medianUsd: cap.medianUsd, costUsd: currentCostUsd };
}
