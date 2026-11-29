// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { Bot, InstanceInfo } from "@/state/store";

const fx = vi.hoisted(() => ({
  instances: [] as InstanceInfo[],
  bots: [] as Bot[],
  config: {} as Record<string, unknown>,
  listeners: new Set<() => void>(),
  api: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock("@/state/store", async (original) => {
  const actual = await original<typeof import("@/state/store")>();
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    fx.listeners.add(listener);
    return () => { fx.listeners.delete(listener); };
  };
  let snap = { instances: fx.instances, bots: fx.bots, config: fx.config };
  const read = () => (
    snap.instances === fx.instances && snap.bots === fx.bots && snap.config === fx.config
      ? snap
      : (snap = { instances: fx.instances, bots: fx.bots, config: fx.config })
  );
  return {
    ...actual,
    api: (...args: unknown[]) => fx.api(...args),
    useStore: () => {
      const { instances, bots, config } = useSyncExternalStore(subscribe, read);
      return {
        state: { ...actual.initialState, instances, bots, config: config as never },
        dispatch: fx.dispatch,
        refreshInstances: async () => {},
        refreshModels: async () => {},
      };
    },
  };
});

vi.mock("@/lib/default-bot", async (original) => ({
  ...await original<typeof import("@/lib/default-bot")>(),
  useViewerEmail: () => null,
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const { EnginesSettings } = await import("../EnginesSettings");
const { KeysPage } = await import("../keys/KeysPage");
const { SIMPLE_OTHER_KEY_SECTIONS } = await import("./ai-catalog");

let host: HTMLDivElement;
let root: Root;

function publish() {
  for (const listener of Array.from(fx.listeners)) listener();
}

function setInstances(next: InstanceInfo[]) {
  fx.instances = next;
  publish();
}

function type(input: HTMLInputElement, value: string) {
  flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function makeInstance(overrides: Partial<InstanceInfo> & { instanceId: string; driverKind: string; displayName: string }): InstanceInfo {
  return {
    cliDefault: overrides.access === "api" ? undefined : overrides.instanceId,
    snapshot: { state: "unavailable" },
    models: { default: "m", options: [] },
    ...overrides,
  };
}

const FIXTURE_INSTANCES: InstanceInfo[] = [
  makeInstance({
    instanceId: "claude",
    driverKind: "claudeAgent",
    displayName: "Claude",
    snapshot: { state: "available", authenticated: true, account: { email: "ada@example.test" } },
    authentication: { method: "paste-code", signOut: true },
  }),
  makeInstance({
    instanceId: "codex",
    driverKind: "codex",
    displayName: "ChatGPT",
    snapshot: { state: "available", authenticated: false, chatgptPlan: true },
    authentication: { method: "device-code", signOut: true },
  }),
  makeInstance({
    instanceId: "grok",
    driverKind: "grokAgent",
    displayName: "Grok",
    snapshot: { state: "unavailable" },
  }),
  makeInstance({
    instanceId: "antigravity",
    driverKind: "antigravityAgent",
    displayName: "Antigravity",
    snapshot: { state: "unavailable" },
  }),
  makeInstance({
    instanceId: "kimi",
    driverKind: "kimiAgent",
    displayName: "Kimi",
    snapshot: { state: "unavailable" },
  }),
  makeInstance({
    instanceId: "openrouter",
    driverKind: "openai-compat",
    displayName: "OpenRouter",
    access: "api",
    snapshot: { state: "unavailable" },
  }),
  makeInstance({
    instanceId: "mistral",
    driverKind: "mistral",
    displayName: "Mistral",
    access: "api",
    snapshot: { state: "unavailable" },
  }),
  makeInstance({
    instanceId: "openaiCompat",
    driverKind: "openai-compat",
    displayName: "Other (OpenAI-compatible)",
    access: "api",
    snapshot: { state: "unavailable" },
  }),
];

const renderSimple = () => flushSync(() => root.render(createElement(EnginesSettings, { simple: true })));
const listRowIds = () => [...host.querySelectorAll<HTMLElement>("[data-simple-engine]")].map((el) => el.dataset.simpleEngine);

beforeEach(() => {
  setLocale("en");
  fx.instances = FIXTURE_INSTANCES.map((i) => ({ ...i, snapshot: { ...i.snapshot } }));
  fx.bots = [{ id: "bot-1", defaultBot: true, modelSelection: { instanceId: "claude", model: "sonnet" } } as unknown as Bot];
  fx.config = {};
  fx.api.mockReset();
  fx.api.mockResolvedValue({ instances: [] });
  fx.dispatch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
});

describe("Simple Settings → AI", () => {
  it("lists only connected and mid-setup providers with count chip, Default chip, and no Needs setup rows", () => {
    renderSimple();
    expect(listRowIds()).toEqual(["claude", "codex"]);
    expect(host.querySelector("[data-ai-connected-count]")?.textContent).toBe("1 connected");
    const claudeRow = host.querySelector<HTMLElement>('[data-simple-engine="claude"]')!;
    expect(claudeRow.textContent).toContain("ada@example.test");
    expect(claudeRow.querySelector("[data-ai-default]")?.textContent).toBe("Default");
    const codexRow = host.querySelector<HTMLElement>('[data-simple-engine="codex"]')!;
    expect(codexRow.textContent).toContain("Sign-in needed");
    expect(codexRow.textContent).toContain("Sign in");
    expect(host.textContent).not.toContain("Needs setup");
    expect(host.textContent).not.toContain("Mistral");
  });

  it("shows the empty state when no AI is connected", () => {
    fx.instances = FIXTURE_INSTANCES.filter((i) => i.instanceId === "mistral" || i.instanceId === "openrouter");
    renderSimple();
    expect(listRowIds()).toEqual([]);
    expect(host.querySelector("[data-ai-empty]")?.textContent).toContain("No AI connected yet. Your bots need one to answer.");
    expect(host.querySelector("[data-ai-add]")?.textContent).toContain("Add an AI");
  });

  it("drills into detail view on row click and returns on Back button or Escape", () => {
    renderSimple();
    flushSync(() => host.querySelector<HTMLButtonElement>('[data-simple-engine="claude"]')!.click());
    expect(host.querySelector('[data-ai-detail="claude"]')).not.toBeNull();
    expect(host.querySelector('[data-account="claude"]')).not.toBeNull();

    flushSync(() => host.querySelector<HTMLButtonElement>("[data-ai-back]")!.click());
    expect(host.querySelector("[data-ai-detail]")).toBeNull();
    expect(listRowIds()).toEqual(["claude", "codex"]);

    flushSync(() => host.querySelector<HTMLButtonElement>('[data-simple-engine="claude"]')!.click());
    expect(host.querySelector('[data-ai-detail="claude"]')).not.toBeNull();
    flushSync(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(host.querySelector("[data-ai-detail]")).toBeNull();
    expect(listRowIds()).toEqual(["claude", "codex"]);
  });

  it("opens the Add an AI picker with popular tiles and filters the full list via search", () => {
    renderSimple();
    flushSync(() => host.querySelector<HTMLButtonElement>("[data-ai-add]")!.click());
    expect(host.querySelector("[data-ai-picker]")).not.toBeNull();
    const popularIds = [...host.querySelectorAll<HTMLElement>("[data-ai-popular-tile]")].map((el) => el.dataset.aiPopularTile);
    expect(popularIds).toEqual(["claude", "codex", "grok", "antigravity", "kimi", "openrouter", "openaiCompat", "lmStudio"]);
    expect(host.querySelector('[data-ai-popular-tile="claude"]')?.getAttribute("data-ai-connected")).toBe("true");
    expect(host.querySelector('[data-ai-popular-tile="openrouter"]')?.getAttribute("data-ai-connected")).toBe("false");

    const allBefore = [...host.querySelectorAll<HTMLElement>("[data-ai-picker-row]")].map((el) => el.dataset.aiPickerRow);
    expect(allBefore).toEqual(["mistral"]);

    const search = host.querySelector<HTMLInputElement>("[data-ai-picker-search]")!;
    type(search, "mistral");
    expect([...host.querySelectorAll<HTMLElement>("[data-ai-picker-row]")].map((el) => el.dataset.aiPickerRow)).toEqual(["mistral"]);

    type(search, "Anthropic");
    expect([...host.querySelectorAll<HTMLElement>("[data-ai-picker-row]")].map((el) => el.dataset.aiPickerRow)).toEqual(["claude"]);

    type(search, "zzz");
    expect(host.querySelector("[data-ai-picker-empty]")?.textContent).toBe("No AI services match “zzz”.");
  });

  it("opens the key input when picking an API-key provider, and returns with highlight once ready", async () => {
    renderSimple();
    flushSync(() => host.querySelector<HTMLButtonElement>("[data-ai-add]")!.click());
    flushSync(() => host.querySelector<HTMLButtonElement>('[data-ai-popular-tile="openrouter"]')!.click());
    expect(host.querySelector('[data-ai-detail="openrouter"]')).not.toBeNull();
    expect(host.querySelector('[data-key-row="openrouter"] [data-key-input]')).not.toBeNull();

    flushSync(() => {
      setInstances(fx.instances.map((i) => (
        i.instanceId === "openrouter"
          ? { ...i, snapshot: { state: "available", authenticated: true } }
          : i
      )));
    });
    await vi.waitFor(() => expect(host.querySelector("[data-ai-detail]")).toBeNull());
    expect(listRowIds()).toContain("openrouter");
    expect(host.querySelector('[data-simple-engine="openrouter"]')?.hasAttribute("data-ai-highlight")).toBe(true);
  });

  it("opens the detail view instead of setup when clicking an already-connected popular tile", () => {
    renderSimple();
    flushSync(() => host.querySelector<HTMLButtonElement>("[data-ai-add]")!.click());
    flushSync(() => host.querySelector<HTMLButtonElement>('[data-ai-popular-tile="claude"]')!.click());
    const detail = host.querySelector<HTMLElement>('[data-ai-detail="claude"]')!;
    expect(detail).not.toBeNull();
    expect(detail.dataset.aiDetailMode).toBe("detail");
  });

  it("uses CompatForm for OpenAI-compatible setup and LmStudioServer for LM Studio setup", () => {
    renderSimple();
    flushSync(() => host.querySelector<HTMLButtonElement>("[data-ai-add]")!.click());
    flushSync(() => host.querySelector<HTMLButtonElement>('[data-ai-popular-tile="openaiCompat"]')!.click());
    expect(host.querySelector("[data-compat-form]")).not.toBeNull();

    flushSync(() => host.querySelector<HTMLButtonElement>("[data-ai-back]")!.click());
    flushSync(() => host.querySelector<HTMLButtonElement>('[data-ai-popular-tile="lmStudio"]')!.click());
    expect(host.querySelector('input[aria-label="Port"]')).not.toBeNull();
  });

  it("excludes ai and servers key rows from Other keys", () => {
    flushSync(() => root.render(createElement(KeysPage, { sections: SIMPLE_OTHER_KEY_SECTIONS })));
    const sectionIds = [...host.querySelectorAll<HTMLElement>("[data-keys-section]")].map((el) => el.dataset.keysSection);
    expect(sectionIds).not.toContain("ai");
    expect(sectionIds).not.toContain("servers");
    expect(host.querySelector('[data-key-row="openai"]')).toBeNull();
    expect(host.querySelector('[data-key-row="mistral"]')).toBeNull();
    expect(host.querySelector('[data-key-row="openaiCompat"]')).toBeNull();
    expect(host.querySelector('[data-key-row="lmStudio"]')).toBeNull();
  });
});
