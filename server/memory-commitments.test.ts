import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import { briefCard } from "./host/brief-cards.ts";
import { ENGLISH_BRIEF } from "./host/brief-words.ts";
import {
  applyReplyToCommitments,
  briefCommitmentsForBots,
  COMMITMENTS_TOPIC,
  extractCommitments,
  observeBotCommitments,
  parseCommitmentsFile,
} from "./memory-commitments.ts";
import { closeMessageDb } from "./message-db.ts";
import { readMemoryTopic, WORKSPACES_DIR } from "./workspace.ts";

const NOW = new Date(2026, 10, 29, 10, 0); // Sunday 2026-11-29 10:00 local

describe("extractCommitments (explicit promises with time only)", () => {
  it("extracts explicit English and Indonesian promises with resolved due dates", () => {
    const en = extractCommitments("Got it! I'll remind you tomorrow about the dental appointment.", NOW);
    expect(en).toHaveLength(1);
    expect(en[0]).toMatchObject({ dueDate: "2026-11-30" });

    const id = extractCommitments("Baik, saya akan cek besok jam 9 untuk status invoice tersebut.", NOW);
    expect(id).toHaveLength(1);
    expect(id[0]).toMatchObject({ dueDate: "2026-11-30", dueTime: "09:00" });

    const later = extractCommitments("I will send the quarterly report on Friday at 3pm.", NOW);
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ dueDate: "2026-12-04", dueTime: "15:00" });
  });

  it("ignores non-promises, conditionals, questions, past tense, and timeless statements", () => {
    const nonPromises = [
      "If you want, I can remind you tomorrow.",
      "Would you like me to check tomorrow at 9?",
      "I might follow up tomorrow depending on the logs.",
      "I checked the server yesterday at 9am.",
      "You should review the draft tomorrow.",
      "I'll remind you about that.", // no time
      "Kalau mau, saya bisa cek besok jam 9.",
      "Saya sudah cek laporan kemarin sore.",
    ];
    for (const line of nonPromises) {
      expect(extractCommitments(line, NOW), line).toEqual([]);
    }
  });
});

describe("Open -> Done transitions and commitments.md ledger", () => {
  beforeEach(() => {
    closeMessageDb();
    rmSync(DATA_DIR, { recursive: true, force: true });
    rmSync(WORKSPACES_DIR, { recursive: true, force: true });
  });

  it("records under ## Open and moves to ## Done only when reported done in the same thread", () => {
    const botId = "bot-commit-test";
    const first = observeBotCommitments(botId, "thread-a", "Sure, I'll remind you tomorrow about the invoice.", NOW);
    expect(first).toEqual({ added: 1, completed: 0 });

    const rawOpen = readMemoryTopic(botId, COMMITMENTS_TOPIC) ?? "";
    expect(rawOpen).toContain("## Open");
    expect(rawOpen).toContain("due 2026-11-30");
    expect(parseCommitmentsFile(rawOpen).open).toHaveLength(1);
    expect(parseCommitmentsFile(rawOpen).done).toHaveLength(0);

    // Different thread cannot close thread-a's commitment
    const otherThread = observeBotCommitments(botId, "thread-b", "Done! I sent the invoice reminder.", new Date(2026, 10, 30, 9, 0));
    expect(otherThread).toEqual({ added: 0, completed: 0 });
    expect(parseCommitmentsFile(readMemoryTopic(botId, COMMITMENTS_TOPIC) ?? "").open).toHaveLength(1);

    // Negated completion does not close it
    const notYet = observeBotCommitments(botId, "thread-a", "Not done yet with the invoice reminder.", new Date(2026, 10, 30, 9, 0));
    expect(notYet).toEqual({ added: 0, completed: 0 });

    // Reporting it done in thread-a transitions it to ## Done
    const done = observeBotCommitments(botId, "thread-a", "As promised, I've reminded you about the invoice — all done!", new Date(2026, 10, 30, 9, 5));
    expect(done).toEqual({ added: 0, completed: 1 });
    const parsed = parseCommitmentsFile(readMemoryTopic(botId, COMMITMENTS_TOPIC) ?? "");
    expect(parsed.open).toHaveLength(0);
    expect(parsed.done).toHaveLength(1);
    expect(parsed.done[0]!.doneDate).toBe("2026-11-30");
  });

  it("surfaces overdue, due-today, and open commitments in the morning brief card", () => {
    const botId = "bot-brief-commit";
    const doc = applyReplyToCommitments(
      applyReplyToCommitments(
        applyReplyToCommitments({ open: [], done: [] }, "I'll check the billing queue on 2026-11-28.", "t-overdue", new Date(2026, 10, 27, 9, 0)).doc,
        "I'll send the roadmap summary today.",
        "t-today",
        NOW,
      ).doc,
      "Saya akan cek besok jam 9 untuk kontrak baru.",
      "t-future",
      NOW,
    ).doc;
    expect(doc.open).toHaveLength(3);

    observeBotCommitments(botId, "t-overdue", "I'll check the billing queue on 2026-11-28.", new Date(2026, 10, 27, 9, 0));
    observeBotCommitments(botId, "t-today", "I'll send the roadmap summary today.", NOW);
    observeBotCommitments(botId, "t-future", "Saya akan cek besok jam 9 untuk kontrak baru.", NOW);

    const rows = briefCommitmentsForBots(
      {
        bots: [{ id: botId, name: "SuperBot" }],
        taskByThread: (_id, tid) => (tid === "t-today" ? { threadId: tid } : undefined),
      },
      "2026-11-29",
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]!.note).toContain("Overdue");
    expect(rows[1]!.note).toContain("Due today");
    expect(rows[1]!.open).toEqual({ botId, threadId: "t-today" });
    expect(rows[2]!.note).toContain("Due 2026-11-30");

    const built = briefCard({
      now: NOW.getTime(),
      timeZone: "UTC",
      intro: false,
      needs: [],
      meetings: null,
      emails: [],
      routines: [],
      commitments: rows,
    });
    const rendered = JSON.stringify(built.card);
    expect(rendered).toContain(ENGLISH_BRIEF.commitments);
    expect(rendered).toContain("Overdue");
    expect(rendered).toContain("Due today");
    expect(built.summary).toContain("3 commitments");
  });
});
