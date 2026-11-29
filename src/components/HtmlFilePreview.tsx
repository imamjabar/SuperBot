import { useRef, useState } from "react";
import { Check, Download, ExternalLink, Eye, LoaderCircle, RotateCcw } from "lucide-react";
import type { MessageAttachmentContext, useLocalFileSave } from "@/lib/local-file-save";
import { isPdfFile } from "@/lib/pdf-preview";
import { t } from "@/lib/i18n";
import { lazyComponent } from "./lazy-component";

const HtmlFilePreviewModal = lazyComponent(async () => (await import("./HtmlFilePreviewModal")).HtmlFilePreviewModal);
const PdfPreviewDialog = lazyComponent(async () => (await import("./PdfFilePreview")).PdfPreviewDialog);

export const HTML_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

/** Security: the frame may draw what the file carries inline, and fetch nothing at all. */
export const HTML_PREVIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:";

export function isHtmlFile(name: string): boolean {
  return /\.html?$/i.test(name);
}

/** Security: `<base target="_blank">` turns every link into a popup, which the empty sandbox blocks, so the frame never navigates. */
export function htmlPreviewDocument(source: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}"><base target="_blank">${source}`;
}

/** The desktop app opens a copy of the page in this computer's default browser. Security: never on the web or in the
 * Cloud app, where a page would have to run on the app's own origin, nor while the window shows another computer. */
export function htmlBrowserBridge(): ((source: string, name: string) => Promise<unknown>) | undefined {
  const ogb = typeof window === "undefined" ? undefined : window.ogb;
  return ogb?.remoteClient?.active ? undefined : ogb?.openHtmlInBrowser;
}

/** The inline preview dialog for an HTML or PDF file in a message, opened by the eye button or by the file's name. */
export function useHtmlPreview(path: string, name: string, message?: MessageAttachmentContext) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const html = message !== undefined && (isHtmlFile(name) || isHtmlFile(path));
  const pdf = !html && message !== undefined && (isPdfFile(name) || isPdfFile(path));
  const kind = html ? ("html" as const) : pdf ? ("pdf" as const) : null;
  const preload = () => {
    if (html) void HtmlFilePreviewModal.preload().catch(() => {});
    else if (pdf) void PdfPreviewDialog.preload().catch(() => {});
  };
  return {
    html: html || pdf,
    kind,
    preload,
    show: (event: { currentTarget: HTMLElement }) => {
      opener.current = event.currentTarget;
      setOpen(true);
    },
    dialog: open && message && html
      ? <HtmlFilePreviewModal path={path} name={name} message={message} returnFocus={opener.current} onClose={() => setOpen(false)} />
      : open && message && pdf
        ? <PdfPreviewDialog path={path} name={name} message={message} returnFocus={opener.current} onClose={() => setOpen(false)} />
        : null,
  };
}

export function HtmlFileButton({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const preview = useHtmlPreview(path, name, message);
  return <>
    <button
      type="button"
      className="table-action"
      title={t("html.preview", { name })}
      aria-label={t("html.preview", { name })}
      onPointerEnter={preview.preload}
      onFocus={preview.preload}
      onClick={preview.show}
    >
      <Eye size={14} />
    </button>
    {preview.dialog}
  </>;
}

/** A file chip's name button: an HTML or PDF file's name opens its preview, any other file's name saves it. */
export function chipNameAction(preview: ReturnType<typeof useHtmlPreview>, save: ReturnType<typeof useLocalFileSave>, name: string, retryable: boolean) {
  if (preview.kind === "pdf") return { onClick: preview.show, onPointerEnter: preview.preload, onFocus: preview.preload, disabled: false, "aria-label": t("pdf.preview", { name }) };
  if (preview.html) return { onClick: preview.show, onPointerEnter: preview.preload, onFocus: preview.preload, disabled: false, "aria-label": t("html.preview", { name }) };
  return { onClick: () => void save.save(), disabled: save.state === "saving", "aria-label": retryable ? t("attach.retrySaveAria", { name }) : t("attach.saveAria", { name }) };
}

/** Saves a file whose name opens its preview instead. */
export function SaveIconButton({ name, save, retryable }: { name: string; save: ReturnType<typeof useLocalFileSave>; retryable: boolean }) {
  const label = retryable ? t("attach.retrySaveAria", { name }) : t("attach.saveAria", { name });
  return (
    <button type="button" className="table-action" aria-label={label} title={label} disabled={save.state === "saving"} onClick={() => void save.save()}>
      {save.state === "saving" ? (
        <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
      ) : save.state === "saved" ? (
        <Check size={14} className="text-success" aria-hidden="true" />
      ) : retryable ? (
        <RotateCcw size={14} className="text-danger" aria-hidden="true" />
      ) : (
        <Download size={14} aria-hidden="true" />
      )}
    </button>
  );
}

export function OpenInBrowserButton({ source, name, onError }: { source: string; name: string; onError: (reason: string) => void }) {
  const open = htmlBrowserBridge();
  if (!open) return null;
  const label = t("html.openInBrowser", { name });
  return <button type="button" className="table-action" aria-label={label} title={label} onClick={() => {
    onError("");
    open(source, name).catch((reason: unknown) => onError(reason instanceof Error && reason.message ? reason.message : t("html.openFailed")));
  }}><ExternalLink size={14} /></button>;
}

export function HtmlPreviewFrame({ source, name }: { source: string; name: string }) {
  return <iframe sandbox="" referrerPolicy="no-referrer" srcDoc={htmlPreviewDocument(source)} title={t("html.frameTitle", { name })} className="h-[72dvh] w-full rounded-lg border border-hairline/40 bg-white" />;
}
