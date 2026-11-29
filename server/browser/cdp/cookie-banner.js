import { valueInWorld } from "./evaluate.js";
export const COOKIE_BANNER_REJECTED_NOTE = "Closed a cookie banner (rejected)";
/**
 * Self-contained DOM evaluator run inside the page's isolated world (serialized via toString)
 * and called directly on fixture documents in unit tests.
 */
export function rejectCookieBannerInDocument(doc) {
    const CMP_SELECTORS = [
        "#onetrust-banner-sdk",
        "#onetrust-consent-sdk",
        "#CybotCookiebotDialog",
        "#CookiebotWidget",
        "#didomi-host",
        "#didomi-notice",
        ".didomi-popup-container",
        ".qc-cmp2-container",
        "#qc-cmp2-ui",
        ".qc-cmp-cleanslate",
        "#truste-consent-track",
        "#trustarc-banner-overlay",
        ".truste_box_overlay",
        ".truste_overlay",
        "#usercentrics-root",
        "#uc-center-container",
        "[data-testid=\"uc-main-dialog\"]",
    ];
    const GENERIC_SELECTORS = [
        "[id*=\"cookie\" i]",
        "[class*=\"cookie\" i]",
        "[id*=\"consent\" i]",
        "[class*=\"consent\" i]",
    ];
    const DIALOG_SELECTORS = [
        "[role=\"dialog\"]",
        "[role=\"alertdialog\"]",
        "[aria-modal=\"true\"]",
    ];
    const COOKIE_WORDS = /\b(?:cookies?|consent|privacy\s+preferences|cookie\s+settings|kuki|persetujuan\s+cookie|persetujuan\s+kuki)\b/i;
    const NEGATED_ACCEPT = /^(?:continue\s+without\s+accepting|do\s+not\s+accept(?:\s+cookies?)?|don't\s+accept(?:\s+cookies?)?|jangan\s+terima(?:\s+(?:kuki|cookie))?|tidak\s+setuju)$/i;
    const ACCEPT_GUARD = /\b(?:accept|agree|allow|ok|okay|got\s+it|yes|enable\s+all|setuju|terima|izinkan|lanjutkan)\b/i;
    const REJECT_TEXT = /^(?:reject(?:\s+all|\s+non[- ]?essential|\s+optional|\s+cookies?)?|decline(?:\s+all|\s+cookies?)?|deny(?:\s+all)?|refuse(?:\s+all)?|disagree|no,?\s*thanks?|only\s+(?:necessary|essential)(?:\s+cookies?)?|(?:use\s+|keep\s+)?(?:strictly\s+)?(?:necessary|essential)(?:\s+cookies?)?\s+only|tolak(?:\s+semua|\s+kuki|\s+cookie)?|hanya\s+(?:yang\s+diperlukan|perlu|esensial|(?:kuki|cookie)\s+(?:penting|esensial|yang\s+diperlukan)))$/i;
    const view = doc.defaultView;
    const isVisible = (el) => {
        if (typeof el.checkVisibility === "function") {
            try {
                if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
                    return false;
            }
            catch { }
        }
        let current = el;
        while (current && current !== doc) {
            if (current.nodeType === 1) {
                const node = current;
                if (node.hidden || node.getAttribute("aria-hidden") === "true")
                    return false;
                const style = view?.getComputedStyle ? view.getComputedStyle(node) : node.style;
                if (style) {
                    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse")
                        return false;
                    if (style.opacity === "0")
                        return false;
                }
            }
            current = current.parentNode ?? current.host ?? null;
        }
        return true;
    };
    const queryDeep = (root, selectors) => {
        const out = [];
        const seen = new Set();
        const visit = (scope) => {
            for (const selector of selectors) {
                try {
                    for (const el of scope.querySelectorAll(selector)) {
                        if (!seen.has(el)) {
                            seen.add(el);
                            out.push(el);
                        }
                    }
                }
                catch { }
            }
            for (const el of scope.querySelectorAll("*")) {
                if (el.shadowRoot)
                    visit(el.shadowRoot);
            }
        };
        visit(root);
        return out;
    };
    const labelOf = (el) => {
        const inputVal = el.tagName === "INPUT" ? (el.value ?? "") : "";
        const raw = el.innerText || el.textContent || inputVal || el.getAttribute("aria-label") || "";
        return raw.replace(/\s+/g, " ").trim();
    };
    const matchesReject = (label) => {
        if (!label || label.length > 80)
            return false;
        if (NEGATED_ACCEPT.test(label))
            return true;
        if (ACCEPT_GUARD.test(label))
            return false;
        return REJECT_TEXT.test(label);
    };
    const findRejectIn = (container) => {
        const roots = [container];
        if (container.shadowRoot)
            roots.push(container.shadowRoot);
        const buttons = [];
        for (const root of roots) {
            for (const candidate of queryDeep(root, ["button", "[role=\"button\"]", "a", "input[type=\"button\"]", "input[type=\"submit\"]"])) {
                buttons.push(candidate);
            }
        }
        for (const btn of buttons) {
            if (btn.disabled === true || btn.getAttribute("aria-disabled") === "true")
                continue;
            if (!isVisible(btn))
                continue;
            const label = labelOf(btn);
            if (matchesReject(label))
                return { button: btn, label };
        }
        return null;
    };
    const containers = [
        ...queryDeep(doc, CMP_SELECTORS),
        ...queryDeep(doc, GENERIC_SELECTORS),
        ...queryDeep(doc, DIALOG_SELECTORS).filter((el) => COOKIE_WORDS.test(el.innerText || el.textContent || "")),
    ];
    const tried = new Set();
    for (const container of containers) {
        if (tried.has(container))
            continue;
        tried.add(container);
        if (!isVisible(container))
            continue;
        const match = findRejectIn(container);
        if (match) {
            match.button.click?.();
            return { closed: true, label: match.label };
        }
    }
    return { closed: false };
}
const REJECT_COOKIE_BANNER_EXPR = `(${rejectCookieBannerInDocument.toString()})(document)`;
export async function tryRejectCookieBanner(frames) {
    try {
        const result = await valueInWorld(frames, frames.mainFrameId, REJECT_COOKIE_BANNER_EXPR);
        return result && result.closed === true ? result : { closed: false };
    }
    catch {
        return { closed: false };
    }
}
