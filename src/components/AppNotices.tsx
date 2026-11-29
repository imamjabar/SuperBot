import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { api, useStore } from "@/state/store";
import { brandStatus, productName } from "@/lib/brand";
import { cornerPopupWaits, firstChatQuiet, firstReplyPending } from "@/lib/corner-popup";
import { t } from "@/lib/i18n";
import { dismissNotice, GROK_MOVE_NOTICE, launchNotice, markLaunchNotice, nextNotice, NOTICES, noticeSeen, SIMPLE_MODE_NOTICE, type NoticeFacts } from "@/lib/notices";
import { useSimpleModePromptSeen } from "@/lib/simple-mode-prompt";
import { welcomeFinishedThisLaunch, type WelcomeViewer } from "@/lib/onboarding";
import { launchDialogShown, markLaunchDialog } from "@/lib/launch-dialogs";
import { useUpdaterState } from "@/lib/updater";
import { track } from "@/lib/analytics";
import { readAdvancedMode } from "@/lib/interface-mode";
import type { GrokMovePopupAction } from "./GrokMovePopup";
import { GrokMoveDialog } from "./lazy-screens";
import { lazyComponent } from "./lazy-component";
import { NotNowButton, NoticeCard, PRIMARY_BUTTON } from "./NoticeCard";
import { useDesktopNotices, useOtherDialogOpen } from "./notice-dialogs";
import { useMausBotWelcomeDue } from "./mausbot-welcome-due";

const GrokMovePopup = lazyComponent(async () => (await import("./GrokMovePopup")).GrokMovePopup);
const SimpleModePrompt = lazyComponent(async () => (await import("./SimpleModePrompt")).SimpleModePrompt);
const reportGrokMovePopup = (action: GrokMovePopupAction | "shown") => track("grok_move_popup", { action });
const reportSimpleModePrompt = (action: "shown" | "toggled" | "closed", advanced = readAdvancedMode()) =>
  track("simple_mode_prompt", { action, mode: advanced ? "advanced" : "simple" });

