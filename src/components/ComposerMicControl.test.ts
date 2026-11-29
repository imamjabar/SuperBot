// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDictationDeviceId,
  getDictationEngineChoice,
  getDictationLanguage,
  setDictationDeviceId,
  setDictationEngineChoice,
  setDictationLanguage,
} from "@/lib/dictation-prefs";
import { t } from "@/lib/i18n";
import type { SidebarMenuItem } from "./SidebarPopoverMenu";

const captured = vi.hoisted(() => ({
  items: [] as SidebarMenuItem[],
  header: null as unknown,
  onOpenChange: undefined as undefined | ((open: boolean) => void),
}));

vi.mock("./SidebarPopoverMenu", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./SidebarPopoverMenu")>()),
  SidebarPopoverMenu: (props: {
    items: SidebarMenuItem[];
    header?: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
    renderTrigger: (state: { open: boolean }) => React.ReactNode;
    ariaLabel: string;
  }) => {
    captured.items = props.items;
    captured.header = props.header;
    captured.onOpenChange = props.onOpenChange;
    return createElement(
      "div",
      { "data-testid": "mic-menu-mock" },
      createElement(
        "button",
        { type: "button", "aria-label": props.ariaLabel, onClick: () => props.onOpenChange?.(true) },
        props.renderTrigger({ open: false }),
      ),
      props.header,
    );
  },
}));

import { ComposerMicControl, formatAudioInputs } from "./ComposerMicControl";

describe("formatAudioInputs", () => {
  it("keeps only audioinput devices and puts Default first", () => {
    const list = formatAudioInputs([
      { kind: "videoinput", deviceId: "cam-1", label: "FaceTime" },
      { kind: "audioinput", deviceId: "usb-1", label: "Blue Yeti" },
      { kind: "audioinput", deviceId: "default", label: "MacBook Pro Microphone" },
      { kind: "audiooutput", deviceId: "spk-1", label: "Speakers" },
    ]);
    expect(list).toEqual([
      { deviceId: "", label: `${t("composer.dictation.defaultMic")} - MacBook Pro Microphone` },
      { deviceId: "usb-1", label: "Blue Yeti" },
    ]);
  });
});

describe("ComposerMicControl", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    localStorage.clear();
    setDictationDeviceId("");
    setDictationLanguage("auto");
    setDictationEngineChoice("auto");
    captured.items = [];
    captured.header = null;
    captured.onOpenChange = undefined;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  const renderControl = (overrides: Partial<Parameters<typeof ComposerMicControl>[0]> = {}) => {
    flushSync(() =>
      root.render(
        createElement(ComposerMicControl, {
          recording: false,
          transcribing: false,
          showMenu: true,
          usingServerWhisper: true,
          hasWebSpeech: true,
          hasWhisper: true,
          simpleDock: false,
          idleClassName: "",
          onToggle: vi.fn(),
          ...overrides,
        }),
      ),
    );
  };

  it("renders enumerated microphones, shows the level meter, and persists mic + language + engine choices", async () => {
    const enumerateDevices = vi.fn(async () => [
      { kind: "audioinput", deviceId: "usb-2", label: "Shure MV7" },
      { kind: "audioinput", deviceId: "default", label: "Default - Built-in Mic" },
    ]);
    vi.stubGlobal("navigator", {
      mediaDevices: { enumerateDevices, getUserMedia: vi.fn(async () => { throw new Error("no-mic"); }) },
    });

    renderControl();
    flushSync(() => captured.onOpenChange?.(true));
    await act(async () => {
      await Promise.resolve();
    });

    expect(enumerateDevices).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="meter"]')).not.toBeNull();
    expect(captured.items[0]?.label).toBe("Default - Built-in Mic");
    expect(captured.items[0]?.checked).toBe(true);
    expect(captured.items[1]?.label).toBe("Shure MV7");

    flushSync(() => captured.items[1]!.onSelect());
    expect(getDictationDeviceId()).toBe("usb-2");
    expect(localStorage.getItem("superbot.dictation.deviceId")).toBe("usb-2");
    expect(captured.items[1]?.checked).toBe(true);

    const langMenu = captured.items.find((i) => i.key === "settings:language");
    const idChoice = langMenu?.submenu?.find((i) => i.key === "lang:id");
    flushSync(() => idChoice!.onSelect());
    expect(getDictationLanguage()).toBe("id");
    expect(localStorage.getItem("superbot.dictation.language")).toBe("id");

    const engineMenu = captured.items.find((i) => i.key === "settings:engine");
    const whisperChoice = engineMenu?.submenu?.find((i) => i.key === "engine:server-whisper");
    flushSync(() => whisperChoice!.onSelect());
    expect(getDictationEngineChoice()).toBe("server-whisper");
    expect(localStorage.getItem("superbot.dictation.engine")).toBe("server-whisper");
  });

  it("hides the level meter and mic list when Browser speech is in use, and disables unavailable engines", () => {
    renderControl({ usingServerWhisper: false, hasWebSpeech: false, hasWhisper: false });

    expect(container.querySelector('[role="meter"]')).toBeNull();
    expect(captured.items[0]).toMatchObject({
      key: "mic:browser-picks",
      label: t("composer.dictation.browserPicksMic"),
      disabled: true,
    });

    const engineMenu = captured.items.find((i) => i.key === "settings:engine");
    const browserChoice = engineMenu?.submenu?.find((i) => i.key === "engine:web-speech");
    const whisperChoice = engineMenu?.submenu?.find((i) => i.key === "engine:server-whisper");
    expect(browserChoice?.disabled).toBe(true);
    expect(browserChoice?.note).toBe(t("composer.dictation.engine.browserUnavailable"));
    expect(whisperChoice?.disabled).toBe(true);
    expect(whisperChoice?.note).toBe(t("composer.dictation.engine.whisperUnavailable"));
  });
});
