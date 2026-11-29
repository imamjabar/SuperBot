// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { InstanceInfo } from "@/state/store";

const f = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; init?: RequestInit }>,
  modelsResponse: { ok: true, models: [{ id: "llama-3.3-70b", label: "Llama 3.3 70B" }, { id: "qwen-2.5", label: "Qwen 2.5" }] } as unknown,
  instances: [] as InstanceInfo[],
  bots: [{ id: "maus", name: "SuperBot", defaultBot: true }] as Array<{ id: string; name: string; defaultBot?: boolean }>,
  dispatch: vi.fn(),
}));

vi.mock("@/state/store", () => ({
  api: async (path: string, init?: RequestInit) => {
    f.calls.push({ path, init });
    if (path === "/api/openai-compat/models") return f.modelsResponse;
    if (path === "/api/config") return { openaiCompat: { configured: true, url: "https://api.groq.com/openai/v1" } };
    if (path.startsWith("/api/instances")) return { instances: f.instances };
    if (path.startsWith("/api/bots/")) return { ok: true };
    return {};
  },
  useStore: () => ({
    state: { instances: f.instances, bots: f.bots, config: null },
    dispatch: f.dispatch,
  }),
}));

vi.mock("@/lib/default-bot", async () => {
  const actual = await vi.importActual<typeof import("@/lib/default-bot")>("@/lib/default-bot");
  return { ...actual, useViewerEmail: () => null };
});

const { ConnectAiCompatRow } = await import("./ConnectAiCompat");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderForm(onConnected = vi.fn()) {
  await act(async () => {
    root.render(createElement(ConnectAiCompatRow, { open: true, onToggle: vi.fn(), onConnected }));
  });
  return onConnected;
}

beforeEach(() => {
  setLocale("en");
  f.calls = [];
  f.modelsResponse = {
    ok: true,
    models: [
      { id: "llama-3.3-70b", label: "Llama 3.3 70B" },
      { id: "qwen-2.5", label: "Qwen 2.5" },
    ],
  };
  f.instances = [];
  f.bots = [{ id: "maus", name: "SuperBot", defaultBot: true }];
  f.dispatch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("ConnectAiCompatRow", () => {
  it("quick-fill chips populate the Base URL", async () => {
    await renderForm();
    const urlInput = () => host.querySelector<HTMLInputElement>("[data-compat-url]")!;

    for (const [id, expected] of [
      ["openrouter", "https://openrouter.ai/api/v1"],
      ["groq", "https://api.groq.com/openai/v1"],
      ["deepseek", "https://api.deepseek.com/v1"],
      ["ollama", "http://localhost:11434/v1"],
    ]) {
      const chip = host.querySelector<HTMLButtonElement>(`[data-compat-chip="${id}"]`)!;
      await act(async () => { chip.click(); });
      expect(urlInput().value).toBe(expected);
    }
  });

  it("Check lists models via the server and turns Model into a select, or keeps free text when empty", async () => {
    await renderForm();
    const chip = host.querySelector<HTMLButtonElement>('[data-compat-chip="groq"]')!;
    await act(async () => { chip.click(); });
    await act(async () => {
      setInputValue(host.querySelector<HTMLInputElement>("[data-compat-key]")!, "gsk_test_123");
    });

    const checkBtn = host.querySelector<HTMLButtonElement>("[data-compat-check]")!;
    await act(async () => { checkBtn.click(); });

    expect(f.calls).toContainEqual({
      path: "/api/openai-compat/models",
      init: {
        method: "POST",
        body: JSON.stringify({ url: "https://api.groq.com/openai/v1", key: "gsk_test_123" }),
      },
    });
    const select = host.querySelector<HTMLSelectElement>("[data-compat-model-select]");
    expect(select).not.toBeNull();
    expect([...select!.options].map((o) => o.value)).toEqual(["llama-3.3-70b", "qwen-2.5"]);
    expect(select!.value).toBe("llama-3.3-70b");

    // Empty model list keeps free text input.
    f.modelsResponse = { ok: true, models: [] };
    await act(async () => { checkBtn.click(); });
    expect(host.querySelector("[data-compat-model-select]")).toBeNull();
    expect(host.querySelector("[data-compat-model-input]")).not.toBeNull();
    expect(host.querySelector("[data-compat-empty]")?.textContent).toContain("No models were listed");
  });

  it("shows plain-word errors for refused keys and unreachable URLs", async () => {
    await renderForm();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-compat-chip="openrouter"]')!.click(); });

    f.modelsResponse = { ok: false, reason: "rejected", status: 401 };
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-compat-check]")!.click(); });
    expect(host.querySelector("[data-compat-error]")?.textContent).toBe("The key was refused.");

    f.modelsResponse = { ok: false, reason: "unreachable" };
    await act(async () => { host.querySelector<HTMLButtonElement>("[data-compat-check]")!.click(); });
    expect(host.querySelector("[data-compat-error]")?.textContent).toContain("Could not reach that address");
  });

  it("Connect saves url/key/model through PUT /api/config, updates default bot, closes with notice, and never logs the key", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onConnected = await renderForm();
    const secret = "sk-or-secret-canary-4242";

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-compat-chip="openrouter"]')!.click(); });
    await act(async () => {
      setInputValue(host.querySelector<HTMLInputElement>("[data-compat-key]")!, secret);
      setInputValue(host.querySelector<HTMLInputElement>("[data-compat-model-input]")!, "openai/gpt-4o-mini");
    });

    const form = host.querySelector<HTMLFormElement>("[data-compat-form]")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(f.calls[0]).toEqual({
      path: "/api/config",
      init: {
        method: "PUT",
        body: JSON.stringify({
          openaiCompat: {
            url: "https://openrouter.ai/api/v1",
            key: secret,
            model: "openai/gpt-4o-mini",
          },
        }),
      },
    });
    expect(f.calls.some((c) => c.path === "/api/instances?fresh=1")).toBe(true);
    expect(f.calls.some((c) => c.path === "/api/bots/maus" && c.init?.method === "PATCH")).toBe(true);
    expect(f.dispatch).toHaveBeenCalledWith({
      type: "notice",
      notice: { kind: "note", botName: null, text: "Connected. Say hi to SuperBot." },
    });
    expect(onConnected).toHaveBeenCalledOnce();

    const allLogs = JSON.stringify([logSpy.mock.calls, warnSpy.mock.calls, errorSpy.mock.calls]);
    expect(allLogs).not.toContain(secret);
  });

  it("allows connecting local Ollama without an API key", async () => {
    const onConnected = await renderForm();
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-compat-chip="ollama"]')!.click(); });
    await act(async () => {
      setInputValue(host.querySelector<HTMLInputElement>("[data-compat-model-input]")!, "llama3.2");
    });

    const form = host.querySelector<HTMLFormElement>("[data-compat-form]")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(f.calls[0]).toEqual({
      path: "/api/config",
      init: {
        method: "PUT",
        body: JSON.stringify({
          openaiCompat: {
            url: "http://localhost:11434/v1",
            key: "local",
            model: "llama3.2",
          },
        }),
      },
    });
    expect(onConnected).toHaveBeenCalledOnce();
  });
});
