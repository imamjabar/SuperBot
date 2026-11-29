import assert from "node:assert/strict";
import test from "node:test";
import {
  createManualUpdateChecker,
  isUnsignedMacBuild,
  isValidManualDownloadUrl,
  MANUAL_UPDATE_API_URL,
  MANUAL_UPDATE_DOWNLOAD_URL,
} from "./manual-update-check.mjs";

function jsonResponse(body, { status = 200, etag } = {}) {
  const headers = new Map();
  if (etag) headers.set("etag", etag);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers.get(String(name).toLowerCase()) ?? null },
    json: async () => body,
  };
}

test("reports a newer stable release, caches ETag, and handles 304", async () => {
  const seenRequests = [];
  const updates = [];
  let call = 0;
  const checker = createManualUpdateChecker({
    currentVersion: "0.1.136",
    onUpdate: (value) => updates.push(value),
    fetchImpl: async (url, init) => {
      seenRequests.push({ url, headers: init?.headers ?? {} });
      call += 1;
      if (call === 1) {
        return jsonResponse({ tag_name: "v0.1.137", draft: false, prerelease: false }, { etag: 'W/"abc"' });
      }
      return jsonResponse(null, { status: 304 });
    },
  });

  const first = await checker.check();
  assert.deepEqual(first, {
    latest: "0.1.137",
    current: "0.1.136",
    url: MANUAL_UPDATE_DOWNLOAD_URL,
  });
  assert.equal(seenRequests[0].url, MANUAL_UPDATE_API_URL);
  assert.equal(seenRequests[0].headers["If-None-Match"], undefined);
  assert.equal(updates.length, 1);

  const second = await checker.check();
  assert.deepEqual(second, first);
  assert.equal(seenRequests[1].headers["If-None-Match"], 'W/"abc"');
  assert.equal(updates.length, 1);
});

test("returns null for the same or older release", async () => {
  const same = createManualUpdateChecker({
    currentVersion: "0.1.136",
    fetchImpl: async () => jsonResponse({ tag_name: "v0.1.136", draft: false, prerelease: false }),
  });
  assert.equal(await same.check(), null);

  const older = createManualUpdateChecker({
    currentVersion: "0.1.136",
    fetchImpl: async () => jsonResponse({ tag_name: "v0.1.135", draft: false, prerelease: false }),
  });
  assert.equal(await older.check(), null);
});

test("ignores prereleases and drafts", async () => {
  const prerelease = createManualUpdateChecker({
    currentVersion: "0.1.136",
    fetchImpl: async () => jsonResponse({ tag_name: "v0.2.0", draft: false, prerelease: true }),
  });
  assert.equal(await prerelease.check(), null);

  const prereleaseTag = createManualUpdateChecker({
    currentVersion: "0.1.136",
    fetchImpl: async () => jsonResponse({ tag_name: "v0.2.0-beta.1", draft: false, prerelease: false }),
  });
  assert.equal(await prereleaseTag.check(), null);

  const draft = createManualUpdateChecker({
    currentVersion: "0.1.136",
    fetchImpl: async () => jsonResponse({ tag_name: "v0.2.0", draft: true, prerelease: false }),
  });
  assert.equal(await draft.check(), null);
});

test("stays silent on network and HTTP errors", async () => {
  const updates = [];
  const networkError = createManualUpdateChecker({
    currentVersion: "0.1.136",
    onUpdate: (value) => updates.push(value),
    fetchImpl: async () => { throw new Error("ENOTFOUND"); },
  });
  assert.equal(await networkError.check(), null);
  assert.deepEqual(updates, []);

  const httpError = createManualUpdateChecker({
    currentVersion: "0.1.136",
    onUpdate: (value) => updates.push(value),
    fetchImpl: async () => jsonResponse({ message: "rate limited" }, { status: 403 }),
  });
  assert.equal(await httpError.check(), null);
  assert.deepEqual(updates, []);
});

test("validates only the exact release DMG URL", () => {
  assert.equal(isValidManualDownloadUrl(MANUAL_UPDATE_DOWNLOAD_URL), true);
  assert.equal(isValidManualDownloadUrl("https://github.com/evil/SuperBot/releases/latest/download/SuperBot-arm64.dmg"), false);
  assert.equal(isValidManualDownloadUrl("http://github.com/imamjabar/SuperBot/releases/latest/download/SuperBot-arm64.dmg"), false);
  assert.equal(isValidManualDownloadUrl(undefined), false);
});

test("detects unsigned packaged macOS builds via codesign output", async () => {
  assert.equal(await isUnsignedMacBuild({ platform: "linux", isPackaged: true }), false);
  assert.equal(await isUnsignedMacBuild({ platform: "darwin", isPackaged: false }), false);
  assert.equal(
    await isUnsignedMacBuild({
      platform: "darwin",
      isPackaged: true,
      runCodesign: async () => ({ ok: true, output: "Signature=adhoc\nTeamIdentifier=not set\n" }),
    }),
    true,
  );
  assert.equal(
    await isUnsignedMacBuild({
      platform: "darwin",
      isPackaged: true,
      runCodesign: async () => ({
        ok: true,
        output: "Authority=Developer ID Application: Example Corp (TEAM123456)\nTeamIdentifier=TEAM123456\n",
      }),
    }),
    false,
  );
  assert.equal(
    await isUnsignedMacBuild({
      platform: "darwin",
      isPackaged: true,
      runCodesign: async () => ({ ok: false, output: "code object is not signed at all" }),
    }),
    true,
  );
});
