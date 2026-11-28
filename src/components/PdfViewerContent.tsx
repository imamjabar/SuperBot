import { useCallback, useEffect, useRef, useState } from "react";
import { Download, LoaderCircle, RotateCcw } from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist/types/src/display/api";
import {
  canonicalDownloadFilename,
  requestMessageFile,
  useLocalFileSave,
  type MessageAttachmentContext,
} from "./AttachmentPreview";
import {
  PDF_INITIAL_PAGES,
  PDF_PREVIEW_MAX_BYTES,
  readBoundedBinaryResponse,
} from "@/lib/pdf-preview";
import { t } from "@/lib/i18n";

if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

function downloadBytes(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.style.display = "none";
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function PdfPageCanvas({
  doc,
  pageNumber,
  initialRatio,
  scrollRoot,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  initialRatio: number;
  scrollRoot: HTMLElement | null;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [shouldRender, setShouldRender] = useState(pageNumber <= PDF_INITIAL_PAGES);
  const [rendered, setRendered] = useState(false);
  const [ratio, setRatio] = useState(initialRatio);

  useEffect(() => {
    if (shouldRender) return;
    const element = slotRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setShouldRender(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setShouldRender(true);
        observer.disconnect();
      },
      { root: scrollRoot, rootMargin: "600px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [shouldRender, scrollRoot]);

  useEffect(() => {
    if (!shouldRender) return;
    let cancelled = false;
    let activeTask: { cancel(): void; promise: Promise<void> } | null = null;

    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        const baseViewport = page.getViewport({ scale: 1 });
        if (baseViewport.width > 0 && baseViewport.height > 0) {
          setRatio(baseViewport.width / baseViewport.height);
        }
        const slotWidth = slotRef.current?.clientWidth || Math.min(900, window.innerWidth - 64);
        const cssScale = Math.max(0.5, Math.min(2.5, slotWidth / baseViewport.width));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: cssScale * dpr });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const context = canvas.getContext("2d");
        if (!context) return;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
        activeTask = page.render({ canvasContext: context, canvas, viewport });
        await activeTask.promise;
        if (!cancelled) setRendered(true);
      } catch {
        // Ignore cancelled renders when closing or reloading.
      }
    })();

    return () => {
      cancelled = true;
      activeTask?.cancel();
    };
  }, [doc, pageNumber, shouldRender]);

  return (
    <div
      ref={slotRef}
      data-pdf-page={pageNumber}
      className="relative mx-auto flex w-full max-w-[900px] items-center justify-center overflow-hidden rounded-lg border border-hairline/40 bg-white shadow-sm"
      style={rendered ? undefined : { aspectRatio: String(ratio) }}
    >
      <canvas ref={canvasRef} className={rendered ? "block max-w-full" : "hidden"} />
      {!rendered && (
        <div className="flex items-center gap-2 text-caption text-neutral-500">
          <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
          <span>{t("pdf.pageNumber", { page: pageNumber })}</span>
        </div>
      )}
    </div>
  );
}

export default function PdfViewerContent({
  path,
  name,
  message,
}: {
  path: string;
  name: string;
  message: MessageAttachmentContext;
}) {
  const [attempt, setAttempt] = useState(0);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [initialRatio, setInitialRatio] = useState(8.5 / 11);
  const [error, setError] = useState<"size" | "load" | null>(null);
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  const save = useLocalFileSave(path, name, message);

  useEffect(() => {
    const controller = new AbortController();
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
    bytesRef.current = null;
    setError(null);
    setDoc(null);
    setNumPages(0);

    void (async () => {
      try {
        const response = await requestMessageFile(path, message, controller.signal);
        const bytes = await readBoundedBinaryResponse(response, controller.signal, PDF_PREVIEW_MAX_BYTES);
        if (controller.signal.aborted) return;
        bytesRef.current = bytes;
        loadingTask = pdfjsLib.getDocument({ data: bytes.slice() });
        const pdfDoc = await loadingTask.promise;
        if (controller.signal.aborted) {
          void loadingTask.destroy();
          return;
        }
        if (pdfDoc.numPages > 0) {
          const first = await pdfDoc.getPage(1);
          const vp = first.getViewport({ scale: 1 });
          if (!controller.signal.aborted && vp.width > 0 && vp.height > 0) {
            setInitialRatio(vp.width / vp.height);
          }
        }
        if (!controller.signal.aborted) {
          setNumPages(pdfDoc.numPages);
          setDoc(pdfDoc);
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error && reason.message === "size" ? "size" : "load");
        }
      }
    })();

    return () => {
      controller.abort();
      if (loadingTask) void loadingTask.destroy();
    };
  }, [path, message.threadId, message.messageId, attempt]);

  const handleDownload = useCallback(() => {
    if (bytesRef.current) {
      const filename = canonicalDownloadFilename({ fallback: name, source: path, mime: "application/pdf" });
      downloadBytes(bytesRef.current, filename);
      return;
    }
    void save.save();
  }, [name, path, save]);

  if (error) {
    return (
      <div className="p-8 text-center text-sm">
        <p role="alert" className="mb-3 text-ink-secondary">
          {t(error === "size" ? "pdf.tooLarge" : "pdf.loadFailed")}
        </p>
        <div className="flex items-center justify-center gap-2">
          {error !== "size" && (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg border border-hairline px-3 py-2 hover:bg-raised"
              onClick={() => setAttempt((value) => value + 1)}
            >
              <RotateCcw size={14} aria-hidden="true" />
              {t("chat.retry")}
            </button>
          )}
          <button
            type="button"
            disabled={save.state === "saving"}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hairline px-3 py-2 hover:bg-raised disabled:cursor-wait"
            onClick={handleDownload}
          >
            <Download size={14} aria-hidden="true" />
            {t("attach.download")}
          </button>
        </div>
        {save.state === "failed" && <p role="alert" className="mt-2 text-caption text-danger">{save.reason}</p>}
      </div>
    );
  }

  if (!doc) {
    return (
      <div role="status" className="flex items-center justify-center gap-2 p-12 text-sm text-ink-secondary">
        <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
        {t("pdf.loading")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-caption tabular-nums text-ink-secondary">
          {t("pdf.pageCount", { count: numPages })}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="table-action"
            aria-label={t("html.reload")}
            title={t("html.reload")}
            onClick={() => setAttempt((value) => value + 1)}
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            className="table-action"
            aria-label={t("attach.saveAria", { name })}
            title={t("attach.download")}
            onClick={handleDownload}
          >
            <Download size={14} />
          </button>
        </div>
      </div>
      <div
        ref={setScrollRoot}
        className="flex h-[74dvh] flex-col gap-3 overflow-y-auto rounded-lg border border-hairline/40 bg-inset p-3"
      >
        {Array.from({ length: numPages }, (_, index) => (
          <PdfPageCanvas
            key={index + 1}
            doc={doc}
            pageNumber={index + 1}
            initialRatio={initialRatio}
            scrollRoot={scrollRoot}
          />
        ))}
      </div>
    </div>
  );
}
