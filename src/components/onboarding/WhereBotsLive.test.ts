// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOT_HOME_STORAGE_KEY } from "@/lib/bot-home";
import { setLocale } from "@/lib/i18n";
import { EMPTY_ONBOARDING, LOCAL_VIEWER, WELCOME_VERSION } from "@/lib/onboarding";

const store = vi.hoisted(() => ({ state: {} as Record<string, unknown>, dispatch: vi.fn(), api: vi.fn() }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: store.state, dispatch: store.dispatch }), api: store.api }));
vi.mock("@/lib/analytics", () => ({ emailGateDone: () => false }));
vi.mock("./WelcomeFlow", () => ({
  WelcomeFlow: () => createElement("div", { "data-mock-welcome-flow": "true" }, "WelcomeFlow"),
}));

const { WhereBotsLive } = await import("./WhereBotsLive");
const { WelcomeGate } = await import("./WelcomeGate");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, String(value)),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
  };
};

const flush = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
};

const buttonByText = (label: string) =>
  [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);

const buttonByAria = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

const VPS = { id: "vps-1", kind: "remote" as const, name: "SuperBot VPS", origin: "https://superbot.taile267f1.ts.net" };
const LOCAL_ENV = { id: "loc-1", kind: "local" as const, name: "Work", dataDir: "/Users/me/.openmausbot-work" };

function stubDesktop({
  environments: envOverrides = {},
  computerSharing: sharingOverrides = {},
  botHomeInitial = null as "local" | "remote" | null,
} = {}) {
  let savedChoice: "local" | "remote" | null = botHomeInitial;
  const environments = {
    state: vi.fn().mockResolvedValue({
      localOrigin: "http://127.0.0.1:8799",
      remote: false,
      packaged: true,
      activeId: "local",
      environments: [LOCAL_ENV, VPS],
    }),
    switch: vi.fn().mockResolvedValue(undefined),
    addFromLink: vi.fn().mockResolvedValue(true),
    saveFromLink: vi.fn().mockResolvedValue({
      id: "new-vps",
      name: "new.example.ts.net",
      origin: "https://new.example.ts.net",
      url: "https://new.example.ts.net",
    }),
    create: vi.fn(),
    pickDir: vi.fn(),
    forget: vi.fn(),
    ...envOverrides,
  };
  const computerSharing = {
    state: vi.fn(),
    chooseFolder: vi.fn().mockResolvedValue(null),
    save: vi.fn().mockResolvedValue({ enabled: true, folders: [], terminal: true, computer: false }),
    queue: vi.fn().mockResolvedValue({ folders: [], terminal: true, computer: false }),
    revoke: vi.fn(),
    activity: vi.fn(),
    ...sharingOverrides,
  };
  const desktopBotHome = {
    choice: vi.fn(() => savedChoice),
    set: vi.fn(async (choice: "local" | "remote") => {
      savedChoice = choice;
      return true;
    }),
  };
  (window as unknown as { ogb?: unknown }).ogb = {
    platform: "darwin",
    remoteClient: { active: false },
    environments,
    computerSharing,
    desktopBotHome,
  };
  return { environments, computerSharing, desktopBotHome };
}

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("localStorage", memoryStorage());
  store.dispatch.mockReset();
  store.api.mockReset();
  store.state = {
    config: { onboarding: EMPTY_ONBOARDING },
    welcomeOpen: false,
    appSettingsOpen: false,
    appSettingsSection: "general",
    bots: [],
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as unknown as { ogb?: unknown }).ogb;
  vi.unstubAllGlobals();
});

