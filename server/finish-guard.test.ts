import { describe, expect, it } from "vitest";

import {
  endsWithRealQuestion,
  evaluateFinishGuard,
  extractOpenPlanSteps,
  hasAnnouncedNextStep,
  isContinueCheckQuestion,
  MAX_OTHER_CARRY_ONS,
  MAX_PLAN_CARRY_ONS,
  type FinishGuardState,
} from "./finish-guard.ts";

describe("extractOpenPlanSteps", () => {
  it("reads the latest TodoWrite or update_plan call", () => {
    const snap = extractOpenPlanSteps([
      {
        name: "TodoWrite",
        ok: true,
        input: JSON.stringify({
          todos: [
            { content: "Inspect logs", status: "completed" },
            { content: "Fix bug", status: "in_progress" },
            { content: "Run tests", status: "pending" },
          ],
        }),
      },
    ]);
    expect(snap).toEqual({ openCount: 2, doneCount: 1, total: 3, openSteps: ["Fix bug", "Run tests"] });
  });

  it("reads ACP Plan lines even without JSON input", () => {
    const snap = extractOpenPlanSteps([
      { name: "Plan: 1 of 4 done — Edit server/config.ts", ok: true },
    ]);
    expect(snap).toEqual({ openCount: 3, doneCount: 1, total: 4, openSteps: ["Edit server/config.ts"] });
  });

  it("returns openCount 0 when all steps are completed", () => {
    const snap = extractOpenPlanSteps([
      {
        name: "update_plan",
        ok: true,
        input: JSON.stringify({
          plan: [
            { step: "Step 1", status: "completed" },
            { step: "Step 2", status: "done" },
          ],
        }),
      },
    ]);
    expect(snap?.openCount).toBe(0);
  });
});

describe("announced next step and question detection", () => {
  it.each([
    "Done reading the config. Let me check the tests next.",
    "Now I'll inspect the failing endpoint.",
    "I'm going to run the build now.",
    "Checking the database schema...",
    "Saya akan cek log server sekarang.",
    "Selanjutnya saya mau periksa file konfigurasi.",
    "Biar saya lihat error-nya dulu.",
  ])("detects announced next step: %s", (reply) => {
    expect(hasAnnouncedNextStep(reply, false)).toBe(true);
    expect(hasAnnouncedNextStep(reply, true)).toBe(false);
  });

  it.each([
    "Everything is complete and tests pass.",
    "If you want, I'll check the logs too.",
    "Let me know if you want me to run the build.",
    "Kalau mau, saya akan cek besok.",
    "Should I check the staging server?",
  ])("does not false-trigger on completed replies, offers, or questions: %s", (reply) => {
    expect(hasAnnouncedNextStep(reply, false)).toBe(false);
  });

  it("distinguishes continue-check prompts from real questions", () => {
    expect(isContinueCheckQuestion("Step 1 is done. Shall I continue?")).toBe(true);
    expect(isContinueCheckQuestion("First part finished. Would you like me to proceed?")).toBe(true);
    expect(isContinueCheckQuestion("Bagian pertama selesai. Lanjut?")).toBe(true);
    expect(isContinueCheckQuestion("Sudah saya cek. Apakah saya lanjutkan?")).toBe(true);
    expect(endsWithRealQuestion("Step 1 is done. Shall I continue?")).toBe(false);

    expect(endsWithRealQuestion("Which environment should I deploy to — staging or prod?")).toBe(true);
    expect(isContinueCheckQuestion("Which environment should I deploy to? Shall I continue?")).toBe(false);
    expect(endsWithRealQuestion("Did step 1.\nNEEDS INPUT: Which account should I use?")).toBe(true);
    expect(endsWithRealQuestion("See https://example.com/search?q=test for details.")).toBe(false);
  });
});

