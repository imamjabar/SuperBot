import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LentComputers } from "../lent-computers.ts";
import { SharedComputers } from "../shared-computers.ts";
import { createSharedComputerRoutes } from "./shared-computers.ts";
import type { RouteContext } from "./table.ts";

const SECRET = "a".repeat(64);
const ENV_ID = randomUUID();
const dirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), "omb-shared-route-"));
  dirs.push(dir);
  return join(dir, "lent.json");
}

function getSharedComputers(handler: ReturnType<typeof createSharedComputerRoutes>) {
  let response: { status: number; body: any } | null = null;
  const ctx = {
    req: { headers: {} },
    res: {},
    path: "/api/shared-computers",
    method: "GET",
    auth: { kind: "local" as const },
    json: (_res: unknown, status: number, body: unknown) => {
      response = { status, body };
    },
    readBody: async () => ({}),
  } as unknown as RouteContext;
  return handler(ctx).then(() => response!);
}

describe("GET /api/shared-computers online status", () => {
  it("reports online true while connected and recently seen, then false when stale, session ends, or disconnected", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T15:00:00.000Z"));
    let live = true;
    const computers = new SharedComputers(() => live, new LentComputers(tempFile()));
    const handler = createSharedComputerRoutes({
      enabled: () => true,
      computers,
      sessionLive: () => live,
      environmentId: ENV_ID,
      principal: () => "owner",
      personKey: () => "owner",
    });

    const id = randomUUID();
    computers.register(
      {
        id,
        name: "Imam's MacBook",
        environmentId: ENV_ID,
        platform: "darwin",
        folders: [{ id: randomUUID(), name: "Projects", write: true }],
        terminal: true,
        computer: false,
      },
      { session: "s1", person: "owner" },
      SECRET,
    );

    const fresh = await getSharedComputers(handler);
    expect(fresh.status).toBe(200);
    expect(fresh.body.known).toEqual([
      expect.objectContaining({
        id,
        name: "Imam's MacBook",
        platform: "darwin",
        online: true,
        scopes: expect.objectContaining({ folders: 1, terminal: true }),
      }),
    ]);
    expect(typeof fresh.body.known[0].scopes.folders).toBe("number");

    vi.advanceTimersByTime(45_000);
    const stale = await getSharedComputers(handler);
    expect(stale.body.known[0].online).toBe(false);

    // Re-registering brings it back online; ending its session marks it offline immediately.
    computers.register(
      {
        id,
        name: "Imam's MacBook",
        environmentId: ENV_ID,
        platform: "darwin",
        folders: [{ id: randomUUID(), name: "Projects", write: true }],
        terminal: true,
        computer: false,
      },
      { session: "s1", person: "owner" },
      SECRET,
    );
    expect((await getSharedComputers(handler)).body.known[0].online).toBe(true);

    live = false;
    expect((await getSharedComputers(handler)).body.known[0].online).toBe(false);

    live = true;
    computers.disconnect(id, "s1", SECRET, true);
    expect((await getSharedComputers(handler)).body.known[0].online).toBe(false);
    computers.close();
  });
});
