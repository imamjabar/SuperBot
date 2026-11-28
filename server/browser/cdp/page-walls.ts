import type { DomDocument, DomElement, DomNode } from "./dom-types.ts";
import { valueInWorld } from "./evaluate.ts";
import type { FrameRecord, FrameTree } from "./frames.ts";
import { humanChecksIn } from "./health.ts";

export type PageWallKind = "sign-in" | "payment" | "block" | "interstitial";

export interface PageWall {
  kind: PageWallKind;
  reason: string;
  detail?: string;
}

export type FinalPageWall = Exclude<PageWall, { kind: "interstitial" }>;

export interface PageWallProbe {
  url: string;
  title: string;
  text: string;
  hasPasswordInput: boolean;
  hasPaymentInput: boolean;
  hasCaptchaWidget: boolean;
  status?: number | null;
}

export const INTERSTITIAL_LADDER_MS = [2_000, 5_000, 10_000] as const;

const INTERSTITIAL_RE = /\b(?:checking your browser|just a moment|checking if the site connection is secure|please wait while we (?:check|verify) your browser|ddos protection by cloudflare|one more step|security check to access)\b/i;
const BLOCK_TEXT_RE = /\b(?:access denied|403 forbidden|you have been blocked|sorry,\s*you have been blocked|attention required!\s*\|\s*cloudflare|error 1020|pardon our interruption|enable javascript and cookies to continue|verify you are human|bot detected|automated access|unusual traffic from your computer|complete the captcha)\b/i;
const SIGN_IN_PATH_RE = /\/(?:login|signin|sign-in|log-in|auth\/login|oauth\/authorize|accounts\/login)\b/i;
const SIGN_IN_TEXT_RE = /\b(?:sign in|log in|enter your password|masuk ke akun|login to your account)\b/i;
const PAYMENT_TEXT_RE = /\b(?:card number|credit card|debit card|billing details|cvv|cvc|expiration date|nomor kartu|kartu kredit)\b/i;

/**
 * Self-contained DOM probe run inside the page's isolated world (serialized via toString)
 * and called directly on fixture documents in unit tests.
 */
