import { useEffect, useState } from "react";
import { emailGateDone } from "@/lib/analytics";
import { readBotHomeChoice } from "@/lib/bot-home";
import { clearWelcomeDraft } from "@/lib/welcome-draft";
import { LOCAL_VIEWER, welcomeDue, welcomeViewer, type WelcomeViewer } from "@/lib/onboarding";
import { api, useStore } from "@/state/store";
import { lazyComponent } from "@/components/lazy-component";

const WelcomeFlow = lazyComponent(async () => (await import("./WelcomeFlow")).WelcomeFlow);
const WhereBotsLive = lazyComponent(async () => (await import("./WhereBotsLive")).WhereBotsLive);

/**
 * Security: a remote page the desktop app loads gets a reduced but truthy window.ogb without remoteClient, and is no
 * more the owner than a browser.
 */
export function localDesktopPage(): boolean {
  return window.ogb?.remoteClient !== undefined;
}

export function useWelcomeViewer(): WelcomeViewer | null {
  const local = localDesktopPage();
  const [viewer, setViewer] = useState<WelcomeViewer | null>(local ? LOCAL_VIEWER : null);
  useEffect(() => {
    if (local) return;
    let active = true;
    void api("/api/auth/session", { timeoutMs: 10_000 })
      .then((session) => {
        if (active) setViewer(welcomeViewer(session));
      })
      .catch(() => {
        if (active) setViewer(LOCAL_VIEWER);
      });
    return () => {
      active = false;
    };
  }, [local]);
  return viewer;
}

export function WelcomeGate({ viewer }: { viewer: WelcomeViewer | null }) {
  const { state, dispatch } = useStore();
  const [dismissed, setDismissed] = useState(false);
  const [botHomePicked, setBotHomePicked] = useState(() => readBotHomeChoice() !== null);
  const remoteClient = window.ogb?.remoteClient?.active === true;
  // A welcome finished elsewhere (another window, an older version's record) leaves no draft behind to resume later.
  const finished = Boolean(viewer && state.config) && !welcomeDue(state.config, { remoteClient, legacyDone: emailGateDone(), canSave: viewer?.canSave });
  useEffect(() => {
    if (finished) clearWelcomeDraft();
  }, [finished]);
  if (!viewer) return null;
  const due =
    !dismissed &&
    welcomeDue(state.config, {
      remoteClient,
      legacyDone: emailGateDone(),
      canSave: viewer.canSave,
    });
  if (state.appSettingsOpen && ["desktopWorkspaces", "organization", "connections", "engines"].includes(state.appSettingsSection)) return null;
  if (!state.welcomeOpen && !due) return null;
  const fallback = state.bots.find((b) => !b.hidden && b.chiefOfStaff) ?? state.bots.find((b) => !b.hidden) ?? null;
  const replay = state.welcomeOpen && !due;
  if (!replay && due && localDesktopPage() && Boolean(window.ogb?.environments) && !botHomePicked && readBotHomeChoice() === null) {
    return <WhereBotsLive onLocal={() => setBotHomePicked(true)} />;
  }
  return (
    <WelcomeFlow
      replay={replay}
      onDone={(botId) => {
        setDismissed(true);
        dispatch({ type: "toggleWelcome", open: false });
        // A first run ends in the chat with the bot it chose, else its Chief; the app tour starts only from Settings.
        const target = botId ?? (replay ? null : fallback?.id);
        if (target) dispatch({ type: "select", id: target });
      }}
    />
  );
}
