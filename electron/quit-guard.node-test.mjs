import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import {
  QUIT_GUARD_CONFIRM_MS,
  QUIT_GUARD_HOLD_MS,
  QUIT_GUARD_MESSAGE,
  createQuitGuardController,
  installQuitGuard,
  isQuitChord,
  isQuitChordRelease,
} from "./quit-guard.mjs";

function createFakeClock(start = 10_000) {
  let time = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    schedule: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: time + ms });
      return id;
    },
    clear: (id) => {
      timers.delete(id);
    },
    advance(ms) {
      time += ms;
      while (true) {
        const due = [...timers.entries()].filter(([, entry]) => entry.at <= time).sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        const [id, entry] = due[0];
        timers.delete(id);
        entry.fn();
      }
    },
  };
}

const cmdQ = (overrides = {}) => ({
  type: "keyDown",
  key: "q",
  code: "KeyQ",
  meta: true,
  control: false,
  alt: false,
  shift: false,
  isAutoRepeat: false,
  ...overrides,
});

test("isQuitChord detects only plain Command+Q on macOS", () => {
  assert.equal(isQuitChord(cmdQ(), "darwin"), true);
  assert.equal(isQuitChord(cmdQ({ key: "Q" }), "darwin"), true);
  assert.equal(isQuitChord(cmdQ({ key: "й", code: "KeyQ" }), "darwin"), true);
  assert.equal(isQuitChord(cmdQ({ shift: true }), "darwin"), false);
  assert.equal(isQuitChord(cmdQ({ alt: true }), "darwin"), false);
  assert.equal(isQuitChord(cmdQ({ control: true }), "darwin"), false);
  assert.equal(isQuitChord(cmdQ({ meta: false }), "darwin"), false);
  assert.equal(isQuitChord(cmdQ({ type: "keyUp" }), "darwin"), false);
  assert.equal(isQuitChord(cmdQ(), "win32"), false);
  assert.equal(isQuitChord(cmdQ(), "linux"), false);
  assert.equal(isQuitChordRelease({ type: "keyUp", key: "q" }), true);
  assert.equal(isQuitChordRelease({ type: "keyUp", key: "Meta", code: "MetaLeft" }), true);
  assert.equal(isQuitChordRelease({ type: "keyUp", key: "a" }), false);
});

test("quits immediately when no bots are working", () => {
  const clock = createFakeClock();
  const hints = [];
  let quits = 0;
  const guard = createQuitGuardController({
    isWorking: () => false,
    now: clock.now,
    schedule: clock.schedule,
    clear: clock.clear,
    onHint: (hint) => hints.push(hint),
    onQuit: () => { quits += 1; },
    platform: "darwin",
  });

  const decision = guard.onInput(cmdQ());
  assert.deepEqual(decision, { preventDefault: false, action: "quit" });
  assert.deepEqual(hints, []);
  assert.equal(quits, 0);

  const menuDecision = guard.onMenuQuit({ triggeredByAccelerator: true });
  assert.deepEqual(menuDecision, { action: "quit" });
  assert.equal(quits, 1);
});

test("while bots work, first ⌘Q warns for 2 s and second ⌘Q within 2 s quits", () => {
  const clock = createFakeClock();
  const hints = [];
  let quits = 0;
  const guard = createQuitGuardController({
    isWorking: () => true,
    now: clock.now,
    schedule: clock.schedule,
    clear: clock.clear,
    onHint: (hint) => hints.push(hint),
    onQuit: () => { quits += 1; },
    platform: "darwin",
  });

  assert.deepEqual(guard.onInput(cmdQ()), { preventDefault: true, action: "warn" });
  assert.deepEqual(hints, [{ visible: true, message: QUIT_GUARD_MESSAGE, durationMs: QUIT_GUARD_CONFIRM_MS }]);
  assert.equal(quits, 0);

  // Releasing ⌘ quickly cancels hold without cancelling the 2 s confirmation window.
  clock.advance(100);
  assert.deepEqual(guard.onInput({ type: "keyUp", key: "Meta", code: "MetaLeft" }), { preventDefault: false, action: "release" });
  clock.advance(1_500);
  assert.equal(quits, 0);

  // Second press within 2 s quits immediately and hides the pill.
  assert.deepEqual(guard.onInput(cmdQ()), { preventDefault: true, action: "quit" });
  assert.equal(quits, 1);
  assert.deepEqual(hints.at(-1), { visible: false });
});

test("second ⌘Q after the 2 s window expires shows the warning again instead of quitting", () => {
  const clock = createFakeClock();
  const hints = [];
  let quits = 0;
  const guard = createQuitGuardController({
    isWorking: () => true,
    now: clock.now,
    schedule: clock.schedule,
    clear: clock.clear,
    onHint: (hint) => hints.push(hint),
    onQuit: () => { quits += 1; },
    platform: "darwin",
  });

  guard.onInput(cmdQ());
  guard.onInput({ type: "keyUp", key: "q" });
  clock.advance(QUIT_GUARD_CONFIRM_MS + 1);
  assert.deepEqual(hints, [
    { visible: true, message: QUIT_GUARD_MESSAGE, durationMs: QUIT_GUARD_CONFIRM_MS },
    { visible: false },
  ]);
  assert.equal(quits, 0);

  assert.deepEqual(guard.onInput(cmdQ()), { preventDefault: true, action: "warn" });
  assert.equal(quits, 0);
  assert.equal(hints.length, 3);
  assert.equal(hints[2].visible, true);
});

