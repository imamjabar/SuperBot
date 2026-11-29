import { lazy, Suspense } from "react";
import { LoaderCircle } from "lucide-react";
import type { MessageAttachmentContext } from "@/lib/local-file-save";
import { TableDialog } from "./RichTable";
import { t } from "@/lib/i18n";

const LazyPdfViewerContent = lazy(() => import("./PdfViewerContent"));

export function PdfPreviewDialog({
  path,
  name,
  message,
  returnFocus,
  onClose,
}: {
  path: string;
  name: string;
  message: MessageAttachmentContext;
  returnFocus: HTMLElement | null;
  onClose: () => void;
}) {
  return (
    <TableDialog title={name} returnFocus={returnFocus} onClose={onClose}>
      <Suspense
        fallback={
          <div role="status" className="flex items-center justify-center gap-2 p-12 text-sm text-ink-secondary">
            <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
            {t("pdf.loading")}
          </div>
        }
      >
        <LazyPdfViewerContent
          key={`${message.threadId}:${message.messageId}:${path}`}
          path={path}
          name={name}
          message={message}
        />
      </Suspense>
    </TableDialog>
  );
}
