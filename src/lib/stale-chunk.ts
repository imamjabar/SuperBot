export const STALE_CHUNK_RELOAD_KEY = "omb:stale-chunk-reload-at";
export const STALE_CHUNK_COOLDOWN_MS = 60_000;

const STALE_CHUNK_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /Loading (?:CSS )?chunk [\w-]+ failed/i,
  /\bChunkLoadError\b/,
];

function errorParts(error: unknown): { name: string; message: string } {
  if (typeof error === "string") return { name: "", message: error };
  if (error && typeof error === "object") {
    const candidate = error as { name?: unknown; message?: unknown };
    return {
      name: typeof candidate.name === "string" ? candidate.name : "",
      message: typeof candidate.message === "string" ? candidate.message : "",
    };
  }
  return { name: "", message: "" };
}

export function isStaleChunkError(error: unknown): boolean {
  const { name, message } = errorParts(error);
  if (name === "ChunkLoadError") return true;
  return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(message));
}

type ReloadStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): ReloadStorage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function tryReloadForStaleChunk(
  error: unknown,
  options?: {
    storage?: ReloadStorage | null;
    now?: number;
    reload?: () => void;
  },
): boolean {
  if (!isStaleChunkError(error)) return false;
  const storage = options && "storage" in options ? options.storage : defaultStorage();
  if (!storage) return false;
  const now = options?.now ?? Date.now();
  try {
    const raw = storage.getItem(STALE_CHUNK_RELOAD_KEY);
    if (raw !== null) {
      const last = Number(raw);
      if (Number.isFinite(last) && now - last >= 0 && now - last < STALE_CHUNK_COOLDOWN_MS) {
        return false;
      }
    }
    storage.setItem(STALE_CHUNK_RELOAD_KEY, String(now));
  } catch {
    return false;
  }
  const reload = options?.reload ?? (() => window.location.reload());
  reload();
  return true;
}
