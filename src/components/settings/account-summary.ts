import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { profileForSession, type SessionState } from "@/lib/session";
import { readSharedSessionState } from "@/lib/shared-session";
import { useStoreSelector } from "@/state/store-select";

export interface AccountSummary {
  signedIn: boolean | null;
  email: string | null;
  plan: string | null;
  paid: boolean;
}

const EMPTY_SUMMARY: AccountSummary = { signedIn: null, email: null, plan: null, paid: false };

export function useAccountSummary(): AccountSummary {
  return EMPTY_SUMMARY;
}

/** The name and photo the chrome shows for you, and the server session they came from. */
export function useYou(): { profile: { name?: string; email?: string; avatarUrl?: string } | undefined; session: SessionState | null } {
  const profile = useStoreSelector((state) => state.config?.profile);
  const [session, setSession] = useState<SessionState | null>(null);
  useEffect(() => {
    let alive = true;
    void readSharedSessionState().then((next) => { if (alive) setSession(next); });
    return () => { alive = false; };
  }, []);
  return { profile: profileForSession(profile, session), session };
}

export function accountLine(summary: AccountSummary, { browser, place, openSource }: { browser: boolean; place: string; openSource: boolean }): string {
  if (browser) return t("settings.account.signedInTo", { place });
  if (openSource) return t("settings.account.onThisDevice");
  if (summary.signedIn === false) return t("settings.account.notSignedIn");
  return [summary.plan, summary.email].filter(Boolean).join(" · ") || t("settings.account.signedIn");
}
