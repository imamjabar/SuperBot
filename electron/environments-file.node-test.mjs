import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { migrateLegacyRemoteEnvironments } from "./environments-file.mjs";

function withTempAppData(t) {
  const appData = mkdtempSync(path.join(tmpdir(), "superbot-env-migrate-"));
  t.after(() => rmSync(appData, { recursive: true, force: true }));
  const legacyDir = path.join(appData, "openmausbot");
  const targetDir = path.join(appData, "SuperBot");
  fs.mkdirSync(legacyDir, { recursive: true });
  return {
    legacyFile: path.join(legacyDir, "environments.json"),
    targetFile: path.join(targetDir, "environments.json"),
  };
}

test("migrates only remote entries as version 2 with activeId on local, dropping secrets and local entries", (t) => {
  const { legacyFile, targetFile } = withTempAppData(t);
  writeFileSync(legacyFile, JSON.stringify({
    version: 2,
    environments: [
      { id: "vps-1", kind: "remote", name: "SuperBot VPS", origin: "https://superbot.taile267f1.ts.net", cookie: "secret", token: "tok", credentials: { a: 1 } },
      { id: "loc-1", kind: "local", name: "Work", dataDir: "/Users/me/.openmausbot-work" },
    ],
    activeId: "vps-1",
  }));

  assert.equal(migrateLegacyRemoteEnvironments({ targetFile, legacyFile, fs, path }), true);
  const written = JSON.parse(readFileSync(targetFile, "utf8"));
  assert.deepEqual(written, {
    version: 2,
    environments: [
      { id: "vps-1", kind: "remote", name: "SuperBot VPS", origin: "https://superbot.taile267f1.ts.net" },
    ],
    activeId: "local",
  });
});

test("does nothing when the new environments.json already exists", (t) => {
  const { legacyFile, targetFile } = withTempAppData(t);
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  const existing = JSON.stringify({ version: 2, environments: [], activeId: "local" }, null, 2) + "\n";
  writeFileSync(targetFile, existing);
  writeFileSync(legacyFile, JSON.stringify({
    version: 2,
    environments: [{ id: "vps-1", kind: "remote", name: "SuperBot VPS", origin: "https://superbot.taile267f1.ts.net" }],
    activeId: "vps-1",
  }));

  assert.equal(migrateLegacyRemoteEnvironments({ targetFile, legacyFile, fs, path }), false);
  assert.equal(readFileSync(targetFile, "utf8"), existing);
});

test("does nothing when the old environments.json is missing, malformed, or has no remote entries", (t) => {
  const { legacyFile, targetFile } = withTempAppData(t);
  assert.equal(migrateLegacyRemoteEnvironments({ targetFile, legacyFile, fs, path }), false);
  assert.equal(fs.existsSync(targetFile), false);

  writeFileSync(legacyFile, "{not valid json");
  assert.equal(migrateLegacyRemoteEnvironments({ targetFile, legacyFile, fs, path }), false);
  assert.equal(fs.existsSync(targetFile), false);

  writeFileSync(legacyFile, JSON.stringify({
    version: 2,
    environments: [{ id: "loc-1", kind: "local", name: "Work", dataDir: "/Users/me/.openmausbot-work" }],
    activeId: "loc-1",
  }));
  assert.equal(migrateLegacyRemoteEnvironments({ targetFile, legacyFile, fs, path }), false);
  assert.equal(fs.existsSync(targetFile), false);
});
