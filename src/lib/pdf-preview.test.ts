import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttachedFileChip } from "@/components/AttachmentPreview";
import {
  initialPdfPages,
  isPdfFile,
  PDF_PREVIEW_MAX_BYTES,
  readBoundedBinaryResponse,
} from "./pdf-preview";

describe("pdf preview helpers", () => {
  it("recognizes PDF filenames case-insensitively", () => {
    expect(isPdfFile("report.pdf")).toBe(true);
    expect(isPdfFile("Q4-PLAN.PDF")).toBe(true);
    expect(isPdfFile("notes.pdf.zip")).toBe(false);
    expect(isPdfFile("sheet.csv")).toBe(false);
  });

  it("plans first 2 pages eagerly and leaves the rest lazy", () => {
    expect(initialPdfPages(0)).toEqual([]);
    expect(initialPdfPages(1)).toEqual([1]);
    expect(initialPdfPages(2)).toEqual([1, 2]);
    expect(initialPdfPages(15)).toEqual([1, 2]);
  });

  it("enforces the 30 MB preview limit via Content-Length and streamed body", async () => {
    expect(PDF_PREVIEW_MAX_BYTES).toBe(30 * 1024 * 1024);
    const signal = new AbortController().signal;

    const ok = await readBoundedBinaryResponse(new Response(new Uint8Array([37, 80, 68, 70])), signal, 16);
    expect(Array.from(ok)).toEqual([37, 80, 68, 70]);

    const overHeader = new Response(new Uint8Array([1]), {
      headers: { "content-length": String(PDF_PREVIEW_MAX_BYTES + 1) },
    });
    await expect(readBoundedBinaryResponse(overHeader, signal)).rejects.toThrow("size");

    const overStream = new Response(new Uint8Array(64));
    await expect(readBoundedBinaryResponse(overStream, signal, 32)).rejects.toThrow("size");
  });

  it("wires PDF attachment chips to open the in-app preview while keeping a download button", () => {
    const html = renderToStaticMarkup(createElement(AttachedFileChip, {
      file: { name: "brief.pdf", path: "/workspace/brief.pdf", private: true },
      message: { threadId: "t1", messageId: "m1" },
    }));
    expect(html).toContain('aria-label="Preview PDF: brief.pdf"');
    expect(html).toContain('aria-label="Save a copy of brief.pdf"');
  });
});
