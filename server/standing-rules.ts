import { isExpired, parseMemoryEntries, withoutLowTrust, withoutSuperseded } from "./memory-entries.ts";
import { detectMemoryInjection, LOW_TRUST_SUFFIX } from "./memory-trust.ts";
import { loadMemory, memoryDate } from "./workspace.ts";

export const MAX_RESTATED_RULES = 3;
export const STANDING_RULES_HEADER = "Your standing rules that apply here:";

export interface StandingRule {
  text: string;
  source: "soul" | "memory";
  terms: readonly string[];
}

const RULE_TRIGGER =
  /\b(?:always|never|don't|do\s+not|every\s+time|must\s+(?:not|never|always)|selalu|jangan|tidak\s+boleh|tak\s+boleh|setiap\s+kali|dilarang)\b/i;

const LOW_TRUST_RAW = /·\s*low-trust\b/i;
const BULLET_PREFIX = /^\s*(?:[-*•]|\d+[.)])\s+/;

// Trigger words are excluded from overlap matching so a user saying "I always forget" does not match every "always" rule.
const RULE_STOPWORDS = new Set([
  // English stopwords & rule triggers
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "can", "could", "did", "do", "does",
  "don", "dont", "for", "from", "had", "has", "have", "he", "her", "here", "him", "his", "how", "if", "in",
  "into", "is", "it", "its", "just", "me", "more", "most", "my", "no", "nor", "not", "of", "on", "only", "or",
  "our", "out", "over", "please", "she", "should", "so", "some", "than", "that", "the", "their", "them", "then",
  "there", "these", "they", "this", "those", "to", "too", "up", "us", "very", "was", "we", "were", "what",
  "when", "where", "which", "who", "why", "will", "with", "would", "you", "your",
  "always", "never", "every", "time", "must", "make", "sure", "before", "after", "about", "using", "use",
  // Indonesian stopwords & rule triggers
  "ada", "adalah", "agar", "akan", "aku", "anda", "atau", "bagaimana", "bahwa", "bisa", "boleh", "bukan",
  "dalam", "dan", "dapat", "dari", "dengan", "di", "dia", "dilarang", "hal", "hanya", "harus", "ini", "itu",
  "jadi", "jangan", "jika", "juga", "kali", "kalau", "kami", "kamu", "karena", "ke", "kita", "lagi", "lebih",
  "maka", "masih", "mau", "mereka", "nya", "oleh", "orang", "pada", "pakai", "perlu", "saat", "saja", "sangat",
  "saya", "sebagai", "sebelum", "selalu", "semua", "seperti", "sesudah", "setiap", "sudah", "supaya", "tak",
  "tanpa", "telah", "tentang", "tidak", "tolong", "untuk", "wajib", "yang",
]);

function normalizeToken(raw: string): string {
  const token = raw.toLowerCase();
  if (token.length > 4 && token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("is")) {
    return token.slice(0, -1);
  }
  return token;
}

