import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";

import type { StoredAppDoc } from "../app-docs.ts";
import { EXTRACT_LIMITS, IMAGE_MIMES } from "../extractor/contract.ts";
import type { Extractor } from "../extractor/index.ts";
import type { ExtractedValues, ExtractImage, ExtractInput, FieldSchema } from "../extractor/types.ts";
import { redactSecretsInText } from "../redact.ts";
import { decodeEntities, extractFileContent, isZipFile, openZip } from "../routes/read-file.ts";
import type { Message } from "../store.ts";
import { pageText } from "../wait-probes.ts";
import type { TurnGuardTurnContext } from "./turn-guards.ts";

export {
  deliverableCheckConfigSchema,
  deliverableCheckEnabled,
  type DeliverableCheckConfig,
} from "./deliverable-check-config.ts";

export const DELIVERABLE_EXTRACT_MAX_CHARS = 6_000;
export const DELIVERABLE_PROMPT_MAX_CHARS = 2_000;
export const DELIVERABLE_CHECK_TIMEOUT_MS = 10_000;
const MAX_READ_BYTES = 20 * 1024 * 1024;
const MAX_CHECKED_REQUESTS = 500;

export const DELIVERABLE_CHECK_PROMPT =
  "Does this file do what was asked? List concrete problems (missing parts, wrong numbers, placeholder text, broken formatting) or say OK.";

export const DELIVERABLE_CHECK_FIELDS: FieldSchema = {
  ok: {
    type: "boolean",
    description: "True if the deliverable does what was asked with no concrete problems (missing parts, wrong numbers, placeholder text, broken formatting); false if concrete problems exist.",
  },
  problems: {
    type: "string",
    description: DELIVERABLE_CHECK_PROMPT,
  },
};

export type TurnDeliverable =
  | { kind: "file"; path: string; mime: string; name: string }
  | { kind: "image"; path: string; mime: string; name: string }
  | { kind: "page"; doc: string; title: string; fallbackText: string };

const OK_PATTERN = /^(?:ok|okay|none|no\s+(?:concrete\s+)?(?:problems|issues)(?:\s+found)?|looks\s+good|all\s+good|n\/a)\.?$/i;

export function truncateExtract(text: string, maxChars = DELIVERABLE_EXTRACT_MAX_CHARS): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  const suffix = "\n…[truncated]";
  const budget = Math.max(0, maxChars - suffix.length);
  return `${cleaned.slice(0, budget).trimEnd()}${suffix}`;
}