describe("evaluateFinishGuard", () => {
  const base = {
    enabled: true,
    ok: true,
    stopped: false,
    newUserMessageArrived: false,
    waitingOnHuman: false,
    reply: "Step 1 done.",
    userPrompt: "Fix the bug and run the tests.",
    tools: [],
  };

  it("carries on for open plan steps up to 6 times while closing at least one step each time", () => {
    let state: FinishGuardState = { planCarryOns: 0, otherCarryOns: 0 };
    for (let open = 7; open >= 2; open -= 1) {
      const todos = [
        ...Array.from({ length: 8 - open }, (_, i) => ({ content: `Done ${i}`, status: "completed" })),
        ...Array.from({ length: open }, (_, i) => ({ content: `Open ${i}`, status: "pending" })),
      ];
      const decision = evaluateFinishGuard({
        ...base,
        tools: [{ name: "TodoWrite", ok: true, input: JSON.stringify({ todos }) }],
        state,
      });
      expect(decision.action).toBe("carry-on");
      if (decision.action === "carry-on") {
        expect(decision.reason).toBe("open-plan");
        state = decision.nextState;
      }
    }
    expect(state.planCarryOns).toBe(MAX_PLAN_CARRY_ONS);

    const seventh = evaluateFinishGuard({
      ...base,
      tools: [{ name: "TodoWrite", ok: true, input: JSON.stringify({ todos: [{ content: "Last", status: "pending" }] }) }],
      state,
    });
    expect(seventh.action).toBe("done");
  });

  it("stops plan carry-on when a follow-up fails to close any step", () => {
    const twoOpen = [{ name: "TodoWrite", ok: true, input: JSON.stringify({ todos: [{ content: "A", status: "pending" }, { content: "B", status: "pending" }] }) }];
    const first = evaluateFinishGuard({ ...base, tools: twoOpen });
    expect(first.action).toBe("carry-on");
    if (first.action !== "carry-on") return;

    const stalled = evaluateFinishGuard({ ...base, tools: twoOpen, state: first.nextState });
    expect(stalled.action).toBe("done");

    const noPlanUpdate = evaluateFinishGuard({ ...base, tools: [], state: first.nextState });
    expect(noPlanUpdate.action).toBe("done");
  });

  it("carries on up to 2 times for announced next step and continue-check", () => {
    let state: FinishGuardState = { planCarryOns: 0, otherCarryOns: 0 };
    for (let round = 0; round < MAX_OTHER_CARRY_ONS; round += 1) {
      const decision = evaluateFinishGuard({ ...base, reply: "Let me check the logs next.", state });
      expect(decision.action).toBe("carry-on");
      if (decision.action === "carry-on") {
        expect(decision.reason).toBe("announced-next-step");
        state = decision.nextState;
      }
    }
    expect(evaluateFinishGuard({ ...base, reply: "Let me check the logs next.", state }).action).toBe("done");

    const cont = evaluateFinishGuard({ ...base, reply: "Bagian pertama selesai. Lanjut?" });
    expect(cont.action).toBe("carry-on");
    if (cont.action === "carry-on") expect(cont.reason).toBe("continue-check");
  });

  it("does not override continue-check when the user explicitly asked to plan first or pause", () => {
    expect(evaluateFinishGuard({
      ...base,
      userPrompt: "Plan first and ask me before editing any files.",
      reply: "Here is the plan. Shall I continue?",
    }).action).toBe("done");
    expect(evaluateFinishGuard({
      ...base,
      userPrompt: "Rencanakan dulu, jangan langsung eksekusi.",
      reply: "Ini rencananya. Lanjut?",
    }).action).toBe("done");
  });

  it("never triggers on any never-condition", () => {
    const announced = { ...base, reply: "Let me check the config." };
    expect(evaluateFinishGuard({ ...announced, enabled: false }).action).toBe("done");
    expect(evaluateFinishGuard({ ...announced, ok: false }).action).toBe("done");
    expect(evaluateFinishGuard({ ...announced, stopped: true }).action).toBe("done");
    expect(evaluateFinishGuard({ ...announced, newUserMessageArrived: true }).action).toBe("done");
    expect(evaluateFinishGuard({ ...announced, waitingOnHuman: true }).action).toBe("done");
    expect(evaluateFinishGuard({ ...announced, toolRanAfterReply: true }).action).toBe("done");
    expect(evaluateFinishGuard({
      ...base,
      reply: "Which branch should I push to?",
      tools: [{ name: "TodoWrite", ok: true, input: JSON.stringify({ todos: [{ content: "Push", status: "pending" }] }) }],
    }).action).toBe("done");
  });
});
