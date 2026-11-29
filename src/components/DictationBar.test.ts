// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import {
  barHeightPx,
  DICTATION_WAVEFORM_BARS,
  DictationBar,
  type DictationBarProps,
} from "./DictationBar";

describe("DictationBar", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderBar = (overrides: Partial<DictationBarProps> = {}) => {
    const props: DictationBarProps = {
      recording: true,
      starting: false,
      transcribing: false,
      liveTranscript: "",
      readLevel: () => 0,
      onCancel: vi.fn(),
      onFinish: vi.fn(),
      ...overrides,
    };
    flushSync(() => root.render(createElement(DictationBar, props)));
    return props;
  };

  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  it("shows Listening…, the 16-bar waveform, and cancel/finish buttons while recording", () => {
    const props = renderBar();
    expect(container.textContent).toContain(t("composer.placeholder.listening"));
    expect(container.querySelectorAll("[data-waveform-bar]").length).toBe(DICTATION_WAVEFORM_BARS);

    const cancel = button(t("composer.dictation.cancel"));
    const finish = button(t("composer.dictation.finish"));
    expect(cancel).not.toBeNull();
    expect(finish).not.toBeNull();

    flushSync(() => finish!.click());
    expect(props.onFinish).toHaveBeenCalledOnce();
    expect(props.onCancel).not.toHaveBeenCalled();

    flushSync(() => cancel!.click());
    expect(props.onCancel).toHaveBeenCalledOnce();
  });

  it("shows the live transcript in place of Listening… once words arrive", () => {
    renderBar({ liveTranscript: "hello world" });
    expect(container.textContent).toContain("hello world");
    expect(container.textContent).not.toContain(t("composer.placeholder.listening"));
    expect(container.querySelector("[data-dictation-waveform]")).not.toBeNull();
  });

  it("cancels on Escape and finishes on Enter while recording", () => {
    const props = renderBar();
    flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(props.onFinish).toHaveBeenCalledOnce();
    expect(props.onCancel).not.toHaveBeenCalled();

    flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(props.onCancel).toHaveBeenCalledOnce();
  });

  it("shows Transcribing… and Starting voice to text… while busy and disables Finish", () => {
    const props = renderBar({ transcribing: true });
    expect(container.textContent).toContain(t("composer.dictation.transcribing"));
    expect(container.querySelector("[data-dictation-waveform]")).toBeNull();
    expect(button(t("composer.dictation.finish"))!.disabled).toBe(true);
    expect(button(t("composer.dictation.cancel"))!.disabled).toBe(false);

    flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(props.onFinish).not.toHaveBeenCalled();

    flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(props.onCancel).toHaveBeenCalledOnce();

    renderBar({ starting: true });
    expect(container.textContent).toContain(t("composer.dictation.starting"));
  });

  it("renders a static waveform without animation when prefers-reduced-motion is enabled", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      addEventListener() {},
      removeEventListener() {},
    }));
    const raf = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", raf);

    act(() => { renderBar({ readLevel: () => 0.5 }); });

    expect(raf).not.toHaveBeenCalled();
    const waveform = container.querySelector("[data-dictation-waveform]");
    expect(waveform?.getAttribute("data-reduced-motion")).toBe("true");
    const bars = [...container.querySelectorAll<HTMLElement>("[data-waveform-bar]")];
    expect(bars.length).toBe(DICTATION_WAVEFORM_BARS);
    expect(bars.every((bar) => bar.style.height === `${barHeightPx(0.5)}px`)).toBe(true);
  });

  it("scrolls waveform bar heights right-to-left from mocked levels and stops rAF on unmount", () => {
    const frames: FrameRequestCallback[] = [];
    let nextId = 1;
    const raf = vi.fn((cb: FrameRequestCallback) => {
      frames.push(cb);
      return nextId++;
    });
    const caf = vi.fn();
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", caf);

    const samples = [0, 0.5, 1];
    let idx = 0;
    renderBar({ readLevel: () => samples[Math.min(idx++, samples.length - 1)]! });

    for (let step = 0; step < samples.length; step += 1) {
      const cb = frames.shift()!;
      flushSync(() => cb(step * 40));
    }

    const bars = [...container.querySelectorAll<HTMLElement>("[data-waveform-bar]")];
    expect(bars.length).toBe(DICTATION_WAVEFORM_BARS);
    expect(bars.slice(-3).map((bar) => bar.style.height)).toEqual([
      `${barHeightPx(0)}px`,
      `${barHeightPx(0.5)}px`,
      `${barHeightPx(1)}px`,
    ]);

    flushSync(() => root.unmount());
    expect(caf).toHaveBeenCalled();
    root = createRoot(container);
  });

  it("falls back to a pulsing dot when getUserMedia fails without an external level source", async () => {
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          throw new Error("denied");
        }),
      },
    });
    vi.stubGlobal("AudioContext", class {});

    renderBar({ readLevel: undefined });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector("[data-dictation-waveform]")).toBeNull();
    expect(container.querySelector("[data-dictation-pulse]")).not.toBeNull();
  });
});
