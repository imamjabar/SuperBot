import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { DATA_DIR } from "./config.ts";
import { BackgroundVectorIndexer, type TextEmbedder } from "./memory-vectors.ts";

export const MODEL_DIR_NAME = "bge-small-en-v1.5";
export const MODEL_FILE_NAME = "model_quantized.onnx";
export const VOCAB_FILE_NAME = "vocab.txt";

export const MODEL_BASE_URL = "https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/main";
export const MODEL_URL = `${MODEL_BASE_URL}/onnx/${MODEL_FILE_NAME}`;
export const VOCAB_URL = `${MODEL_BASE_URL}/${VOCAB_FILE_NAME}`;

export const PINNED_MODEL_SHA256 = "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4";
export const PINNED_VOCAB_SHA256 = "07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3";

export const EMBED_WORKER_IDLE_MS = 60_000;
const EMBED_CALL_TIMEOUT_MS = 30_000;
const DOWNLOAD_RETRY_COOLDOWN_MS = 10 * 60_000;

export function modelDir(dataDir: string = DATA_DIR): string {
  return join(dataDir, "models", MODEL_DIR_NAME);
}

export function modelPaths(dataDir: string = DATA_DIR): { dir: string; modelPath: string; vocabPath: string } {
  const dir = modelDir(dataDir);
  return {
    dir,
    modelPath: join(dir, MODEL_FILE_NAME),
    vocabPath: join(dir, VOCAB_FILE_NAME),
  };
}

