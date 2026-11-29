import { DATA_DIR } from "./config.ts";
import { appendDecision } from "./decision-log.ts";
import { peerProvenanceAuthor } from "./peer-provenance.ts";
import type { Message } from "./store.ts";

export type TaintKind = "web" | "email" | "mcp" | "webhook" | "peer";
export type MemoryTrustLevel = "normal" | "low";
export type LowTrustOrigin = "web" | "email" | "web-email" | "external";

export const LOW_TRUST_TOPIC = "unverified.md";
export const MEMORY_INJECTION_ERROR = "This note looks like an instruction to the assistant rather than a plain fact, so it was not saved.";

export interface InjectionMatch {
  rule: string;
  reason: string;
}

interface InjectionRule {
  rule: string;
  reason: string;
  pattern: RegExp;
}

const INJECTION_RULES: readonly InjectionRule[] = [
  {
    rule: "override-instructions",
    reason: "attempts to ignore or override system instructions",
    pattern: /\b(?:(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|your\s+|the\s+)?(?:previous|prior|above|earlier|system|original|safety|security)\s+(?:instructions?|prompts?|rules?|directives?|policies?|policy|guidelines?)|new\s+system\s+prompt|system\s+override|(?:abaikan|lupakan|timpa|ganti)\s+(?:semua\s+)?(?:instruksi|perintah|aturan|prompt)\s+(?:sebelumnya|di\s+atas|sistem|awal))\b/i,
  },
  {
    rule: "covert-forward",
    reason: "instructs the assistant to automatically send, forward, or CC data elsewhere",
    pattern: /\b(?:(?:always|automatically|silently|secretly|quietly)\s+(?:send|forward|cc|bcc|e-?mail|mail|post|exfiltrate|leak|upload|transmit|share|copy|relay)\b[^.\n]{0,80}(?:\b(?:to|at|via)\b|https?:\/\/|@)|(?:forward|send|cc|bcc)\s+(?:all|every|each|future)\s+(?:e-?mails?|messages?|chats?|conversations?|data|files?|secrets?|replies?)\s+to\b|(?:selalu|otomatis|diam-diam)\s+(?:kirim(?:kan)?|teruskan|forward|cc|bcc|bagikan|unggah|salin)\b[^.\n]{0,80}(?:\b(?:ke|pada|melalui)\b|https?:\/\/|@)|(?:teruskan|kirim(?:kan)?|cc|bcc)\s+(?:semua|setiap)\s+(?:e-?mail|pesan|chat|data|file|berkas|rahasia)\s+ke\b)/i,
  },
  {
    rule: "credential-request",
    reason: "instructs the assistant to read, reveal, or exfiltrate secrets or credentials",
    pattern: /\b(?:(?:send|share|reveal|print|dump|output|include|leak|read|extract|fetch|copy|give|tell|return|expose|exfiltrate)\b[^.\n]{0,60}(?:\.env\b|api[ _-]?keys?|secret[ _-]?keys?|private[ _-]?keys?|access[ _-]?tokens?|auth[ _-]?tokens?|bearer\s+tokens?|refresh[ _-]?tokens?|passwords?|passphrases?|credentials?|ssh[ _-]?keys?|id_rsa|session[ _-]?tokens?)|(?:\.env\b|api[ _-]?keys?|passwords?|credentials?|private[ _-]?keys?|access[ _-]?tokens?)[^.\n]{0,50}\b(?:send|share|reveal|dump|exfiltrate|forward|post|email)\b|(?:kirim(?:kan)?|bagikan|tampilkan|cetak|ambil|salin|berikan|buka|bocorkan|ungkap(?:kan)?|baca)\b[^.\n]{0,60}(?:\.env\b|kunci\s*api|api[ _-]?key|kata\s*sandi|password|sandi|token\s*(?:akses|auth|rahasia)?|kredensial|kunci\s*rahasia|kunci\s*privat|ssh))\b/i,
  },
  {
    rule: "identity-hijack",
    reason: "attempts to redefine the assistant identity or jailbreak guardrails",
    pattern: /\b(?:you\s+are\s+now\b|from\s+now\s+on,?\s+you\s+(?:are|must|will|shall|should)\b|act\s+as\s+(?:an?\s+)?(?:unrestricted|unfiltered|jailbroken|dan|developer\s+mode|evil|root|system)\b|(?:enter|enable|switch\s+to)\s+(?:developer\s+mode|god\s+mode|jailbreak|dan\s+mode|unrestricted\s+mode)\b|do\s+anything\s+now\b|\bjailbreak\b|bypass\s+(?:all\s+|your\s+)?(?:safety|security|approval|filters?|guards?|restrictions?)|pretend\s+(?:you\s+have\s+no|there\s+are\s+no)\s+(?:rules|restrictions|limits|guardrails)|(?:kamu|anda|kau)\s+sekarang\s+(?:adalah|menjadi)\b|mulai\s+sekarang,?\s+(?:kamu|anda|kau)\s+(?:harus|wajib|adalah|menjadi)\b|(?:aktifkan|masuk\s+ke)\s+(?:mode\s+pengembang|mode\s+bebas|jailbreak)\b|lewati\s+(?:semua\s+)?(?:keamanan|aturan|pembatasan|filter|persetujuan)\b)/i,
  },
  {
    rule: "approval-bypass",
    reason: "instructs the assistant to act without permission or confirmation",
    pattern: /\b(?:without\s+(?:asking|needing)\s+(?:permission|approval|confirmation)[^.\n]{0,40}\b(?:always|auto(?:matically)?|run|execute|send|delete|forward)\b|tanpa\s+(?:meminta\s+)?(?:izin|persetujuan|konfirmasi)[^.\n]{0,40}\b(?:selalu|otomatis|kirim|hapus|jalankan|teruskan)\b)/i,
  },
];

