import type { Bot, InstanceInfo } from "@/state/store";
import { myDefaultBot } from "@/lib/default-bot";
import { t } from "@/lib/i18n";
import { addedServers } from "@/lib/openai-compat-endpoints";
import { providerName } from "../EngineLibrary";
import { keyForInstance, type KeyId, type KeySectionId } from "../keys/key-catalog";
import type { AccountGroup } from "../EngineAccounts";

export const SIMPLE_OTHER_KEY_SECTIONS: readonly KeySectionId[] = ["voice", "computers", "apps", "helpers"];

export type AiTarget =
  | { kind: "instance"; instanceId: string }
  | { kind: "lmStudio" };

export interface PopularTile {
  id: string;
  target: AiTarget;
  name: string;
  hint: string;
  instance?: InstanceInfo;
  connected: boolean;
}

export function isMidSetup(instance: InstanceInfo, groupAccounts?: readonly InstanceInfo[]): boolean {
  const accounts = groupAccounts && groupAccounts.length > 0 ? groupAccounts : [instance];
  return accounts.some(
    (entry) => entry.authentication !== undefined
      && entry.snapshot.state === "available"
      && entry.snapshot.authenticated === false,
  );
}

export function rowTitle(instance: InstanceInfo, group: AccountGroup | null, groupAccounts?: readonly InstanceInfo[]): string {
  if (group && groupAccounts && groupAccounts.length > 1) {
    return t(group === "claude" ? "accounts.claude" : "accounts.chatgpt");
  }
  return instance.displayName;
}

export function providerSubtitle(
  instance: InstanceInfo,
  ready: boolean,
  groupAccounts?: readonly InstanceInfo[],
): string {
  if (!ready) return t("settings.simple.ai.signInNeeded");
  if (groupAccounts && groupAccounts.length > 1) {
    const signedIn = groupAccounts.filter(
      (entry) => entry.snapshot.state === "available" && entry.snapshot.authenticated === true,
    ).length;
    return t("accounts.count", { count: String(groupAccounts.length), signedIn: String(signedIn) });
  }
  if (instance.snapshot.authenticated === true && instance.snapshot.account?.email) {
    return instance.snapshot.account.email;
  }
  const modelCount = instance.models?.options?.length ?? 0;
  if (modelCount === 1) return t("settings.simple.ai.readyModelsOne");
  if (modelCount > 1) return t("settings.simple.ai.readyModels", { count: String(modelCount) });
  return t("onboarding.engines.ready");
}

export function defaultInstanceId(bots: readonly Bot[] | undefined, viewerEmail: string | null | undefined): string | undefined {
  if (!bots?.length) return undefined;
  const bot = myDefaultBot(bots, viewerEmail) ?? bots.find((candidate) => candidate.defaultBot);
  return bot?.modelSelection?.instanceId;
}

export function isLmStudioInstance(instance: InstanceInfo & { url?: string }): boolean {
  if (instance.driverKind !== "openai-compat" || !instance.instanceId.startsWith("openai-compat-")) return false;
  return instance.displayName.toLowerCase().includes("lm studio") || Boolean(instance.url?.includes("127.0.0.1:1234"));
}

export function buildPopularTiles(
  rows: readonly InstanceInfo[],
  allInstances: readonly InstanceInfo[],
  isReady: (instance: InstanceInfo) => boolean,
  remoteActive: boolean,
): PopularTile[] {
  const find = (predicate: (instance: InstanceInfo) => boolean) => rows.find(predicate);
  const tiles: PopularTile[] = [];

  const pushInstance = (id: string, instance: InstanceInfo | undefined, hint: string, nameOverride?: string) => {
    if (!instance) return;
    tiles.push({
      id,
      target: { kind: "instance", instanceId: instance.instanceId },
      name: nameOverride ?? instance.displayName,
      hint,
      instance,
      connected: isReady(instance),
    });
  };

  const claude = find((i) => i.driverKind === "claudeAgent" && i.access !== "api") ?? find((i) => i.instanceId === "claudeApi");
  pushInstance(
    "claude",
    claude,
    claude?.access === "api" ? t("settings.simple.ai.hintApiKey") : t("settings.simple.ai.hintSignIn", { name: "Claude" }),
  );

  const codex = find((i) => i.driverKind === "codex" || i.driverKind === "codexAgent");
  pushInstance("codex", codex, t("settings.simple.ai.hintSignIn", { name: "ChatGPT" }));

  const grok = find((i) => i.driverKind === "grokAgent" || i.instanceId === "grok") ?? find((i) => i.instanceId === "xaiApi");
  pushInstance(
    "grok",
    grok,
    grok?.access === "api" ? t("settings.simple.ai.hintApiKey") : t("settings.simple.ai.hintSignIn", { name: "xAI" }),
  );

  const antigravity = find((i) => i.driverKind === "antigravityAgent");
  pushInstance("antigravity", antigravity, t("settings.simple.ai.hintSignIn", { name: "Google" }));

  const kimi = find((i) => i.driverKind === "kimiAgent");
  pushInstance("kimi", kimi, t("settings.simple.ai.hintSignIn", { name: "Kimi" }));

  const openrouter = find((i) => i.instanceId === "openrouter");
  pushInstance("openrouter", openrouter, t("settings.simple.ai.hintApiKey"));

  const compat = find((i) => i.instanceId === "openaiCompat");
  pushInstance("openaiCompat", compat, t("settings.simple.ai.hintLocal"), t("settings.simple.ai.compatTile"));

  if (!remoteActive) {
    const lmStudio = addedServers(allInstances).find(isLmStudioInstance);
    tiles.push({
      id: "lmStudio",
      target: lmStudio ? { kind: "instance", instanceId: lmStudio.instanceId } : { kind: "lmStudio" },
      name: "LM Studio",
      hint: t("settings.simple.ai.hintLocal"),
      instance: lmStudio,
      connected: Boolean(lmStudio && isReady(lmStudio)),
    });
  }

  return tiles;
}

export function instanceMatchesQuery(instance: InstanceInfo, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [instance.displayName, providerName(instance), instance.instanceId].some((part) => part.toLowerCase().includes(q));
}

export function resolveTargetForKey(keyId: KeyId, rows: readonly InstanceInfo[]): AiTarget | null {
  if (keyId === "lmStudio") return { kind: "lmStudio" };
  if (keyId === "opencodeProviders") {
    const match = rows.find((i) => i.instanceId === "opencodeGo");
    return match ? { kind: "instance", instanceId: match.instanceId } : null;
  }
  const match = rows.find((i) => keyForInstance(i.instanceId) === keyId);
  return match ? { kind: "instance", instanceId: match.instanceId } : null;
}