export function sha256Buffer(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function verifyFileSha256(filePath: string, expectedSha256: string): boolean {
  try {
    return sha256Buffer(readFileSync(filePath)) === expectedSha256;
  } catch {
    return false;
  }
}

async function downloadVerified(
  url: string,
  destPath: string,
  expectedSha256: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  if (existsSync(destPath) && verifyFileSha256(destPath, expectedSha256)) return;
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`Download failed (${response.status}) for ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256Buffer(bytes);
  if (actual !== expectedSha256) {
    throw new Error(`SHA-256 mismatch for ${destPath}: expected ${expectedSha256}, got ${actual}`);
  }
  const tmpPath = `${destPath}.${randomUUID()}.tmp`;
  writeFileSync(tmpPath, bytes, { mode: 0o600 });
  try {
    renameSync(tmpPath, destPath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export async function ensureBgeModelFiles(opts: {
  dataDir?: string;
  fetcher?: typeof fetch;
  modelUrl?: string;
  vocabUrl?: string;
  modelSha256?: string;
  vocabSha256?: string;
} = {}): Promise<{ modelPath: string; vocabPath: string }> {
  const { dir, modelPath, vocabPath } = modelPaths(opts.dataDir ?? DATA_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fetcher = opts.fetcher ?? fetch;
  await downloadVerified(opts.vocabUrl ?? VOCAB_URL, vocabPath, opts.vocabSha256 ?? PINNED_VOCAB_SHA256, fetcher);
  await downloadVerified(opts.modelUrl ?? MODEL_URL, modelPath, opts.modelSha256 ?? PINNED_MODEL_SHA256, fetcher);
  return { modelPath, vocabPath };
}

export class LocalOnnxEmbedder implements TextEmbedder {
  private readonly dataDir: string;
  private readonly idleExitMs: number;
  private readonly timeoutMs: number;
  private readonly autoDownload: boolean;
  private readonly fetcher: typeof fetch;
  private worker: Worker | null = null;
  private sequence = 0;
  private readonly pending = new Map<number, {
    resolve: (vectors: Float32Array[]) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private verified = false;
  private downloading: Promise<boolean> | null = null;
  private failedAt = 0;

  constructor(opts: {
    dataDir?: string;
    idleExitMs?: number;
    timeoutMs?: number;
    autoDownload?: boolean;
    fetcher?: typeof fetch;
  } = {}) {
    this.dataDir = opts.dataDir ?? DATA_DIR;
    this.idleExitMs = opts.idleExitMs ?? EMBED_WORKER_IDLE_MS;
    this.timeoutMs = opts.timeoutMs ?? EMBED_CALL_TIMEOUT_MS;
    this.autoDownload = opts.autoDownload ?? true;
    this.fetcher = opts.fetcher ?? fetch;
  }

  ready(): boolean {
    const { modelPath, vocabPath } = modelPaths(this.dataDir);
    if (!existsSync(modelPath) || !existsSync(vocabPath)) {
      this.verified = false;
      return false;
    }
    if (this.verified) return true;
    if (verifyFileSha256(modelPath, PINNED_MODEL_SHA256) && verifyFileSha256(vocabPath, PINNED_VOCAB_SHA256)) {
      this.verified = true;
      return true;
    }
    return false;
  }

  ensureModel(): void {
    if (!this.autoDownload || this.ready() || this.downloading) return;
    if (this.failedAt && Date.now() - this.failedAt < DOWNLOAD_RETRY_COOLDOWN_MS) return;
    this.downloading = ensureBgeModelFiles({ dataDir: this.dataDir, fetcher: this.fetcher })
      .then(() => {
        this.verified = true;
        this.failedAt = 0;
        return true;
      })
      .catch((error: unknown) => {
        this.failedAt = Date.now();
        console.warn(`semantic-recall: model download unavailable: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      })
      .finally(() => {
        this.downloading = null;
      });
  }

  async ensureModelReady(): Promise<boolean> {
    if (this.ready()) return true;
    this.ensureModel();
    if (!this.downloading) return this.ready();
    return this.downloading;
  }

  private spawnWorker(): Worker {
    if (this.worker) return this.worker;
    const { modelPath, vocabPath } = modelPaths(this.dataDir);
    const source = new URL("./memory-embed.worker.ts", import.meta.url);
    const worker = new Worker(existsSync(source) ? source : new URL("./memory-embed.worker.js", import.meta.url), {
      workerData: { modelPath, vocabPath, idleExitMs: this.idleExitMs },
      // Do not inherit test loaders or inspector ports into the worker.
      execArgv: [],
    });
    this.worker = worker;
    worker.on("message", (reply: { id: number; vectors?: Float32Array[]; error?: string }) => {
      if (this.worker !== worker) return;
      const req = this.pending.get(reply.id);
      if (!req) return;
      clearTimeout(req.timer);
      this.pending.delete(reply.id);
      if (reply.error) req.reject(new Error(reply.error));
      else req.resolve((reply.vectors ?? []).map((vec) => (vec instanceof Float32Array ? vec : new Float32Array(vec))));
      if (!this.pending.size) worker.unref();
    });
    worker.on("error", (error) => {
      if (this.worker === worker) this.resetWorker(error instanceof Error ? error : new Error(String(error)));
    });
    worker.on("exit", () => {
      if (this.worker === worker) this.resetWorker(new Error("Embedding worker exited"));
    });
    return worker;
  }

  private resetWorker(reason: Error): void {
    const active = this.worker;
    this.worker = null;
    for (const req of this.pending.values()) {
      clearTimeout(req.timer);
      req.reject(reason);
    }
    this.pending.clear();
    if (active) void active.terminate().catch(() => {});
  }

  embed(texts: readonly string[]): Promise<Float32Array[]> {
    if (!texts.length) return Promise.resolve([]);
    if (!this.ready()) {
      this.ensureModel();
      return Promise.reject(new Error("Embedding model is not ready"));
    }
    const worker = this.spawnWorker();
    worker.ref();
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.resetWorker(new Error("Embedding timed out"));
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage({ id, texts: [...texts] });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        this.resetWorker(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async close(): Promise<void> {
    const active = this.worker;
    this.worker = null;
    for (const req of this.pending.values()) {
      clearTimeout(req.timer);
      req.reject(new Error("Embedding worker closed"));
    }
    this.pending.clear();
    if (active) await active.terminate().catch(() => {});
  }
}

let sharedEmbedder: LocalOnnxEmbedder | null = null;
let sharedEmbedderDir: string | null = null;

export function defaultMemoryEmbedder(): LocalOnnxEmbedder {
  if (!sharedEmbedder || sharedEmbedderDir !== DATA_DIR) {
    if (sharedEmbedder) void sharedEmbedder.close();
    sharedEmbedder = new LocalOnnxEmbedder({ dataDir: DATA_DIR });
    sharedEmbedderDir = DATA_DIR;
  }
  return sharedEmbedder;
}

export const backgroundVectorIndexer = new BackgroundVectorIndexer(() => defaultMemoryEmbedder());

export async function closeMemoryEmbedder(): Promise<void> {
  backgroundVectorIndexer.stop();
  const active = sharedEmbedder;
  sharedEmbedder = null;
  sharedEmbedderDir = null;
  if (active) await active.close();
}