export function extractXlsxText(bytes: Buffer, maxChars = DELIVERABLE_EXTRACT_MAX_CHARS): string {
  const zip = openZip(bytes);

  const sharedStrings: string[] = [];
  if (zip.entries.has("xl/sharedStrings.xml")) {
    const ssXml = zip.read("xl/sharedStrings.xml").toString("utf8");
    const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/gi;
    let siMatch: RegExpExecArray | null;
    while ((siMatch = siRegex.exec(ssXml)) !== null) {
      const inner = siMatch[1] ?? "";
      const parts: string[] = [];
      const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
      let tMatch: RegExpExecArray | null;
      while ((tMatch = tRegex.exec(inner)) !== null) {
        parts.push(decodeEntities(tMatch[1] ?? ""));
      }
      sharedStrings.push(parts.join(""));
    }
  }

  const sheetNames: string[] = [];
  if (zip.entries.has("xl/workbook.xml")) {
    const wbXml = zip.read("xl/workbook.xml").toString("utf8");
    const sheetRegex = /<sheet\b[^>]*\bname=(["'])(.*?)\1/gi;
    let match: RegExpExecArray | null;
    while ((match = sheetRegex.exec(wbXml)) !== null) {
      sheetNames.push(decodeEntities(match[2] ?? ""));
    }
  }

  const sheetEntries: Array<{ num: number; name: string }> = [];
  for (const entryName of zip.entries.keys()) {
    const match = /^xl\/worksheets\/sheet(\d+)\.xml$/i.exec(entryName);
    if (match) sheetEntries.push({ num: parseInt(match[1]!, 10), name: entryName });
  }
  sheetEntries.sort((a, b) => a.num - b.num);

  const out: string[] = [];
  let charCount = 0;
  const charBudget = maxChars + 512;

  for (let idx = 0; idx < sheetEntries.length && charCount < charBudget; idx++) {
    const entry = sheetEntries[idx]!;
    const label = sheetNames[idx] ?? `Sheet${entry.num}`;
    const header = `[sheet ${label}]`;
    const rows: string[] = [header];
    charCount += header.length + 1;

    const sheetXml = zip.read(entry.name).toString("utf8");
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/gi;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRegex.exec(sheetXml)) !== null && charCount < charBudget) {
      const rowXml = rowMatch[1] ?? "";
      const cells: string[] = [];
      const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/gi;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
        const attrs = cellMatch[1] ?? "";
        const body = cellMatch[2] ?? "";
        const typeMatch = /\bt=(["'])(.*?)\1/i.exec(attrs);
        const cellType = typeMatch?.[2] ?? "";
        let value = "";
        if (cellType === "inlineStr") {
          const tParts: string[] = [];
          const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
          let tMatch: RegExpExecArray | null;
          while ((tMatch = tRegex.exec(body)) !== null) tParts.push(decodeEntities(tMatch[1] ?? ""));
          value = tParts.join("");
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body);
          const raw = vMatch ? decodeEntities(vMatch[1] ?? "") : "";
          if (cellType === "s") {
            const index = Number.parseInt(raw, 10);
            value = Number.isInteger(index) && index >= 0 && index < sharedStrings.length ? sharedStrings[index]! : raw;
          } else if (cellType === "b") {
            value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : raw;
          } else {
            value = raw;
          }
        }
        cells.push(value.replace(/\s+/g, " ").trim());
      }
      if (cells.some((cell) => cell.length > 0)) {
        const line = cells.join("\t");
        rows.push(line);
        charCount += line.length + 1;
      }
    }
    out.push(rows.join("\n"));
  }

  if (!out.length && sheetNames.length) {
    return `Sheets: ${sheetNames.join(", ")}`;
  }
  return truncateExtract(out.join("\n\n"), maxChars);
}

export function collectTurnDeliverables(
  messages: readonly Message[],
  turnId: string,
  requestMessageId?: string,
): { userPrompt: string; deliverables: TurnDeliverable[] } {
  const reqIdx = requestMessageId
    ? messages.findIndex((message) => message.id === requestMessageId)
    : messages.findLastIndex((message) => message.role === "user" && message.kind === "text");
  const userPrompt = reqIdx >= 0 ? (messages[reqIdx]?.text ?? "") : "";

  const startIdx = reqIdx >= 0
    ? reqIdx + 1
    : messages.findIndex((message) => message.turnId === turnId);
  if (startIdx < 0) return { userPrompt, deliverables: [] };

  const seenPaths = new Set<string>();
  const seenDocs = new Set<string>();
  const deliverables: TurnDeliverable[] = [];

  for (let i = startIdx; i < messages.length; i += 1) {
    const message = messages[i]!;
    if (message.role !== "bot") continue;

    for (const attachment of message.attachments ?? []) {
      if (attachment.kind === "audio") continue;
      if (!attachment.path || seenPaths.has(attachment.path)) continue;
      seenPaths.add(attachment.path);
      if (attachment.kind === "file") {
        deliverables.push({ kind: "file", path: attachment.path, mime: attachment.mime, name: attachment.name });
      } else {
        deliverables.push({
          kind: "image",
          path: attachment.path,
          mime: attachment.mime,
          name: attachment.name ?? basename(attachment.path),
        });
      }
    }

    if (message.kind === "app" && message.app?.source === "html" && message.app.doc && !seenDocs.has(message.app.doc)) {
      seenDocs.add(message.app.doc);
      deliverables.push({
        kind: "page",
        doc: message.app.doc,
        title: message.app.title || "Page",
        fallbackText: message.text ?? "",
      });
    }
  }

  return { userPrompt, deliverables };
}

export function parseDeliverableVerdict(values: ExtractedValues): { ok: true } | { ok: false; problems: string } {
  const raw = typeof values.problems === "string" ? values.problems.trim() : "";
  const isOkText = !raw || OK_PATTERN.test(raw);
  if (values.ok === true) return { ok: true };
  if (isOkText) return { ok: true };
  return { ok: false, problems: raw };
}