test("holding ⌘Q for 1.2 s quits even without auto-repeat events", () => {
  const clock = createFakeClock();
  const hints = [];
  let quits = 0;
  const guard = createQuitGuardController({
    isWorking: () => true,
    now: clock.now,
    schedule: clock.schedule,
    clear: clock.clear,
    onHint: (hint) => hints.push(hint),
    onQuit: () => { quits += 1; },
    platform: "darwin",
  });

  assert.deepEqual(guard.onInput(cmdQ()), { preventDefault: true, action: "warn" });
  clock.advance(QUIT_GUARD_HOLD_MS - 1);
  assert.equal(quits, 0);
  clock.advance(1);
  assert.equal(quits, 1);
  assert.deepEqual(hints.at(-1), { visible: false });
});

test("holding ⌘Q with auto-repeat prevents default until 1.2 s elapses, then quits", () => {
  const clock = createFakeClock();
  let quits = 0;
  const guard = createQuitGuardController({
    isWorking: () => true,
    now: clock.now,
    schedule: clock.schedule,
    clear: clock.clear,
    onQuit: () => { quits += 1; },
    platform: "darwin",
  });

  assert.deepEqual(guard.onInput(cmdQ()), { preventDefault: true, action: "warn" });
  clock.advance(400);
  assert.deepEqual(guard.onInput(cmdQ({ isAutoRepeat: true })), { preventDefault: true, action: "holding" });
  assert.equal(quits, 0);
  clock.advance(800);
  assert.equal(quits, 1);
});

test("blur or another key cancels hold timer; bots becoming idle clears warning", () => {
  const clock = createFakeClock();
  let working = true;
  const hints = [];
  let quits = 0;
  const guard = createQuitGuardController({
    isWorking: () => working,
    now: clock.now,
    schedule: clock.schedule,
    clear: clock.clear,
    onHint: (hint) => hints.push(hint),
    onQuit: () => { quits += 1; },
    platform: "darwin",
  });

  guard.onInput(cmdQ());
  clock.advance(500);
  guard.onBlur();
  clock.advance(1_000);
  assert.equal(quits, 0);

  working = false;
  guard.onWorkingChanged(false);
  assert.deepEqual(hints.at(-1), { visible: false });
  assert.deepEqual(guard.onInput(cmdQ()), { preventDefault: false, action: "quit" });
});

test("app menu click quits at once while menu accelerator respects the 2 s guard", () => {
  const clock = createFakeClock();
  const hints = [];
  let quits = 0;
  const guard = createQuitGuardController({
    isWorking: () => true,
    now: clock.now,
    schedule: clock.schedule,
    clear: clock.clear,
    onHint: (hint) => hints.push(hint),
    onQuit: () => { quits += 1; },
    platform: "darwin",
  });

  assert.deepEqual(guard.onMenuQuit({ triggeredByAccelerator: true }), { action: "warn" });
  assert.equal(quits, 0);
  assert.equal(hints.at(-1).visible, true);

  clock.advance(500);
  assert.deepEqual(guard.onMenuQuit({ triggeredByAccelerator: true }), { action: "quit" });
  assert.equal(quits, 1);

  // Clicking Quit in the app menu always quits immediately on the first click.
  assert.deepEqual(guard.onMenuQuit({ triggeredByAccelerator: false }), { action: "quit" });
  assert.equal(quits, 2);
});

test("installQuitGuard wires IPC, webContents, and never blocks before-quit (Dock/system/updater)", () => {
  const app = new EventEmitter();
  let quits = 0;
  app.quit = () => { quits += 1; };
  const ipcMain = new EventEmitter();
  const sent = [];
  const webContents = Object.assign(new EventEmitter(), {
    send: (channel, payload) => sent.push([channel, payload]),
  });
  const mainWindow = { isDestroyed: () => false, webContents };

  const guard = installQuitGuard({ app, ipcMain, getMainWindow: () => mainWindow, platform: "darwin" });
  app.emit("web-contents-created", {}, webContents);

  ipcMain.emit("desktop:bots-working", { sender: webContents }, true);

  let prevented = false;
  webContents.emit("before-input-event", { preventDefault: () => { prevented = true; } }, cmdQ());
  assert.equal(prevented, true);
  assert.equal(quits, 0);
  assert.equal(sent.at(-1)[0], "desktop:quit-guard-hint");
  assert.equal(sent.at(-1)[1].visible, true);

  // Dock/system/updater emits before-quit directly and must never be prevented.
  let beforeQuitPrevented = false;
  app.emit("before-quit", { preventDefault: () => { beforeQuitPrevented = true; } });
  assert.equal(beforeQuitPrevented, false);
  guard.dispose();
});
