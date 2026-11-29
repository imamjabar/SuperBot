import { ownerOrAdmin } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const OPENAI_COMPAT_MODELS_TIMEOUT_MS = 10_000;
const MAX_MODELS = 500;
const MAX_KEY_LENGTH = 4096;

export interface OpenAiCompatModel {
  id: string;
  label: string;
}

export type OpenAiCompatModelsResult =
  | { ok: true; models: OpenAiCompatModel[] }
  | { ok: false; reason: "invalid_url" | "invalid_key" | "rejected" | "unreachable" | "unexpected"; status?: number };

/** Origin and path only, http(s) without credentials, query, fragment or control characters. */
export function normalizeOpenAiCompatUrl(raw: string): string | null {
  const input = raw.trim();
  if (!input || input.length > 2048) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f\\?#]/u.test(input)) return null;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (input.slice(input.indexOf("://") + 3).split("/")[0]?.includes("@")) return null;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
}

function parseModels(body: unknown): OpenAiCompatModel[] {
  const record = body && typeof body === "object" && !Array.isArray(body)
    ? (body as { data?: unknown; models?: unknown })
    : null;
  const list = Array.isArray(body)
    ? body
    : Array.isArray(record?.data)
      ? record.data
      : Array.isArray(record?.models)
        ? record.models
        : [];
  const seen = new Set<string>();
  const models: OpenAiCompatModel[] = [];
  for (const entry of list) {
    const item = entry && typeof entry === "object" ? (entry as { id?: unknown; name?: unknown }) : null;
    const rawId = typeof item?.id === "string" ? item.id.trim() : typeof item?.name === "string" ? item.name.trim() : "";
    // eslint-disable-next-line no-control-regex
    if (!rawId || rawId.length > 200 || /[\u0000-\u001f\u007f]/u.test(rawId) || seen.has(rawId)) continue;
    seen.add(rawId);
    // eslint-disable-next-line no-control-regex
    const rawName = typeof item?.name === "string" ? item.name.replace(/[\u0000-\u001f\u007f]/gu, "").trim() : "";
    models.push({ id: rawId, label: rawName || rawId });
    if (models.length >= MAX_MODELS) break;
  }
  return models;
}

export async function listOpenAiCompatModels(
  input: { url: string; key?: string },
  fetchImpl: typeof fetch = fetch,
  timeoutMs = OPENAI_COMPAT_MODELS_TIMEOUT_MS,
): Promise<OpenAiCompatModelsResult> {
  const base = normalizeOpenAiCompatUrl(input.url);
  if (!base) return { ok: false, reason: "invalid_url" };
  const key = (input.key ?? "").trim();
  // eslint-disable-next-line no-control-regex
  if (key && (key.length > MAX_KEY_LENGTH || /[\u0000-\u0020\u007f]/u.test(key))) {
    return { ok: false, reason: "invalid_key" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Never follow redirects so an API key cannot be replayed to another host.
    const response = await fetchImpl(`${base}/models`, {
      method: "GET",
      headers: key ? { authorization: `Bearer ${key}` } : {},
      signal: controller.signal,
      redirect: "manual",
    });
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => {});
      return { ok: false, reason: "rejected", status: response.status };
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return { ok: false, reason: "unexpected", status: response.status };
    }
    const body: unknown = await response.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return { ok: false, reason: "unexpected", status: response.status };
    }
    return { ok: true, models: parseModels(body) };
  } catch {
    return { ok: false, reason: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

export function createOpenAiCompatModelsRoutes(options: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): RouteHandler {
  const { fetchImpl = fetch, timeoutMs = OPENAI_COMPAT_MODELS_TIMEOUT_MS } = options;
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/openai-compat/models" || method !== "POST") return PASS;
    // Security: the server fetches a caller-chosen URL, so only people who may change AI settings can ask it to.
    if (!ownerOrAdmin(auth)) return json(res, 403, { error: "Only the owner or an admin can connect an AI." });
    res.setHeader("cache-control", "no-store");
    const body = await readBody(req, 8192);
    const url = typeof body?.url === "string" ? body.url : "";
    if (body?.key !== undefined && typeof body.key !== "string") {
      return json(res, 400, { ok: false, reason: "invalid_key" });
    }
    const key = typeof body?.key === "string" ? body.key : "";
    const result = await listOpenAiCompatModels({ url, key }, fetchImpl, timeoutMs);
    if (!result.ok && (result.reason === "invalid_url" || result.reason === "invalid_key")) {
      return json(res, 400, result);
    }
    return json(res, 200, result);
  };
}

export const openAiCompatModelsRoutes: RouteHandler = createOpenAiCompatModelsRoutes();
