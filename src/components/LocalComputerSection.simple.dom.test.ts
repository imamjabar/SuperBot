// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";

const fx = vi.hoisted(() => ({
  config: {
    features: { browser: true },
    browserEngine: { kind: "engine" },
  } as Record<string, unknown>,
  capabilities: {
    host: { platform: "darwin", label: "macOS", session: "desktop", packaged: true },
    localComputer: {
      available: false,
      support: "supported",
      enabled: true,
      status: "unavailable",
      message: "Accessibility required; grant access in System Settings",
    },
  } as unknown as DesktopCapabilities,
  status: {
    platform: "darwin",
    runtime: "docker",
    available: ["docker"],
    daemonUp: false,
    image: false,
    imageMatches: false,
    managed: false,
    container: "missing",
    network: "unknown",
    security: "unknown",
    persistence: "unknown",
    desktopReady: false,
    ready: false,
    problem: "Docker is not running",
    image_ref: "cua:latest",
    base_image_ref: "",
    driver_version: "0.37.0",
    container_name: "cua-shared",
    workspace_path: "/tmp/ws",
    workspace_guest_path: "/home/cua/workspace",
    viewer_url: "http://127.0.0.1:6901",
    idle_timeout_ms: 480 * 60_000,
    mode: "shared",
    max_instances: 2,
    commands: { install: null, runtimeStart: null, pull: null, run: null, start: null, stop: null, remove: null, view: "" },
  } as Record<string, unknown>,
  cloud: { configured: false, available: false, problem: null, instances: [] } as Record<string, unknown>,
  vps: { configured: false, available: false, vpsAliases: [], problem: null, instances: [] } as Record<string, unknown>,
  localVms: { instances: [], maxInstances: 2, available: true, problem: null } as Record<string, unknown>,
}));

vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    useStore: () => ({ state: { ...original.initialState, config: fx.config }, dispatch: vi.fn() }),
  };
});

vi.mock("./DesktopCapabilities", () => ({
  useDesktopCapabilities: () => ({ capabilities: fx.capabilities, ready: true }),
}));

const { LocalComputerSection } = await import("./LocalComputerSection");

let host: HTMLDivElement;
let root: Root;

function installFetchMock() {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const payload = url === "/api/local-computer"
      ? fx.status
      : url === "/api/computers/boxes"
        ? fx.cloud
        : url === "/api/computers/vps"
          ? fx.vps
          : url === "/api/local-computer/instances"
            ? fx.localVms
            : {};
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  }));
}

async function mount(simple: boolean) {
  flushSync(() => root.render(createElement(LocalComputerSection, { simple })));
  await vi.waitFor(() => {
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/computers/boxes", expect.anything());
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/computers/vps", expect.anything());
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/local-computer", expect.anything());
    expect(host.textContent).not.toContain("Checking…");
    expect(host.textContent).not.toContain("Checking cloud desktops…");
    expect(host.textContent).not.toContain("Checking desktops on your VPS…");
  });
}

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("ogb", { platform: "darwin", permOpenSettings: vi.fn(), relaunch: vi.fn() });
  fx.config = { features: { browser: true }, browserEngine: { kind: "engine" } };
  fx.capabilities = {
    host: { platform: "darwin", label: "macOS", session: "desktop", packaged: true },
    localComputer: {
      available: false,
      support: "supported",
      enabled: true,
      status: "unavailable",
      message: "Accessibility required; grant access in System Settings",
    },
  } as unknown as DesktopCapabilities;
  fx.status = {
    ...fx.status,
    container: "missing",
    ready: false,
    mode: "shared",
  };
  fx.cloud = { configured: false, available: false, problem: null, instances: [] };
  fx.vps = { configured: false, available: false, vpsAliases: [], problem: null, instances: [] };
  fx.localVms = { instances: [], maxInstances: 2, available: true, problem: null };
  installFetchMock();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("LocalComputerSection in Simple mode", () => {
  it("hides Boat and VPS when unconfigured, collapses Private desktop, titles Mac control plainly, and shows the summary line", async () => {
    await mount(true);

    expect(host.textContent).not.toContain("Cloud desktops");
    expect(host.textContent).not.toContain("Boat is not connected");
    expect(host.textContent).not.toContain("Open API keys");
    expect(host.textContent).not.toContain("Self-hosted VPS computers");

    expect(host.textContent).toContain("Let bots use this Mac's screen");
    expect(host.textContent).toContain("Open Accessibility Settings");

    const summary = host.querySelector("[data-computer-summary]");
    expect(summary?.textContent).toBe("Bots can use: Browser · This Mac's screen (needs permission) · Private desktop (off)");

    const disclosure = host.querySelector('[data-settings-disclosure="computer-private-desktop"]')!;
    expect(disclosure).not.toBeNull();
    const toggle = disclosure.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Private desktop on this Mac (advanced)");
    expect(toggle.textContent).toContain("A separate Linux desktop in Docker for bots to work in, isolated from your files.");
    const region = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(region.hidden).toBe(true);

    flushSync(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(region.hidden).toBe(false);
    expect(region.textContent).toContain("Private desktops");
    expect(region.textContent).toContain("Isolation");
    expect(region.textContent).toContain("Setup");
    expect(region.textContent).toContain("Safety and storage");
  });

  it("shows Boat when configured and VPS when an SSH alias is configured", async () => {
    fx.cloud = { configured: true, available: true, problem: null, instances: [] };
    fx.vps = { configured: true, available: true, vpsAliases: ["prod-vps"], problem: null, instances: [] };
    await mount(true);

    await vi.waitFor(() => {
      expect(host.textContent).toContain("Cloud desktops");
      expect(host.textContent).toContain("Self-hosted VPS computers");
    });
    expect(host.textContent).toContain("SSH host: prod-vps");
    const summary = host.querySelector("[data-computer-summary]");
    expect(summary?.textContent).toContain("Cloud desktops");
    expect(summary?.textContent).toContain("VPS desktops");
  });

  it("shows Private desktops directly without a disclosure when one exists or is running", async () => {
    fx.status = { ...fx.status, container: "running", ready: true };
    await mount(true);

    expect(host.querySelector('[data-settings-disclosure="computer-private-desktop"]')).toBeNull();
    expect(host.textContent).toContain("Private desktops");
    expect(host.textContent).toContain("Setup");
    const summary = host.querySelector("[data-computer-summary]");
    expect(summary?.textContent).toBe("Bots can use: Browser · This Mac's screen (needs permission) · Private desktop");
  });

  it("keeps Advanced mode unchanged with Boat, VPS, original Mac title, and expanded Private desktops", async () => {
    await mount(false);

    expect(host.querySelector("[data-computer-summary]")).toBeNull();
    expect(host.querySelector('[data-settings-disclosure="computer-private-desktop"]')).toBeNull();
    expect(host.textContent).toContain("Cloud desktops");
    expect(host.textContent).toContain("Boat is not connected");
    expect(host.textContent).toContain("Self-hosted VPS computers");
    expect(host.textContent).toContain("Allow control of this computer");
    expect(host.textContent).toContain("Private desktops");
    expect(host.textContent).toContain("Setup");
  });
});
