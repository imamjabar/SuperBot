import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  readSessionState, rememberTeamSignIn, takePairingCodeFromLocation, takeInvitedEmailFromLocation,
} from "./lib/session";
import { bootstrapBrand, productName } from "./lib/brand";
import { t } from "./lib/i18n";
import { loadPageLanguage } from "./lib/language-preference";
import { applySkinChoice, readSkinChoice } from "./lib/skins";
import { applyChatWidth, readChatWidth } from "./lib/chat-width";
import { applyFont, readFont } from "./lib/fonts";
import { applySoftwareRendering } from "./lib/software-rendering";
import { loadTheme, startTheme } from "./lib/theme/runtime";
import { settleInterfaceMode } from "./lib/new-look";
import { PageBoundary } from "./components/PageBoundary";
import { endedBeforeReload, forgetEndedSession } from "./lib/session-ended";
import { signInGateShown } from "./lib/sign-in-gate";
import { startDesktopLaunchMarks } from "./lib/launch-marks";
import "./styles.css";

// Before first paint; settleInterfaceMode must run before applySkin writes omb-skin.
settleInterfaceMode();
applySkinChoice(readSkinChoice());
applyFont(readFont());
applySoftwareRendering();
applyChatWidth(readChatWidth());
startTheme();
const pageLanguage = loadPageLanguage();

// The app is its own chunk, so these pages don't parse it. Everywhere else its fetch starts now, alongside the session
// read, instead of after it. A failed fetch renders as a throw, so PageBoundary offers a reload.
const PAGES_WITHOUT_THE_APP = new Set(["/pair", "/desktop-viewer", "/local-app"]);
const loadApp = () => import("./App").catch((error: unknown) => ({ default: (): never => { throw error; } }));
const loadPair = () => import("./pair/PairPage").then((m) => m.PairPage);
const appPage = PAGES_WITHOUT_THE_APP.has(location.pathname) ? null : loadApp();
if (appPage) startDesktopLaunchMarks();

async function chooseRoot(): Promise<React.ReactNode> {
  if (location.pathname === "/pair") {
    const PairPage = await loadPair();
    await pageLanguage;
    return <PairPage initialCode={takePairingCodeFromLocation()} initialEmail={takeInvitedEmailFromLocation()} />;
  }
  const session = await readSessionState();
  if (session.kind === "unauthenticated") {
    const [PairPage] = await Promise.all([loadPair(), pageLanguage]);
    signInGateShown(endedBeforeReload() ? "session_ended" : "signed_out");
    return <PairPage initialCode={null} reason={endedBeforeReload() ? t("pair.sessionEnded") : session.error} />;
  }
  forgetEndedSession();
  if (session.kind === "session") rememberTeamSignIn(session.teamSignIn);
  if (session.kind === "loopback" && session.trust === "service") {
    signInGateShown("service_trust");
    const [PairPage] = await Promise.all([loadPair(), pageLanguage]);
    return <PairPage initialCode={null} reason={t("pair.serviceTrust")} />;
  }
  if (location.pathname === "/desktop-viewer") {
    const { DesktopViewer } = await import("./components/DesktopViewer");
    return <DesktopViewer />;
  }
  if (location.pathname === "/local-app") {
    const { LocalAppWindow } = await import("./local-app-window");
    await pageLanguage;
    return <LocalAppWindow id={new URLSearchParams(location.search).get("id") ?? ""} />;
  }
  const { default: App } = await (appPage ?? loadApp());
  void loadTheme();
  return <App />;
}

// The window is named before the brand file is asked for: the answer only ever renames it.
document.title = productName();
void Promise.all([bootstrapBrand(), chooseRoot(), pageLanguage]).then(([, root]) => {
  createRoot(document.getElementById("root")!).render(<StrictMode><PageBoundary>{root}</PageBoundary></StrictMode>);
});
