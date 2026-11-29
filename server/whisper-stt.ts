import { serverLine } from "./server-lines.ts";
import { whisperLifecycle } from "./whisper-lifecycle.ts";

const DEFAULT_TIMEOUT_MS = 60_000;

export type WhisperErrorCode = "unconfigured" | "timeout" | "unreachable" | "http";

export class WhisperError extends Error {
  // Strip-only `node --experimental-strip-types` rejects constructor parameter properties.
  readonly code: WhisperErrorCode;
  readonly status?: number;

  constructor(code: WhisperErrorCode, message: string, status?: number) {
    super(message);
    this.name = "WhisperError";
    this.code = code;
    this.status = status;
  }
}

export function whisperUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.OMB_WHISPER_URL ?? "").trim().replace(/\/+$/, "");
}

export function whisperConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(whisperUrl(env));
}

export interface WhisperTranscribeOptions {
  baseUrl?: string;
  timeoutMs?: number;
  uiLanguage?: string;
}

export async function warmWhisper(uiLanguage?: string): Promise<void> {
  if (!whisperConfigured()) {
    throw new WhisperError("unconfigured", serverLine(uiLanguage, "server.whisper.unreachable"));
  }
  await whisperLifecycle.ensureReady(uiLanguage);
}

export async function transcribe(
  audio: Buffer,
  mime: string,
  language?: string,
  options: WhisperTranscribeOptions = {},
): Promise<string> {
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

    let res: Response;
    try {
      res = await fetch(`${base}/inference`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new WhisperError("timeout", serverLine(options.uiLanguage, "server.whisper.timeout"));
      }
      throw new WhisperError("unreachable", serverLine(options.uiLanguage, "server.whisper.unreachable"));
    }

    if (!res.ok) {
      throw new WhisperError("http", serverLine(options.uiLanguage, "server.whisper.failed", { status: res.status }), res.status);
    }

    const raw = await res.text();
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw) as unknown;
      const text = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).text : undefined;
      return typeof text === "string" ? text.trim() : "";
    } catch {
      return raw.trim();
    }
  };

  if (options.baseUrl) return runRequest();
  return whisperLifecycle.withContainer(runRequest, options.uiLanguage);
}
