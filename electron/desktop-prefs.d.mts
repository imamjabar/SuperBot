export { DESKTOP_PORTS } from "./desktop-ports.mjs";
export declare const DESKTOP_NOTICES: readonly string[];
export interface DesktopNoticesState {
  /** Notices this desktop has shown and someone closed, on whichever page of its window; This computer's own workspace
   * record counts too (an earlier close of the What's new popup). */
  seen: string[];
}
/** On every page this desktop's window shows: this computer's or another saved server's. */
export interface DesktopNoticesBridge {
  state(): Promise<DesktopNoticesState>;
  seen(id: string): Promise<void>;
}
/** The desktop's own switch, the same on every port its page is served from. */
export interface DesktopAnalyticsBridge {
  /** null until a choice is saved; a server's page is told only false, when this desktop turned analytics off. */
  enabled(): boolean | null;
  /** This computer's page only. */
  set?(enabled: boolean): Promise<void>;
}
/** The app's language on this computer, one pick for every page its window shows; main draws its menus, tray, dialogs and
 * notifications in it too. */
export interface DesktopLanguageBridge {
  /** A locale code, "" to follow the system, or null until one is picked on this computer. */
  choice(): string | null;
  set(language: string): Promise<boolean>;
  /** A pick made on another page of this desktop. */
  onChange(listener: (language: string) => void): () => void;
  /** The language this page shows, so menus, tray and dialogs never read in another one beside it. Older desktop apps lack it. */
  shown?(language: string): void;
}
/** Where the person chose to run their bots: on this computer or on a server. This computer's page only. */
export interface DesktopBotHomeBridge {
  choice(): "local" | "remote" | null;
  set(choice: "local" | "remote"): Promise<boolean>;
}
export interface DesktopPrefs {
  seen(): string[];
  markSeen(id: string): void;
  analytics(): boolean | null;
  setAnalytics(enabled: boolean): void;
  language(): string | null;
  /** False for anything that is not a locale code or "". */
  setLanguage(language: unknown): boolean;
  /** True until switched off. */
  talkShortcut(): boolean;
  setTalkShortcut(enabled: boolean): void;
  talkKey(): import("./talk-shortcut.mjs").TalkKeyId;
  /** False, and nothing saved, for anything but a key id in talk-keys.mjs. */
  setTalkKey(id: unknown): boolean;
  /** False until the person hides the window's rail of places. */
  railHidden(): boolean;
  setRailHidden(hidden: boolean): void;
  /** True until the person turns the window's frame off. */
  windowFrame(): boolean;
  setWindowFrame(on: boolean): void;
  /** null until the person chooses where their bots live. */
  botHome(): "local" | "remote" | null;
  setBotHome(choice: unknown): boolean;
}
/** The window's frame, this desktop's choice, as Settings reads and changes it. */
export interface WindowFrameState {
  on: boolean;
  /** The choice changes this window only when the app starts again (Windows). */
  restart: boolean;
}
type Files = Pick<typeof import("node:fs"), "readFileSync" | "writeFileSync" | "renameSync" | "rmSync">;
export declare function jsonFile(file: string, files?: Files): { read(): unknown; write(value: unknown): void };
export declare function createDesktopPrefs(options: { read(): unknown; write(value: unknown): void }): DesktopPrefs;
export declare function createDesktopText(app: { getPath(name: "userData"): string; isReady(): boolean; getLocale(): string }, prefs?: DesktopPrefs): { t(key: string, params?: Record<string, string | number>): string; set(language: string): void; shown(language: string): void; prefs: DesktopPrefs };
export declare function relabelDesktop(deps: { menu(): void; trays: ReadonlyArray<{ relabel(): void } | null | undefined>; window: { isDestroyed(): boolean; setTitle(title: string): void } | null | undefined; title(): string; badge(): void }): void;
export declare function registerDesktopPrefs(options: {
  /** Used instead of making a store from read/write. */
  prefs?: DesktopPrefs;
  ipcMain: { handle(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown): void; on(channel: string, listener: (event: { returnValue?: unknown }, ...args: unknown[]) => void): void };
  read(): unknown;
  write(value: unknown): void;
  page(event: unknown): "local" | "server" | null;
  localConfig?(): unknown;
  languageChanged?(language: string, sender: unknown): void;
  onLanguage?(language: string): void;
  onShown?(language: string, sender: unknown): void;
  /** The window's frame: `made()`, the frame the window was made with (null before it is); `restarts`, a change waits for
   * the app to start again; `changed()`, the pages hear it. */
  frame?: { made(): boolean | null; restarts: boolean; changed(): void } | null;
}): void;