export function ruleTokens(text: string): string[] {
  const words = text.normalize("NFKC").toLowerCase().replace(/['’]t\b/g, "t").match(/[\p{L}\p{N}]+/gu) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of words) {
    if (raw.length < 2 && !/^\d+$/.test(raw)) continue;
    if (RULE_STOPWORDS.has(raw)) continue;
    const norm = normalizeToken(raw);
    if (RULE_STOPWORDS.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

function splitCandidateLines(text: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const raw of text.split("\n")) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed || trimmed.startsWith("#")) continue;
    const stripped = trimmed.replace(BULLET_PREFIX, "").trim();
    if (!stripped) continue;
    const sentences = stripped.split(/(?<=[.!?])\s+(?=[\p{L}0-9"'(])/u);
    for (const sentence of sentences) {
      const clean = sentence.replace(/\s+/g, " ").trim();
      if (clean) out.push(clean);
    }
  }
  return out;
}

function extractFromLines(lines: readonly string[], source: "soul" | "memory", seen: Set<string>): StandingRule[] {
  const out: StandingRule[] = [];
  for (const line of lines) {
    if (line.length < 8) continue;
    if (LOW_TRUST_SUFFIX.test(line) || LOW_TRUST_RAW.test(line)) continue;
    if (!RULE_TRIGGER.test(line)) continue;
    if (source === "memory" && detectMemoryInjection(line)) continue;
    const norm = line.toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "").trim();
    if (seen.has(norm)) continue;
    const terms = ruleTokens(line);
    if (!terms.length) continue;
    seen.add(norm);
    out.push({ text: line.slice(0, 260), source, terms });
  }
  return out;
}

function memoryRuleLines(memoryText: string, today: string): string[] {
  const safe = withoutSuperseded(withoutLowTrust(memoryText).text);
  const dated = parseMemoryEntries(safe);
  const datedLineNumbers = new Set<number>();
  const lines: string[] = [];
  for (const entry of dated) {
    for (let i = entry.line; i < entry.end; i += 1) datedLineNumbers.add(i);
    if (entry.struck || entry.lowTrust || isExpired(entry, today)) continue;
    if (LOW_TRUST_RAW.test(entry.raw)) continue;
    lines.push(...splitCandidateLines(entry.body));
  }
  const rawLines = safe.split("\n");
  for (let i = 0; i < rawLines.length; i += 1) {
    if (datedLineNumbers.has(i)) continue;
    const raw = rawLines[i]!;
    if (LOW_TRUST_SUFFIX.test(raw) || LOW_TRUST_RAW.test(raw) || raw.includes("~~")) continue;
    lines.push(...splitCandidateLines(raw));
  }
  return lines;
}

export function extractStandingRules(input: { soul?: string; memory?: string; today?: string }): StandingRule[] {
  const seen = new Set<string>();
  const today = input.today ?? memoryDate();
  const soulRules = input.soul ? extractFromLines(splitCandidateLines(input.soul), "soul", seen) : [];
  const memRules = input.memory ? extractFromLines(memoryRuleLines(input.memory, today), "memory", seen) : [];
  return [...soulRules, ...memRules];
}

export function selectStandingRules(
  rules: readonly StandingRule[],
  message: string,
  maxRules = MAX_RESTATED_RULES,
): StandingRule[] {
  if (!rules.length || !message.trim() || maxRules <= 0) return [];
  const messageTerms = new Set(ruleTokens(message));
  if (!messageTerms.size) return [];
  const scored: Array<{ rule: StandingRule; overlap: number; index: number }> = [];
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]!;
    let overlap = 0;
    for (const term of rule.terms) {
      if (messageTerms.has(term)) overlap += 1;
    }
    if (overlap >= 1) scored.push({ rule, overlap, index: i });
  }
  scored.sort(
    (a, b) =>
      b.overlap - a.overlap
      || Number(a.rule.source === "memory") - Number(b.rule.source === "memory")
      || a.index - b.index,
  );
  return scored.slice(0, maxRules).map((item) => item.rule);
}

export function renderStandingRules(rules: readonly StandingRule[]): string {
  if (!rules.length) return "";
  return `${STANDING_RULES_HEADER}\n${rules.map((rule) => `- ${rule.text}`).join("\n")}`;
}

export function standingRulesSuffix(input: {
  soul?: string;
  memory?: string;
  message: string;
  maxRules?: number;
  today?: string;
}): string {
  const rules = extractStandingRules({ soul: input.soul, memory: input.memory, today: input.today });
  const selected = selectStandingRules(rules, input.message, input.maxRules ?? MAX_RESTATED_RULES);
  const block = renderStandingRules(selected);
  return block ? `\n\n${block}` : "";
}

export function standingRulesNoteForBot(
  soul: string | undefined,
  botId: string,
  message: string,
  memoryEnabled = true,
): string {
  const memory = memoryEnabled ? loadMemory(botId)?.text : undefined;
  return standingRulesSuffix({ soul, memory, message });
}
