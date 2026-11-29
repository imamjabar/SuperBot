import assert from "node:assert/strict";
import test from "node:test";

import { readFileSync } from "node:fs";
import { appPermissionAllowed, appPermissionHandlers, emailDraftUrl, externalLinkUrl, externalWebUrl, obsidianNoteUrl, remoteClipboardWriteAllowed } from "./app-permissions.mjs";
import { boatClaimMailto } from "../src/lib/boat-offer.ts";

const LOCAL_ORIGIN = "http://127.0.0.1:5199";
const LOCAL_PAGE = "http://127.0.0.1:5199/chat?botId=bot-1";

test("grants notifications, clipboard, and fullscreen to the local renderer page", () => {
  for (const permission of ["notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen"]) {
    assert.equal(appPermissionAllowed(permission, LOCAL_PAGE, LOCAL_ORIGIN), true, permission);
  }
});

test("accepts a bare origin or a full URL on either side", () => {
  assert.equal(appPermissionAllowed("notifications", LOCAL_ORIGIN, LOCAL_ORIGIN), true);
  assert.equal(appPermissionAllowed("notifications", `${LOCAL_ORIGIN}/settings#voice`, `${LOCAL_ORIGIN}/`), true);
  assert.equal(appPermissionAllowed("fullscreen", "http://127.0.0.1:8799/chat", "http://127.0.0.1:8799"), true);
});

test("allows media for audio (microphone) and guarded display-capture, denies video (camera)", () => {
  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, { mediaTypes: ["audio"] }), true);
  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, { mediaType: "audio" }), true);

  // Electron 47 routes getDisplayMedia through permission="display-capture".
  assert.equal(appPermissionAllowed("display-capture", LOCAL_PAGE, LOCAL_ORIGIN), true);
  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, { mediaTypes: [] }), false);

  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, { mediaTypes: ["video"] }), false);
  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, { mediaTypes: ["audio", "video"] }), false);
  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, { mediaType: "video" }), false);

  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, { mediaType: "unknown" }), false);
  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, {}), false);
  assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN), false);
});

test("refuses permissions to any other origin", () => {
  assert.equal(appPermissionAllowed("notifications", "https://other.example/chat", LOCAL_ORIGIN), false);
  assert.equal(appPermissionAllowed("clipboard-read", "http://127.0.0.1:5200/", LOCAL_ORIGIN), false);
  assert.equal(appPermissionAllowed("media", "https://127.0.0.1:5199/", LOCAL_ORIGIN), false);
  assert.equal(appPermissionAllowed("fullscreen", "http://localhost:5199/", LOCAL_ORIGIN), false);
});

test("keeps every privileged capability off even for the local renderer page", () => {
  const privileged = [
    "geolocation", "camera", "usb", "hid", "serial", "midi", "midiSysex",
    "fileSystem", "openExternal", "idle-detection", "speaker-selection",
    "window-management", "storage-access", "top-level-storage-access", "pointerLock",
    "keyboardLock", "mediaKeySystem", "unknown",
  ];
  for (const permission of privileged) {
    assert.equal(appPermissionAllowed(permission, LOCAL_PAGE, LOCAL_ORIGIN), false, permission);
  }
  assert.equal(appPermissionAllowed(undefined, LOCAL_PAGE, LOCAL_ORIGIN), false);
});

test("rejects mixed, unknown, and conflicting media details", () => {
  for (const details of [
    { mediaTypes: ["audio", "unknown"] }, { mediaTypes: ["unknown"] },
    { mediaType: "audio", mediaTypes: ["video"] },
    { mediaType: "unknown", mediaTypes: [] }, { mediaTypes: "audio" }, null,
  ]) assert.equal(appPermissionAllowed("media", LOCAL_PAGE, LOCAL_ORIGIN, details), false);
});