export function buildDeliverableFollowUp(names: readonly string[], problems: string): string {
  const label = names.length === 1 ? names[0]! : names.join(", ");
  return `[SuperBot: A second look at the deliverable you produced (${label}) found possible issues against the person's request:\n${problems}\n\nFix these problems and deliver the updated file, or briefly explain why not.]`;
}

async function readBoundedFile(filePath: string): Promise<Buffer | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size === 0 || info.size > MAX_READ_BYTES) return null;
    return await readFile(filePath);
  } catch {
    return null;
  }
}

export async function extractDeliverablePayload(
  deliverables: readonly TurnDeliverable[],
  deps: {
    readFileBytes?: (filePath: string) => Promise<Buffer | null>;
    readAppDoc?: (doc: string) => StoredAppDoc | null;
  },
): Promise<{ names: string[]; extractText: string; images: ExtractImage[] }> {
  const readBytes = deps.readFileBytes ?? readBoundedFile;
  const sections: string[] = [];
  const names: string[] = [];
  const images: ExtractImage[] = [];

  for (const item of deliverables) {
    if (item.kind === "page") {
      const stored = deps.readAppDoc?.(item.doc) ?? null;
      let text = "";
      if (stored) {
        text = stored.data?.format === "jsx"
          ? stored.html
          : (pageText(stored.html) || item.fallbackText || stored.html);
      } else {
        text = item.fallbackText;
      }
      const cleaned = text.trim();
      if (cleaned) {
        names.push(item.title);
        sections.push(`=== Page: ${item.title} ===\n${cleaned}`);
      }
      continue;
    }

    const bytes = await readBytes(item.path);
    if (!bytes) continue;

    if (item.kind === "image") {
      if (item.mime === "image/svg+xml" || extname(item.name).toLowerCase() === ".svg") {
        const svgText = bytes.toString("utf8").trim();
        if (svgText) {
          names.push(item.name);
          sections.push(`=== Image (SVG): ${item.name} ===\n${svgText}`);
        }
      } else if (IMAGE_MIMES.has(item.mime) && bytes.byteLength <= EXTRACT_LIMITS.imageBytes && images.length < EXTRACT_LIMITS.images) {
        names.push(item.name);
        images.push({ mime: item.mime as ExtractImage["mime"], data: bytes.toString("base64") });
        sections.push(`=== Image: ${item.name} (${item.mime}) ===\n[Attached image included for visual inspection]`);
      }
      continue;
    }

    const ext = extname(item.name).toLowerCase();
    try {
      if ((ext === ".xlsx" || (isZipFile(bytes) && openZip(bytes).entries.has("xl/workbook.xml"))) && isZipFile(bytes)) {
        const text = extractXlsxText(bytes);
        if (text) {
          names.push(item.name);
          sections.push(`=== File: ${item.name} ===\n${text}`);
        }
        continue;
      }
      const extracted = await extractFileContent(item.name, bytes);
      if (extracted.isImage && IMAGE_MIMES.has(item.mime) && bytes.byteLength <= EXTRACT_LIMITS.imageBytes && images.length < EXTRACT_LIMITS.images) {
        names.push(item.name);
        images.push({ mime: item.mime as ExtractImage["mime"], data: bytes.toString("base64") });
        sections.push(`=== Image: ${item.name} (${item.mime}) ===\n[Attached image included for visual inspection]`);
        continue;
      }
      if (extracted.notText || !extracted.text.trim()) continue;
      names.push(item.name);
      sections.push(`=== File: ${item.name} ===\n${extracted.text.trim()}`);
    } catch {
      // Unreadable or corrupt file: skip rather than blocking the turn.
    }
  }

  const combined = truncateExtract(redactSecretsInText(sections.join("\n\n")), DELIVERABLE_EXTRACT_MAX_CHARS);
  return { names, extractText: combined, images };
}

