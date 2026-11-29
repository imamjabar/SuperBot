import { matchesPurchaseAction } from "../../../shared/purchase-words.ts";
import type { DomElement } from "./dom-types.ts";
import { callOnNode, resolveInWorld, valueInWorld } from "./evaluate.ts";
import type { CdpPage } from "./page.ts";
import { resolveElement } from "./selectors.ts";
import type { ToolCall } from "../tools.ts";

/**
 * Self-contained DOM extractor for candidate purchase labels on a click target or submitting form.
 * Runs in the page's isolated world via `Function.prototype.toString` and directly on fixture DOMs in tests.
 */
export function collectPurchaseCandidates(target: DomElement | null, formOnly: boolean): string[] {
  if (!target) return [];
  const clean = (raw: string | null | undefined): string => (raw ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  const labelOf = (el: DomElement): string => {
    const val = el.tagName === "INPUT" && ["submit", "button", "image"].includes((el.type || "").toLowerCase()) ? (el.value ?? "") : "";
    const text = el.innerText || el.textContent || "";
    const aria = el.getAttribute("aria-label") || el.getAttribute("title") || el.alt || "";
    return clean(text || val || aria);
  };
  const candidates: string[] = [];
  const push = (el: DomElement | null) => {
    if (!el) return;
    const lbl = labelOf(el);
    if (lbl) candidates.push(lbl);
    const aria = clean(el.getAttribute("aria-label"));
    if (aria && aria !== lbl) candidates.push(aria);
  };

  const clickable = target.closest?.("button, a, [role=\"button\"], input[type=\"submit\"], input[type=\"button\"]") ?? null;
  if (!formOnly) {
    push(target);
    if (clickable && clickable !== target) push(clickable);
  } else if (clickable) {
    push(clickable);
  }

  const form = target.closest?.("form") ?? (target.tagName === "FORM" ? target : null);
  const submitsForm = formOnly || (() => {
    const actor = clickable ?? target;
    if (actor.tagName === "INPUT") {
      const type = (actor.type || "").toLowerCase();
      return type === "submit" || type === "image";
    }
    if (actor.tagName === "BUTTON") {
      const type = (actor.getAttribute("type") || "submit").toLowerCase();
      return type === "submit";
    }
    return false;
  })();

  if (form && submitsForm) {
    for (const submitter of form.querySelectorAll("button[type=\"submit\"], button:not([type]), input[type=\"submit\"], input[type=\"image\"]")) {
      push(submitter);
    }
  }
  return [...new Set(candidates)];
}

export function findPurchaseMatch(target: DomElement | null, formOnly = false): string | null {
  for (const label of collectPurchaseCandidates(target, formOnly)) {
    if (matchesPurchaseAction(label)) return label;
  }
  return null;
}

const NODE_CANDIDATES_FN = `function (formOnly) { return (${collectPurchaseCandidates.toString()})(this, formOnly); }`;
const ACTIVE_CANDIDATES_EXPR = `(${collectPurchaseCandidates.toString()})(document.activeElement, true)`;
const ENTER_KEYS = new Set(["enter", "return", "numpadenter", "kp_enter"]);

async function pointCandidates(page: CdpPage, x: number, y: number): Promise<string[]> {
  try {
    const { cssLayoutViewport } = await page.session.send<{ cssLayoutViewport: { pageX: number; pageY: number } }>("Page.getLayoutMetrics");
    const hit = await page.session.send<{ backendNodeId: number; frameId: string }>("DOM.getNodeForLocation", {
      x: Math.round(x + cssLayoutViewport.pageX),
      y: Math.round(y + cssLayoutViewport.pageY),
      includeUserAgentShadowDOM: false,
      ignorePointerEventsNone: false,
    });
    return await page.frames.inWorld(hit.frameId, async (session, contextId) => {
      const objectId = await resolveInWorld(session, hit.backendNodeId, contextId);
      try {
        const { result, exceptionDetails } = await session.send<{ result: { value?: string[] }; exceptionDetails?: unknown }>("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration: NODE_CANDIDATES_FN,
          arguments: [{ value: false }],
          returnByValue: true,
        });
        return !exceptionDetails && Array.isArray(result.value) ? result.value : [];
      } finally {
        void session.send("Runtime.releaseObject", { objectId }).catch(() => {});
      }
    });
  } catch {
    return [];
  }
}

/**
 * Inspects a browser click or submit call before execution.
 * Returns the matched purchase button label if confirmation is required, else null.
 */
export async function inspectPurchaseTarget(page: CdpPage, call: ToolCall): Promise<string | null> {
  let candidates: string[] = [];
  if (call.name === "agent_browser_click") {
    const { ref, selector, x, y } = call.input;
    if (ref !== undefined || selector !== undefined) {
      try {
        const handle = await resolveElement(page.frames, page.refs, ref !== undefined ? { ref } : { selector: selector! });
        const raw = await callOnNode<unknown>(page.frames, handle, NODE_CANDIDATES_FN, [false]);
        candidates = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
      } catch {
        return null;
      }
    } else if (x !== undefined && y !== undefined) {
      candidates = await pointCandidates(page, x, y);
    }
  } else if (call.name === "agent_browser_fill" && call.input.submit === true) {
    const { ref, selector } = call.input;
    if (ref !== undefined || selector !== undefined) {
      try {
        const handle = await resolveElement(page.frames, page.refs, ref !== undefined ? { ref } : { selector: selector! });
        const raw = await callOnNode<unknown>(page.frames, handle, NODE_CANDIDATES_FN, [true]);
        candidates = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
      } catch {
        return null;
      }
    }
  } else if (call.name === "agent_browser_press" && ENTER_KEYS.has(call.input.key.toLowerCase())) {
    try {
      const result = await valueInWorld<string[]>(page.frames, page.frames.mainFrameId, ACTIVE_CANDIDATES_EXPR);
      candidates = Array.isArray(result) ? result : [];
    } catch {
      return null;
    }
  } else {
    return null;
  }

  for (const label of candidates) {
    if (matchesPurchaseAction(label)) return label;
  }
  return null;
}
