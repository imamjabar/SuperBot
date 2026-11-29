import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWhisperLifecycle, whisperIdleMinutes, whisperManagedContainer } from "./whisper-lifecycle.ts";
import { WhisperError } from "./whisper-stt.ts";

describe("whisper on-demand lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("manages only the local compose container, never an external OMB_WHISPER_URL", () => {
    expect(
      whisperManagedContainer({ OMB_WHISPER_URL: "http://whisper:8080", OMB_WHISPER_CONTAINER: "superbot-whisper" }),
    ).toBe("superbot-whisper");
    expect(
      whisperManagedContainer({ OMB_WHISPER_URL: "http://10.0.0.5:8080", OMB_WHISPER_CONTAINER: "superbot-whisper" }),
    ).toBe("");
    expect(whisperManagedContainer({ OMB_WHISPER_URL: "http://whisper:8080" })).toBe("");
    expect(whisperIdleMinutes({})).toBe(10);
    expect(whisperIdleMinutes({ OMB_WHISPER_IDLE_MINUTES: "5" })).toBe(5);
  });

  it("shares a single docker start across concurrent first requests", async () => {
    let resolveStart!: () => void;
    const startGate = new Promise<void>((resolve) => { resolveStart = resolve; });
    let started = false;
    const runner = vi.fn(async (_cmd: string, args: string[]) => {
      if (args[0] === "start") {
        await startGate;
        started = true;
      }
      return { stdout: "" };
    });
    const probe = vi.fn(async () => started);
    const lifecycle = createWhisperLifecycle({
      env: () => ({ OMB_WHISPER_URL: "http://whisper:8080", OMB_WHISPER_CONTAINER: "superbot-whisper", OMB_WHISPER_IDLE_MINUTES: "10" }),
      runner,
      probe,
      sleep: async () => {},
    });

    const first = lifecycle.withContainer(async () => "one");
    const second = lifecycle.withContainer(async () => "two");
    await vi.waitFor(() => expect(runner).toHaveBeenCalledWith("docker", ["start", "superbot-whisper"], expect.any(Number)));
    resolveStart();

    expect(await Promise.all([first, second])).toEqual(["one", "two"]);
    expect(runner.mock.calls.filter(([, args]) => args[0] === "start")).toHaveLength(1);
    lifecycle.reset();
  });

  it("stops the container after N idle minutes and resets the timer on every request", async () => {
    vi.useFakeTimers();
    let started = false;
    const runner = vi.fn(async (_cmd: string, args: string[]) => {
      if (args[0] === "start") started = true;
      if (args[0] === "stop") started = false;
      return { stdout: "" };
    });
    const lifecycle = createWhisperLifecycle({
      env: () => ({ OMB_WHISPER_URL: "http://whisper:8080", OMB_WHISPER_CONTAINER: "superbot-whisper", OMB_WHISPER_IDLE_MINUTES: "10" }),
      runner,
      probe: async () => started,
      sleep: async () => {},
    });

    await lifecycle.withContainer(async () => "first");
    expect(lifecycle.isRunning()).toBe(true);

    // Advance 9 minutes: still running; a second request resets the 10-minute idle timer.
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(runner.mock.calls.filter(([, args]) => args[0] === "stop")).toHaveLength(0);

    await lifecycle.withContainer(async () => "second");
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(runner.mock.calls.filter(([, args]) => args[0] === "stop")).toHaveLength(0);

    // One more minute completes 10 idle minutes since the second request -> docker stop runs.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runner).toHaveBeenCalledWith("docker", ["stop", "superbot-whisper"], expect.any(Number));
    expect(lifecycle.isRunning()).toBe(false);
    lifecycle.reset();
  });

  it("maps docker start failure to a typed WhisperError", async () => {
    const runner = vi.fn(async () => { throw new Error("Cannot connect to the Docker daemon"); });
    const lifecycle = createWhisperLifecycle({
      env: () => ({ OMB_WHISPER_URL: "http://whisper:8080", OMB_WHISPER_CONTAINER: "superbot-whisper" }),
      runner,
      probe: async () => false,
      sleep: async () => {},
    });

    let caught: unknown;
    try {
      await lifecycle.ensureReady();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WhisperError);
    expect(caught).toMatchObject({ code: "unreachable" });
    expect(lifecycle.isRunning()).toBe(false);
  });

  it("keeps whisper behind a compose profile so 'docker compose up -d' does not start it", () => {
    const composePath = fileURLToPath(new URL("../compose.yaml", import.meta.url));
    const compose = readFileSync(composePath, "utf8");
    const whisperSection = compose.slice(compose.indexOf("  whisper:"));
    expect(whisperSection).toMatch(/^\s+profiles:\s*\n\s+-\s+whisper\b/m);
    expect(whisperSection).toMatch(/^\s+restart:\s+"no"/m);
  });
});
