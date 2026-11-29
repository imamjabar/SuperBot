// Keeps desktop windows on a visible display at startup and across monitor hot-plug / resolution changes.

export const PLACEMENT_DEBOUNCE_MS = 300;
const VISIBILITY_THRESHOLD = 0.5;

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const validRect = (rect) =>
  Boolean(rect) &&
  finite(rect.x) &&
  finite(rect.y) &&
  finite(rect.width) &&
  finite(rect.height) &&
  rect.width > 0 &&
  rect.height > 0;
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

function intersectionArea(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return width * height;
}

function pointToRectDistSq(px, py, rect) {
  const dx = px < rect.x ? rect.x - px : px > rect.x + rect.width ? px - (rect.x + rect.width) : 0;
  const dy = py < rect.y ? rect.y - py : py > rect.y + rect.height ? py - (rect.y + rect.height) : 0;
  return dx * dx + dy * dy;
}

/**
 * Ensures `bounds` has at least 50% of its area inside some display's work area.
 * If already >= 50% visible on any display, returns `bounds` unchanged; otherwise moves it
 * onto the nearest display, keeping its size when it fits or shrinking it to fit the work area.
 */
export function fitBounds(bounds, workAreas) {
  if (!validRect(bounds)) return bounds;
  const areas = Array.isArray(workAreas) ? workAreas.filter(validRect) : [];
  if (!areas.length) {
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  }

  const totalArea = bounds.width * bounds.height;
  for (const area of areas) {
    if (intersectionArea(bounds, area) / totalArea >= VISIBILITY_THRESHOLD) {
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    }
  }

  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  let target = areas[0];
  let bestRectDistSq = Infinity;
  let bestOverlap = -1;
  let bestCenterDistSq = Infinity;

  for (const area of areas) {
    const rectDistSq = pointToRectDistSq(cx, cy, area);
    const overlap = intersectionArea(bounds, area);
    const acx = area.x + area.width / 2;
    const acy = area.y + area.height / 2;
    const centerDistSq = (cx - acx) ** 2 + (cy - acy) ** 2;
    const closer =
      rectDistSq < bestRectDistSq ||
      (rectDistSq === bestRectDistSq && overlap > bestOverlap) ||
      (rectDistSq === bestRectDistSq && overlap === bestOverlap && centerDistSq < bestCenterDistSq);
    if (closer) {
      target = area;
      bestRectDistSq = rectDistSq;
      bestOverlap = overlap;
      bestCenterDistSq = centerDistSq;
    }
  }

  const width = Math.round(Math.min(bounds.width, target.width));
  const height = Math.round(Math.min(bounds.height, target.height));
  const x = Math.round(clamp(bounds.x, target.x, target.x + target.width - width));
  const y = Math.round(clamp(bounds.y, target.y, target.y + target.height - height));
  return { x, y, width, height };
}

export function restoreWindowPlacement(saved, workAreas, resolveWindowState) {
  const resolved = resolveWindowState(saved, workAreas);
  if (!saved || !validRect(saved.bounds) || resolved.maximized) return resolved;
  return { ...resolved, bounds: fitBounds(saved.bounds, workAreas) };
}

function orderedWorkAreas(screen) {
  const all = screen.getAllDisplays?.() ?? [];
  const primary = screen.getPrimaryDisplay?.();
  const displays = primary
    ? [primary, ...all.filter((display) => display.id !== primary.id)]
    : all;
  return displays.map((display) => display?.workArea).filter(validRect);
}

const DISPLAY_EVENTS = ["display-removed", "display-added", "display-metrics-changed"];

export function installWindowPlacement({
  screen,
  getWindows,
  debounceMs = PLACEMENT_DEBOUNCE_MS,
  schedule = (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
    return timer;
  },
  clear = (timer) => clearTimeout(timer),
}) {
  let timer = null;

  function repositionNow() {
    const workAreas = orderedWorkAreas(screen);
    if (!workAreas.length) return;
    for (const win of getWindows()) {
      if (!win || win.isDestroyed?.()) continue;
      if (win.isMaximized?.() || win.isFullScreen?.() || win.isMinimized?.()) continue;
      const current = win.getBounds?.();
      if (!validRect(current)) continue;
      const next = fitBounds(current, workAreas);
      if (
        next.x !== current.x ||
        next.y !== current.y ||
        next.width !== current.width ||
        next.height !== current.height
      ) {
        win.setBounds(next);
      }
    }
  }

  const onDisplayChange = () => {
    if (timer !== null) clear(timer);
    timer = schedule(() => {
      timer = null;
      repositionNow();
    }, debounceMs);
  };

  for (const event of DISPLAY_EVENTS) screen.on(event, onDisplayChange);

  function dispose() {
    if (timer !== null) {
      clear(timer);
      timer = null;
    }
    const off = screen.removeListener?.bind(screen) ?? screen.off?.bind(screen);
    if (off) {
      for (const event of DISPLAY_EVENTS) off(event, onDisplayChange);
    }
  }

  return { repositionNow, dispose };
}