export function probePageWallInDocument(doc: DomDocument): PageWallProbe {
  const view = doc.defaultView;
  const isVisible = (el: DomElement): boolean => {
    if (typeof el.checkVisibility === "function") {
      try {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch {}
    }
    let current: DomNode | null = el;
    while (current && current !== (doc as unknown as DomNode)) {
      if (current.nodeType === 1) {
        const node = current as DomElement;
        if (node.hidden || node.getAttribute("aria-hidden") === "true") return false;
        const style = view?.getComputedStyle ? view.getComputedStyle(node) : node.style;
        if (style) {
          if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
          if (style.opacity === "0") return false;
        }
      }
      current = current.parentNode ?? current.host ?? null;
    }
    return true;
  };

  const anyVisible = (selector: string): boolean => {
    try {
      for (const el of doc.querySelectorAll(selector)) {
        if (isVisible(el)) return true;
      }
    } catch {}
    return false;
  };

  const hasPasswordInput = anyVisible("input[type=\"password\"]");
  const hasPaymentInput = anyVisible([
    "input[autocomplete*=\"cc-number\" i]",
    "input[autocomplete*=\"cc-csc\" i]",
    "input[autocomplete*=\"cc-exp\" i]",
    "input[name*=\"card_number\" i]",
    "input[name*=\"cardnumber\" i]",
    "input[name*=\"creditcard\" i]",
    "input[name*=\"cvv\" i]",
    "input[name*=\"cvc\" i]",
    "iframe[src*=\"js.stripe.com\"]",
    "iframe[src*=\"checkout.stripe.com\"]",
    "iframe[src*=\"braintreegateway.com\"]",
    "iframe[src*=\"adyen.com\"]",
  ].join(", "));
  const hasCaptchaWidget = anyVisible([
    ".g-recaptcha",
    ".h-captcha",
    ".cf-turnstile",
    "[data-sitekey]",
    "iframe[src*=\"recaptcha\"]",
    "iframe[src*=\"hcaptcha\"]",
    "iframe[src*=\"challenges.cloudflare.com\"]",
    "form [id*=\"captcha\" i]",
    "form [class*=\"captcha\" i]",
  ].join(", "));

  const text = (doc.body?.innerText || doc.body?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 4_000);
  return {
    url: doc.location?.href ?? "",
    title: doc.title ?? "",
    text,
    hasPasswordInput,
    hasPaymentInput,
    hasCaptchaWidget,
  };
}

const PROBE_PAGE_WALL_EXPR = `(${probePageWallInDocument.toString()})(document)`;

export function classifyPageWall(
  probe: PageWallProbe,
  frames: readonly Pick<FrameRecord, "url" | "parentId">[] = [],
): PageWall | null {
  const combined = `${probe.title}\n${probe.text}`;
  const checks = humanChecksIn(frames);
  const shortPage = probe.text.length <= 2_500;
  const hasCfChallengeFrame = checks.some((check) => check.kind === "Cloudflare challenge");

  // Interstitials get a wait ladder (2 s, 5 s, 10 s) before being declared a block.
  if (shortPage && (INTERSTITIAL_RE.test(combined) || (hasCfChallengeFrame && /checking|moment|security|cloudflare/i.test(combined)))) {
    return { kind: "interstitial", reason: "The site is showing a browser-check interstitial." };
  }

  if (checks.length > 0) {
    const names = checks.map((check) => check.kind).join(", ");
    return {
      kind: "block",
      detail: names,
      reason: `Blocked on this site (${names}). Do not retry on this origin in this turn; call request_sign_in or ask the person to complete the check.`,
    };
  }
  if (probe.hasCaptchaWidget) {
    return {
      kind: "block",
      detail: "CAPTCHA",
      reason: "Blocked on this site (CAPTCHA). Do not retry on this origin in this turn; call request_sign_in or ask the person to solve it.",
    };
  }
  if (probe.status === 403 || (shortPage && BLOCK_TEXT_RE.test(combined))) {
    return {
      kind: "block",
      detail: probe.status === 403 ? "HTTP 403" : "Access denied",
      reason: "Blocked on this site (access denied / block page). Do not retry on this origin in this turn; ask the person or try another site.",
    };
  }
  if (probe.hasPaymentInput) {
    return {
      kind: "payment",
      reason: "Stopped at a payment / credit-card wall on this site. Do not retry on this origin in this turn; ask the person to handle payment themselves.",
    };
  }
  if (probe.status === 401 || probe.hasPasswordInput) {
    return {
      kind: "sign-in",
      reason: "Stopped at a sign-in / credential wall on this site. Do not retry on this origin in this turn; call request_sign_in or ask the person to sign in.",
    };
  }
  if (shortPage && SIGN_IN_PATH_RE.test(probe.url) && SIGN_IN_TEXT_RE.test(combined)) {
    return {
      kind: "sign-in",
      reason: "Stopped at a sign-in / credential wall on this site. Do not retry on this origin in this turn; call request_sign_in or ask the person to sign in.",
    };
  }
  if (shortPage && PAYMENT_TEXT_RE.test(combined) && /checkout|pay|billing/i.test(probe.url)) {
    return {
      kind: "payment",
      reason: "Stopped at a payment / credit-card wall on this site. Do not retry on this origin in this turn; ask the person to handle payment themselves.",
    };
  }
  return null;
}

export async function probePageWall(frames: FrameTree, status?: number | null): Promise<PageWall | null> {
  try {
    const probe = await valueInWorld<PageWallProbe>(frames, frames.mainFrameId, PROBE_PAGE_WALL_EXPR);
    if (!probe || typeof probe.url !== "string") return null;
    return classifyPageWall({ ...probe, status: status ?? null }, frames.all());
  } catch {
    const checks = humanChecksIn(frames.all());
    if (checks.length > 0) {
      const names = checks.map((check) => check.kind).join(", ");
      return {
        kind: "block",
        detail: names,
        reason: `Blocked on this site (${names}). Do not retry on this origin in this turn; call request_sign_in or ask the person to complete the check.`,
      };
    }
    return null;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  timer.unref?.();
});

export async function waitThroughInterstitial(
  check: () => Promise<PageWall | null>,
  options: { ladderMs?: readonly number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<FinalPageWall | null> {
  const ladder = options.ladderMs ?? INTERSTITIAL_LADDER_MS;
  const sleep = options.sleep ?? defaultSleep;
  let current = await check();
  if (!current) return null;
  if (current.kind !== "interstitial") return current;
  for (const waitMs of ladder) {
    await sleep(waitMs);
    current = await check();
    if (!current) return null;
    if (current.kind !== "interstitial") return current;
  }
  return {
    kind: "block",
    detail: "interstitial timeout",
    reason: "Blocked on this site: the browser-check interstitial did not clear after waiting (2 s, 5 s, 10 s). Do not retry on this origin in this turn; ask the person to complete it.",
  };
}
