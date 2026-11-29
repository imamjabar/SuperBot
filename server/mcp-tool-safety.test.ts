import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  hasWriteVerb,
  MCP_WRITE_VERBS,
  mcpApprovalHint,
  shouldSkipMcpApproval,
} from "../shared/mcp-tool-hints.ts";
import { autoVerdict } from "./auto-approve.ts";
import { createEmailHost } from "./email/host.ts";
import { McpAppCatalog } from "./mcp-app-catalog.ts";
import { repairMcpArguments } from "./mcp-arguments.ts";
import { gateServer } from "./mcp-gate-config.ts";
import { loadRun } from "./routine-load.ts";
import { RoutineManager } from "./routines.ts";
import {
  connectorTestRunStubText,
  formatTestRunStub,
  isBuiltInEmailWriteOrDraft,
  isReadOnlyInTestRun,
  TEST_RUN_ENV,
} from "./test-run-stub.ts";

describe("Item 5: MCP tool hints & approval skip rule matrix", () => {
  it("skips approval only when readOnlyHint=true, not destructiveHint, and name has no write verb", () => {
    // Allowed to skip
    expect(shouldSkipMcpApproval({ name: "list_issues", annotations: { readOnlyHint: true } })).toBe(true);
    expect(shouldSkipMcpApproval({ name: "mcp__github__get_repo", annotations: { readOnlyHint: true, destructiveHint: false } })).toBe(true);
    expect(shouldSkipMcpApproval({ name: "searchDocuments", annotations: { readOnlyHint: true, destructiveHint: false } })).toBe(true);

    // Must NOT skip: missing/false readOnlyHint
    expect(shouldSkipMcpApproval(undefined)).toBe(false);
    expect(shouldSkipMcpApproval({ name: "list_issues" })).toBe(false);
    expect(shouldSkipMcpApproval({ name: "list_issues", annotations: { readOnlyHint: false } })).toBe(false);

    // Must NOT skip: destructiveHint=true even with readOnlyHint=true
    expect(shouldSkipMcpApproval({ name: "list_issues", annotations: { readOnlyHint: true, destructiveHint: true } })).toBe(false);

    // Must NOT skip: every write verb in name, even when server claims readOnlyHint=true
    for (const verb of MCP_WRITE_VERBS) {
      expect(hasWriteVerb(`${verb}_item`), `snake ${verb}`).toBe(true);
      expect(hasWriteVerb(`item_${verb}`), `suffix ${verb}`).toBe(true);
      expect(hasWriteVerb(`${verb}Item`), `camel ${verb}`).toBe(true);
      expect(shouldSkipMcpApproval({ name: `${verb}_item`, annotations: { readOnlyHint: true, destructiveHint: false } })).toBe(false);
    }
  });

  it("formats approval card title (annotation title -> tool title -> name) and plain Read-only / Write label", () => {
    expect(mcpApprovalHint({
      name: "get_invoice",
      title: "Tool Title",
      annotations: { title: "Get Invoice", readOnlyHint: true, destructiveHint: false },
    })).toEqual({ title: "Get Invoice", access: "read", label: "Read-only" });

    expect(mcpApprovalHint({
      name: "create_invoice",
      title: "Create Invoice",
      annotations: { readOnlyHint: true, destructiveHint: false },
    })).toEqual({ title: "Create Invoice", access: "write", label: "Write" });

    expect(mcpApprovalHint({
      name: "delete_record",
      annotations: { title: "Delete Record", destructiveHint: true },
    })).toEqual({ title: "Delete Record", access: "write", label: "Write" });

    expect(mcpApprovalHint({ name: "raw_tool" })).toEqual({ title: "raw_tool", access: "write", label: "Write" });
  });

  it("skips the ask for a read-only MCP tool only in auto mode, without weakening requiresExplicitApproval or outbound guard", () => {
    expect(autoVerdict("auto", "mcp__srv__list_items", { mcpReadOnly: true })).toEqual({
      approve: "approved mcp__srv__list_items (read-only tool)",
      source: "mcp-read-only",
    });
    expect(autoVerdict("ask", "mcp__srv__list_items", { mcpReadOnly: true })).toEqual({ approve: null, source: "no-grant" });
    expect(autoVerdict("ask", "mcp__srv__list_items", { mcpReadOnly: true, requiresExplicitApproval: true })).toEqual({
      approve: null,
      source: "explicit-approval-block",
    });
    expect(autoVerdict("ask", "mcp__srv__send_message", { mcpReadOnly: true })).toEqual({
      approve: null,
      source: "outbound-guard",
    });
    expect(autoVerdict("ask", "mcp__srv__update_item", { mcpReadOnly: false })).toEqual({
      approve: null,
      source: "no-grant",
    });
  });

  it("persists and retrieves tool annotations in McpAppCatalog even for non-app tools", () => {
    const catalog = new McpAppCatalog(null);
    const server = { command: "node", args: ["srv.js"] };
    catalog.recordList("linear", server, [
      { name: "list_issues", title: "List Issues", annotations: { title: "List Linear Issues", readOnlyHint: true, destructiveHint: false } },
      { name: "create_issue", annotations: { title: "Create Issue", readOnlyHint: false } },
    ]);
    expect(catalog.toolHint("linear", server, "list_issues")).toEqual({
      name: "list_issues",
      title: "List Issues",
      annotations: { title: "List Linear Issues", readOnlyHint: true, destructiveHint: false },
    });
    expect(catalog.toolHint("linear", server, "create_issue")).toEqual({
      name: "create_issue",
      annotations: { title: "Create Issue", readOnlyHint: false },
    });
  });
});

