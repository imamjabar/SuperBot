import { serverLine } from "./server-lines.js";
import { whisperLifecycle } from "./whisper-lifecycle.js";
const DEFAULT_TIMEOUT_MS = 60_000;
export class WhisperError extends Error {
    // Strip-only `node --experimental-strip-types` rejects constructor parameter properties.
    code;
    status;
    constructor(code, message, status) {
        super(message);
        this.name = "WhisperError";
        this.code = code;
        this.status = status;
    }
}
export function whisperUrl(env = process.env) {
    return (env.OMB_WHISPER_URL ?? "").trim().replace(/\/+$/, "");
}
export function whisperConfigured(env = process.env) {
    return Boolean(whisperUrl(env));
}
export async function warmWhisper(uiLanguage) {
    if (!whisperConfigured()) {
        throw new WhisperError("unconfigured", serverLine(uiLanguage, "server.whisper.unreachable"));
    }
    await whisperLifecycle.ensureReady(uiLanguage);
}
export async function transcribe(audio, mime, language, options = {}) {
    const base = (options.baseUrl ?? whisperUrl()).trim().replace(/\/+$/, "");
    if (!base) {
        throw new WhisperError("unconfigured", serverLine(options.uiLanguage, "server.whisper.unreachable"));
    }
    const runRequest = async () => {
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), "speech.wav");
        form.append("response_format", "json");
        form.append("temperature", "0");
        form.append("language", language?.trim() || "auto");
        let res;
        try {
            res = await fetch(`${base}/inference`, {
                method: "POST",
                body: form,
                signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
            });
        }
        catch (err) {
            if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
                throw new WhisperError("timeout", serverLine(options.uiLanguage, "server.whisper.timeout"));
            }
            throw new WhisperError("unreachable", serverLine(options.uiLanguage, "server.whisper.unreachable"));
        }
        if (!res.ok) {
            throw new WhisperError("http", serverLine(options.uiLanguage, "server.whisper.failed", { status: res.status }), res.status);
        }
        const raw = await res.text();
        if (!raw)
            return "";
        try {
            const parsed = JSON.parse(raw);
            const text = parsed && typeof parsed === "object" ? parsed.text : undefined;
            return typeof text === "string" ? text.trim() : "";
        }
        catch {
            return raw.trim();
        }
    };
    if (options.baseUrl)
        return runRequest();
    return whisperLifecycle.withContainer(runRequest, options.uiLanguage);
}
