import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { dispatchRoutes, type RouteHandler } from "./table.ts";
import { createOpenAiCompatModelsRoutes, normalizeOpenAiCompatUrl } from "./openai-compat-models.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

type Auth = Parameters<typeof dispatchRoutes>[1]["auth"];
const ADMIN = { kind: "loopback", scopes: ["admin", "client"] } as Auth;

async function serve(route: RouteHandler, auth: Auth = ADMIN): Promise<string> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes([route], {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth, json, readBody,
    });
    if (!handled) json(res, 404, { error: "not found" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("POST /api/openai-compat/models", () => {
  it("refuses anyone who can't change AI settings before fetching anything", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const base = await serve(createOpenAiCompatModelsRoutes({ fetchImpl: fetchSpy }), { kind: "loopback", trust: "service", scopes: [] } as unknown as Auth);
    const response = await fetch(`${base}/api/openai-compat/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://169.254.169.254/latest" }),
    });
    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("validates http(s) URLs only and rejects credentials, queries, fragments and other schemes", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const base = await serve(createOpenAiCompatModelsRoutes({ fetchImpl: fetchSpy }));
    for (const bad of [
      "",
      "ftp://example.com/v1",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://user:pass@example.com/v1",
      "https://example.com/v1?foo=bar",
      "https://example.com/v1#frag",
      "not a url",
    ]) {
      expect(normalizeOpenAiCompatUrl(bad)).toBeNull();
      const response = await fetch(`${base}/api/openai-compat/models`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: bad }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, reason: "invalid_url" });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("lists models with an optional key for local endpoints and never returns the key", async () => {
    const seen: Array<{ url: string; auth: string | null; redirect?: NonNullable<Parameters<typeof fetch>[1]>["redirect"] }> = [];
    const fetchStub: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(input), auth: headers.get("authorization"), redirect: init?.redirect });
      return new Response(JSON.stringify({
        data: [
          { id: "llama3.2", name: "Llama 3.2" },
          { id: "qwen2.5" },
          { id: "llama3.2" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const base = await serve(createOpenAiCompatModelsRoutes({ fetchImpl: fetchStub }));

    const local = await fetch(`${base}/api/openai-compat/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://localhost:11434/v1/" }),
    });
    expect(local.status).toBe(200);
    expect(local.headers.get("cache-control")).toBe("no-store");
    expect(await local.json()).toEqual({
      ok: true,
      models: [
        { id: "llama3.2", label: "Llama 3.2" },
        { id: "qwen2.5", label: "qwen2.5" },
      ],
    });
    expect(seen[0]).toEqual({ url: "http://localhost:11434/v1/models", auth: null, redirect: "manual" });

    const secret = "sk-secret-canary-9999";
    const remote = await fetch(`${base}/api/openai-compat/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://api.groq.com/openai/v1", key: secret }),
    });
    const raw = await remote.text();
    expect(remote.status).toBe(200);
    expect(raw).not.toContain(secret);
    expect(seen[1]).toEqual({
      url: "https://api.groq.com/openai/v1/models",
      auth: `Bearer ${secret}`,
      redirect: "manual",
    });
  });

  it("reports 401 and 403 as rejected without returning the key", async () => {
    const secret = "sk-bad-canary-1234";
    for (const status of [401, 403]) {
      const fetchStub: typeof fetch = async () => new Response(`bad key ${secret}`, { status });
      const base = await serve(createOpenAiCompatModelsRoutes({ fetchImpl: fetchStub }));
      const response = await fetch(`${base}/api/openai-compat/models`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://openrouter.ai/api/v1", key: secret }),
      });
      const raw = await response.text();
      expect(response.status).toBe(200);
      expect(raw).not.toContain(secret);
      expect(JSON.parse(raw)).toEqual({ ok: false, reason: "rejected", status });
    }
  });

  it("returns ok with an empty list when the endpoint lists no models", async () => {
    const fetchStub: typeof fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200 });
    const base = await serve(createOpenAiCompatModelsRoutes({ fetchImpl: fetchStub }));
    const response = await fetch(`${base}/api/openai-compat/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://api.deepseek.com/v1", key: "sk-test" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, models: [] });
  });

  it("times out hanging endpoints and reports unreachable without returning the key", async () => {
    const secret = "sk-timeout-canary-5678";
    const fetchStub: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error(`aborted ${secret}`)), { once: true });
    });
    const base = await serve(createOpenAiCompatModelsRoutes({ fetchImpl: fetchStub, timeoutMs: 40 }));
    const response = await fetch(`${base}/api/openai-compat/models`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://api.deepseek.com/v1", key: secret }),
    });
    const raw = await response.text();
    expect(response.status).toBe(200);
    expect(raw).not.toContain(secret);
    expect(JSON.parse(raw)).toEqual({ ok: false, reason: "unreachable" });
  });
});