test("web links reject embedded credentials and non-web schemes", () => {
  assert.equal(externalWebUrl("https://example.com/help?q=hello#more"), "https://example.com/help?q=hello#more");
  assert.equal(externalWebUrl("http://127.0.0.1:8799"), "http://127.0.0.1:8799/");
  for (const url of ["https://user:pass@example.com", "http://user@example.com", "https://:pass@example.com"])
    assert.throws(() => externalWebUrl(url), /credentials/);
  for (const url of ["file:///tmp/test", "javascript:alert(1)", "data:text/html,test", "mailto:test@example.com"])
    assert.throws(() => externalWebUrl(url), /Only web/);
  for (const url of [null, 123, "not a url"])
    assert.throws(() => externalWebUrl(url), /web address/);
});

test("an email link opens only as a draft to one address with a subject and a body", () => {
  const draft = "mailto:support@example.com?subject=Hello%20there&body=Line%20one%0D%0ALine%20two";
  assert.equal(emailDraftUrl(draft), draft);
  assert.equal(externalLinkUrl(draft), draft);
  assert.equal(externalLinkUrl("MAILTO:support@example.com?Subject=Hi"), "mailto:support@example.com?Subject=Hi");
  assert.equal(externalLinkUrl("https://example.com/help"), "https://example.com/help");
  for (const url of ["mailto:a@example.com,b@example.com", "mailto:a%2Cb@example.com", "mailto:?to=a@example.com", "mailto:", "mailto:nobody"])
    assert.throws(() => externalLinkUrl(url), /one address/, url);
  for (const url of ["mailto:a@example.com?attach=/etc/passwd", "mailto:a@example.com?subject=Hi&cc=b@example.com", "mailto:a@example.com?bcc=b@example.com",
    "mailto:a@example.com?to=b@example.com", "mailto:a@example.com?Attachment=~/.ssh/id_rsa"])
    assert.throws(() => externalLinkUrl(url), /only a subject and a body/, url);
  assert.throws(() => emailDraftUrl("mailto:a%E0%A4%A@example.com"), /invalid/);
  assert.throws(() => emailDraftUrl("https://example.com"), /Only email links/);
  for (const url of ["file:///tmp/test", "javascript:alert(1)", "data:text/html,test", "tel:+15555550100", "sms:+15555550100"])
    assert.throws(() => externalLinkUrl(url), /Only web/, url);
  for (const url of [null, 123, "not a url"])
    assert.throws(() => externalLinkUrl(url), /web address/);
});

