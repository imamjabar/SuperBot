// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";

const fixture = vi.hoisted(() => ({
  config: { features: { sharedComputers: true } } as Record<string, unknown>,
  api: vi.fn(),
}));

vi.mock("@/state/store", () => ({
  useStore: () => ({ state: { config: fixture.config } }),
  api: fixture.api,
}));

import { LentComputersCard, type LentComputerItem } from "./LentComputersCard";

let host: HTMLDivElement;
let root: Root;

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-29T15:00:00.000Z"));
  setLocale("en");
  fixture.config = { features: { sharedComputers: true } };
  fixture.api.mockResolvedValue({ computers: [], known: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("LentComputersCard", () => {
  it("hides completely when features.sharedComputers is off", () => {
    fixture.config = { features: { sharedComputers: false } };
    flushSync(() => root.render(createElement(LentComputersCard)));
    expect(host.textContent).toBe("");
    expect(fixture.api).not.toHaveBeenCalled();
  });

  it("shows the empty state when no computer is lent yet", async () => {
    fixture.api.mockResolvedValue({ computers: [], known: [] });
    flushSync(() => root.render(createElement(LentComputersCard)));
    await flush();
    expect(host.textContent).toContain("Computers lent to this server");
    expect(host.textContent).toContain("No computer is lent yet. In the SuperBot Mac app, connect to this server and turn on Terminal.");
  });

  it("renders online and offline rows with last seen time and scopes, and refreshes every 30 s", async () => {
    const now = Date.now();
    const known: LentComputerItem[] = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Imam's MacBook",
        platform: "darwin",
        online: true,
        lastSeenAt: now - 5_000,
        scopes: { folders: 2, terminal: true, screen: false },
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        name: "Office PC",
        platform: "win32",
        online: false,
        lastSeenAt: now - 5 * 60_000,
        scopes: { folders: 1, terminal: false, screen: false },
      },
    ];
    fixture.api.mockResolvedValue({ computers: [], known });
    flushSync(() => root.render(createElement(LentComputersCard)));
    await flush();
    expect(host.textContent).toContain("Imam's MacBook · Online · Terminal · 2 folders");
    expect(host.textContent).toContain("Office PC · Offline (last seen 5 min ago) · 1 folder");
    expect(fixture.api).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(fixture.api).toHaveBeenCalledTimes(2);
  });
});