describe("WhereBotsLive", () => {
  it("shows both choices and 'On this Mac' records the choice and continues", async () => {
    const { desktopBotHome } = stubDesktop();
    const onLocal = vi.fn();
    await act(async () => {
      root.render(createElement(WhereBotsLive, { onLocal }));
    });

    expect(host.querySelector("h1")?.textContent).toBe("Where do your bots live?");
    expect(host.textContent).toContain("On this Mac");
    expect(host.textContent).toContain("Bots run here and use this Mac's resources.");
    expect(host.textContent).toContain("On my server (VPS)");
    expect(host.textContent).toContain("Bots run on your server around the clock. This Mac connects to it.");

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="local"]')!.click();
    });
    await flush();

    expect(desktopBotHome.set).toHaveBeenCalledWith("local");
    expect(onLocal).toHaveBeenCalledTimes(1);
  });

  it("lists saved remote servers and Connect saves sharing {terminal:true, computer:false} before switching", async () => {
    const order: string[] = [];
    const folder = { id: "f-1", name: "Projects", path: "/Users/me/Projects", write: false };
    const { environments, computerSharing, desktopBotHome } = stubDesktop({
      computerSharing: {
        chooseFolder: vi.fn().mockResolvedValueOnce(folder),
        save: vi.fn(async () => {
          order.push("save");
          return { enabled: true, folders: [folder], terminal: true, computer: false };
        }),
      },
      environments: {
        switch: vi.fn(async () => {
          order.push("switch");
        }),
      },
    });

    await act(async () => {
      root.render(createElement(WhereBotsLive, { onLocal: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="remote"]')!.click();
    });
    await flush();

    expect(host.textContent).toContain("SuperBot VPS");
    expect(host.textContent).toContain("https://superbot.taile267f1.ts.net");
    expect(host.textContent).not.toContain("/Users/me/.openmausbot-work");

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(true);

    await act(async () => {
      buttonByText("Choose folders…")!.click();
    });
    await flush();
    expect(host.textContent).toContain("Projects");

    await act(async () => {
      buttonByAria("Connect to SuperBot VPS")!.click();
    });
    await flush();

    expect(computerSharing.save).toHaveBeenCalledWith("vps-1", {
      folders: [folder],
      terminal: true,
      computer: false,
    });
    expect(desktopBotHome.set).toHaveBeenCalledWith("remote");
    expect(environments.switch).toHaveBeenCalledWith("vps-1");
    expect(order).toEqual(["save", "switch"]);
  });

  it("saves no sharing grant when the checkbox is unchecked", async () => {
    const { environments, computerSharing, desktopBotHome } = stubDesktop();

    await act(async () => {
      root.render(createElement(WhereBotsLive, { onLocal: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="remote"]')!.click();
    });
    await flush();

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => {
      checkbox.click();
    });
    expect(checkbox.checked).toBe(false);

    await act(async () => {
      buttonByAria("Connect to SuperBot VPS")!.click();
    });
    await flush();

    expect(computerSharing.save).not.toHaveBeenCalled();
    expect(desktopBotHome.set).toHaveBeenCalledWith("remote");
    expect(environments.switch).toHaveBeenCalledWith("vps-1");
  });

  it("shows a plain inline error and does not switch when the server refuses lending", async () => {
    const { environments, computerSharing } = stubDesktop({
      computerSharing: {
        save: vi.fn().mockRejectedValue(new Error("Error invoking remote method 'sharing:save': Error: Update this server to enable computer sharing")),
      },
    });

    await act(async () => {
      root.render(createElement(WhereBotsLive, { onLocal: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="remote"]')!.click();
    });
    await flush();

    await act(async () => {
      buttonByAria("Connect to SuperBot VPS")!.click();
    });
    await flush();

    expect(computerSharing.save).toHaveBeenCalled();
    expect(computerSharing.queue).not.toHaveBeenCalled();
    expect(environments.switch).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Your server doesn't accept shared computers yet. Turn on Shared computers in its settings.",
    );
  });

  it("queues the sharing grant and still switches when save rejects because the server is not signed in yet", async () => {
    const order: string[] = [];
    const { environments, computerSharing, desktopBotHome } = stubDesktop({
      computerSharing: {
        save: vi.fn(async () => {
          order.push("save");
          throw new Error("Error invoking remote method 'sharing:save': Error: Complete server pairing or sign-in first");
        }),
        queue: vi.fn(async () => {
          order.push("queue");
          return { folders: [], terminal: true, computer: false };
        }),
      },
      environments: {
        switch: vi.fn(async () => {
          order.push("switch");
        }),
      },
    });

    await act(async () => {
      root.render(createElement(WhereBotsLive, { onLocal: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="remote"]')!.click();
    });
    await flush();

    await act(async () => {
      buttonByAria("Connect to SuperBot VPS")!.click();
    });
    await flush();

    expect(computerSharing.save).toHaveBeenCalledWith("vps-1", { folders: [], terminal: true, computer: false });
    expect(computerSharing.queue).toHaveBeenCalledWith("vps-1", { folders: [], terminal: true, computer: false });
    expect(desktopBotHome.set).toHaveBeenCalledWith("remote");
    expect(environments.switch).toHaveBeenCalledWith("vps-1");
    expect(order).toEqual(["save", "queue", "switch"]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("adds a new server address without switching first, saves sharing, then switches", async () => {
    const order: string[] = [];
    const { environments, computerSharing } = stubDesktop({
      environments: {
        saveFromLink: vi.fn(async () => {
          order.push("add");
          return { id: "new-vps", name: "new.example.ts.net", origin: "https://new.example.ts.net", url: "https://new.example.ts.net" };
        }),
        switch: vi.fn(async () => {
          order.push("switch");
        }),
      },
      computerSharing: {
        save: vi.fn(async () => {
          order.push("save");
          return { enabled: true, folders: [], terminal: true, computer: false };
        }),
      },
    });

    await act(async () => {
      root.render(createElement(WhereBotsLive, { onLocal: vi.fn() }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="remote"]')!.click();
    });
    await flush();

    const input = host.querySelector<HTMLInputElement>('input[placeholder="https://superbot.example.ts.net"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "https://new.example.ts.net");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = host.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(environments.saveFromLink).toHaveBeenCalledWith("https://new.example.ts.net");
    expect(computerSharing.save).toHaveBeenCalledWith("new-vps", { folders: [], terminal: true, computer: false });
    expect(environments.switch).toHaveBeenCalledWith("new-vps");
    expect(order).toEqual(["add", "save", "switch"]);
  });
});

describe("WelcomeGate integration for WhereBotsLive", () => {
  it("shows WhereBotsLive on the local desktop page before WelcomeFlow, continues on 'On this Mac', and asks only once", async () => {
    stubDesktop();

    await act(async () => {
      root.render(createElement(WelcomeGate, { viewer: LOCAL_VIEWER }));
    });
    await flush();

    expect(host.querySelector("[data-where-bots-live]")?.getAttribute("data-where-bots-live")).toBe("choose");
    expect(host.querySelector("[data-mock-welcome-flow]")).toBeNull();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="local"]')!.click();
    });
    await flush();

    expect(host.querySelector("[data-where-bots-live]")).toBeNull();
    expect(host.querySelector("[data-mock-welcome-flow]")).not.toBeNull();

    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(createElement(WelcomeGate, { viewer: LOCAL_VIEWER }));
    });
    await flush();

    expect(host.querySelector("[data-where-bots-live]")).toBeNull();
    expect(host.querySelector("[data-mock-welcome-flow]")).not.toBeNull();
  });

  it("does not show WhereBotsLive on a remote page, in a browser, or after onboarding completed", async () => {
    await act(async () => {
      root.render(createElement(WelcomeGate, { viewer: LOCAL_VIEWER }));
    });
    await flush();
    expect(host.querySelector("[data-where-bots-live]")).toBeNull();
    expect(host.querySelector("[data-mock-welcome-flow]")).not.toBeNull();

    (window as unknown as { ogb?: unknown }).ogb = { platform: "darwin", workspaces: {} };
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(createElement(WelcomeGate, { viewer: LOCAL_VIEWER }));
    });
    await flush();
    expect(host.querySelector("[data-where-bots-live]")).toBeNull();

    stubDesktop();
    store.state = {
      ...store.state,
      config: { onboarding: { ...EMPTY_ONBOARDING, completedAt: "2026-11-01T00:00:00.000Z", version: WELCOME_VERSION } },
    };
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => {
      root.render(createElement(WelcomeGate, { viewer: LOCAL_VIEWER }));
    });
    await flush();
    expect(host.querySelector("[data-where-bots-live]")).toBeNull();
    expect(host.querySelector("[data-mock-welcome-flow]")).toBeNull();
  });

  it("falls back to localStorage when desktopBotHome bridge is absent", async () => {
    const { environments } = stubDesktop();
    (window as unknown as { ogb?: unknown }).ogb = {
      platform: "darwin",
      remoteClient: { active: false },
      environments,
    };

    await act(async () => {
      root.render(createElement(WelcomeGate, { viewer: LOCAL_VIEWER }));
    });
    await flush();
    expect(host.querySelector("[data-where-bots-live]")).not.toBeNull();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-choice="local"]')!.click();
    });
    await flush();
    expect(localStorage.getItem(BOT_HOME_STORAGE_KEY)).toBe("local");
    expect(host.querySelector("[data-mock-welcome-flow]")).not.toBeNull();
  });
});
