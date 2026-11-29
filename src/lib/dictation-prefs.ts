import { useSyncExternalStore } from "react";

export type DictationLanguage = "auto" | "id" | "en";
export type DictationEngineChoice = "auto" | "web-speech" | "server-whisper";

const DEVICE_KEY = "superbot.dictation.deviceId";
const LANGUAGE_KEY = "superbot.dictation.language";
const ENGINE_KEY = "superbot.dictation.engine";

const listeners = new Set<() => void>();
let snapshotVersion = 0;

function notify() {
  snapshotVersion += 1;
  for (const listener of listeners) listener();
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Ignore storage failures in private browsing or restricted iframes.
  }
  notify();
}

export function getDictationDeviceId(): string {
  return readStorage(DEVICE_KEY) ?? "";
}

export function setDictationDeviceId(deviceId: string): void {
  writeStorage(DEVICE_KEY, deviceId === "default" ? "" : deviceId.trim());
}

export function getDictationLanguage(): DictationLanguage {
  const raw = readStorage(LANGUAGE_KEY);
  return raw === "id" || raw === "en" ? raw : "auto";
}

export function setDictationLanguage(language: DictationLanguage): void {
  writeStorage(LANGUAGE_KEY, language);
}

export function getDictationEngineChoice(): DictationEngineChoice {
  const raw = readStorage(ENGINE_KEY);
  return raw === "web-speech" || raw === "server-whisper" ? raw : "auto";
}

export function setDictationEngineChoice(choice: DictationEngineChoice): void {
  writeStorage(ENGINE_KEY, choice);
}

export function subscribeDictationPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDictationPrefs(): {
  deviceId: string;
  language: DictationLanguage;
  engineChoice: DictationEngineChoice;
} {
  useSyncExternalStore(subscribeDictationPrefs, () => snapshotVersion, () => 0);
  return {
    deviceId: getDictationDeviceId(),
    language: getDictationLanguage(),
    engineChoice: getDictationEngineChoice(),
  };
}