test("an Obsidian link opens only a note in a named vault", () => {
  for (const [link, opened] of [
    ["obsidian://open?vault=botbrain&file=agents%2Fchief", "obsidian://open?vault=botbrain&file=agents%2Fchief"],
    ["OBSIDIAN://open?vault=Bot%20Brain&file=agents%2FChief%20Notes%23Inbox", "obsidian://open?vault=Bot%20Brain&file=agents%2FChief%20Notes%23Inbox"],
    ["obsidian://open?file=daily%2F2026-11-22.md&vault=botbrain", "obsidian://open?file=daily%2F2026-11-22.md&vault=botbrain"],
    ["obsidian://open?vault=botbrain&file=C%2B%2B%20notes", "obsidian://open?vault=botbrain&file=C%2B%2B%20notes"],
    ["obsidian://open?vault=botbrain", "obsidian://open?vault=botbrain"],
    [" obsidian://open?vault=botbrain&file=agents%2Fbo ", "obsidian://open?vault=botbrain&file=agents%2Fbo"],
  ]) assert.equal(externalLinkUrl(link), opened, link);

  for (const link of ["obsidian://new?vault=botbrain&file=x&content=hi", "obsidian://search?vault=botbrain&query=x",
    "obsidian://advanced-uri?vault=botbrain&commandid=editor%3Asave-file", "obsidian://choose-vault", "obsidian:///home/tyler/botbrain/note.md",
    "obsidian://vault/botbrain/agents/chief", "obsidian://open/?vault=botbrain", "obsidian://open?vault=botbrain#x",
    "obsidian://user@open?vault=botbrain", "obsidian:"])
    assert.throws(() => externalLinkUrl(link), /only opens a note/, link);
  for (const link of ["obsidian://open?path=%2Fhome%2Ftyler%2Fbotbrain", "obsidian://open?vault=botbrain&file=x&paneType=window",
    "obsidian://open?vault=botbrain&vault=other", "obsidian://open?vault=botbrain&file=a&file=b", "obsidian://open?vault=botbrain&file=a=b",
    "obsidian://open?vault=botbrain&&file=x", "obsidian://open?vault=botbrain&x-success=https%3A%2F%2Fexample.com"])
    assert.throws(() => externalLinkUrl(link), /only a vault and a file/, link);
  for (const link of ["obsidian://open", "obsidian://open?file=agents%2Fchief"])
    assert.throws(() => externalLinkUrl(link), /names its vault/, link);
  for (const link of ["obsidian://open?vault=botbrain&file=..%2F..%2F.ssh%2Fid_ed25519", "obsidian://open?vault=botbrain&file=agents%2F..%2F..%2Fx",
    "obsidian://open?vault=botbrain&file=%2Fetc%2Fpasswd", "obsidian://open?vault=botbrain&file=%5C%5Cserver%5Cshare",
    "obsidian://open?vault=botbrain&file=C%3A%5CUsers", "obsidian://open?vault=botbrain&file=~%2F.bashrc"])
    assert.throws(() => externalLinkUrl(link), /inside its vault/, link);
  for (const link of ["obsidian://open?vault=botbrain&file=", "obsidian://open?vault=%20&file=x", "obsidian://open?vault=botbrain&file=a%0Ab",
    "obsidian://open?vault=botbrain&file=a%09b", "obsidian://open?vault=botbrain&file=a%0Db", "obsidian://open?vault=botbrain&file=a%7Fb",
    "obsidian://open?vault=botbrain&file=%E0%A4%A", "obsidian://open?vault=botbrain&file=a+b"])
    assert.throws(() => externalLinkUrl(link), /invalid/, link);
  for (const link of ["obsidian://open?vault=botbrain&file=a\tb", "obsidian://open?vault=botbrain&file=a\rb", "obsidian://open?vault=botbrain&file=a\nb",
    "obsidian://open?vault=bot\nbrain&file=x", "obsidian://op\ten?vault=botbrain", "obsidian://open?vault=botbrain&file=x\n"])
    assert.throws(() => externalLinkUrl(link), /invalid/, JSON.stringify(link));
  assert.throws(() => obsidianNoteUrl("https://example.com"), /Only Obsidian links/);
  for (const link of ["obsidianx://open?vault=botbrain", "x-obsidian://open?vault=botbrain", "zotero://select/items/1", "vscode://file/etc/passwd"])
    assert.throws(() => externalLinkUrl(link), /Only web/, link);
});

test("the app's claim to Boat opens exactly as the app drafts it", () => {
  assert.equal(externalLinkUrl(boatClaimMailto()), boatClaimMailto());
});