export interface DeliverableCheckDeps {
  enabled(): boolean;
  helperReady(): boolean;
  extractor: Pick<Extractor, "extract">;
  messagesFor(threadId: string): readonly Message[];
  readAppDoc?: (doc: string) => StoredAppDoc | null;
  readFileBytes?: (filePath: string) => Promise<Buffer | null>;
  hasQueuedUserMessage(botId: string, threadId: string): boolean;
  isStillCurrent(botId: string, threadId: string, generation: string | undefined): boolean;
  isStopped(threadId: string): boolean;
  isBusy(botId: string, threadId: string): boolean;
  continueTurn(botId: string, threadId: string, note: string, requestMessageId: string | undefined): Promise<unknown>;
  onFallbackSettle(threadId: string): void;
  timeoutMs?: number;
  log?: (line: string) => void;
}

export function createDeliverableCheck(deps: DeliverableCheckDeps) {
  const checkedRequests = new Set<string>();
  const log = (line: string) => (deps.log ?? console.info)(line);
  const timeoutMs = deps.timeoutMs ?? DELIVERABLE_CHECK_TIMEOUT_MS;

  function markChecked(key: string): void {
    checkedRequests.add(key);
    if (checkedRequests.size > MAX_CHECKED_REQUESTS) {
      const oldest = checkedRequests.values().next().value;
      if (oldest !== undefined) checkedRequests.delete(oldest);
    }
  }

  function onTurnSettled(ctx: TurnGuardTurnContext): boolean {
    if (
      !deps.enabled() ||
      !deps.helperReady() ||
      !ctx.ok ||
      ctx.stopped ||
      ctx.internal ||
      ctx.routine ||
      ctx.goal ||
      ctx.coordinated ||
      ctx.waitingOnHuman ||
      !ctx.turnId
    ) {
      return false;
    }
    if (deps.hasQueuedUserMessage(ctx.botId, ctx.threadId)) return false;

    const requestKey = `${ctx.threadId}:${ctx.requestMessageId ?? ctx.turnId}`;
    if (checkedRequests.has(requestKey)) return false;

    const { userPrompt, deliverables } = collectTurnDeliverables(
      deps.messagesFor(ctx.threadId),
      ctx.turnId,
      ctx.requestMessageId,
    );
    if (!deliverables.length || !userPrompt.trim()) return false;

    markChecked(requestKey);

    const stillValid = () =>
      deps.enabled() &&
      deps.isStillCurrent(ctx.botId, ctx.threadId, ctx.generation) &&
      !deps.isStopped(ctx.threadId) &&
      !deps.isBusy(ctx.botId, ctx.threadId) &&
      !deps.hasQueuedUserMessage(ctx.botId, ctx.threadId);

    void (async () => {
      try {
        const payload = await extractDeliverablePayload(deliverables, {
          readFileBytes: deps.readFileBytes,
          readAppDoc: deps.readAppDoc,
        });
        if (!payload.names.length || (!payload.extractText && !payload.images.length) || !stillValid()) {
          deps.onFallbackSettle(ctx.threadId);
          return;
        }

        const promptText = truncateExtract(redactSecretsInText(userPrompt), DELIVERABLE_PROMPT_MAX_CHARS);
        const input: ExtractInput = {
          text: [
            DELIVERABLE_CHECK_PROMPT,
            "",
            "Person's request:",
            promptText,
            "",
            "Deliverable:",
            payload.extractText,
          ].join("\n"),
          ...(payload.images.length ? { images: payload.images } : {}),
        };

        const result = await deps.extractor.extract("botExtract", DELIVERABLE_CHECK_FIELDS, input, { timeoutMs });
        if (!result.ok || !stillValid()) {
          deps.onFallbackSettle(ctx.threadId);
          return;
        }

        const verdict = parseDeliverableVerdict(result.values);
        if (verdict.ok) {
          deps.onFallbackSettle(ctx.threadId);
          return;
        }

        const note = buildDeliverableFollowUp(payload.names, verdict.problems);
        log(`[deliverable-check] problems found: thread=${ctx.threadId} files=${payload.names.join(",")}`);
        await deps.continueTurn(ctx.botId, ctx.threadId, note, ctx.requestMessageId);
      } catch {
        deps.onFallbackSettle(ctx.threadId);
      }
    })();

    return true;
  }

  return { onTurnSettled };
}

export type DeliverableCheck = ReturnType<typeof createDeliverableCheck>;