describe("Item 6: schema-validated MCP argument repair", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: {
      query: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      score: { type: "number" },
      active: { type: "boolean" },
      tags: { type: "array", items: { type: "string" } },
      ids: { type: "array", items: { type: "integer" } },
      filter: {
        type: "object",
        additionalProperties: false,
        properties: { status: { type: "string" } },
      },
    },
  };

  it("coerces stringified JSON, numbers/booleans as strings, single value -> array, and drops unknown nulls when valid", () => {
    const raw = {
      query: "invoices",
      limit: "25",
      score: "4.5",
      active: "true",
      tags: "urgent",
      ids: 42,
      filter: "{\"status\":\"open\",\"ghost\":null}",
      unknownNull: null,
    };
    const result = repairMcpArguments(raw, schema);
    expect(result.repaired).toBe(true);
    expect(result.args).toEqual({
      query: "invoices",
      limit: 25,
      score: 4.5,
      active: true,
      tags: ["urgent"],
      ids: [42],
      filter: { status: "open" },
    });
  });

  it("coerces top-level stringified JSON object and stringified array field", () => {
    const raw = JSON.stringify({ query: "bugs", tags: "[\"p0\",\"backend\"]" });
    const result = repairMcpArguments(raw, schema);
    expect(result.repaired).toBe(true);
    expect(result.args).toEqual({ query: "bugs", tags: ["p0", "backend"] });
  });

  it("returns original arguments unchanged when repaired output still fails schema validation", () => {
    // limit="0" coerces to 0 which violates minimum: 1 -> must NOT keep repaired
    const badMin = { query: "invoices", limit: "0" };
    const r1 = repairMcpArguments(badMin, schema);
    expect(r1.repaired).toBe(false);
    expect(r1.args).toBe(badMin);

    // missing required `query` -> repaired output still invalid -> return original
    const missingReq = { limit: "10", extraNull: null };
    const r2 = repairMcpArguments(missingReq, schema);
    expect(r2.repaired).toBe(false);
    expect(r2.args).toBe(missingReq);

    // unknown non-null property violates additionalProperties: false -> return original
    const extraNonNull = { query: "ok", limit: "5", extra: "bad" };
    const r3 = repairMcpArguments(extraNonNull, schema);
    expect(r3.repaired).toBe(false);
    expect(r3.args).toBe(extraNonNull);
  });
});

