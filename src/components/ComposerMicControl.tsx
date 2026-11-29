import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Mic } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  setDictationDeviceId,
  setDictationEngineChoice,
  setDictationLanguage,
  useDictationPrefs,
  type DictationEngineChoice,
  type DictationLanguage,
} from "@/lib/dictation-prefs";
import { t } from "@/lib/i18n";
import { SidebarPopoverMenu, type SidebarMenuItem } from "./SidebarPopoverMenu";

interface AudioInputChoice {
  deviceId: string;
  label: string;
}

const LEVEL_SEGMENTS = 14;

export function formatAudioInputs(devices: ReadonlyArray<Pick<MediaDeviceInfo, "kind" | "deviceId" | "label">>): AudioInputChoice[] {
  const inputs = devices.filter((d) => d.kind === "audioinput");
  const seen = new Set<string>();
  const unique: Array<Pick<MediaDeviceInfo, "kind" | "deviceId" | "label">> = [];
  for (const device of inputs) {
    const id = device.deviceId || "default";
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push({ ...device, deviceId: id });
  }
  unique.sort((a, b) => {
    const aDef = a.deviceId === "default" || /^default\b/i.test(a.label);
    const bDef = b.deviceId === "default" || /^default\b/i.test(b.label);
    if (aDef !== bDef) return aDef ? -1 : 1;
    return 0;
  });
  const defaultWord = t("composer.dictation.defaultMic");
  if (unique.length === 0) {
    return [{ deviceId: "", label: defaultWord }];
  }
  let unnamed = 0;
  return unique.map((device) => {
    const isDefault = device.deviceId === "default";
    const raw = device.label.trim();
    let label: string;
    if (isDefault) {
      label = raw
        ? /^default\b/i.test(raw) ? raw : `${defaultWord} - ${raw}`
        : defaultWord;
    } else if (raw) {
      label = raw;
    } else {
      unnamed += 1;
      label = t("composer.dictation.micNumber", { number: unnamed });
    }
    return { deviceId: isDefault ? "" : device.deviceId, label };
  });
}

function useMicLevel(active: boolean, deviceId: string): number {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!active || typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      setLevel(0);
      return;
    }
    let cancelled = false;
    let rafId = 0;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => {});
    };

    const start = async () => {
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia(
            deviceId ? { audio: { deviceId: { exact: deviceId } } } : { audio: true },
          );
        } catch (err) {
          const name = (err as { name?: string } | null)?.name;
          if (deviceId && (name === "OverconstrainedError" || name === "NotFoundError")) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } else {
            throw err;
          }
        }
        if (cancelled) {
          cleanup();
          return;
        }
        context = new AudioContext();
        const source = context.createMediaStreamSource(stream);
        if (typeof context.createAnalyser !== "function") return;
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Float32Array(analyser.fftSize);
        const tick = () => {
          if (cancelled) return;
          analyser.getFloatTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) sum += data[i]! * data[i]!;
          const rms = Math.sqrt(sum / (data.length || 1));
          setLevel(Math.min(1, rms * 6));
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      } catch {
        if (!cancelled) setLevel(0);
      }
    };

    void start();
    return () => {
      cancelled = true;
      cleanup();
      setLevel(0);
    };
  }, [active, deviceId]);

  return level;
}

