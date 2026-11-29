import { afterEach, describe, expect, it, vi } from "vitest";
import {
  shouldShowUploadRing,
  UPLOAD_RING_DELAY_MS,
  UPLOAD_RING_MIN_BYTES,
  uploadDisplayPercent,
  uploadJsonWithProgress,
} from "./upload-progress";

describe("upload progress display rules", () => {
  it("shows the ring immediately for files >= 7 MB", () => {
    expect(shouldShowUploadRing({ bytes: UPLOAD_RING_MIN_BYTES, elapsedMs: 0, uploading: true })).toBe(true);
    expect(shouldShowUploadRing({ bytes: UPLOAD_RING_MIN_BYTES + 1, elapsedMs: 10, uploading: true })).toBe(true);
    expect(shouldShowUploadRing({ bytes: UPLOAD_RING_MIN_BYTES, elapsedMs: 0, uploading: false })).toBe(false);
  });

  it("hides the ring for small fast uploads and shows it once running >= 2 s", () => {
    expect(shouldShowUploadRing({ bytes: 500_000, elapsedMs: 0, uploading: true })).toBe(false);
    expect(shouldShowUploadRing({ bytes: UPLOAD_RING_MIN_BYTES - 1, elapsedMs: UPLOAD_RING_DELAY_MS - 1, uploading: true })).toBe(false);
    expect(shouldShowUploadRing({ bytes: 500_000, elapsedMs: UPLOAD_RING_DELAY_MS, uploading: true })).toBe(true);
    expect(shouldShowUploadRing({ bytes: 500_000, elapsedMs: 5_000, uploading: false })).toBe(false);
  });

  it("holds upload percent at 99% until the server responds", () => {
    expect(uploadDisplayPercent(0, 1000, false)).toBe(0);
    expect(uploadDisplayPercent(500, 1000, false)).toBe(50);
    expect(uploadDisplayPercent(999, 1000, false)).toBe(99);
    expect(uploadDisplayPercent(1000, 1000, false)).toBe(99);
    expect(uploadDisplayPercent(1000, 1000, true)).toBe(100);
    expect(uploadDisplayPercent(10, 0, false)).toBe(0);
  });
});

describe("XHR upload with progress and retry", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports XHR upload progress, holds at 99% until server reply, and retries once on 503", async () => {
    const calls: Array<{ method: string; url: string; headers: Record<string, string> }> = [];
    let attempt = 0;

    class FakeXHR {
      status = 0;
      statusText = "";
      responseText = "";
      upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null; onload: (() => void) | null } = {
        onprogress: null,
        onload: null,
      };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      private headers: Record<string, string> = {};
      private method = "";
      private url = "";

      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(k: string, v: string) {
        this.headers[k] = v;
      }
      abort() {
        this.onabort?.();
      }
      send() {
        attempt += 1;
        calls.push({ method: this.method, url: this.url, headers: { ...this.headers } });
        queueMicrotask(() => {
          this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
          this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
          this.upload.onload?.();
          if (attempt === 1) {
            this.status = 503;
            this.statusText = "Service Unavailable";
            this.responseText = JSON.stringify({ error: "try again" });
            this.onload?.();
          } else {
            this.status = 201;
            this.statusText = "Created";
            this.responseText = JSON.stringify({ path: "/p/file.pdf", bytes: 100 });
            this.onload?.();
          }
        });
      }
    }

    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    const seen: number[] = [];
    const result = await uploadJsonWithProgress<{ path: string; bytes: number }>("/api/files?uploadId=u1", {
      method: "POST",
      headers: { "content-type": "application/pdf" },
      body: new Uint8Array([1, 2, 3]),
      onProgress: (p) => seen.push(p),
    });

    expect(result).toEqual({ path: "/p/file.pdf", bytes: 100 });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe(calls[1]?.url);
    expect(seen).toEqual([50, 99, 99, 0, 50, 99, 99, 100]);
  });

  it("does not retry non-retryable 4xx upload refusals", async () => {
    let attempts = 0;
    class FakeXHR {
      status = 413;
      statusText = "Payload Too Large";
      responseText = JSON.stringify({ error: "too large" });
      upload = { onprogress: null, onload: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      ontimeout: (() => void) | null = null;
      onabort: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      abort() {}
      send() {
        attempts += 1;
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXHR);

    await expect(
      uploadJsonWithProgress("/api/files", { body: new Uint8Array([1]) }),
    ).rejects.toMatchObject({ message: "too large", status: 413 });
    expect(attempts).toBe(1);
  });
});