describe("Item 7: test-run write stubbing (MCP, connectors, built-in email)", () => {
  it("distinguishes reads vs writes and stubs built-in email send and draft tools", () => {
    // MCP reads pass through; writes/unannotated/destructive/write-verb tools stub
    expect(isReadOnlyInTestRun({ name: "get_status", annotations: { readOnlyHint: true, destructiveHint: false } })).toBe(true);
    expect(isReadOnlyInTestRun({ name: "get_status" })).toBe(false);
    expect(isReadOnlyInTestRun({ name: "get_status", annotations: { readOnlyHint: true, destructiveHint: true } })).toBe(false);
    expect(isReadOnlyInTestRun({ name: "create_ticket", annotations: { readOnlyHint: true, destructiveHint: false } })).toBe(false);

    // Connector reads pass through; writes & email send/draft stub
    expect(isReadOnlyInTestRun({ name: "GMAIL_FETCH_EMAILS", connector: true })).toBe(true);
    expect(isReadOnlyInTestRun({ name: "GOOGLECALENDAR_EVENTS_LIST", connector: true })).toBe(true);
    expect(isReadOnlyInTestRun({ name: "SLACK_SEND_MESSAGE", connector: true })).toBe(false);
    expect(isReadOnlyInTestRun({ name: "GMAIL_SEND_EMAIL", connector: true })).toBe(false);
    expect(isReadOnlyInTestRun({ name: "GMAIL_CREATE_EMAIL_DRAFT", connector: true })).toBe(false);
    expect(isReadOnlyInTestRun({ name: "GMAIL_UPDATE_DRAFT", connector: true })).toBe(false);

    // Built-in email send/draft ALWAYS flagged regardless of annotations
    expect(isBuiltInEmailWriteOrDraft("EMAIL_SEND_MESSAGE")).toBe(true);
    expect(isBuiltInEmailWriteOrDraft("GMAIL_CREATE_EMAIL_DRAFT")).toBe(true);
    expect(isBuiltInEmailWriteOrDraft("gmail.create_draft")).toBe(true);
    expect(isBuiltInEmailWriteOrDraft("EMAIL_LIST_MESSAGES")).toBe(false);
    expect(isReadOnlyInTestRun({ name: "EMAIL_SEND_MESSAGE", annotations: { readOnlyHint: true, destructiveHint: false } })).toBe(false);

    expect(formatTestRunStub("create_ticket", { title: "Fix bug" })).toBe(
      `Test run: create_ticket was not called; it would have called with {"title":"Fix bug"}`,
    );
    expect(connectorTestRunStubText([{ slug: "GMAIL_FETCH_EMAILS", arguments: { q: "is:unread" } }])).toBeNull();
    expect(connectorTestRunStubText([{ slug: "GMAIL_CREATE_EMAIL_DRAFT", arguments: { to: "a@b.test" } }])).toContain(
      "Test run: GMAIL_CREATE_EMAIL_DRAFT was not called; it would have",
    );
  });

  it("stubs EMAIL_SEND_MESSAGE in createEmailHost during test runs while letting reads pass through", async () => {
    const sendMessage = vi.fn(async () => ({ messageId: "m-1" }));
    const listMailboxes = vi.fn(async () => [{ path: "INBOX" }]);
    const dir = mkdtempSync(join(tmpdir(), "omb-email-testrun-"));
    try {
      const host = createEmailHost({
        service: {
          mounted: () => true,
          status: () => ({ state: "ready" }),
          guard: {} as never,
          store: {
            list: () => [{ address: "me@example.test", password: "pw", smtp: { host: "smtp", port: 587 } }] as never,
            get: () => ({ address: "me@example.test", password: "pw", smtp: { host: "smtp", port: 587 } }) as never,
            markProblem: () => undefined,
          },
        } as never,
        dataDir: dir,
        bot: () => ({ id: "b1", name: "MailBot" }),
        inRoom: () => false,
        appendMessage: () => undefined,
        markOutside: () => undefined,
        isTestRun: (threadId) => threadId === "t-test",
        run: { sendMessage: sendMessage as never, listMailboxes: listMailboxes as never },
      });

      const readRes = await host.handle(
        { method: "tools/call", params: { name: "EMAIL_LIST_MAILBOXES", arguments: {} } },
        { botId: "b1", threadId: "t-test" },
        () => undefined,
      );
      expect(listMailboxes).toHaveBeenCalledTimes(1);
      expect("content" in readRes && readRes.isError).toBeUndefined();

      const sendRes = await host.handle(
        { method: "tools/call", params: { name: "EMAIL_SEND_MESSAGE", arguments: { to: ["bob@example.test"], subject: "Hello", text: "Body" } } },
        { botId: "b1", threadId: "t-test" },
        () => undefined,
      );
      expect(sendMessage).not.toHaveBeenCalled();
      expect("content" in sendRes && sendRes.content[0]?.text).toContain("Test run: EMAIL_SEND_MESSAGE was not called; it would have");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("marks testRun on RoutineManager.runNow and preserves it in loadRun + gateServer", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-routine-testrun-"));
    try {
      const manager = new RoutineManager({
        file: join(dir, "routines.json"),
        botState: () => "busy",
        createTask: () => ({ threadId: "t-1" }),
        startTurn: async () => undefined,
        emit: () => undefined,
      });
      const routine = manager.create({
        name: "Daily triage",
        prompt: "Check inbox",
        botId: "b1",
        enabled: true,
        schedule: { type: "daily", time: "09:00", weekdays: [1, 2, 3, 4, 5] },
      });
      const normalRun = manager.runNow(routine.id)!;
      expect(normalRun.testRun).toBeUndefined();

      const testRun = manager.runNow(routine.id, undefined, { testRun: true })!;
      expect(testRun.testRun).toBe(true);
      expect(testRun.manual).toBe(true);
      expect(loadRun(testRun).testRun).toBe(true);

      const gated = gateServer({
        name: "custom",
        server: { command: "node", args: ["srv.js"] },
        threadId: "t-1",
        budget: 0,
        testRun: true,
      });
      expect(gated?.env[TEST_RUN_ENV]).toBe("1");
      manager.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
