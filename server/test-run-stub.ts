// Routine test-run safety: write tools on MCP servers, connected apps, and built-in email
// send/draft tools are answered locally with a stub instead of executing, while reads pass through.
import { hasWriteVerb, mcpToolNameTokens, shouldSkipMcpApproval, type McpToolAnnotations } from "../shared/mcp-tool-hints.ts";
import { isReadOnlyTool, type ConnectorCall } from "../shared/outbound.ts";
import { redactSecretsInText } from "../shared/redact.ts";

export const TEST_RUN_ENV = "OMB_TEST_RUN";

const EMAIL_WRITE_SLUGS = new Set([
  "EMAIL_SEND_MESSAGE",
  "EMAIL_CREATE_DRAFT",
  "EMAIL_DRAFT_MESSAGE",
  "EMAIL_UPDATE_DRAFT",
  "GMAIL_SEND_EMAIL",
  "GMAIL_CREATE_EMAIL_DRAFT",
  "GMAIL_UPDATE_DRAFT",
  "GMAIL_SEND_DRAFT",
  "GMAIL_REPLY_TO_THREAD",
  "GMAIL_FORWARD_MESSAGE",
  "gmail.send_email",
  "gmail.create_draft",
  "gmail.update_draft",
  "gmail_send_email",
  "gmail_create_draft",
  "gmail_update_draft",
]);

/** Built-in email send and draft tools (always stubbed in routine test runs). */
export function isBuiltInEmailWriteOrDraft(name: string): boolean {
  const bare = name.startsWith("mcp__") ? name.split("__").slice(2).join("__") : name;
  if (EMAIL_WRITE_SLUGS.has(bare) || EMAIL_WRITE_SLUGS.has(bare.toUpperCase())) return true;
  const tokens = mcpToolNameTokens(bare);
  const isMail = tokens.includes("email") || tokens.includes("gmail") || tokens.includes("mail");
  if (!isMail) return false;
  if (tokens.includes("send") || tokens.includes("reply") || tokens.includes("forward")) return true;
  if (tokens.includes("draft") && (tokens.includes("create") || tokens.includes("update") || tokens.includes("save") || tokens.includes("write") || tokens.includes("new"))) {
    return true;
  }
  return false;
}

/**
 * Whether a tool call may pass through in a routine test run.
 * - Built-in email send and draft tools are ALWAYS stubbed.
 * - MCP tools with annotations follow Item 5's rule (readOnlyHint: true, not destructiveHint, no write verb).
 * - Connector slugs without inline annotations pass through only when read-only and free of write verbs.
 */
export function isReadOnlyInTestRun(input: {
  name: string;
  annotations?: McpToolAnnotations;
  connector?: boolean;
}): boolean {
  if (isBuiltInEmailWriteOrDraft(input.name)) return false;
  if (input.annotations !== undefined) {
    return shouldSkipMcpApproval({ name: input.name, annotations: input.annotations });
  }
  if (input.connector === true) {
    return isReadOnlyTool(input.name) && !hasWriteVerb(input.name);
  }
  return false;
}

export function summarizeTestRunArgs(args: unknown): string {
  if (args === undefined || args === null) return "run with no arguments";
  if (typeof args === "object" && !Array.isArray(args) && Object.keys(args as Record<string, unknown>).length === 0) {
    return "run with no arguments";
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(args);
  } catch {
    serialized = String(args);
  }
  const clean = redactSecretsInText(serialized).replace(/\s+/g, " ").trim();
  const bounded = clean.length > 300 ? `${clean.slice(0, 299)}…` : clean;
  return `called with ${bounded}`;
}

export function formatTestRunStub(tool: string, args: unknown): string {
  return `Test run: ${tool} was not called; it would have ${summarizeTestRunArgs(args)}`;
}

export function testRunStubMcpResult(tool: string, args: unknown): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: formatTestRunStub(tool, args) }] };
}

/**
 * Checks a connector relay call during a routine test run.
 * Returns a stub text if any call in the batch is not read-only (including email send/draft tools),
 * or null when all calls are read-only and may pass through.
 */
export function connectorTestRunStubText(calls: readonly ConnectorCall[]): string | null {
  const blocked = calls.filter((call) => !isReadOnlyInTestRun({ name: call.slug, connector: true }));
  if (!blocked.length) return null;
  return blocked.map((call) => formatTestRunStub(call.slug, call.arguments)).join("\n");
}