function MicLevelBar({ level }: { level: number }) {
  const pct = Math.round(level * 100);
  const lit = Math.round(level * LEVEL_SEGMENTS);
  return (
    <div className="mb-1 px-2 pt-1 pb-1.5">
      <div
        role="meter"
        aria-label={t("composer.dictation.inputLevel")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="flex h-3 items-center gap-1"
      >
        {Array.from({ length: LEVEL_SEGMENTS }, (_, idx) => (
          <span
            key={idx}
            className={cn(
              "h-2 flex-1 rounded-full transition-colors duration-75",
              idx < lit ? "bg-accent" : "bg-hairline/40",
            )}
          />
        ))}
      </div>
    </div>
  );
}

const CHECK_ICON = <Check size={14} aria-hidden className="shrink-0 text-accent" />;

function languageLabel(language: DictationLanguage): string {
  if (language === "id") return "Bahasa Indonesia";
  if (language === "en") return "English";
  return t("composer.dictation.language.auto");
}

function engineLabel(choice: DictationEngineChoice): string {
  if (choice === "web-speech") return t("composer.dictation.engine.browser");
  if (choice === "server-whisper") return t("composer.dictation.engine.whisper");
  return t("composer.dictation.engine.auto");
}

export function ComposerMicControl({
  recording,
  transcribing,
  showMenu,
  usingServerWhisper,
  hasWebSpeech,
  hasWhisper,
  simpleDock,
  idleClassName,
  onToggle,
}: {
  recording: boolean;
  transcribing: boolean;
  showMenu: boolean;
  usingServerWhisper: boolean;
  hasWebSpeech: boolean;
  hasWhisper: boolean;
  simpleDock: boolean;
  idleClassName: string;
  onToggle: () => void;
}) {
  const { deviceId, language, engineChoice } = useDictationPrefs();
  const [menuOpen, setMenuOpen] = useState(false);
  const [devices, setDevices] = useState<AudioInputChoice[]>(() => [{ deviceId: "", label: t("composer.dictation.defaultMic") }]);
  const showMicList = usingServerWhisper;
  const level = useMicLevel(menuOpen && showMicList, deviceId);

  useEffect(() => {
    if (!menuOpen || !showMicList) return;
    const media = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
    if (!media?.enumerateDevices) return;
    let cancelled = false;
    const refresh = () => {
      void media.enumerateDevices().then((list) => {
        if (!cancelled) setDevices(formatAudioInputs(list));
      }).catch(() => {});
    };
    refresh();
    media.addEventListener?.("devicechange", refresh);
    return () => {
      cancelled = true;
      media.removeEventListener?.("devicechange", refresh);
    };
  }, [menuOpen, showMicList]);

  const items = useMemo<SidebarMenuItem[]>(() => {
    const micItems: SidebarMenuItem[] = showMicList
      ? devices.map((device, index) => {
          const selected = device.deviceId === deviceId || (!deviceId && index === 0 && device.deviceId === "");
          return {
            key: `mic:${device.deviceId || "default"}`,
            label: device.label,
            checked: selected,
            trailing: selected ? CHECK_ICON : undefined,
            keepOpen: true,
            onSelect: () => setDictationDeviceId(device.deviceId),
          };
        })
      : [
          {
            key: "mic:browser-picks",
            label: t("composer.dictation.browserPicksMic"),
            disabled: true,
            wrap: true,
            onSelect: () => {},
          },
        ];

    const engineChoices: SidebarMenuItem[] = [
      {
        key: "engine:auto",
        label: t("composer.dictation.engine.auto"),
        note: t("composer.dictation.engine.autoDesc"),
        wrap: true,
        checked: engineChoice === "auto",
        trailing: engineChoice === "auto" ? CHECK_ICON : undefined,
        onSelect: () => setDictationEngineChoice("auto"),
      },
      {
        key: "engine:web-speech",
        label: t("composer.dictation.engine.browser"),
        note: hasWebSpeech ? t("composer.dictation.engine.browserDesc") : t("composer.dictation.engine.browserUnavailable"),
        wrap: true,
        disabled: !hasWebSpeech,
        checked: engineChoice === "web-speech",
        trailing: engineChoice === "web-speech" ? CHECK_ICON : undefined,
        onSelect: () => setDictationEngineChoice("web-speech"),
      },
      {
        key: "engine:server-whisper",
        label: t("composer.dictation.engine.whisper"),
        note: hasWhisper ? t("composer.dictation.engine.whisperDesc") : t("composer.dictation.engine.whisperUnavailable"),
        wrap: true,
        disabled: !hasWhisper,
        checked: engineChoice === "server-whisper",
        trailing: engineChoice === "server-whisper" ? CHECK_ICON : undefined,
        onSelect: () => setDictationEngineChoice("server-whisper"),
      },
    ];

    const languageChoices: SidebarMenuItem[] = (["auto", "id", "en"] as const).map((code) => ({
      key: `lang:${code}`,
      label: languageLabel(code),
      checked: language === code,
      trailing: language === code ? CHECK_ICON : undefined,
      onSelect: () => setDictationLanguage(code),
    }));

    return [
      ...micItems,
      {
        key: "settings:engine",
        separatorBefore: true,
        heading: t("composer.dictation.settings"),
        label: t("composer.dictation.voiceToText"),
        value: engineLabel(engineChoice),
        submenu: engineChoices,
        onSelect: () => {},
      },
      {
        key: "settings:language",
        label: t("composer.dictation.language"),
        value: languageLabel(language),
        submenu: languageChoices,
        onSelect: () => {},
      },
    ];
  }, [showMicList, devices, deviceId, engineChoice, hasWebSpeech, hasWhisper, language]);

  const micAriaLabel = transcribing
    ? t("composer.dictation.transcribing")
    : recording ? t("composer.dictation.stop") : t("composer.dictation.start");
  const micTitle = transcribing
    ? t("composer.dictation.transcribing")
    : recording ? t("composer.dictation.stopHint") : t("composer.dictation.hint");

  const micButton = (
    <button
      type="button"
      onClick={onToggle}
      disabled={transcribing}
      aria-label={micAriaLabel}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full",
        simpleDock ? "size-7" : "size-8",
        recording ? "animate-pulse bg-danger/20 text-danger" : idleClassName,
      )}
      title={micTitle}
    >
      <Mic size={16} strokeWidth={1.75} absoluteStrokeWidth className="[&_rect]:fill-current" />
    </button>
  );

  if (!showMenu) return micButton;

  return (
    <div className="flex shrink-0 items-center">
      {micButton}
      <SidebarPopoverMenu
        items={items}
        ariaLabel={t("composer.dictation.menu")}
        placement="above"
        align="end"
        triggerTitle={t("composer.dictation.menu")}
        triggerClassName={cn(
          "flex shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink",
          simpleDock ? "h-7 w-5" : "h-8 w-5",
        )}
        header={showMicList ? <MicLevelBar level={level} /> : undefined}
        onOpenChange={setMenuOpen}
        renderTrigger={({ open }) => (
          <ChevronDown
            size={12}
            aria-hidden
            className={cn("transition-transform", open && "rotate-180")}
          />
        )}
      />
    </div>
  );
}