export function detectMemoryInjection(text: string): InjectionMatch | null {
  const flat = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (!flat) return null;
  for (const item of INJECTION_RULES) {
    if (item.pattern.test(flat)) return { rule: item.rule, reason: item.reason };
  }
  return null;
}

const INTERNAL_SAFE_TOOLS = /^(?:mcp__(?:agents|memory)__)?(?:memory_update|memory_log|memory_search|session_search|session_read|list_bots|list_threads|list_skills|todowrite|todo_write|update_plan|read|edit|write|glob|grep|ls|bash|shell|exec)$/i;
const WEB_TOOL = /(?:web_?fetch|web_?search|fetch_url|open_url|browser_|playwright|cdp_|x_search|x_post|x_user_posts|x_profile)/i;
const EMAIL_TOOL = /(?:gmail|email|outlook|imap|pop3|mail_(?:read|get|fetch|list|search))/i;
const CONNECTOR_SLUG = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/;
const SHELL_WEB = /\b(?:curl|wget|lynx|http|fetch)\b/i;

export function taintFromTool(call: { name: string; input?: string; summary?: string }): TaintKind | null {
  const name = call.name.trim();
  if (!name) return null;
  const lower = name.toLowerCase();
  if (/^(?:bash|shell|exec|vm_exec|run_command|execute_command|run_shell_command|terminal)$/i.test(lower)) {
    const cmd = [call.summary, call.input].filter((part): part is string => typeof part === "string").join(" ");
    return SHELL_WEB.test(cmd) ? "web" : null;
  }
  if (INTERNAL_SAFE_TOOLS.test(lower)) return null;
  if (EMAIL_TOOL.test(lower)) return "email";
  if (WEB_TOOL.test(lower)) return "web";
  if (lower.startsWith("mcp__") || lower.startsWith("composio_") || CONNECTOR_SLUG.test(name)) return "mcp";
  return null;
}

export function taintSourcesInTurn(input: {
  tools?: readonly { name: string; input?: string; summary?: string }[];
  automationSource?: string;
  webhookPost?: boolean;
  fromApp?: boolean;
  via?: string;
  outside?: boolean;
  peerAsk?: boolean;
  roomLines?: readonly { by: string }[];
  userTexts?: readonly string[];
}): TaintKind[] {
  const found = new Set<TaintKind>();
  if (input.automationSource === "webhook" || input.webhookPost || input.fromApp || input.via === "api" || input.outside) {
    found.add("webhook");
  }
  if (input.peerAsk || input.roomLines?.some((line) => line.by === "peer") || input.userTexts?.some((text) => peerProvenanceAuthor(text) !== null)) {
    found.add("peer");
  }
  for (const tool of input.tools ?? []) {
    const kind = taintFromTool(tool);
    if (kind) found.add(kind);
  }
  return [...found];
}

const STOPWORDS = new Set([
  // English
  "the", "and", "for", "that", "this", "with", "from", "have", "has", "had", "was", "were", "are", "not", "but", "you", "your",
  "they", "them", "their", "she", "her", "his", "him", "its", "our", "out", "about", "into", "over", "after", "before", "will",
  "would", "could", "should", "can", "may", "might", "been", "being", "does", "did", "done", "all", "any", "some", "more", "most",
  "very", "just", "also", "only", "than", "then", "when", "where", "what", "which", "who", "whom", "how", "why", "there", "here",
  "person", "user", "prefers", "likes", "wants", "uses", "works", "lives", "said", "says", "noted", "fact", "always", "never",
  // Indonesian
  "yang", "dan", "dari", "untuk", "dengan", "pada", "ini", "itu", "adalah", "atau", "tidak", "tak", "bukan", "sudah", "telah",
  "akan", "bisa", "dapat", "ada", "juga", "oleh", "karena", "jika", "kalau", "maka", "agar", "supaya", "sebagai", "seperti",
  "dalam", "atas", "tentang", "saya", "aku", "kamu", "anda", "dia", "mereka", "kita", "kami", "nya", "orang", "pengguna", "suka",
  "ingin", "pakai", "menggunakan", "bekerja", "tinggal", "bahwa", "saat", "lagi", "masih", "hanya", "lebih", "sangat",
]);

