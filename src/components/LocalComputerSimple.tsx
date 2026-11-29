import { useState, type ReactNode } from "react";
import { t } from "@/lib/i18n";
import { SettingsDisclosureRow } from "./SettingsPrimitives";
import type {
  CloudComputerInventoryInstance,
  LocalVmInventoryInstance,
  VpsComputerInventoryInstance,
} from "./LocalComputerSection";

export function shouldShowCloudComputers(
  simple: boolean,
  configured: boolean | null,
  instances: readonly CloudComputerInventoryInstance[],
): boolean {
  return !simple || configured === true || instances.length > 0;
}

export function shouldShowVpsComputers(
  simple: boolean,
  configured: boolean | null,
  aliases: readonly string[],
  instances: readonly VpsComputerInventoryInstance[],
): boolean {
  return !simple || configured === true || aliases.length > 0 || instances.length > 0;
}

export function hasPrivateDesktop(
  status: { container: "running" | "stopped" | "missing"; ready: boolean } | null,
  inventory: readonly LocalVmInventoryInstance[],
): boolean {
  return Boolean(
    (status && (status.container !== "missing" || status.ready)) ||
      inventory.length > 0,
  );
}

export function isPrivateDesktopRunning(
  status: { container: "running" | "stopped" | "missing"; ready: boolean } | null,
  inventory: readonly LocalVmInventoryInstance[],
): boolean {
  return Boolean(
    status?.container === "running" ||
      status?.ready === true ||
      inventory.some((instance) => instance.container === "running" || instance.ready),
  );
}

export interface ComputerSummaryInput {
  browserEnabled: boolean;
  browserAvailable: boolean;
  platform: string | undefined;
  localComputer: DesktopCapabilities["localComputer"] | undefined;
  privateDesktopRunning: boolean;
  showCloud: boolean;
  showVps: boolean;
}

export function buildComputerSummaryPlaces(input: ComputerSummaryInput): string[] {
  const places: string[] = [];
  if (input.browserEnabled) {
    places.push(t("vm.simple.summary.browser"));
  } else if (input.browserAvailable) {
    places.push(t("vm.simple.summary.browserOff"));
  }

  const local = input.localComputer;
  const localApplies = local != null && local.reasonCode !== "remote-server" && local.reasonCode !== "desktop-app-required";
  if (localApplies) {
    if (input.platform === "darwin") {
      places.push(
        local.available
          ? t("vm.simple.summary.macScreen")
          : t("vm.simple.summary.macScreenNeedsPermission"),
      );
    } else if (local.available) {
      places.push(t("vm.simple.summary.computerScreen"));
    }
  }

  places.push(
    input.privateDesktopRunning
      ? t("vm.simple.summary.privateDesktop")
      : t("vm.simple.summary.privateDesktopOff"),
  );

  if (input.showCloud) places.push(t("vm.simple.summary.cloud"));
  if (input.showVps) places.push(t("vm.simple.summary.vps"));
  return places;
}

export function ComputerSummaryLine(input: ComputerSummaryInput) {
  const places = buildComputerSummaryPlaces(input);
  if (places.length === 0) return null;
  return (
    <p data-computer-summary="" className="px-4 text-caption text-ink-secondary">
      {t("vm.simple.summary.line", { places: places.join(" · ") })}
    </p>
  );
}

export function PrivateDesktopBlock({
  simple,
  exists,
  host,
  children,
}: {
  simple: boolean;
  exists: boolean;
  host: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!simple || exists) return <>{children}</>;
  return (
    <SettingsDisclosureRow
      id="computer-private-desktop"
      title={t("vm.simple.privateDesktop.title", { host })}
      subtitle={t("vm.simple.privateDesktop.subtitle")}
      open={open}
      onToggle={() => setOpen((current) => !current)}
    >
      {children}
    </SettingsDisclosureRow>
  );
}
