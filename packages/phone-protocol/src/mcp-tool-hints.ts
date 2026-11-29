// MCP tool annotations, read/write classification, and approval-skip rules.
// Shared between the server (drivers, MCP gates, approval verdict) and the client (ApprovalCard).

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolHintInput {
  name: string;
  title?: string;
  annotations?: McpToolAnnotations;
}

export interface McpApprovalToolHint {
  /** Tool's annotation title (fallback: tool title, fallback: tool name). */
  title: string;
  /** Plain read vs write classification. */
  access: "read" | "write";
  /** Human-readable badge shown on approval cards. */
  label: "Read-only" | "Write";
}

export interface McpToolHintCardField {
  mcpToolHint?: McpApprovalToolHint;
}

/** Write verbs that disqualify an MCP tool from skipping approval even if readOnlyHint is true. */
export const MCP_WRITE_VERBS: ReadonlySet<string> = new Set([
  "create",
  "update",
  "delete",
  "remove",
  "send",
  "post",
  "write",
  "set",
  "put",
  "patch",
  "move",
  "rename",
  "archive",
  "insert",
  "upload",
  "pay",
  "cancel",
]);

/** Splits a tool's bare name (stripping `mcp__<server>__` if present) into lowercase word tokens. */
export function mcpToolNameTokens(name: string): string[] {
  const bare = name.startsWith("mcp__") ? name.split("__").slice(2).join("_") : name;
  return bare
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** True when any word token in the tool's name is a write verb. */
export function hasWriteVerb(name: string): boolean {
  return mcpToolNameTokens(name).some((token) => MCP_WRITE_VERBS.has(token));
}

export function extractMcpAnnotations(raw: unknown): McpToolAnnotations | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const annotations: McpToolAnnotations = {};
  if (typeof record.title === "string" && record.title.trim()) annotations.title = record.title.trim().slice(0, 200);
  if (typeof record.readOnlyHint === "boolean") annotations.readOnlyHint = record.readOnlyHint;
  if (typeof record.destructiveHint === "boolean") annotations.destructiveHint = record.destructiveHint;
  if (typeof record.idempotentHint === "boolean") annotations.idempotentHint = record.idempotentHint;
  if (typeof record.openWorldHint === "boolean") annotations.openWorldHint = record.openWorldHint;
  return Object.keys(annotations).length ? annotations : undefined;
}

/**
 * Security invariant: an MCP tool call skips the approval ask ONLY when:
 * 1. The server marks it `readOnlyHint: true`, AND
 * 2. It is NOT marked `destructiveHint: true`, AND
 * 3. Its name contains no write verb.
 */
export function shouldSkipMcpApproval(meta: Pick<McpToolHintInput, "name" | "annotations"> | undefined): boolean {
  if (!meta) return false;
  const annotations = meta.annotations;
  if (!annotations || annotations.readOnlyHint !== true) return false;
  if (annotations.destructiveHint === true) return false;
  return !hasWriteVerb(meta.name);
}

export function mcpToolDisplayTitle(meta: McpToolHintInput): string {
  const fromAnnotation = typeof meta.annotations?.title === "string" ? meta.annotations.title.trim() : "";
  if (fromAnnotation) return fromAnnotation.slice(0, 200);
  const fromTool = typeof meta.title === "string" ? meta.title.trim() : "";
  if (fromTool) return fromTool.slice(0, 200);
  return meta.name;
}

export function mcpApprovalHint(meta: McpToolHintInput): McpApprovalToolHint {
  const readOnly = shouldSkipMcpApproval(meta);
  return {
    title: mcpToolDisplayTitle(meta),
    access: readOnly ? "read" : "write",
    label: readOnly ? "Read-only" : "Write",
  };
}
