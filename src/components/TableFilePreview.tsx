import { useRef, useState } from "react";
import { Table2 } from "lucide-react";
import type { MessageAttachmentContext } from "@/lib/local-file-save";
import { tableDelimiter } from "@/lib/table-meta";
import { t } from "@/lib/i18n";
import { lazyComponent } from "./lazy-component";

export { readTableResponse } from "@/lib/read-table-response";

const TableFilePreviewDialog = lazyComponent(async () => (await import("./TableFilePreviewDialog")).TableFilePreviewDialog);

export function TableFileButton({ path, name, message }: { path: string; name: string; message: MessageAttachmentContext }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const delimiter = tableDelimiter(name) ?? tableDelimiter(path);
  if (!delimiter) return null;
  const prefetch = () => { void TableFilePreviewDialog.preload().catch(() => {}); };
  return <>
    <button
      ref={trigger}
      type="button"
      className="table-action"
      title={t("table.preview", { name })}
      aria-label={t("table.preview", { name })}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={() => setOpen(true)}
    >
      <Table2 size={14} />
    </button>
    {open && <TableFilePreviewDialog path={path} name={name} message={message} delimiter={delimiter} returnFocus={trigger.current} onClose={() => setOpen(false)} />}
  </>;
}
