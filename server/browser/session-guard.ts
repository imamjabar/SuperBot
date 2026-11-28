import { createHash } from "node:crypto";
import type { PageState } from "../browser-tool-shape.ts";
import type { FinalPageWall } from "./cdp/page-walls.ts";
import type { ToolCall } from "./tools.ts";

const MAX_TURNS = 128;
const MAX_COOKIE_LOADS = 256;
export const STUCK_REPEAT_LIMIT = 3;

interface TurnState {
  /** Consecutive identical no-op counts by action signature. */
  noOps: Map<string, number>;
  /** Final walls by origin (sign-in, payment, block) for this turn. */
  walls: Map<string, FinalPageWall>;
}

export function originOf(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function pageStateHash(state: Pick<PageState, "url" | "text">): string {
  const digest = createHash("sha256").update(state.text).digest("hex");
  return `${state.url}\u0000${digest}`;
}

function targetKey(input: { ref?: string; selector?: string; x?: number; y?: number }): string {
  if (input.ref !== undefined) return `ref:${input.ref}`;
  if (input.selector !== undefined) return `sel:${input.selector}`;
  if (input.x !== undefined && input.y !== undefined) return `pt:${Math.round(input.x)},${Math.round(input.y)}`;
  return "";
}

/** Canonical `(kind, target, value)` key for interactive actions; null for reads and navigation. */
export function actionSignature(call: ToolCall): string | null {
  switch (call.name) {
    case "agent_browser_click":
      return `click|${targetKey(call.input)}|${call.input.button ?? "left"}:${call.input.clickCount ?? 1}`;
    case "agent_browser_fill":
      return `fill|${targetKey(call.input)}|${call.input.text}|${call.input.submit === true ? "submit" : ""}`;
    case "agent_browser_type":
      return `type|${targetKey(call.input)}|${call.input.text}|${call.input.clear === true ? "clear" : ""}`;
    case "agent_browser_press":
      return `press||${[...(call.input.modifiers ?? []), call.input.key].join("+")}`;
    case "agent_browser_select":
      return `select|${targetKey(call.input)}|${call.input.values.join(",")}`;
    case "agent_browser_check":
      return `check|${targetKey(call.input)}|${call.input.checked ?? true}`;
    case "agent_browser_hover":
      return `hover|${targetKey(call.input)}|`;
    case "agent_browser_scroll":
      return `scroll|${targetKey(call.input)}|${call.input.dx ?? 0},${call.input.dy ?? (call.input.dx === undefined ? 600 : 0)}`;
    case "agent_browser_drag":
      return `drag|${targetKey(call.input.from)}->${targetKey(call.input.to)}|`;
    default:
      return null;
  }
}

export function stuckMessage(count: number): string {
  return `Stopped: this identical browser action was repeated ${count} times with no change to the page. You are stuck — try a different approach or ask the person.`;
}

/** Per browser session per turn guard: stuck-action stop, per-origin wall finality, and once-per-load cookie check. */
export class BrowserTurnGuard {
  readonly #turns = new Map<string, TurnState>();
  readonly #cookieChecked = new Set<string>();

  #turn(session: string, turnKey: string): TurnState {
    const key = `${session}\u0000${turnKey}`;
    let state = this.#turns.get(key);
    if (!state) {
      if (this.#turns.size >= MAX_TURNS) {
        const oldest = this.#turns.keys().next().value;
        if (oldest !== undefined) this.#turns.delete(oldest);
      }
      state = { noOps: new Map(), walls: new Map() };
      this.#turns.set(key, state);
    }
    return state;
  }

  /** Non-null if this exact action already hit STUCK_REPEAT_LIMIT no-ops in this session+turn. */
  stuckReason(session: string, turnKey: string, signature: string | null): string | null {
    if (!signature) return null;
    const count = this.#turn(session, turnKey).noOps.get(signature) ?? 0;
    return count >= STUCK_REPEAT_LIMIT ? stuckMessage(count) : null;
  }

  /** Records an action's before/after page state. Any URL or DOM text change clears no-op counts. */
  recordAction(
    session: string,
    turnKey: string,
    signature: string | null,
    before: Pick<PageState, "url" | "text"> | null,
    after: Pick<PageState, "url" | "text"> | null,
  ): { count: number; stuck: boolean } {
    if (!signature || !before || !after) return { count: 0, stuck: false };
    const state = this.#turn(session, turnKey);
    if (pageStateHash(before) !== pageStateHash(after)) {
      state.noOps.clear();
      return { count: 0, stuck: false };
    }
    const next = (state.noOps.get(signature) ?? 0) + 1;
    state.noOps.set(signature, next);
    return { count: next, stuck: next >= STUCK_REPEAT_LIMIT };
  }

  /** Marks an origin final for this turn after encountering a sign-in, payment, or block wall. */
  recordWall(session: string, turnKey: string, url: string, wall: FinalPageWall): void {
    const origin = originOf(url);
    if (!origin) return;
    this.#turn(session, turnKey).walls.set(origin, wall);
  }

  /** Returns the final wall for this origin in this turn, or null if not blocked. */
  wallFor(session: string, turnKey: string, url: string | null | undefined): FinalPageWall | null {
    const origin = originOf(url);
    if (!origin) return null;
    return this.#turn(session, turnKey).walls.get(origin) ?? null;
  }

  /** True at most once per (session, tabId, loadKey) so cookie banners are only checked once per page load. */
  claimCookieCheck(session: string, tabId: string, loadKey: string): boolean {
    const key = `${session}\u0000${tabId}\u0000${loadKey}`;
    if (this.#cookieChecked.has(key)) return false;
    if (this.#cookieChecked.size >= MAX_COOKIE_LOADS) {
      const oldest = this.#cookieChecked.values().next().value;
      if (oldest !== undefined) this.#cookieChecked.delete(oldest);
    }
    this.#cookieChecked.add(key);
    return true;
  }
}
