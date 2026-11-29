import { TASK_BRIEF_STEP_DETAIL_MAX, TASK_BRIEF_STEP_TITLE_MAX, TASK_BRIEF_STEPS_MAX, TASK_BRIEF_SUMMARY_MAX, TASK_BRIEF_UPDATE_MAX, TASK_BRIEF_UPDATES_MAX, TASK_STEP_STATES, } from "../shared/task-brief.js";
const ALLOWED_KEYS = new Set(["summary", "steps", "update", "fromBotId", "fromThreadId"]);
const ALLOWED_STEP_KEYS = new Set(["title", "detail", "state"]);
const STEP_STATE_SET = new Set(TASK_STEP_STATES);
export function applyTaskBriefPatch(existing, raw, now) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, status: 400, error: "body must be a JSON object" };
    }
    const body = raw;
    for (const key of Object.keys(body)) {
        if (!ALLOWED_KEYS.has(key))
            return { ok: false, status: 400, error: `unsupported field "${key}"` };
    }
    if (body.summary === undefined && body.steps === undefined && body.update === undefined) {
        return { ok: false, status: 400, error: "update_task needs at least one of summary, steps, or update" };
    }
    let summary = existing?.summary;
    if (body.summary !== undefined) {
        if (typeof body.summary !== "string")
            return { ok: false, status: 400, error: "summary must be a string" };
        const trimmed = body.summary.trim();
        if (!trimmed)
            return { ok: false, status: 400, error: "summary cannot be empty" };
        if (trimmed.length > TASK_BRIEF_SUMMARY_MAX) {
            return { ok: false, status: 400, error: `summary must be at most ${TASK_BRIEF_SUMMARY_MAX} characters` };
        }
        summary = trimmed;
    }
    let steps = existing?.steps ? existing.steps.map((step) => ({ ...step })) : undefined;
    if (body.steps !== undefined) {
        if (!Array.isArray(body.steps))
            return { ok: false, status: 400, error: "steps must be an array" };
        if (body.steps.length > TASK_BRIEF_STEPS_MAX) {
            return { ok: false, status: 400, error: `steps may have at most ${TASK_BRIEF_STEPS_MAX} entries` };
        }
        const parsed = [];
        for (let i = 0; i < body.steps.length; i += 1) {
            const entry = body.steps[i];
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
                return { ok: false, status: 400, error: `steps[${i}] must be an object` };
            }
            const record = entry;
            for (const key of Object.keys(record)) {
                if (!ALLOWED_STEP_KEYS.has(key))
                    return { ok: false, status: 400, error: `steps[${i}] has unsupported field "${key}"` };
            }
            if (typeof record.title !== "string" || !record.title.trim()) {
                return { ok: false, status: 400, error: `steps[${i}].title must be a non-empty string` };
            }
            const title = record.title.trim();
            if (title.length > TASK_BRIEF_STEP_TITLE_MAX) {
                return { ok: false, status: 400, error: `steps[${i}].title must be at most ${TASK_BRIEF_STEP_TITLE_MAX} characters` };
            }
            if (typeof record.state !== "string" || !STEP_STATE_SET.has(record.state)) {
                return { ok: false, status: 400, error: `steps[${i}].state must be done, active, waiting, or pending` };
            }
            let detail;
            if (record.detail !== undefined) {
                if (typeof record.detail !== "string")
                    return { ok: false, status: 400, error: `steps[${i}].detail must be a string` };
                const trimmedDetail = record.detail.trim();
                if (trimmedDetail.length > TASK_BRIEF_STEP_DETAIL_MAX) {
                    return { ok: false, status: 400, error: `steps[${i}].detail must be at most ${TASK_BRIEF_STEP_DETAIL_MAX} characters` };
                }
                if (trimmedDetail)
                    detail = trimmedDetail;
            }
            parsed.push({ title, ...(detail !== undefined ? { detail } : {}), state: record.state });
        }
        steps = parsed;
    }
    let updates = existing?.updates ? existing.updates.map((entry) => ({ ...entry })) : undefined;
    if (body.update !== undefined) {
        if (typeof body.update !== "string")
            return { ok: false, status: 400, error: "update must be a string" };
        const trimmed = body.update.trim();
        if (!trimmed)
            return { ok: false, status: 400, error: "update cannot be empty" };
        if (trimmed.length > TASK_BRIEF_UPDATE_MAX) {
            return { ok: false, status: 400, error: `update must be at most ${TASK_BRIEF_UPDATE_MAX} characters` };
        }
        updates = [{ text: trimmed, at: now }, ...(updates ?? [])].slice(0, TASK_BRIEF_UPDATES_MAX);
    }
    return {
        ok: true,
        brief: {
            ...(summary !== undefined ? { summary } : {}),
            ...(steps !== undefined ? { steps } : {}),
            ...(updates !== undefined ? { updates } : {}),
            updatedAt: now,
        },
    };
}
export function prependTaskUpdate(existing, rawText, now) {
    const trimmed = rawText.trim();
    if (!trimmed)
        return undefined;
    const text = trimmed.slice(0, TASK_BRIEF_UPDATE_MAX);
    const updates = [{ text, at: now }, ...(existing?.updates ?? []).map((entry) => ({ ...entry }))].slice(0, TASK_BRIEF_UPDATES_MAX);
    return {
        ...(existing?.summary !== undefined ? { summary: existing.summary } : {}),
        ...(existing?.steps !== undefined ? { steps: existing.steps.map((step) => ({ ...step })) } : {}),
        updates,
        updatedAt: now,
    };
}
