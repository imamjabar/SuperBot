import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createComputerSharing, SHARING_NOT_SIGNED_IN, SharingNotSignedInError } from "./computer-sharing.mjs";
import { createPendingComputerSharing } from "./pending-computer-sharing.mjs";

function scratch(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "superbot-pending-sharing-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("queues validated grants with computer:false at mode 0o600 and survives restart", async (t) => {
  const dir = scratch(t);
  const shared = path.join(dir, "Projects");
  mkdirSync(shared);
  const file = path.join(dir, "computer-sharing-pending.json");
  const folder = { id: randomUUID(), path: shared, write: false };

  const store = createPendingComputerSharing({ file });
  const queued = await store.queue("vps-1", { folders: [folder], terminal: true, computer: true });
  assert.equal(queued.terminal, true);
  assert.equal(queued.computer, false);
  assert.equal(queued.folders.length, 1);
  assert.equal(queued.folders[0].path, shared);
  assert.equal(store.has("vps-1"), true);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  const reopened = createPendingComputerSharing({ file });
  assert.equal(reopened.has("vps-1"), true);
  assert.deepEqual(reopened.get("vps-1"), queued);
});

test("applies a pending grant once through identity + validate + save and clears it afterwards", async (t) => {
  const dir = scratch(t);
  const shared = path.join(dir, "Notes");
  mkdirSync(shared);
  const file = path.join(dir, "computer-sharing-pending.json");
  const env = { id: "vps-1", name: "SuperBot VPS", origin: "https://superbot.example.ts.net" };
  const folder = { id: randomUUID(), path: shared, write: false };

  const store = createPendingComputerSharing({ file });
  await store.queue(env.id, { folders: [folder], terminal: true, computer: false });

  const info = { sessionId: randomUUID(), environmentId: randomUUID() };
  const calls = [];
  const sharing = {
    identity: async (target) => {
      calls.push(["identity", target.id]);
      return info;
    },
    save: async (target, grant, verified) => {
      calls.push(["save", target.id, grant, verified]);
      return { enabled: true, ...grant };
    },
  };

  assert.equal(await store.apply(env, { sharing }), true);
  assert.equal(store.has(env.id), false);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).pending, {});
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ["identity", "vps-1"]);
  assert.equal(calls[1][0], "save");
  assert.equal(calls[1][1], "vps-1");
  assert.equal(calls[1][2].terminal, true);
  assert.equal(calls[1][2].computer, false);
  assert.equal(calls[1][2].folders[0].path, shared);
  assert.deepEqual(calls[1][3], info);

  assert.equal(await store.apply(env, { sharing }), false);
  assert.equal(calls.length, 2);
});

test("failed apply keeps the pending entry, logs, and never throws", async (t) => {
  const dir = scratch(t);
  const file = path.join(dir, "computer-sharing-pending.json");
  const env = { id: "vps-1", name: "SuperBot VPS", origin: "https://superbot.example.ts.net" };

  const store = createPendingComputerSharing({ file });
  await store.queue(env.id, { folders: [], terminal: true, computer: false });

  const logs = [];
  const sharing = {
    identity: async () => { throw new Error("network hiccup"); },
    save: async () => { throw new Error("unreachable"); },
  };

  assert.equal(await store.apply(env, { sharing, log: (line) => logs.push(line) }), false);
  assert.equal(store.has(env.id), true);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /network hiccup/);
});

test("computerSharing.identity throws SharingNotSignedInError when unauthenticated, but refusal when sharedComputers is off", async (t) => {
  const dir = scratch(t);
  const env = { id: "vps-1", name: "SuperBot VPS", origin: "https://superbot.example.ts.net" };
  const json = (value, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    body: (async function* () { yield Buffer.from(JSON.stringify(value)); })(),
  });

  let sharedComputers = true;
  let sessionResponse = () => json({ kind: "none" });
  const sharing = createComputerSharing({
    file: path.join(dir, "computer-sharing.json"),
    environments: () => [env],
    enabled: async () => true,
    cuaConnection: async () => null,
    fetch: async (url) => {
      const route = new URL(url).pathname;
      if (route === "/api/auth/session") return sessionResponse();
      if (route === "/.well-known/superbot/environment") {
        return json({ environmentId: randomUUID(), capabilities: { sharedComputers } });
      }
      throw new Error(`unexpected route ${route}`);
    },
  });
  t.after(() => sharing.close());

  await assert.rejects(
    sharing.identity(env),
    (error) => error instanceof SharingNotSignedInError && error.code === SHARING_NOT_SIGNED_IN,
  );

  sessionResponse = () => json({ error: "unauthorized" }, 401);
  await assert.rejects(
    sharing.identity(env),
    (error) => error instanceof SharingNotSignedInError && error.code === SHARING_NOT_SIGNED_IN,
  );

  sharedComputers = false;
  await assert.rejects(
    sharing.identity(env),
    (error) => !(error instanceof SharingNotSignedInError) && /doesn't accept shared computers/.test(error.message),
  );
});
