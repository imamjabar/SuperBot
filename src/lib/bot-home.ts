import { t } from "./i18n";

export type BotHomeChoice = "local" | "remote";

export const BOT_HOME_STORAGE_KEY = "superbot.botHome";

const IPC_ERROR_PREFIX = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/;
const LENDING_REFUSED = /doesn['’]t accept shared computers|does not support computer sharing|update this server to enable computer sharing|turned off on this server/i;
const SERVER_UNREACHABLE = /could(?:n't| not) reach|failed to fetch|fetch failed|network ?error|econnrefused|enotfound|etimedout|timed out|abort|err_connection|err_name_not_resolved/i;
const NOT_SIGNED_IN = /complete server pairing or sign-in first|pair this desktop again before sharing computer access/i;

export function readBotHomeChoice(): BotHomeChoice | null {
  const bridge = window.ogb?.desktopBotHome;
  if (bridge) {
    try {
      const value = bridge.choice();
      return value === "local" || value === "remote" ? value : null;
    } catch {
      return null;
    }
  }
  try {
    const stored = localStorage.getItem(BOT_HOME_STORAGE_KEY);
    return stored === "local" || stored === "remote" ? stored : null;
  } catch {
    return null;
  }
}

export async function saveBotHomeChoice(choice: BotHomeChoice): Promise<void> {
  const bridge = window.ogb?.desktopBotHome;
  if (bridge) {
    try {
      await bridge.set(choice);
      return;
    } catch {
    }
  }
  try {
    localStorage.setItem(BOT_HOME_STORAGE_KEY, choice);
  } catch {
  }
}

export function stripIpcErrorPrefix(error: unknown): string {
  return String((error as Error)?.message ?? error).replace(IPC_ERROR_PREFIX, "").trim();
}

export function isNotSignedInError(error: unknown): boolean {
  if ((error as { code?: unknown } | null)?.code === "SHARING_NOT_SIGNED_IN") return true;
  return NOT_SIGNED_IN.test(stripIpcErrorPrefix(error));
}

export function formatLendingError(error: unknown): string {
  const plain = stripIpcErrorPrefix(error);
  if (LENDING_REFUSED.test(plain)) return t("whereBotsLive.error.lendingRefused");
  if (SERVER_UNREACHABLE.test(plain)) return t("whereBotsLive.error.unreachable");
  return plain || t("whereBotsLive.error.connectFailed");
}
