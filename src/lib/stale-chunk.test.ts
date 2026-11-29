import { describe, expect, it, vi } from "vitest";
import {
  isStaleChunkError,
  STALE_CHUNK_COOLDOWN_MS,
  STALE_CHUNK_RELOAD_KEY,
  tryReloadForStaleChunk,
} from "./stale-chunk";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
}

describe("isStaleChunkError", () => {
  it("matches dynamic import failures across Chromium, Safari, Firefox, and ChunkLoadError", () => {
    expect(isStaleChunkError(new TypeError("Failed to fetch dynamically imported module: https://app/assets/Settings-123.js"))).toBe(true);
    expect(isStaleChunkError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isStaleChunkError(new TypeError("error loading dynamically imported module: https://app/assets/chunk.js"))).toBe(true);
    const chunkError = new Error("Loading chunk 42 failed.");
    chunkError.name = "ChunkLoadError";
    expect(isStaleChunkError(chunkError)).toBe(true);
    expect(isStaleChunkError({ name: "ChunkLoadError", message: "boom" })).toBe(true);
    expect(isStaleChunkError("ChunkLoadError: missing chunk")).toBe(true);
  });

  it("ignores unrelated runtime and network errors", () => {
    expect(isStaleChunkError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isStaleChunkError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
    expect(isStaleChunkError(undefined)).toBe(false);
  });
});

describe("tryReloadForStaleChunk", () => {
  it("reloads once and blocks further reloads for 60 seconds", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    const err = new TypeError("Failed to fetch dynamically imported module");

    expect(tryReloadForStaleChunk(err, { storage, now: 100_000, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(STALE_CHUNK_RELOAD_KEY)).toBe("100000");

    expect(tryReloadForStaleChunk(err, { storage, now: 100_000 + STALE_CHUNK_COOLDOWN_MS - 1, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(tryReloadForStaleChunk(err, { storage, now: 100_000 + STALE_CHUNK_COOLDOWN_MS, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload for non-chunk errors or when sessionStorage is unavailable", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    expect(tryReloadForStaleChunk(new Error("regular error"), { storage, now: 1_000, reload })).toBe(false);
    expect(tryReloadForStaleChunk(new TypeError("Importing a module script failed"), { storage: null, now: 1_000, reload })).toBe(false);
    const throwing = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    expect(tryReloadForStaleChunk(new TypeError("Importing a module script failed"), { storage: throwing, now: 1_000, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
