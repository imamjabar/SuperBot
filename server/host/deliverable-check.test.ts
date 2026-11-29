import { deflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

import { parseConfigPatch, deliverableCheckEnabled } from "../config.ts";
import type { ExtractInput, ExtractResult } from "../extractor/types.ts";
import type { Message } from "../store.ts";
import type { TurnGuardTurnContext } from "./turn-guards.ts";
import {
  DELIVERABLE_EXTRACT_MAX_CHARS,
  collectTurnDeliverables,
  createDeliverableCheck,
  extractDeliverablePayload,
  extractXlsxText,
  parseDeliverableVerdict,
} from "./deliverable-check.ts";

/** Minimal valid uncompressed/deflated ZIP archive builder for docx/xlsx/pptx unit tests. */
function buildZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.content, "utf8");
    const compressed = deflateRawSync(raw);

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(8, 8);
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);
    localParts.push(lfh, compressed);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    centralParts.push(cd);

    offset += lfh.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function message(overrides: Partial<Message>): Message {
  return { id: "m1", at: 1, role: "bot", kind: "text", ...overrides };
}

describe("deliverableCheck config", () => {
  it("defaults to enabled and accepts explicit boolean patches", () => {
    expect(deliverableCheckEnabled({})).toBe(true);
    expect(deliverableCheckEnabled({ deliverableCheck: {} })).toBe(true);
    expect(deliverableCheckEnabled({ deliverableCheck: { enabled: true } })).toBe(true);
    expect(deliverableCheckEnabled({ deliverableCheck: { enabled: false } })).toBe(false);
    expect(parseConfigPatch({ deliverableCheck: { enabled: false } })).toEqual({ deliverableCheck: { enabled: false } });
    expect(() => parseConfigPatch({ deliverableCheck: { enabled: "no" } })).toThrow();
  });
});

