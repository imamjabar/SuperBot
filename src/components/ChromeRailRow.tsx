import { setChromeRailHidden, useChromeRail } from "@/lib/chrome-rail";
import { t } from "@/lib/i18n";
import { SettingRow, Switch } from "./SettingsPrimitives";

/** Settings' switch for the window's rail of places, while this window has one. */
export function ChromeRailRow() {
  const rail = useChromeRail();
  if (!rail?.available) return null;
  return <div data-rail-switch>
    <SettingRow title={t("rail.show")} subtitle={t("rail.showSub")}>
      <Switch checked={!rail.hidden} aria-label={t("rail.show")} onClick={() => setChromeRailHidden(!rail.hidden)} />
    </SettingRow>
  </div>;
}
