import { relayLink, serverFetch } from "./relay-server.ts";

export const UPLOAD_ATTEMPTS = 2;
export const UPLOAD_RING_MIN_BYTES = 7 * 1024 * 1024;
export const UPLOAD_RING_DELAY_MS = 2_000;
export const UPLOAD_HELD_MAX_PERCENT = 99;

export function retryableUploadStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export function shouldShowUploadRing({
  bytes,
  elapsedMs,
  uploading,
}: {
  bytes: number;
  elapsedMs: number;
  uploading: boolean;
}): boolean {
  if (!uploading) return false;
  return bytes >= UPLOAD_RING_MIN_BYTES || elapsedMs >= UPLOAD_RING_DELAY_MS;
}

/** Held at 99% while the request body has finished sending and the client waits for the server response. */
export function uploadDisplayPercent(loaded: number, total: number, serverAnswered = false): number {
  if (serverAnswered) return 100;
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (!Number.isFinite(loaded) || loaded <= 0) return 0;
  return Math.min(UPLOAD_HELD_MAX_PERCENT, Math.max(0, Math.floor((loaded / total) * 100)));
}

export interface UploadRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body: Blob | Uint8Array;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

interface SingleAttemptResult {
  ok: boolean;
  status: number;
  statusText: string;
  text: string;
}

interface XhrUploadLike {
  onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
  onload: (() => void) | null;
}

interface XhrLike {
  status: number;
  statusText: string;
  responseText: string;
  upload?: XhrUploadLike | null;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  ontimeout: (() => void) | null;
  onabort: (() => void) | null;
  open(method: string, url: string, async?: boolean): void;
  setRequestHeader(name: string, value: string): void;
  abort(): void;
  send(body?: unknown): void;
}

type XhrConstructorLike = new () => XhrLike;

function getXhrConstructor(): XhrConstructorLike | undefined {
  return (globalThis as { XMLHttpRequest?: XhrConstructorLike }).XMLHttpRequest;
}

function sendViaXhr(
  XhrCtor: XhrConstructorLike,
  url: string,
  options: UploadRequestOptions,
): Promise<SingleAttemptResult> {
  return new Promise<SingleAttemptResult>((resolve, reject) => {
    const xhr = new XhrCtor();
    const signal = options.signal;

    const onAbortSignal = () => {
      xhr.abort();
    };
    if (signal) {
      if (signal.aborted) {
        reject(new DOMException("The operation was aborted.", "AbortError"));
        return;
      }
      signal.addEventListener("abort", onAbortSignal, { once: true });
    }
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbortSignal);
    };

    xhr.open(options.method ?? "POST", url, true);
    if (options.headers) {
      for (const [key, value] of Object.entries(options.headers)) {
        xhr.setRequestHeader(key, value);
      }
    }

    if (xhr.upload && options.onProgress) {
      const report = options.onProgress;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          report(uploadDisplayPercent(event.loaded, event.total, false));
        }
      };
      xhr.upload.onload = () => {
        report(UPLOAD_HELD_MAX_PERCENT);
      };
    }

    xhr.onload = () => {
      cleanup();
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        statusText: xhr.statusText,
        text: typeof xhr.responseText === "string" ? xhr.responseText : "",
      });
    };
    xhr.onerror = () => {
      cleanup();
      reject(new TypeError("Network error while uploading"));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new TypeError("Upload timed out"));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };

    xhr.send(options.body);
  });
}

async function sendViaFetch(url: string, options: UploadRequestOptions): Promise<SingleAttemptResult> {
  const response = await serverFetch(url, {
    method: options.method ?? "POST",
    headers: options.headers,
    body: options.body as NonNullable<Parameters<typeof fetch>[1]>["body"],
    signal: options.signal,
  });
  const text = await response.text().catch(() => "");
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    text,
  };
}

function parseErrorDetail(text: string, fallback: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    if (typeof parsed?.error === "string" && parsed.error.trim()) return parsed.error;
  } catch {
  }
  return fallback || "upload failed";
}

export async function uploadJsonWithProgress<T>(
  url: string,
  options: UploadRequestOptions,
): Promise<T> {
  // A relay link carries fetch requests only, so XHR progress is skipped while one is held.
  const XhrCtor = relayLink() ? undefined : getXhrConstructor();
  for (let attempt = 0; attempt < UPLOAD_ATTEMPTS; attempt += 1) {
    if (attempt > 0) options.onProgress?.(0);
    let result: SingleAttemptResult;
    try {
      result = XhrCtor ? await sendViaXhr(XhrCtor, url, options) : await sendViaFetch(url, options);
    } catch (error) {
      const aborted = typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
      if (aborted || attempt === UPLOAD_ATTEMPTS - 1) throw error;
      continue;
    }

    if (!result.ok) {
      if (retryableUploadStatus(result.status) && attempt < UPLOAD_ATTEMPTS - 1) {
        continue;
      }
      throw Object.assign(new Error(parseErrorDetail(result.text, result.statusText)), {
        status: result.status,
      });
    }

    try {
      const parsed = JSON.parse(result.text) as T;
      options.onProgress?.(100);
      return parsed;
    } catch (error) {
      if (attempt === UPLOAD_ATTEMPTS - 1) {
        throw new Error("upload returned an invalid response", { cause: error });
      }
    }
  }
  throw new Error("upload failed");
}

const pendingUploadFiles = new Map<string, File>();

export function rememberUploadFile(id: string, file: File): void {
  pendingUploadFiles.set(id, file);
}

export function getUploadFile(id: string): File | undefined {
  return pendingUploadFiles.get(id);
}

export function forgetUploadFile(id: string): void {
  pendingUploadFiles.delete(id);
}