const FIRST_MESSAGES_MS = 6_000;
export function AppNotices({ quiet = false, viewer = null }: { quiet?: boolean; viewer?: WelcomeViewer | null }) {
  const { state, dispatch } = useStore();
  const remote = window.ogb?.remoteClient?.active === true;
  const desktop = remote ? undefined : window.ogb?.desktopNotices;
  const desktopState = useDesktopNotices(desktop);
  const [organization, setOrganization] = useState<boolean | null>(window.ogb?.organization ? null : false);
  const [closed, setClosed] = useState(false);
  const [, setFailed] = useState(false);
  const [simpleShown, setSimpleShown] = useState(false);
  const [grokShown, setGrokShown] = useState(false);
  const [grokOpen, setGrokOpen] = useState(false);
  const [grokLanded, setGrokLanded] = useState(false);
  const updater = useUpdaterState();
  const mausBot = useMausBotWelcomeDue(viewer);

  useEffect(() => {
    const org = window.ogb?.organization;
    if (!org) return;
    let active = true;
    const read = (next: { status: string; organization?: unknown }) => { if (active) setOrganization(next.status !== "signed-out" && Boolean(next.organization)); };
    const unsubscribe = org.onState(read);
    void org.state().then(read, () => { if (active) setOrganization(false); });
    return () => { active = false; unsubscribe(); };
  }, []);

  const record = state.config?.onboarding;
  const simpleDue = !useSimpleModePromptSeen();
  const simpleBlocked = useOtherDialogOpen(simpleDue) || Boolean(state.liveCall && state.liveCall.status !== "ended");
  const waits = cornerPopupWaits(state, updater, { quiet, idle: true, viewer, duringFirstChat: true });
  const firstChat = firstReplyPending(state);
  const afterWelcome = welcomeFinishedThisLaunch() || launchDialogShown() === "mausbot" || firstChat;
  const mausBotFirst = mausBot.due;

  const grokDue = !remote && viewer?.canSave !== false && brandStatus().source !== "file" && organization !== true
    && launchDialogShown() !== "mausbot" && !noticeSeen(record, GROK_MOVE_NOTICE) && !desktopState?.seen.includes(GROK_MOVE_NOTICE);
  const grokBlocked = useOtherDialogOpen(grokDue) || Boolean(state.liveCall && state.liveCall.status !== "ended");
  const grokLanding = welcomeFinishedThisLaunch() && !grokLanded;
  const manualUpdate = updater?.manualUpdate ?? null;
  const manualUpdateId = manualUpdate ? `manual-update:${manualUpdate.latest}`.slice(0, 60) : null;
  const manualUpdateDue = Boolean(manualUpdate && manualUpdateId && !noticeSeen(record, manualUpdateId));
  const manualUpdateBlocked = useOtherDialogOpen(manualUpdateDue) || Boolean(state.liveCall && state.liveCall.status !== "ended");

  useEffect(() => {
    if (!grokDue || !grokLanding || waits) return;
    const timer = setTimeout(() => setGrokLanded(true), FIRST_MESSAGES_MS);
    return () => clearTimeout(timer);
  }, [grokDue, grokLanding, waits]);

  const grokNow = !grokDue ? false
    : !viewer || (desktop && !desktopState) || organization === null || firstChat === null || mausBotFirst || grokLanding || grokBlocked ? null : true;
  const launch = launchNotice();

  const noticeFacts: NoticeFacts = {
    ...(Object.fromEntries(NOTICES.map((id) => [id, false])) as NoticeFacts),
    [GROK_MOVE_NOTICE]: grokNow,
    [SIMPLE_MODE_NOTICE]: !simpleDue || afterWelcome === true ? false : afterWelcome === null || mausBotFirst || simpleBlocked ? null : true,
  };
  const notice = waits ? null : closed ? null
    : firstChatQuiet(state) ? (grokNow === true && (launch === null || launch === GROK_MOVE_NOTICE) ? GROK_MOVE_NOTICE : null)
    : simpleDue || grokNow !== false ? nextNotice(noticeFacts, () => false, launch) : null;

  const shownKey = notice;
  useEffect(() => {
    if (!shownKey || !notice) return;
    markLaunchNotice(notice);
    if (shownKey === GROK_MOVE_NOTICE || shownKey === SIMPLE_MODE_NOTICE) markLaunchDialog("notices");
    if (shownKey === SIMPLE_MODE_NOTICE && !simpleShown) {
      setSimpleShown(true);
      reportSimpleModePrompt("shown");
    } else if (shownKey === GROK_MOVE_NOTICE && !grokShown) {
      setGrokShown(true);
      reportGrokMovePopup("shown");
    }
  }, [shownKey]);

  const save = (id: string) => {
    const patch = dismissNotice(record, id);
    if (patch) void api("/api/config", { method: "PUT", body: JSON.stringify(patch) })
      .then(config => dispatch({ type: "configStatus", config })).catch(() => {});
  };
  const close = () => { setClosed(true); setFailed(false); };
  if (grokOpen) return <GrokMoveDialog onClose={() => setGrokOpen(false)} />;
  if (!notice) {
    if (!waits && !closed && manualUpdate && manualUpdateId && manualUpdateDue && !manualUpdateBlocked) {
      const dismissManual = () => { close(); save(manualUpdateId); };
      return (
        <NoticeCard
          titleId="manual-update-notice-title"
          icon={Download}
          title={t("settings.updates.manualNoticeTitle", { app: productName(), version: manualUpdate.latest })}
          onDismiss={dismissManual}
          notice="manual-update"
        >
          <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">
            {t("settings.updates.manualAvailable", {
              app: productName(),
              latest: manualUpdate.latest,
              current: manualUpdate.current,
            })}
          </p>
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              className={PRIMARY_BUTTON}
              onClick={() => {
                void window.ogb?.updater?.openDownload?.();
                dismissManual();
              }}
            >
              {t("settings.updates.download")}
            </button>
            <NotNowButton onClick={dismissManual} />
          </div>
        </NoticeCard>
      );
    }
    return null;
  }

  if (notice === GROK_MOVE_NOTICE) {
    const done = (action: GrokMovePopupAction) => {
      reportGrokMovePopup(action); close(); save(GROK_MOVE_NOTICE);
      void desktop?.seen(GROK_MOVE_NOTICE).catch(() => {});
      if (action === "start") setGrokOpen(true);
    };
    return <GrokMovePopup onDone={done} />;
  }

  if (notice === SIMPLE_MODE_NOTICE) return <SimpleModePrompt onClose={close} />;


  return null;
}