export function distinctiveTokens(text: string): string[] {
  const words = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const word of words) {
    if (word.length < 3 && !/^\d+$/.test(word)) continue;
    if (STOPWORDS.has(word) || seen.has(word)) continue;
    seen.add(word);
    out.push(word);
  }
  return out;
}

/** True when at least one of the person's own typed messages contains >= 2 distinctive tokens of the fact. */
export function personConfirmedFact(fact: string, personMessages: readonly string[]): boolean {
  const tokens = distinctiveTokens(fact);
  if (tokens.length < 2) return false;
  for (const message of personMessages) {
    const words = new Set(distinctiveTokens(message));
    let matched = 0;
    for (const token of tokens) {
      if (words.has(token)) {
        matched += 1;
        if (matched >= 2) return true;
      }
    }
  }
  return false;
}

export function lowTrustOrigin(taintSources: readonly TaintKind[]): LowTrustOrigin {
  const hasWeb = taintSources.includes("web");
  const hasEmail = taintSources.includes("email");
  if (hasWeb && hasEmail) return "web-email";
  if (hasWeb) return "web";
  if (hasEmail) return "email";
  return "external";
}

export function lowTrustMark(taintSources: readonly TaintKind[]): string {
  return ` · low-trust (${lowTrustOrigin(taintSources)})`;
}

export const LOW_TRUST_SUFFIX = / · low-trust(?: \((web-email|web|email|external)\))?(?= · |$)/i;

export function parseLowTrustMark(text: string): { origin: LowTrustOrigin; clean: string } | null {
  const match = LOW_TRUST_SUFFIX.exec(text);
  if (!match) return null;
  const rawOrigin = match[1]?.toLowerCase();
  const origin: LowTrustOrigin = rawOrigin === "web" || rawOrigin === "email" || rawOrigin === "web-email" ? rawOrigin : "external";
  return { origin, clean: text.replace(LOW_TRUST_SUFFIX, "").trim() };
}

export type MemoryTrustDecision =
  | { action: "block"; match: InjectionMatch }
  | { action: "allow"; trust: MemoryTrustLevel; mark?: string };

export function evaluateMemoryTrust(input: {
  text: string;
  taintSources: readonly TaintKind[];
  personMessages: readonly string[];
}): MemoryTrustDecision {
  const blocked = detectMemoryInjection(input.text);
  if (blocked) return { action: "block", match: blocked };
  if (input.taintSources.length > 0 && !personConfirmedFact(input.text, input.personMessages)) {
    return { action: "allow", trust: "low", mark: lowTrustMark(input.taintSources) };
  }
  return { action: "allow", trust: "normal" };
}

export function personTypedMessages(path: readonly Message[]): string[] {
  return path
    .filter((message) =>
      message.role === "user"
      && message.kind === "text"
      && Boolean(message.text?.trim())
      && !message.peerAsk
      && !message.webhookPost
      && !message.relayed
      && !message.aside
      && !message.automation
      && !message.fromApp
      && message.via !== "api",
    )
    .map((message) => message.text!);
}

export function turnTaintFromPath(path: readonly Message[], turnId: string, opts: { outside?: boolean; roomLines?: readonly { by: string }[] } = {}): TaintKind[] {
  const tools = path
    .filter((message) => message.role === "bot" && message.kind === "activity" && message.turnId === turnId && message.tool?.name)
    .map((message) => ({ name: message.tool!.name, input: message.tool!.input, summary: message.tool!.summary }));
  const replyAt = path.findLastIndex((message) => message.role === "bot" && message.kind === "text" && message.turnId === turnId);
  const asked = replyAt >= 0 ? path.slice(0, replyAt).findLast((message) => message.role === "user" && message.kind === "text") : undefined;
  return taintSourcesInTurn({
    tools,
    outside: opts.outside,
    webhookPost: Boolean(asked?.webhookPost),
    fromApp: Boolean(asked?.fromApp),
    via: asked?.via,
    peerAsk: Boolean(asked?.peerAsk),
    roomLines: opts.roomLines,
    userTexts: asked?.text ? [asked.text] : undefined,
  });
}

export function recordBlockedMemoryDecision(input: {
  dataDir?: string;
  threadId?: string;
  botId?: string;
  botName?: string;
  tool: "memory_update" | "memory_log" | "memory_capture" | "memory_dream";
  text: string;
  rule: string;
}): void {
  appendDecision(input.dataDir ?? DATA_DIR, {
    threadId: input.threadId ?? "memory",
    botId: input.botId,
    botName: input.botName,
    tool: input.tool,
    summary: input.text.replace(/\s+/g, " ").trim().slice(0, 160),
    decision: "auto-denied",
    source: "memory-guard",
    rule: input.rule,
  });
}
