export const PDF_PREVIEW_MAX_BYTES = 30 * 1024 * 1024;
export const PDF_INITIAL_PAGES = 2;

export function isPdfFile(name: string): boolean {
  return /\.pdf$/i.test(name);
}

export function initialPdfPages(numPages: number): number[] {
  const count = Math.max(0, Math.min(PDF_INITIAL_PAGES, Math.floor(numPages)));
  return Array.from({ length: count }, (_, index) => index + 1);
}

/** A preview cap, not a download cap: chunked responses are bounded before pdf.js parses them. */
export async function readBoundedBinaryResponse(
  response: Response,
  signal: AbortSignal,
  maxBytes = PDF_PREVIEW_MAX_BYTES,
): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("size");
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) throw new Error("size");
    return new Uint8Array(buffer);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) throw new Error("size");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}