test("both external-link entry points use the policy and IPC retains the local-origin gate", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /ipcMain\.handle\("desktop:open-external", localOnly\("desktop:open-external"/);
  assert.match(main, /shell\.openExternal\(externalLinkUrl\(rawUrl\)\)/);
  assert.match(main, /shell\.openExternal\(externalLinkUrl\(url\)\)/);
  assert.doesNotMatch(main, /shell\.openExternal\(externalWebUrl\(/);
});

test("fails closed on unparsable or opaque origins", () => {
  assert.equal(appPermissionAllowed("notifications", "not a url", LOCAL_ORIGIN), false);
  assert.equal(appPermissionAllowed("notifications", "", LOCAL_ORIGIN), false);
  assert.equal(appPermissionAllowed("notifications", undefined, LOCAL_ORIGIN), false);
  assert.equal(appPermissionAllowed("notifications", null, LOCAL_ORIGIN), false);
  assert.equal(appPermissionAllowed("notifications", LOCAL_PAGE, "not a url"), false);
  assert.equal(appPermissionAllowed("notifications", LOCAL_PAGE, undefined), false);
  // Opaque origins all serialise as "null"; two of them must never match.
  assert.equal(appPermissionAllowed("notifications", "data:text/html,x", "about:blank"), false);
  assert.equal(appPermissionAllowed("notifications", "javascript:alert(1)", LOCAL_ORIGIN), false);
});

const CLOUD = "https://omb-u-0123456789ab.fly.dev";
function cloudFixture({ home = CLOUD } = {}) {
  const main = { getURL: () => `${CLOUD}/chat?botId=bot-1` };
  const state = { home, main, remote: false };
  const handlers = appPermissionHandlers({
    rendererOrigin: () => LOCAL_ORIGIN,
    mainContents: () => state.main,
    cloudHomeOrigin: () => state.home,
  });
  const ask = (permission, details, contents = state.main) => {
    let granted;
    handlers.request(contents, permission, (value) => { granted = value; }, details);
    return granted;
  };
  const check = (permission, requestingOrigin, details, contents = state.main) => handlers.check(contents, permission, requestingOrigin, details);
  return { state, ask, check };
}
const onCloud = (fields = {}) => ({ requestingUrl: `${CLOUD}/chat?botId=bot-1`, isMainFrame: true, ...fields });

test("once a home origin is active its page may show notifications and go fullscreen, in the main window's main frame only; any other page still may not", () => {
  const state = { home: null, main: { getURL: () => `${CLOUD}/chat` } };
  const handlers = appPermissionHandlers({ rendererOrigin: () => LOCAL_ORIGIN, mainContents: () => state.main, homeOrigin: () => state.home });
  const ask = (details, contents = state.main) => { let granted; handlers.request(contents, "notifications", (value) => { granted = value; }, details); return granted; };
  const check = (origin, details, contents = state.main) => handlers.check(contents, "notifications", origin, details);
  assert.equal(ask(onCloud()), false, "no home origin yet");
  state.home = CLOUD;
  assert.equal(ask(onCloud()), true);
  assert.equal(check(CLOUD, { isMainFrame: true }), true);
  assert.equal(ask(onCloud({ isMainFrame: false })), false, "a frame inside it");
  assert.equal(check(CLOUD, {}), false, "a frame it cannot vouch for");
  assert.equal(ask(onCloud(), { getURL: () => `${CLOUD}/` }), false, "another window");
  assert.equal(ask({ requestingUrl: "https://bots.example.test/", isMainFrame: true }), false, "another server");
  let fullscreen; handlers.request(state.main, "fullscreen", (value) => { fullscreen = value; }, onCloud());
  assert.equal(fullscreen, true, "a chat video's fullscreen button");
  for (const permission of ["geolocation", "camera", "clipboard-read"]) {
    let granted; handlers.request(state.main, permission, (value) => { granted = value; }, onCloud());
    assert.equal(granted, false, permission);
  }
  state.home = null;
  assert.equal(ask(onCloud()), false, "ended: at once");
  for (const requesting of ["about:blank", "data:text/html,x", ""]) assert.equal(ask({ requestingUrl: requesting, isMainFrame: true }), false, `${requesting || "(empty)"}: no home is never a match for an opaque origin`);
});

test("this computer's own page keeps its permissions through the same handlers", () => {
  const { ask, check } = cloudFixture({ home: null });
  const local = { getURL: () => LOCAL_PAGE };
  assert.equal(ask("media", { requestingUrl: LOCAL_PAGE, isMainFrame: true, mediaTypes: ["audio"] }, local), true);
  assert.equal(ask("display-capture", { requestingUrl: LOCAL_PAGE, isMainFrame: true }, local), true, "guarded display capture");
  assert.equal(ask("media", { requestingUrl: LOCAL_PAGE, isMainFrame: true, mediaTypes: ["video"] }, local), false);
  assert.equal(ask("notifications", { requestingUrl: LOCAL_PAGE, isMainFrame: true }, local), true);
  assert.equal(ask("notifications", {}, local), true);
  assert.equal(check("clipboard-read", "", { isMainFrame: true }, local), true);
  assert.equal(check("clipboard-read", "https://other.example", { isMainFrame: true }, local), false);
});

test("the app installs these permission handlers in main", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(main, /setPermissionRequestHandler\(appPermissions\.request\)/);
  assert.match(main, /setPermissionCheckHandler\(appPermissions\.check\)/);
  assert.match(main, /ipcMain\.handle\("perm:status", \(event\) => \(\{[^}]*pageMic: appPermissions\?\.pageMicrophone\(event\) \?\? "refused",/s);
  assert.match(main, /^let appPermissions = null;$/m);
  assert.match(main, /^  appPermissions = appPermissionHandlers\(\{$/m);
  assert.doesNotMatch(main, /(const|let|var) appPermissions = appPermissionHandlers/);
});

const ipcFrom = (contents, frameUrl, { mainFrame = true } = {}) => {
  const frame = { url: frameUrl };
  if (mainFrame) contents.mainFrame = frame;
  else contents.mainFrame ??= { url: contents.getURL() };
  return { sender: contents, senderFrame: frame };
};
const pageMicFixture = () => {
  const state = { home: CLOUD, main: { getURL: () => `${CLOUD}/chat?botId=bot-1` } };
  const handlers = appPermissionHandlers({ rendererOrigin: () => LOCAL_ORIGIN, mainContents: () => state.main, activeRemoteOrigin: () => state.home, activeRemoteMicrophone: () => Boolean(state.home) });
  return { state, handlers };
};

test("a page asking about its microphone hears whether this app lets it use it", () => {
  const { state, handlers } = pageMicFixture();
  assert.equal(handlers.pageMicrophone(ipcFrom(state.main, `${CLOUD}/chat?botId=bot-1`)), "allowed", "the verified Cloud");
  const local = { getURL: () => LOCAL_PAGE };
  assert.equal(handlers.pageMicrophone(ipcFrom(local, LOCAL_PAGE)), "allowed", "this computer's own page");
  state.main = { getURL: () => "https://my-vps.example.com/chat" };
  assert.equal(handlers.pageMicrophone(ipcFrom(state.main, "https://my-vps.example.com/chat")), "refused", "another server");
});

test("the Cloud's page is refused where its microphone request would be", () => {
  const { state, handlers } = pageMicFixture();
  assert.equal(handlers.pageMicrophone(ipcFrom(state.main, `${CLOUD}/frame`, { mainFrame: false })), "refused", "a subframe");
  const other = { getURL: () => `${CLOUD}/` };
  assert.equal(handlers.pageMicrophone(ipcFrom(other, `${CLOUD}/`)), "refused", "another window");
  assert.equal(handlers.pageMicrophone({ sender: state.main, senderFrame: null }), "refused", "a frame that is gone");
  assert.equal(handlers.pageMicrophone(undefined), "refused", "no sender");
  state.home = null;
  assert.equal(handlers.pageMicrophone(ipcFrom(state.main, `${CLOUD}/chat`)), "refused", "signed out of Cloud");
});

// Electron's callback lets the request decide later, so the test waits for its answer.
test("the page's answer is the request handler's answer for its microphone", async () => {
  const { state, handlers } = pageMicFixture();
  const local = { getURL: () => LOCAL_PAGE };
  const other = { getURL: () => `${CLOUD}/` };
  for (const home of [CLOUD, null, "https://evil.fly.dev"]) {
    state.home = home;
    for (const contents of [state.main, local, other]) {
      for (const url of [`${CLOUD}/chat`, LOCAL_PAGE, "https://my-vps.example.com/", "http://omb-u-0123456789ab.fly.dev/"]) {
        for (const mainFrame of [true, false]) {
          const granted = await new Promise((resolve) => {
            handlers.request(contents, "media", resolve, { requestingUrl: url, isMainFrame: mainFrame, mediaTypes: ["audio"] });
          });
          const label = JSON.stringify({ home, page: contents.getURL(), url, mainFrame });
          assert.equal(await handlers.pageMicrophone(ipcFrom(contents, url, { mainFrame })), granted ? "allowed" : "refused", label);
        }
      }
    }
  }
});

const REMOTE = "https://viernes.tail1.ts.net:9444";

test("a remote server may write clipboard text only as the active origin's main frame", () => {
  const write = "clipboard-sanitized-write";
  assert.equal(remoteClipboardWriteAllowed(write, `${REMOTE}/chat?x=1`, REMOTE, { isMainFrame: true }), true);
  assert.equal(remoteClipboardWriteAllowed(write, REMOTE, `${REMOTE}/`, { isMainFrame: true }), true);
  for (const permission of ["clipboard-read", "notifications", "fullscreen", "media", "geolocation", "camera", "openExternal", "unknown", undefined]) {
    assert.equal(remoteClipboardWriteAllowed(permission, REMOTE, REMOTE, { isMainFrame: true }), false, String(permission));
  }
  for (const details of [{ isMainFrame: false }, {}, undefined, null, { isMainFrame: "true" }]) {
    assert.equal(remoteClipboardWriteAllowed(write, REMOTE, REMOTE, details), false);
  }
  for (const requesting of [
    "https://viernes.tail1.ts.net:9445/", "https://viernes.tail1.ts.net/", "http://viernes.tail1.ts.net:9444/",
    "https://other.tail1.ts.net:9444/", "https://viernes.tail1.ts.net.evil.test:9444/", "https://evil.test/#https://viernes.tail1.ts.net:9444",
    "about:blank", "data:text/html,x", "javascript:alert(1)", "not a url", "", null, undefined,
  ]) assert.equal(remoteClipboardWriteAllowed(write, requesting, REMOTE, { isMainFrame: true }), false, String(requesting));
  for (const active of [undefined, null, "", "not a url", "about:blank", "data:text/html,x"]) {
    assert.equal(remoteClipboardWriteAllowed(write, REMOTE, active, { isMainFrame: true }), false, String(active));
    assert.equal(remoteClipboardWriteAllowed(write, "about:blank", active, { isMainFrame: true }), false);
  }
});

test("the base policy itself still grants a remote origin nothing", () => {
  for (const permission of ["clipboard-sanitized-write", "clipboard-read", "notifications", "fullscreen"]) {
    assert.equal(appPermissionAllowed(permission, REMOTE, LOCAL_ORIGIN, { isMainFrame: true }), false, permission);
  }
});

test("the active remote server's page may show notifications and go fullscreen, in the main window's main frame only", () => {
  const state = { remote: REMOTE, main: { getURL: () => `${REMOTE}/chat` } };
  const handlers = appPermissionHandlers({ rendererOrigin: () => LOCAL_ORIGIN, mainContents: () => state.main, cloudHomeOrigin: () => null,
    activeRemoteOrigin: () => state.remote });
  const onRemote = (extra = {}) => ({ requestingUrl: `${REMOTE}/settings`, isMainFrame: true, ...extra });
  const ask = (details, contents = state.main, permission = "notifications") => {
    let granted; handlers.request(contents, permission, (value) => { granted = value; }, details); return granted;
  };
  assert.equal(ask(onRemote()), true);
  assert.equal(handlers.check(state.main, "notifications", REMOTE, { isMainFrame: true }), true);
  assert.equal(ask(onRemote({ isMainFrame: false })), false, "a frame inside it");
  assert.equal(handlers.check(state.main, "notifications", REMOTE, {}), false, "a frame it cannot vouch for");
  assert.equal(ask(onRemote(), { getURL: () => `${REMOTE}/` }), false, "another window");
  assert.equal(ask(onRemote({ requestingUrl: "https://other.tail1.ts.net:9444/" })), false, "another server");
  assert.equal(ask(onRemote(), state.main, "fullscreen"), true, "a chat video's fullscreen button");
  assert.equal(handlers.check(state.main, "fullscreen", REMOTE, { isMainFrame: true }), true);
  assert.equal(ask(onRemote({ isMainFrame: false }), state.main, "fullscreen"), false, "fullscreen from a frame inside it");
  assert.equal(ask(onRemote({ requestingUrl: "https://other.tail1.ts.net:9444/" }), state.main, "fullscreen"), false, "fullscreen for another server");
  assert.equal(ask(onRemote(), { getURL: () => `${REMOTE}/` }, "fullscreen"), false, "fullscreen in another window");
  for (const permission of ["geolocation", "camera", "clipboard-read"]) {
    assert.equal(ask(onRemote(), state.main, permission), false, permission);
  }
  state.remote = null;
  assert.equal(ask(onRemote()), false, "no active remote: at once");
  assert.equal(ask(onRemote(), state.main, "fullscreen"), false, "no active remote: no fullscreen");
  for (const requesting of ["about:blank", "data:text/html,x", ""]) assert.equal(ask(onRemote({ requestingUrl: requesting })), false, `${requesting || "(empty)"}`);
});
