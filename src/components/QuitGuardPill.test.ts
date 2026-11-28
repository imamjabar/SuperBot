import { describe, expect, it } from "vitest";
import { anyBotWorking } from "./QuitGuardPill";

describe("anyBotWorking", () => {
  it("returns false when all bots and groups are idle or waiting on the user", () => {
    expect(
      anyBotWorking(
        [
          { activity: "idle", busy: false, tasks: [{ activity: "idle", busy: false }] as never },
          { activity: "waiting-on-you", busy: true, tasks: [{ activity: "waiting-on-you", busy: true }] as never },
        ],
        [{ working: false, tasks: [{ working: false }] as never }],
      ),
    ).toBe(false);
  });

  it("detects a working direct bot, background bot task, or room task", () => {
    expect(anyBotWorking([{ activity: "working" }], [])).toBe(true);
    expect(anyBotWorking([{ busy: true }], [])).toBe(true);
    expect(anyBotWorking([{ activity: "idle", tasks: [{ activity: "working" }] as never }], [])).toBe(true);
    expect(anyBotWorking([], [{ working: true }])).toBe(true);
    expect(anyBotWorking([], [{ working: false, tasks: [{ working: true }] as never }])).toBe(true);
  });
});
