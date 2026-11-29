import { execFile } from "node:child_process";
import { isNewerVersion } from "./updater-coordinator.mjs";

export const MANUAL_UPDATE_REPO = "imamjabar/SuperBot";
export const MANUAL_UPDATE_API_URL = `https://api.github.com/repos/${MANUAL_UPDATE_REPO}/releases/latest`;
export const MANUAL_UPDATE_DOWNLOAD_URL = `https://github.com/${MANUAL_UPDATE_REPO}/releases/latest/download/SuperBot-arm64.dmg`;
export const MANUAL_UPDATE_STARTUP_DELAY_MS = 30_000;
export const MANUAL_UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function isValidManualDownloadUrl(url) {
  return url === MANUAL_UPDATE_DOWNLOAD_URL;
}

function defaultRunCodesign(execPath) {
  return new Promise((resolve) => {
    execFile("/usr/bin/codesign", ["-dvv", execPath], { timeout: 5_000, encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({ ok: !error, output: `${stdout ?? ""}\n${stderr ?? ""}` });
    });
  });
}

// Squirrel.Mac auto-install requires a Developer ID signature; ad-hoc signed DMGs use manual download checks.
export async function isUnsignedMacBuild({
  platform = process.platform,
  isPackaged = false,
  execPath = process.execPath,
  runCodesign = defaultRunCodesign,
} = {}) {
  if (platform !== "darwin" || !isPackaged) return false;
  try {
    const result = await runCodesign(execPath);
    if (!result?.ok) return true;
    const output = String(result.output ?? "");
    if (/^Signature=adhoc\b/m.test(output)) return true;
    return !/^Authority=Developer ID Application:/m.test(output);
  } catch {
    return true;
  }
}

export function createManualUpdateChecker({
  currentVersion,
  fetchImpl = globalThis.fetch,
  onUpdate,
} = {}) {
  let etag = null;
  let latest = null;

  async function check() {
    if (typeof fetchImpl !== "function" || typeof currentVersion !== "string" || !currentVersion.trim()) {
      return null;
    }
    const headers = {
      Accept: "application/vnd.github+json",
      "User-Agent": `SuperBot/${currentVersion}`,
      ...(etag ? { "If-None-Match": etag } : {}),
    };
    try {
      const response = await fetchImpl(MANUAL_UPDATE_API_URL, { headers });
      if (!response) return latest;
      if (response.status === 304) return latest;
      if (!response.ok) return latest;
      const nextEtag = response.headers?.get?.("etag");
      if (typeof nextEtag === "string" && nextEtag.trim()) etag = nextEtag.trim();
      const data = await response.json();
      if (!data || typeof data !== "object") return latest;
      if (data.draft === true || data.prerelease === true) return latest;
      const tag = typeof data.tag_name === "string" ? data.tag_name.trim() : "";
      const version = tag.replace(/^v/i, "");
      if (!/^\d+(?:\.\d+)*$/.test(version)) return latest;
      if (isNewerVersion(version, currentVersion)) {
        latest = { latest: version, current: currentVersion, url: MANUAL_UPDATE_DOWNLOAD_URL };
      } else {
        latest = null;
      }
      onUpdate?.(latest);
      return latest;
    } catch {
      return latest;
    }
  }

  return {
    check,
    current: () => latest,
  };
}
