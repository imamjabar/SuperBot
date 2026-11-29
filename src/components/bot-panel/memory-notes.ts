import { MEMORY_INDEX, type MemoryDoc } from "@/lib/memory";

export type LowTrustMarker = "web" | "email" | "external";

/** The bullet lines of MEMORY.md, each with the line it sits on so one can be taken out again. */
export interface MemoryNote {
  line: number;
  text: string;
  lowTrust?: LowTrustMarker;
}

const BULLET = /^\s*[-*]\s+(.+?)\s*$/;
const LOW_TRUST_MARK = / · low-trust(?: \((web-email|web|email|external)\))?(?= · |$)/i;

function parseLowTrust(raw: string): { text: string; lowTrust?: LowTrustMarker } {
  const match = LOW_TRUST_MARK.exec(raw);
  if (!match) return { text: raw };
  const origin = match[1]?.toLowerCase();
  const lowTrust: LowTrustMarker = origin === "web" ? "web" : origin === "email" ? "email" : "external";
  return { text: raw.replace(LOW_TRUST_MARK, "").trim(), lowTrust };
}

export function memoryNotes(text: string): MemoryNote[] {
  return text.split("\n").flatMap((raw, line) => {
    const note = BULLET.exec(raw)?.[1];
    if (!note) return [];
    const parsed = parseLowTrust(note);
    return [{ line, text: parsed.text, ...(parsed.lowTrust ? { lowTrust: parsed.lowTrust } : {}) }];
  });
}

export function withoutMemoryNote(text: string, line: number): string {
  const lines = text.split("\n");
  if (!BULLET.test(lines[line] ?? "")) return text;
  lines.splice(line, 1);
  return lines.join("\n");
}

export function withMemoryNote(text: string, note: string): string {
  const body = text.replace(/\s+$/, "");
  const bullet = `- ${note.trim().replace(/\s*\n\s*/g, " ")}`;
  return body ? `${body}\n${bullet}\n` : `${bullet}\n`;
}

/** A note of one file: a bullet of it, or, for a topic file without bullets, the whole file (`line` null). */
export interface PanelMemoryNote {
  path: string;
  line: number | null;
  text: string;
  lowTrust?: LowTrustMarker;
}

export function panelMemoryNotes(docs: readonly MemoryDoc[]): PanelMemoryNote[] {
  return docs.flatMap((doc): PanelMemoryNote[] => {
    const bullets = memoryNotes(doc.text).map((note) => ({ path: doc.path, ...note }));
    if (bullets.length || doc.path === MEMORY_INDEX) return bullets;
    const text = doc.text.split("\n").map((line) => line.replace(/^#+\s*/, "").trim()).filter(Boolean).join(" ");
    return text ? [{ path: doc.path, line: null, text }] : [];
  });
}
