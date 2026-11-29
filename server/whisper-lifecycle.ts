import { sh, type CommandRunner } from "./container-computer.ts";
import { serverLine } from "./server-lines.ts";
import { WhisperError, whisperUrl } from "./whisper-stt.ts";

const DEFAULT_IDLE_MINUTES = 10;
const DEFAULT_START_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 500;
const DOCKER_CMD_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 2_000;

export function whisperManagedContainer(env: NodeJS.ProcessEnv = process.env): string {
  const container = (env.OMB_WHISPER_CONTAINER ?? "").trim();
  if (!container) return "";
  const url = whisperUrl(env);
  if (!url) return "";
  try {
    const host = new URL(url).hostname;
    // External OMB_WHISPER_URL stays always-on; only the local compose container is started/stopped.
    if (host !== "whisper" && host !== container) return "";
  } catch {
    return "";
  }
  return container;
}

export function whisperIdleMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.OMB_WHISPER_IDLE_MINUTES;
  if (raw === undefined || raw.trim() === "") return DEFAULT_IDLE_MINUTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_IDLE_MINUTES;
  return parsed;
}

async function defaultProbe(baseUrl: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/inference`, {
      method: "GET",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    // whisper-server binds its socket only after the model finishes loading; any non-5xx answer means it is ready.
    return res.status < 500;
  } catch {
    return false;
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface WhisperLifecycleDeps {
  env?: () => NodeJS.ProcessEnv;
  runner?: CommandRunner;
  probe?: (baseUrl: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  startTimeoutMs?: number;
  pollIntervalMs?: number;
}

export function createWhisperLifecycle(deps: WhisperLifecycleDeps = {}) {
  const getEnv = deps.env ?? (() => process.env);
  const runner = deps.runner ?? sh;
  const probe = deps.probe ?? defaultProbe;
  const sleep = deps.sleep ?? defaultSleep;
  const startTimeoutMs = deps.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  let running = false;
  let activeRequests = 0;
  let inFlightStart: Promise<void> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  function clearIdleTimer() {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function scheduleIdleStop() {
    clearIdleTimer();
    const env = getEnv();
    const container = whisperManagedContainer(env);
    const idleMinutes = whisperIdleMinutes(env);
    if (!container || !running || activeRequests > 0 || idleMinutes <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void stopIfIdle();
    }, idleMinutes * 60_000);
    if (typeof idleTimer === "object" && "unref" in idleTimer && typeof idleTimer.unref === "function") {
      idleTimer.unref();
    }
  }

  async function stopIfIdle() {
    if (inFlightStart || activeRequests > 0) {
      scheduleIdleStop();
      return;
    }
    const container = whisperManagedContainer(getEnv());
    if (!container || !running) return;
    running = false;
    try {
      await runner("docker", ["stop", container], DOCKER_CMD_TIMEOUT_MS);
    } catch {
      // Container may already be stopped or Docker unavailable.
    }
  }

  async function startContainer(container: string, baseUrl: string, uiLanguage?: string): Promise<void> {
    if (await probe(baseUrl)) {
      running = true;
      return;
    }
    try {
      await runner("docker", ["start", container], DOCKER_CMD_TIMEOUT_MS);
    } catch {
      throw new WhisperError("unreachable", serverLine(uiLanguage, "server.whisper.unreachable"));
    }
    const deadline = Date.now() + startTimeoutMs;
    while (Date.now() < deadline) {
      if (await probe(baseUrl)) {
        running = true;
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(pollIntervalMs, remaining));
    }
    throw new WhisperError("timeout", serverLine(uiLanguage, "server.whisper.timeout"));
  }

  async function ensureReady(uiLanguage?: string): Promise<void> {
    const env = getEnv();
    const container = whisperManagedContainer(env);
    if (!container) return;
    const baseUrl = whisperUrl(env);
    if (!running) {
      if (!inFlightStart) {
        inFlightStart = startContainer(container, baseUrl, uiLanguage).finally(() => {
          inFlightStart = null;
        });
      }
      await inFlightStart;
    }
    scheduleIdleStop();
  }

  async function withContainer<T>(fn: () => Promise<T>, uiLanguage?: string): Promise<T> {
    const managed = Boolean(whisperManagedContainer(getEnv()));
    if (!managed) return fn();
    await ensureReady(uiLanguage);
    activeRequests += 1;
    clearIdleTimer();
    try {
      return await fn();
    } finally {
      activeRequests = Math.max(0, activeRequests - 1);
      scheduleIdleStop();
    }
  }

  function reset() {
    clearIdleTimer();
    running = false;
    activeRequests = 0;
    inFlightStart = null;
  }

  return {
    isManaged: () => Boolean(whisperManagedContainer(getEnv())),
    isRunning: () => running,
    ensureReady,
    withContainer,
    reset,
  };
}

export const whisperLifecycle = createWhisperLifecycle();
