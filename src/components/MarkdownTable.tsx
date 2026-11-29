import { Children, isValidElement, useMemo, type ReactElement, type ReactNode } from "react";
import type { TableCell, TableColumn } from "./RichTable";
import { lazyComponent } from "./lazy-component";

const LazyRichTable = lazyComponent(
  async () => (await import("./RichTable")).RichTable,
  ({ columns, rows, direction }) => (
    <div className="my-2 overflow-x-auto rounded-xl border border-hairline/50 bg-panel">
      <table dir={direction} className="w-full border-collapse text-start text-body-sm">
        {columns.length > 0 && (
          <thead>
            <tr className="border-b border-hairline/40">
              {columns.map((column, index) => (
                <th key={index} scope="col" className="px-3 py-2 font-medium text-ink-secondary">{column.content ?? column.text}</th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-b border-hairline/30 last:border-0">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-3 py-2 text-ink">{cell.content ?? cell.text}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ),
);

type Element = ReactElement<{ children?: ReactNode; align?: string; alt?: string }>;
const elements = (children: ReactNode): Element[] => Children.toArray(children).filter(isValidElement) as Element[];
function plain(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(plain).join("");
  if (!isValidElement(node)) return "";
  const element = node as Element;
  if (element.type === "br") return "\n";
  return plain(element.props.children) || element.props.alt || "";
}

/** Security: keeps react-markdown's already-sanitized cell children; never renders model-authored raw HTML. */
export function MarkdownTable({ children, direction }: { children?: ReactNode; direction?: "rtl" | "ltr" }) {
  const data = useMemo(() => {
    const sections = elements(children);
    const head = sections.find((section) => section.type === "thead");
    const body = sections.find((section) => section.type === "tbody");
    const cell = (element: Element): TableCell => ({ text: plain(element.props.children), content: element.props.children });
    const columns: TableColumn[] = elements(elements(head?.props.children)[0]?.props.children).map((element) => ({
      ...cell(element), align: element.props.align === "left" || element.props.align === "right" || element.props.align === "center" ? element.props.align : undefined,
    }));
    const rows = elements(body?.props.children).map((row) => elements(row.props.children).map(cell));
    return { columns, rows };
  }, [children]);
  return <LazyRichTable {...data} direction={direction} />;
}
