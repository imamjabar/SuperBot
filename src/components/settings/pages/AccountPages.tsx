import { ArrowUpRight } from "lucide-react";
import { t } from "@/lib/i18n";
import { CLOUD_PLAN_URL } from "@/lib/app-links";
import { productName } from "@/lib/brand";
import { api } from "@/state/store";
import { useState } from "react";
import { PlaceBadge } from "../SettingsNav";
import { SignOutConfirm } from "../SignOutConfirm";
import { OrganizationSettings } from "../../OrganizationSettings";
import { PlacesTogetherSwitch } from "../../PlacesTogetherSwitch";
import { SettingRow, SettingsGroup, SettingsLinkRow, SettingsRows } from "../../SettingsPrimitives";
import { useYou } from "../account-summary";
import { useSettingsShell } from "../settings-shell";
import { SpentRow } from "../plan-parts";
import { profileLabel } from "../../SidebarProfileMenu";

export function AccountPage() {
  const { ctx, place, go } = useSettingsShell();
  const { profile, session } = useYou();
  const [signingOut, setSigningOut] = useState(false);
  return <>
    <SettingsGroup block="you">
      <SettingsRows>
        <SettingsLinkRow title={t("settings.account.nameRow")} badge={<PlaceBadge place={place} size={14} />} value={profileLabel(profile)} onClick={() => go("bots", "about-you")} data={{ "data-account-name-row": "" }} />
      </SettingsRows>
    </SettingsGroup>
    {!ctx.desktop && (
      <SettingsGroup block="mausbot-account">
        <SettingsRows>
          <SettingRow title={t("settings.account.signedInTo", { place: place.name })} subtitle={profile?.email}>{null}</SettingRow>
          {session?.kind === "session" && (
            <SettingRow title={t("settings.account.signOutBrowser")}>
              <button type="button" data-danger="" className="settings-quiet cursor-pointer" onClick={() => setSigningOut(true)}>{t("settings.account.signOutShort")}</button>
            </SettingRow>
          )}
        </SettingsRows>
        {signingOut && <SignOutConfirm browser here={place.name} onConfirm={() => api("/api/auth/logout", { method: "POST" }).finally(() => location.reload())} onClose={() => setSigningOut(false)} />}
      </SettingsGroup>
    )}
    {ctx.organization && (
      <SettingsGroup label={t("settings.section.organization")} block="organization">
        <OrganizationSettings simple={!ctx.advanced} />
      </SettingsGroup>
    )}
  </>;
}

export function PlanPage() {
  const { ctx, place } = useSettingsShell();
  if (!ctx.desktop) {
    return (
      <SettingsGroup block="plan">
        <SettingsRows>
          <SettingRow title={t("settings.plan.browserTitle")} subtitle={t("settings.plan.browserLine", { app: productName() })}>
            <a className="ui-button ui-button-primary inline-flex items-center gap-1" href={CLOUD_PLAN_URL} target="_blank" rel="noreferrer">{t("settings.plan.openBilling")}<ArrowUpRight size={12} aria-hidden="true" /></a>
          </SettingRow>
        </SettingsRows>
      </SettingsGroup>
    );
  }
  return <>
    <SettingsGroup block="plan">
      <SettingsRows>
        {!ctx.advanced && !ctx.client && (place.kind === "computer" || place.kind === "server") && <SpentRow place={place.name} />}
      </SettingsRows>
    </SettingsGroup>
    <PlacesTogetherSwitch />
  </>;
}
