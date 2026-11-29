// macOS ⌘Q guard: while any bot is working, the first ⌘Q warns in-window for 2 s;
// a second ⌘Q within that window, or holding ⌘Q for 1.2 s, quits. Dock/app menu clicks,
// system shutdown/logout, and updater quits bypass this guard and quit immediately.

export const QUIT_GUARD_MESSAGE = "Bots are still working: press ⌘Q again to quit";
export const QUIT_GUARD_CONFIRM_MS = 2_000;
export const QUIT_GUARD_HOLD_MS = 1_200;

export function isQuitChord(input, platform = process.platform) {
  if (platform !== "darwin" || !input || input.type !== "keyDown") return false;
  if (!input.meta || input.control || input.alt || input.shift) return false;
  const key = typeof input.key === "string" ? input.key.toLowerCase() : "";
  return key === "q" || input.code === "KeyQ";
}

export function isQuitChordRelease(input) {
  if (!input || input.type !== "keyUp") return false;
  const key = typeof input.key === "string" ? input.key.toLowerCase() : "";
  return (
    key === "q" ||
    input.code === "KeyQ" ||
    key === "meta" ||
    input.code === "MetaLeft" ||
    input.code === "MetaRight"
  );
}

export function createQuitGuardController({
  isWorking,
  now = () => Date.now(),
  schedule = (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return timer;
  },
  clear = (timer) => clearTimeout(timer),
  onHint = () => {},
  onQuit = () => {},
  confirmWindowMs = QUIT_GUARD_CONFIRM_MS,
  holdMs = QUIT_GUARD_HOLD_MS,
  platform = process.platform,
}) {
  let armedUntil = null;
  let holdStartedAt = null;
  let hintTimer = null;
  let holdTimer = null;
  let hintVisible = false;

  function clearHold() {
    if (holdTimer !== null) {
      clear(holdTimer);
      holdTimer = null;
    }
    holdStartedAt = null;
  }

  function clearHint(notify = true) {
    if (hintTimer !== null) {
      clear(hintTimer);
      hintTimer = null;
    }
    armedUntil = null;
    if (hintVisible) {
      hintVisible = false;
      if (notify) onHint({ visible: false });
    }
  }

  function triggerQuit() {
    clearHold();
    clearHint(true);
    onQuit();
  }

  function arm(withHold) {
    const startedAt = now();
    armedUntil = startedAt + confirmWindowMs;
    if (hintTimer !== null) clear(hintTimer);
    hintVisible = true;
    onHint({ visible: true, message: QUIT_GUARD_MESSAGE, durationMs: confirmWindowMs });
    hintTimer = schedule(() => {
      hintTimer = null;
      armedUntil = null;
      if (hintVisible) {
        hintVisible = false;
        onHint({ visible: false });
      }
    }, confirmWindowMs);

    if (withHold) {
      clearHold();
      holdStartedAt = startedAt;
      holdTimer = schedule(() => {
        holdTimer = null;
        if (holdStartedAt === null) return;
        holdStartedAt = null;
        triggerQuit();
      }, holdMs);
    }
  }

  function onInput(input) {
    if (platform !== "darwin" || !input) return { preventDefault: false, action: "ignore" };

    if (isQuitChordRelease(input)) {
      if (holdStartedAt !== null) {
        clearHold();
        return { preventDefault: false, action: "release" };
      }
      return { preventDefault: false, action: "ignore" };
    }

    if (input.type === "keyDown" && !isQuitChord(input, platform)) {
      if (holdStartedAt !== null) clearHold();
      return { preventDefault: false, action: "ignore" };
    }

    if (!isQuitChord(input, platform)) return { preventDefault: false, action: "ignore" };

    if (!isWorking()) {
      clearHold();
      clearHint(true);
      return { preventDefault: false, action: "quit" };
    }

    const t = now();
    if (input.isAutoRepeat === true) {
      if (holdStartedAt !== null && t - holdStartedAt >= holdMs) {
        triggerQuit();
        return { preventDefault: true, action: "quit" };
      }
      if (holdStartedAt === null) {
        arm(true);
        return { preventDefault: true, action: "warn" };
      }
      return { preventDefault: true, action: "holding" };
    }

    if (armedUntil !== null && t <= armedUntil) {
      triggerQuit();
      return { preventDefault: true, action: "quit" };
    }

    arm(true);
    return { preventDefault: true, action: "warn" };
  }

  function onMenuQuit({ triggeredByAccelerator = false } = {}) {
    if (platform !== "darwin" || !triggeredByAccelerator || !isWorking()) {
      triggerQuit();
      return { action: "quit" };
    }
    const t = now();
    if (armedUntil !== null && t <= armedUntil) {
      triggerQuit();
      return { action: "quit" };
    }
    arm(false);
    return { action: "warn" };
  }

  function onBlur() {
    clearHold();
  }

  function onWorkingChanged(working) {
    if (!working) {
      clearHold();
      clearHint(true);
    }
  }

  function dispose() {
    clearHold();
    clearHint(false);
  }

  return { onInput, onMenuQuit, onBlur, onWorkingChanged, dispose };
}

export function installQuitGuard({ app, ipcMain, getMainWindow, platform = process.platform }) {
  let botsWorking = false;
  const attached = new WeakSet();

  const sendHint = (state) => {
    try {
      const win = getMainWindow();
      if (win && !win.isDestroyed()) win.webContents.send("desktop:quit-guard-hint", state);
    } catch {}
  };

  const controller = createQuitGuardController({
    isWorking: () => botsWorking,
    onHint: sendHint,
    onQuit: () => app.quit(),
    platform,
  });

  const setWorking = (working) => {
    const next = working === true;
    if (botsWorking === next) return;
    botsWorking = next;
    controller.onWorkingChanged(next);
  };

  ipcMain.on("desktop:bots-working", (event, value) => {
    const win = getMainWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return;
    setWorking(value === true);
  });

  function attachWebContents(contents) {
    if (!contents || attached.has(contents)) return;
    attached.add(contents);
    contents.on("before-input-event", (event, input) => {
      const decision = controller.onInput(input);
      if (decision.preventDefault) event.preventDefault();
    });
    contents.on("blur", () => controller.onBlur());
    contents.on("did-start-loading", () => {
      const win = getMainWindow();
      if (win && !win.isDestroyed() && contents === win.webContents) setWorking(false);
    });
    contents.on("destroyed", () => {
      const win = getMainWindow();
      if (!win || win.isDestroyed() || contents === win.webContents) setWorking(false);
    });
  }

  app.on("web-contents-created", (_event, contents) => attachWebContents(contents));
  app.on("before-quit", () => {
    botsWorking = false;
    controller.dispose();
  });

  return {
    onMenuQuit: controller.onMenuQuit,
    setWorking,
    attachWebContents,
    dispose: controller.dispose,
  };
}
