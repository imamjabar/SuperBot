import { describe, expect, it } from "vitest";
import { isOwnJobThread, isTaskThread } from "./job-threads";

describe("isOwnJobThread", () => {
  it("recognizes legacy report_back job opened on itself when not marked as a task", () => {
    const task = {
      title: "Research competitors",
      openedBy: { botId: "chief", reportsBack: true },
    };
    expect(isOwnJobThread(task, "chief")).toBe(true);
  });

  it("rejects writable task threads even when openedBy.reportsBack is set", () => {
    const task = {
      title: "Research competitors",
      task: true,
      openedBy: { botId: "chief", reportsBack: true },
    };
    expect(isOwnJobThread(task, "chief")).toBe(false);
  });

  it("rejects jobs opened on another bot", () => {
    const task = {
      title: "Research competitors",
      openedBy: { botId: "scout", reportsBack: true },
    };
    expect(isOwnJobThread(task, "chief")).toBe(false);
  });

  it("rejects threads without reportsBack flag", () => {
    const task = {
      title: "General chat",
      openedBy: { botId: "chief" },
    };
    expect(isOwnJobThread(task, "chief")).toBe(false);
  });

  it("rejects undefined or null task", () => {
    expect(isOwnJobThread(undefined, "chief")).toBe(false);
    expect(isOwnJobThread(null, "chief")).toBe(false);
  });
});

describe("isTaskThread", () => {
  it("recognizes explicit task threads and report_back threads", () => {
    expect(isTaskThread({ title: "A", task: true })).toBe(true);
    expect(isTaskThread({ title: "B", openedBy: { botId: "chief", reportsBack: true } })).toBe(true);
    expect(isTaskThread({ title: "C", openedBy: { botId: "chief" } })).toBe(false);
    expect(isTaskThread(undefined)).toBe(false);
    expect(isTaskThread(null)).toBe(false);
  });
});
