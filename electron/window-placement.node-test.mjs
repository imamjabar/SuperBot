import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";

import {
  PLACEMENT_DEBOUNCE_MS,
  fitBounds,
  installWindowPlacement,
  restoreWindowPlacement,
} from "./window-placement.mjs";

const require = createRequire(import.meta.url);
const { resolveWindowState } = require("./window-state.cjs");

const primary = { x: 0, y: 25, width: 1440, height: 875 };
const right = { x: 1440, y: 0, width: 1920, height: 1080 };
const left = { x: -1600, y: 0, width: 1600, height: 900 };

function createFakeClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map();
  return {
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

test("fitBounds leaves windows that are at least 50% inside some display untouched", () => {
  const fullyInside = { x: 100, y: 100, width: 1000, height: 700 };
  assert.deepEqual(fitBounds(fullyInside, [primary, right]), fullyInside);

  // Exactly 50% horizontally on primary (x from -500 to +500, width 1000).
  const halfInside = { x: -500, y: 100, width: 1000, height: 700 };
  assert.deepEqual(fitBounds(halfInside, [primary]), halfInside);

  // 60% inside right display.
  const mostlyRight = { x: 1440 + 1920 - 600, y: 50, width: 1000, height: 700 };
  assert.deepEqual(fitBounds(mostlyRight, [primary, right]), mostlyRight);
});

test("fitBounds moves windows below 50% visibility onto the nearest display while keeping size if it fits", () => {
  // Only 40% inside primary (400 of 1000 px width).
  const barelyVisible = { x: -600, y: 100, width: 1000, height: 700 };
  assert.deepEqual(fitBounds(barelyVisible, [primary]), { x: 0, y: 100, width: 1000, height: 700 });

  // Window was on a removed third display far to the right; nearest remaining is `right`.
  const offFarRight = { x: 4200, y: 120, width: 1000, height: 700 };
  assert.deepEqual(fitBounds(offFarRight, [primary, right]), {
    x: right.x + right.width - 1000,
    y: 120,
    width: 1000,
    height: 700,
  });

  // Window was on a removed far-left display; nearest remaining is `left`.
  const offFarLeft = { x: -3000, y: 80, width: 1000, height: 700 };
  assert.deepEqual(fitBounds(offFarLeft, [primary, left]), {
    x: left.x,
    y: 80,
    width: 1000,
    height: 700,
  });
});

test("fitBounds shrinks oversized windows to fit the target work area", () => {
  const giant = { x: 3000, y: 100, width: 2200, height: 1400 };
  assert.deepEqual(fitBounds(giant, [primary]), {
    x: primary.x,
    y: primary.y,
    width: primary.width,
    height: primary.height,
  });
});

test("fitBounds returns bounds unchanged when workAreas is empty", () => {
  const b = { x: 100, y: 100, width: 800, height: 600 };
  assert.deepEqual(fitBounds(b, []), b);
});

test("restoreWindowPlacement keeps maximized windows and fits non-maximized saved bounds", () => {
  const maximized = restoreWindowPlacement(
    { bounds: { x: 5000, y: 100, width: 1000, height: 700 }, maximized: true },
    [primary],
    resolveWindowState,
  );
  assert.equal(maximized.maximized, true);

  const offscreen = restoreWindowPlacement(
    { bounds: { x: 5000, y: 100, width: 1000, height: 700 }, maximized: false },
    [primary],
    resolveWindowState,
  );
  assert.deepEqual(offscreen, {
    bounds: { x: 440, y: 100, width: 1000, height: 700 },
    maximized: false,
  });

  // Partially offscreen (>= 50% visible) stays where saved.
  const mostlyVisible = restoreWindowPlacement(
    { bounds: { x: -200, y: 100, width: 1000, height: 700 }, maximized: false },
    [primary],
    resolveWindowState,
  );
  assert.deepEqual(mostlyVisible.bounds, { x: -200, y: 100, width: 1000, height: 700 });
});

test("installWindowPlacement debounces display events by 300 ms and skips maximized/fullscreen windows", () => {
  const clock = createFakeClock();
  const screen = Object.assign(new EventEmitter(), {
    displays: [{ id: 1, workArea: primary }],
    getPrimaryDisplay() { return this.displays[0]; },
    getAllDisplays() { return this.displays; },
  });

  function makeWindow({ bounds, maximized = false, fullScreen = false, destroyed = false }) {
    let current = { ...bounds };
    const setCalls = [];
    return {
      isDestroyed: () => destroyed,
      isMaximized: () => maximized,
      isFullScreen: () => fullScreen,
      isMinimized: () => false,
      getBounds: () => ({ ...current }),
      setBounds: (next) => {
        current = { ...next };
        setCalls.push(next);
      },
      setCalls,
    };
  }

  const normal = makeWindow({ bounds: { x: 2000, y: 100, width: 1000, height: 700 } });
  const visible = makeWindow({ bounds: { x: 100, y: 100, width: 1000, height: 700 } });
  const maximized = makeWindow({ bounds: { x: 2000, y: 100, width: 1000, height: 700 }, maximized: true });
  const fullScreen = makeWindow({ bounds: { x: 2000, y: 100, width: 1000, height: 700 }, fullScreen: true });

  const placement = installWindowPlacement({
    screen,
    getWindows: () => [normal, visible, maximized, fullScreen],
    schedule: clock.schedule,
    clear: clock.clear,
  });

  // Burst of all three screen events coalesces into a single reposition after 300 ms.
  screen.emit("display-removed");
  clock.advance(100);
  screen.emit("display-added");
  clock.advance(100);
  screen.emit("display-metrics-changed");
  clock.advance(PLACEMENT_DEBOUNCE_MS - 1);
  assert.equal(normal.setCalls.length, 0);

  clock.advance(1);
  assert.deepEqual(normal.setCalls, [{ x: 440, y: 100, width: 1000, height: 700 }]);
  assert.deepEqual(visible.setCalls, []);
  assert.deepEqual(maximized.setCalls, []);
  assert.deepEqual(fullScreen.setCalls, []);

  placement.dispose();
  screen.emit("display-removed");
  clock.advance(500);
  assert.equal(normal.setCalls.length, 1);
});