describe("extractXlsxText & extractDeliverablePayload", () => {
  it("extracts sheet names, shared strings, and numbers from an xlsx workbook", () => {
    const xlsx = buildZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="Q3 Budget" sheetId="1"/></sheets></workbook>`,
      },
      {
        name: "xl/sharedStrings.xml",
        content: `<sst><si><t>Department</t></si><si><t>Budget</t></si><si><t>Engineering</t></si></sst>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42000</v></c></row></sheetData></worksheet>`,
      },
    ]);
    const text = extractXlsxText(xlsx);
    expect(text).toContain("[sheet Q3 Budget]");
    expect(text).toContain("Department\tBudget");
    expect(text).toContain("Engineering\t42000");
  });

  it("extracts docx, pptx, csv, html, and pages and caps total text at 6,000 chars", async () => {
    const docx = buildZip([
      { name: "word/document.xml", content: `<w:document><w:body><w:p><w:r><w:t>Executive Summary: TODO fill revenue</w:t></w:r></w:p></w:body></w:document>` },
    ]);
    const pptx = buildZip([
      { name: "ppt/slides/slide1.xml", content: `<p:sld><a:p><a:t>Launch Deck Slide 1</a:t></a:p></p:sld>` },
    ]);
    const files = new Map<string, Buffer>([
      ["/tmp/report.docx", docx],
      ["/tmp/deck.pptx", pptx],
      ["/tmp/big.txt", Buffer.from("A".repeat(10_000), "utf8")],
    ]);

    const payload = await extractDeliverablePayload(
      [
        { kind: "file", path: "/tmp/report.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: "report.docx" },
        { kind: "file", path: "/tmp/deck.pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", name: "deck.pptx" },
        { kind: "page", doc: "doc-1", title: "Pricing Page", fallbackText: "" },
        { kind: "file", path: "/tmp/big.txt", mime: "text/plain", name: "big.txt" },
      ],
      {
        readFileBytes: async (p) => files.get(p) ?? null,
        readAppDoc: () => ({ doc: "doc-1", source: "html", html: "<h1>Pricing</h1><p>$49/mo</p>" }),
      },
    );

    expect(payload.names).toEqual(["report.docx", "deck.pptx", "Pricing Page", "big.txt"]);
    expect(payload.extractText).toContain("Executive Summary: TODO fill revenue");
    expect(payload.extractText).toContain("Launch Deck Slide 1");
    expect(payload.extractText).toContain("Pricing");
    expect(payload.extractText.length).toBeLessThanOrEqual(DELIVERABLE_EXTRACT_MAX_CHARS);
  });
});

describe("parseDeliverableVerdict", () => {
  it("treats ok=true or OK text as passing, and concrete problems as failing", () => {
    expect(parseDeliverableVerdict({ ok: true, problems: "OK" })).toEqual({ ok: true });
    expect(parseDeliverableVerdict({ ok: true, problems: "Minor nit" })).toEqual({ ok: true });
    expect(parseDeliverableVerdict({ ok: false, problems: "OK." })).toEqual({ ok: true });
    expect(parseDeliverableVerdict({ ok: false, problems: "No problems found." })).toEqual({ ok: true });
    expect(parseDeliverableVerdict({ ok: false, problems: "Missing Q4 numbers and contains [TBD] placeholder." })).toEqual({
      ok: false,
      problems: "Missing Q4 numbers and contains [TBD] placeholder.",
    });
  });
});

describe("collectTurnDeliverables & createDeliverableCheck", () => {
  const baseCtx = (overrides: Partial<TurnGuardTurnContext> = {}): TurnGuardTurnContext => ({
    botId: "bot-1",
    threadId: "thread-1",
    turnId: "turn-1",
    generation: "gen-1",
    requestMessageId: "req-1",
    ok: true,
    stopped: false,
    internal: false,
    routine: false,
    goal: false,
    coordinated: false,
    waitingOnHuman: false,
    ...overrides,
  });

  it("sends one hidden follow-up when helper finds concrete problems, and never repeats for the same request", async () => {
    const messages: Message[] = [
      message({ id: "req-1", role: "user", kind: "text", text: "Create a Q3 budget CSV with totals" }),
      // /api/internal/attach-file appends without turnId
      message({
        id: "b-file",
        role: "bot",
        kind: "text",
        text: "",
        attachments: [{ kind: "file", path: "/att/budget.csv", mime: "text/csv", name: "budget.csv" }],
      }),
      message({ id: "b-text", role: "bot", kind: "text", text: "Here is your Q3 budget.", turnId: "turn-1" }),
    ];
    expect(collectTurnDeliverables(messages, "turn-1", "req-1").deliverables).toHaveLength(1);

    const extractCalls: ExtractInput[] = [];
    const continueCalls: Array<{ note: string; requestMessageId?: string }> = [];
    const onFallbackSettle = vi.fn();

    const check = createDeliverableCheck({
      enabled: () => true,
      helperReady: () => true,
      extractor: {
        extract: async (_seam, _fields, input): Promise<ExtractResult> => {
          extractCalls.push(input);
          return {
            ok: true,
            provider: "openrouter",
            latencyMs: 12,
            values: { ok: false, problems: "Missing total row; Q3 Marketing cell says TBD." },
          };
        },
      },
      messagesFor: () => messages,
      readFileBytes: async () => Buffer.from("Dept,Amount\nMarketing,TBD\n", "utf8"),
      hasQueuedUserMessage: () => false,
      isStillCurrent: () => true,
      isStopped: () => false,
      isBusy: () => false,
      continueTurn: async (_botId, _threadId, note, requestMessageId) => {
        continueCalls.push({ note, requestMessageId });
      },
      onFallbackSettle,
      log: () => {},
    });

    expect(check.onTurnSettled(baseCtx())).toBe(true);
    await vi.waitFor(() => expect(continueCalls).toHaveLength(1));
    expect(extractCalls[0]!.text).toContain("Create a Q3 budget CSV with totals");
    expect(extractCalls[0]!.text).toContain("Marketing,TBD");
    expect(continueCalls[0]!.note).toContain("budget.csv");
    expect(continueCalls[0]!.note).toContain("Missing total row");
    expect(continueCalls[0]!.requestMessageId).toBe("req-1");
    expect(onFallbackSettle).not.toHaveBeenCalled();

    // Once per turn/request: after the bot fixes the file and turn-2 settles, do not check again.
    expect(check.onTurnSettled(baseCtx({ turnId: "turn-2", generation: "gen-2" }))).toBe(false);
  });

  it("settles without follow-up when helper says OK or when a new user message arrives mid-check", async () => {
    const messages: Message[] = [
      message({ id: "req-1", role: "user", kind: "text", text: "Write a summary markdown file" }),
      message({
        id: "b1",
        role: "bot",
        kind: "text",
        text: "Done.",
        turnId: "turn-1",
        attachments: [{ kind: "file", path: "/att/summary.md", mime: "text/markdown", name: "summary.md" }],
      }),
    ];

    const continueTurn = vi.fn(async () => {});
    const onFallbackSettle = vi.fn();
    let queued = false;

    const check = createDeliverableCheck({
      enabled: () => true,
      helperReady: () => true,
      extractor: {
        extract: async (): Promise<ExtractResult> => {
          queued = true;
          return { ok: true, provider: "openrouter", latencyMs: 5, values: { ok: false, problems: "Missing intro" } };
        },
      },
      messagesFor: () => messages,
      readFileBytes: async () => Buffer.from("# Summary\nAll good.", "utf8"),
      hasQueuedUserMessage: () => queued,
      isStillCurrent: () => true,
      isStopped: () => false,
      isBusy: () => false,
      continueTurn,
      onFallbackSettle,
      log: () => {},
    });

    expect(check.onTurnSettled(baseCtx())).toBe(true);
    await vi.waitFor(() => expect(onFallbackSettle).toHaveBeenCalledWith("thread-1"));
    expect(continueTurn).not.toHaveBeenCalled();
  });

  it("skips when disabled, helper unconfigured, failed, stopped, routine, queued, or no deliverable produced", () => {
    const messagesWithFile: Message[] = [
      message({ id: "req-1", role: "user", kind: "text", text: "Make a report" }),
      message({
        id: "b1",
        role: "bot",
        kind: "text",
        text: "Attached.",
        turnId: "turn-1",
        attachments: [{ kind: "file", path: "/att/report.md", mime: "text/markdown", name: "report.md" }],
      }),
    ];
    let enabled = true;
    let helperReady = true;
    let queued = false;
    let currentMessages = messagesWithFile;
    const extract = vi.fn();

    const check = createDeliverableCheck({
      enabled: () => enabled,
      helperReady: () => helperReady,
      extractor: { extract },
      messagesFor: () => currentMessages,
      readFileBytes: async () => Buffer.from("content"),
      hasQueuedUserMessage: () => queued,
      isStillCurrent: () => true,
      isStopped: () => false,
      isBusy: () => false,
      continueTurn: vi.fn(async () => {}),
      onFallbackSettle: vi.fn(),
      log: () => {},
    });

    enabled = false;
    expect(check.onTurnSettled(baseCtx())).toBe(false);
    enabled = true;
    helperReady = false;
    expect(check.onTurnSettled(baseCtx())).toBe(false);
    helperReady = true;
    queued = true;
    expect(check.onTurnSettled(baseCtx())).toBe(false);
    queued = false;
    expect(check.onTurnSettled(baseCtx({ ok: false }))).toBe(false);
    expect(check.onTurnSettled(baseCtx({ stopped: true }))).toBe(false);
    expect(check.onTurnSettled(baseCtx({ routine: true }))).toBe(false);
    expect(check.onTurnSettled(baseCtx({ internal: true }))).toBe(false);
    expect(check.onTurnSettled(baseCtx({ goal: true }))).toBe(false);
    expect(check.onTurnSettled(baseCtx({ coordinated: true }))).toBe(false);
    expect(check.onTurnSettled(baseCtx({ waitingOnHuman: true }))).toBe(false);

    // Text-only reply or audio voice note is not a deliverable file.
    currentMessages = [
      message({ id: "req-1", role: "user", kind: "text", text: "Say hi" }),
      message({
        id: "b1",
        role: "bot",
        kind: "text",
        text: "Hi!",
        turnId: "turn-1",
        attachments: [{ kind: "audio", path: "/att/voice.mp3", mime: "audio/mpeg" }],
      }),
    ];
    expect(check.onTurnSettled(baseCtx())).toBe(false);
    expect(extract).not.toHaveBeenCalled();
  });
});
