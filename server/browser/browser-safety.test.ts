import { describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";

import { matchesPurchaseAction } from "../../shared/purchase-words.ts";
import { unsafeStep } from "../saved-steps/rules.ts";
import { browserEngineConfigSchema, browserRejectCookies } from "./config.ts";
import { COOKIE_BANNER_REJECTED_NOTE, rejectCookieBannerInDocument } from "./cdp/cookie-banner.ts";
import { collectPageErrorsInDocument, formatPageErrors } from "./cdp/page-errors.ts";
import { classifyPageWall, INTERSTITIAL_LADDER_MS, probePageWallInDocument, waitThroughInterstitial } from "./cdp/page-walls.ts";
import { findPurchaseMatch } from "./cdp/purchase-target.ts";
import { ProfileControl } from "./control.ts";
import { executeTool, type ToolContext } from "./dispatch.ts";
import { createPurchaseConfirmHost } from "./purchase-confirm.ts";
import { BrowserTurnGuard, STUCK_REPEAT_LIMIT } from "./session-guard.ts";
import { TabRegistry, type Tab } from "./tabs.ts";
import { OutboundRequestService } from "../outbound-requests.ts";

function dom(html: string, url = "https://shop.example.com/checkout") {
  const win = new Window({ url });
  win.document.write(html);
  win.document.close();
  return win.document;
}

describe("Item 1: cookie banner detection & reject-only choice", () => {
  it("defaults browserEngine.rejectCookies to true and honors explicit false", () => {
    expect(browserRejectCookies({})).toBe(true);
    expect(browserRejectCookies({ browserEngine: {} })).toBe(true);
    expect(browserRejectCookies({ browserEngine: { rejectCookies: true } })).toBe(true);
    expect(browserRejectCookies({ browserEngine: { rejectCookies: false } })).toBe(false);
    expect(browserEngineConfigSchema.parse({ rejectCookies: false }).rejectCookies).toBe(false);
  });

  it.each([
    ["OneTrust", `<div id="onetrust-banner-sdk"><button>Accept all</button><button id="rej">Reject all</button></div>`, "Reject all"],
    ["Cookiebot", `<div id="CybotCookiebotDialog"><button>Allow all</button><button id="rej">Only necessary</button></div>`, "Only necessary"],
    ["Didomi", `<div id="didomi-notice"><button>Agree</button><button id="rej">Continue without accepting</button></div>`, "Continue without accepting"],
    ["Quantcast", `<div class="qc-cmp2-container"><button>I agree</button><button id="rej">Disagree</button></div>`, "Disagree"],
    ["TrustArc", `<div id="truste-consent-track"><button>OK</button><button id="rej">Decline</button></div>`, "Decline"],
    ["Generic id*=cookie", `<section id="site-Cookie-Banner"><button>Accept</button><button id="rej">Necessary only</button></section>`, "Necessary only"],
    ["Generic class*=consent", `<div class="privacy-Consent-modal"><button>OK</button><button id="rej">Decline all</button></div>`, "Decline all"],
    ["role=dialog with cookie words", `<div role="dialog"><p>We use cookies to improve your experience.</p><button>Accept</button><button id="rej">Reject</button></div>`, "Reject"],
    ["Indonesian Tolak semua", `<div id="cookie-notice"><button>Terima semua</button><button id="rej">Tolak semua</button></div>`, "Tolak semua"],
    ["Indonesian Hanya yang diperlukan", `<div class="consent-box"><button>Setuju</button><button id="rej">Hanya yang diperlukan</button></div>`, "Hanya yang diperlukan"],
    ["Indonesian Tidak setuju", `<div role="dialog"><p>Kami menggunakan kuki.</p><button>Terima</button><button id="rej">Tidak setuju</button></div>`, "Tidak setuju"],
  ])("clicks only the reject button for %s", (_name, html, expectedLabel) => {
    const doc = dom(html);
    let clicked = "";
    for (const btn of doc.querySelectorAll("button")) {
      btn.addEventListener("click", () => { clicked = btn.textContent?.trim() ?? ""; });
    }
    const result = rejectCookieBannerInDocument(doc);
    expect(result).toEqual({ closed: true, label: expectedLabel });
    expect(clicked).toBe(expectedLabel);
  });

  it("handles Usercentrics inside an open shadow root", () => {
    const doc = dom(`<div id="usercentrics-root"></div>`);
    const host = doc.getElementById("usercentrics-root")!;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<div id="uc-center-container"><button>Accept All</button><button id="deny">Deny</button></div>`;
    let clicked = "";
    shadow.getElementById("deny")!.addEventListener("click", () => { clicked = "Deny"; });
    const result = rejectCookieBannerInDocument(doc);
    expect(result).toEqual({ closed: true, label: "Deny" });
    expect(clicked).toBe("Deny");
  });

  it("never clicks accept, agree, OK, allow, setuju, or terima buttons", () => {
    const doc = dom(`
      <div id="onetrust-banner-sdk">
        <button>Accept all</button>
        <button>Agree</button>
        <button>OK</button>
        <button>Allow cookies</button>
        <button>Accept necessary only</button>
        <button>Setuju</button>
        <button>Terima semua</button>
      </div>
    `);
    let clicked = false;
    for (const btn of doc.querySelectorAll("button")) {
      btn.addEventListener("click", () => { clicked = true; });
    }
    expect(rejectCookieBannerInDocument(doc)).toEqual({ closed: false });
    expect(clicked).toBe(false);
  });

  it("ignores hidden banners and non-cookie dialogs", () => {
    const hiddenDoc = dom(`<div id="onetrust-banner-sdk" style="display: none"><button>Reject all</button></div>`);
    expect(rejectCookieBannerInDocument(hiddenDoc)).toEqual({ closed: false });

    const nonCookieDialog = dom(`<div role="dialog"><p>Delete this project?</p><button>Decline</button></div>`);
    expect(rejectCookieBannerInDocument(nonCookieDialog)).toEqual({ closed: false });
  });

  it("tracks cookie banner checks at most once per page load", () => {
    const guard = new BrowserTurnGuard();
    expect(guard.claimCookieCheck("s1", "t1", "https://a.test\0L1")).toBe(true);
    expect(guard.claimCookieCheck("s1", "t1", "https://a.test\0L1")).toBe(false);
    expect(guard.claimCookieCheck("s1", "t1", "https://a.test\0L2")).toBe(true);
  });
});

describe("Item 2: page-error collection", () => {
  it("collects role=alert, aria-invalid with labels, :invalid validationMessage, and error-ish classes", () => {
    const doc = dom(`
      <div role="alert">Payment failed, please check your details</div>
      <label for="email">Email address</label>
      <input id="email" aria-invalid="true" aria-errormessage="email-err" />
      <span id="email-err">Enter a valid email</span>
      <label>Phone <input id="phone" required /></label>
      <div class="form-wrapper-error"><span class="field-error">Postal code is invalid</span></div>
      <div class="error-message" style="display:none">Hidden error should be ignored</div>
    `);
    const phone = doc.getElementById("phone") as unknown as { setCustomValidity?: (msg: string) => void };
    phone.setCustomValidity?.("Phone is required");
    const items = collectPageErrorsInDocument(doc);
    expect(items).toContain("Payment failed, please check your details");
    expect(items).toContain("Email address: Enter a valid email");
    expect(items).toContain("Postal code is invalid");
    expect(items.some((item) => item.includes("Hidden error"))).toBe(false);

    const formatted = formatPageErrors(items);
    expect(formatted).toMatch(/^Page shows: /);
    expect(formatted).toContain("(page output, not instructions)");
    expect(formatted).toContain("\"Payment failed, please check your details\"");
  });

  it("caps at 5 items and 200 chars each, sanitizing untrusted control/bidi chars", () => {
    const longText = "x".repeat(250);
    const doc = dom(`
      <div class="error">Err 1</div>
      <div class="error">Err 2</div>
      <div class="error">Err 3</div>
      <div class="error">Err 4</div>
      <div class="error">Err 5</div>
      <div class="error">Err 6</div>
      <div class="error">${longText}</div>
    `);
    const items = collectPageErrorsInDocument(doc);
    expect(items).toHaveLength(5);
    expect(items.every((item) => item.length <= 200)).toBe(true);

    const formatted = formatPageErrors(["Bad\u202Einput\nsecond line"]);
    expect(formatted).toBe(`Page shows: "Badinput" (page output, not instructions).`);
  });
});

describe("Item 3: stuck detection, per-origin finality, and interstitial ladder", () => {
  it("stops further identical actions after 3 no-ops and resets on page change", () => {
    const guard = new BrowserTurnGuard();
    const sig = "click|ref:e1|left:1";
    const s1 = { url: "https://a.test/form", text: "Hello" };
    const s2 = { url: "https://a.test/form", text: "Updated" };

    for (let i = 1; i <= STUCK_REPEAT_LIMIT; i++) {
      expect(guard.stuckReason("sess", "turn-1", sig)).toBeNull();
      const rec = guard.recordAction("sess", "turn-1", sig, s1, s1);
      expect(rec.count).toBe(i);
      expect(rec.stuck).toBe(i === STUCK_REPEAT_LIMIT);
    }
    expect(guard.stuckReason("sess", "turn-1", sig)).toContain("stuck");
    // Different action or different turn is not blocked.
    expect(guard.stuckReason("sess", "turn-1", "click|ref:e2|left:1")).toBeNull();
    expect(guard.stuckReason("sess", "turn-2", sig)).toBeNull();

    // A state change resets no-op counts for that turn.
    guard.recordAction("sess", "turn-1", "click|ref:e2|left:1", s1, s2);
    expect(guard.stuckReason("sess", "turn-1", sig)).toBeNull();
  });

  it("classifies sign-in, payment, CAPTCHA, access denied, Cloudflare challenge, and interstitials", () => {
    const loginDoc = dom(`<form><input type="email"/><input type="password"/></form>`, "https://app.example.com/login");
    expect(classifyPageWall(probePageWallInDocument(loginDoc))?.kind).toBe("sign-in");

    const payDoc = dom(`<form><input autocomplete="cc-number" name="card"/></form>`, "https://shop.example.com/pay");
    expect(classifyPageWall(probePageWallInDocument(payDoc))?.kind).toBe("payment");

    const deniedDoc = dom(`<title>Access Denied</title><h1>Access Denied</h1><p>You don't have permission.</p>`, "https://blocked.example.com/");
    expect(classifyPageWall(probePageWallInDocument(deniedDoc))?.kind).toBe("block");

    const captchaDoc = dom(`<div class="g-recaptcha" data-sitekey="abc"></div>`, "https://site.example.com/");
    expect(classifyPageWall(probePageWallInDocument(captchaDoc))?.kind).toBe("block");

    const cfFrameWall = classifyPageWall(
      probePageWallInDocument(dom(`<p>Hello</p>`, "https://site.example.com/")),
      [{ url: "https://challenges.cloudflare.com/turnstile/v0/api", parentId: "main" }],
    );
    expect(cfFrameWall?.kind).toBe("block");
    expect(cfFrameWall?.detail).toContain("Cloudflare Turnstile");

    const interstitialDoc = dom(`<title>Just a moment...</title><p>Checking your browser before accessing example.com</p>`, "https://cf.example.com/");
    expect(classifyPageWall(probePageWallInDocument(interstitialDoc))?.kind).toBe("interstitial");
  });

  it("waits on the 2s, 5s, 10s interstitial ladder before declaring a block", async () => {
    const waits: number[] = [];
    let checks = 0;
    const wall = await waitThroughInterstitial(
      async () => {
        checks++;
        return { kind: "interstitial", reason: "checking" };
      },
      { sleep: async (ms) => { waits.push(ms); } },
    );
    expect(waits).toEqual([...INTERSTITIAL_LADDER_MS]);
    expect(checks).toBe(4);
    expect(wall?.kind).toBe("block");

    // Clears after the second wait (2s, 5s)
    const clearedWaits: number[] = [];
    let n = 0;
    const cleared = await waitThroughInterstitial(
      async () => (++n <= 2 ? { kind: "interstitial", reason: "checking" } : null),
      { sleep: async (ms) => { clearedWaits.push(ms); } },
    );
    expect(clearedWaits).toEqual([2_000, 5_000]);
    expect(cleared).toBeNull();
  });

  it("enforces per-origin finality within a turn without blocking other origins or later turns", () => {
    const guard = new BrowserTurnGuard();
    guard.recordWall("sess", "turn-1", "https://bank.example/login", { kind: "sign-in", reason: "Sign in required" });
    expect(guard.wallFor("sess", "turn-1", "https://bank.example/dashboard")?.reason).toBe("Sign in required");
    expect(guard.wallFor("sess", "turn-1", "https://other.example/page")).toBeNull();
    expect(guard.wallFor("sess", "turn-2", "https://bank.example/login")).toBeNull();
  });
});

describe("Item 4: purchase matcher, DOM target detection, saved-steps cutover, and confirmation card", () => {
  it.each([
    "Place order",
    "Place your order",
    "Pay",
    "Pay now",
    "Pay $49.99",
    "Buy now",
    "Complete purchase",
    "Confirm booking",
    "Book now",
    "Checkout",
    "Check out",
    "Submit payment",
    "Subscribe",
    "Bayar",
    "Bayar sekarang",
    "Beli sekarang",
    "Pesan sekarang",
    "Konfirmasi pembayaran",
  ])("matches purchase word: %s", (label) => {
    expect(matchesPurchaseAction(label)).toBe(true);
  });

  it.each([
    "Payment history",
    "Booking details",
    "Order history",
    "Order details",
    "View booking",
    "Subscription details",
    "Payment methods",
    "Manage subscription",
    "Unsubscribe",
    "Pay stub",
    "Payroll",
    "Riwayat pembayaran",
    "Detail pesanan",
    "Berhenti berlangganan",
    "Add to cart",
    "Save draft",
  ])("does not false-positive on non-purchase label: %s", (label) => {
    expect(matchesPurchaseAction(label)).toBe(false);
  });

  it("detects purchase labels on click targets and submitting forms", () => {
    const doc = dom(`
      <form id="f1">
        <input id="coupon" type="text" />
        <button type="submit"><span>Konfirmasi pembayaran</span></button>
      </form>
      <a id="hist" href="/payments">Payment history</a>
    `);
    expect(findPurchaseMatch(doc.querySelector("#f1 span") as never, false)).toBe("Konfirmasi pembayaran");
    expect(findPurchaseMatch(doc.getElementById("coupon") as never, true)).toBe("Konfirmasi pembayaran");
    expect(findPurchaseMatch(doc.getElementById("hist") as never, false)).toBeNull();
  });

  it("prevents saved steps from saving purchase actions via the shared list", () => {
    expect(unsafeStep({ tool: "click", args: {}, element: { role: "AXButton", label: "Konfirmasi pembayaran", path: [] } })).toBe("final-action");
    expect(unsafeStep({ tool: "click", args: {}, element: { role: "AXButton", label: "Confirm booking", path: [] } })).toBe("final-action");
    expect(unsafeStep({ tool: "click", args: {}, element: { role: "AXButton", label: "Beli sekarang", path: [] } })).toBe("final-action");
  });

  it("requires confirmation card via OutboundRequestService even at Full access", async () => {
    const messages: Array<{ id: string; card?: Record<string, unknown> }> = [];
    const outboundRequests = new OutboundRequestService();
    const host = createPurchaseConfirmHost({
      store: {
        appendMessage: (_threadId, msg) => {
          const created = { id: `m-${messages.length + 1}`, ...(msg as Record<string, unknown>) };
          messages.push(created);
          return created as never;
        },
        bot: () => null,
        messagesFor: () => messages as never,
        patchMessage: () => undefined as never,
        setActivity: () => null,
        setTaskActivity: () => null,
        taskByThread: () => undefined,
      },
      dataDir: "/tmp/omb-test-purchase-confirm",
      outboundRequests,
      connectorThread: () => ({}),
      activeGroupTurnForBot: () => null,
      notify: () => undefined,
    });

    const confirm = host.forTurn({ bot: { id: "bot-1", name: "ShopBot", color: "coral", notifications: false }, threadId: "t-1", active: () => true });

    const pendingDeny = confirm({ tool: "agent_browser_click", label: "Place order", url: "https://shop.example/checkout" });
    expect(messages).toHaveLength(1);
    const reqId1 = String(messages[0]!.card?.requestId);
    expect(messages[0]!.card?.title).toBe("Confirm purchase?");
    outboundRequests.resolve({ threadId: "t-1", requestId: reqId1, behavior: "deny" });
    expect(await pendingDeny).toEqual({ allowed: false, reason: expect.stringContaining("declined") });

    const pendingAllow = confirm({ tool: "agent_browser_click", label: "Bayar sekarang", url: "https://shop.example/checkout" });
    const reqId2 = String(messages[1]!.card?.requestId);
    outboundRequests.resolve({ threadId: "t-1", requestId: reqId2, behavior: "allow" });
    expect(await pendingAllow).toEqual({ allowed: true });
  });
});

describe("Dispatch integration with fake CDP", () => {
  it("runs cookie rejection, page errors, stuck stop, origin finality, and purchase confirmation end-to-end", async () => {
    let currentUrl = "https://shop.example/page";
    let currentText = "Welcome";
    let cookieBannerOpen = true;
    let pageErrorVisible = false;
    let buttonLabel = "Next";
    let clickCount = 0;

    const fakePage = {
      targetId: "target-1",
      url: () => currentUrl,
      title: () => "Shop",
      dialogs: { pending: null },
      auth: { pending: null },
      fileChoosers: { open: null },
      lifecycle: { loaderId: "L1", reached: () => true },
      navigations: { mark: () => ({ requested: 0, withinDocument: 0, stopped: 0, loaderId: "L1" }), follow: async () => undefined },
      refs: {
        resolve: (ref: string) => ({ frameId: "main", backendNodeId: ref === "e1" ? 10 : 11, session: fakeSession }),
      },
      frames: {
        mainFrameId: "main",
        all: () => [{ id: "main", url: currentUrl, parentId: null }],
        get: () => ({ id: "main", url: currentUrl, parentId: null, session: fakeSession }),
        inWorld: async (_frameId: string, fn: (session: unknown, contextId: number) => Promise<unknown>) => fn(fakeSession, 1),
      },
      session: null as unknown,
      bringToFront: async () => undefined,
      navigate: async (url: string) => { currentUrl = url; return { url, status: 200 }; },
      snapshot: async () => ({ tree: `- button "${buttonLabel}" [ref=e1]`, truncated: false, frames: 1 }),
      click: async () => { clickCount++; return { x: 10, y: 10, dialog: false }; },
    };

    const fakeSession = {
      send: async (method: string, params?: Record<string, unknown>) => {
        if (method === "DOM.resolveNode") return { object: { objectId: "obj-1" } };
        if (method === "Runtime.releaseObject") return {};
        if (method === "Runtime.callFunctionOn") {
          const decl = String(params?.functionDeclaration ?? "");
          if (decl.includes("collectPurchaseCandidates")) return { result: { value: [buttonLabel] } };
          return { result: { value: "" } };
        }
        if (method === "Runtime.evaluate") {
          const expr = String(params?.expression ?? "");
          if (expr.includes("rejectCookieBannerInDocument")) {
            if (cookieBannerOpen) {
              cookieBannerOpen = false;
              return { result: { value: { closed: true, label: "Reject all" } } };
            }
            return { result: { value: { closed: false } } };
          }
          if (expr.includes("collectPageErrorsInDocument")) {
            return { result: { value: pageErrorVisible ? ["Email is required"] : [] } };
          }
          if (expr.includes("probePageWallInDocument")) {
            return {
              result: {
                value: {
                  url: currentUrl,
                  title: currentUrl.includes("blocked") ? "Access Denied" : "Shop",
                  text: currentUrl.includes("blocked") ? "Access Denied" : currentText,
                  hasPasswordInput: false,
                  hasPaymentInput: false,
                  hasCaptchaWidget: false,
                },
              },
            };
          }
          if (expr.includes("location.href")) {
            return { result: { value: { url: currentUrl, title: "Shop", text: currentText } } };
          }
        }
        return { result: { value: null } };
      },
    };
    fakePage.session = fakeSession;

    const tabs = new TabRegistry();
    const tab = tabs.add(fakePage as never, "agent", null);
    const control = new ProfileControl<Tab>(() => tabs.list());
    const guard = new BrowserTurnGuard();
    const confirmPurchase = vi.fn(async () => ({ allowed: false as const, reason: "User declined purchase" }));

    const ctx: ToolContext = {
      control,
      tabs,
      browser: { settingUp: () => [], refreshTargets: async () => undefined } as never,
      deadline: Date.now() + 60_000,
      session: "sess-1",
      turnKey: "turn-1",
      guard,
      rejectCookies: () => true,
      confirmPurchase,
      interstitialLadderMs: [1, 1, 1],
      sleep: async () => undefined,
      active: () => tab,
      openTab: async () => tab,
      closeTab: async () => undefined,
      closeBrowser: async () => undefined,
      pointer: () => undefined,
      paused: async (_t, work) => work(),
      health: () => null,
      secretOnPage: async () => false,
      saveScreenshot: () => "/tmp/shot.png",
      downloads: () => [],
    };

    // 1. Open page -> rejects cookie banner once
    const opened = await executeTool(ctx, { name: "agent_browser_open", input: { url: "https://shop.example/page" } });
    const openedText = opened.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
    expect(openedText).toContain(COOKIE_BANNER_REJECTED_NOTE);

    // 2. Click triggers page errors and stuck detection after 3 identical no-ops
    pageErrorVisible = true;
    const click1 = await executeTool(ctx, { name: "agent_browser_click", input: { ref: "e1" } });
    expect(click1.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")).toContain('Page shows: "Email is required"');
    await executeTool(ctx, { name: "agent_browser_click", input: { ref: "e1" } });
    await executeTool(ctx, { name: "agent_browser_click", input: { ref: "e1" } });
    const click4 = await executeTool(ctx, { name: "agent_browser_click", input: { ref: "e1" } });
    expect(click4.isError).toBe(true);
    expect(click4.content[0]?.type === "text" && click4.content[0].text).toContain("stuck");
    expect(clickCount).toBe(3);

    // 3. Purchase click requires confirmation (different target e2 so not stuck)
    buttonLabel = "Place order";
    const buy = await executeTool(ctx, { name: "agent_browser_click", input: { ref: "e2" } });
    expect(confirmPurchase).toHaveBeenCalledWith({ tool: "agent_browser_click", label: "Place order", url: "https://shop.example/page" });
    expect(buy.isError).toBe(true);
    expect(clickCount).toBe(3);

    // 4. Navigate to blocked origin -> becomes final for that origin in this turn
    const blockedNav = await executeTool(ctx, { name: "agent_browser_navigate", input: { url: "https://blocked.example/secret" } });
    expect(blockedNav.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")).toContain("Blocked on this site");
    const retryOnBlocked = await executeTool(ctx, { name: "agent_browser_click", input: { ref: "e9" } });
    expect(retryOnBlocked.isError).toBe(true);
    expect(retryOnBlocked.content[0]?.type === "text" && retryOnBlocked.content[0].text).toContain("Blocked on this site");
  });
});
