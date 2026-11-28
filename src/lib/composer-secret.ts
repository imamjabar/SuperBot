export const SECRET_PLACEHOLDER = "[removed]";

export interface SecretMatch {
  start: number;
  end: number;
  kind: string;
}

const URL_PATTERN = /\bhttps?:\/\/[^\s"'`<>()[\]]+/gi;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i;
const PATH_LIKE_PATTERN = /^(?:\/?[a-z0-9._-]+(?:\/[a-z0-9._-]+){2,})$/;

const DIRECT_PATTERNS: ReadonlyArray<{ kind: string; pattern: RegExp }> = [
  {
    kind: "pem",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  {
    kind: "pem",
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\s+[A-Za-z0-9+/=\r\n]{20,}/g,
  },
  {
    kind: "anthropic",
    pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{16,}/g,
  },
  {
    kind: "openai",
    pattern: /(?<![A-Za-z0-9_-])sk-(?:proj-|live-|test-|svcacct-)?[A-Za-z0-9_-]{20,}/g,
  },
  {
    kind: "github",
    pattern: /(?<![A-Za-z0-9_])(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gh[osu]_[A-Za-z0-9]{20,})/g,
  },
  {
    kind: "slack",
    pattern: /(?<![A-Za-z0-9_-])xox[abp]-[A-Za-z0-9-]{10,}/g,
  },
  {
    kind: "aws",
    pattern: /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g,
  },
  {
    kind: "google",
    pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35,}(?![A-Za-z0-9_-])/g,
  },
  {
    kind: "gitlab",
    pattern: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,}/g,
  },
  {
    kind: "jwt",
    pattern: /(?<![A-Za-z0-9_.-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  },
];

const AWS_SECRET_CANDIDATE = /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g;

const CONTEXTUAL_TOKEN_PATTERN =
  /\b(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|bearer|key|token|secret|password|passwd|pwd|credential)s?\b(?:\s*(?:[:=]|\bis\b)\s*|\s+)["'`]?([A-Za-z0-9_+/.~-]{32,}={0,2})/gi;

export function shannonEntropy(value: string): number {
  if (!value.length) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function urlRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_PATTERN.exec(text)) !== null) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

function insideRanges(start: number, end: number, ranges: ReadonlyArray<{ start: number; end: number }>): boolean {
  return ranges.some((range) => start < range.end && end > range.start);
}

function isHighEntropyToken(token: string): boolean {
  if (token.length < 32) return false;
  if (UUID_PATTERN.test(token) || GIT_SHA_PATTERN.test(token) || PATH_LIKE_PATTERN.test(token)) return false;
  const hasLower = /[a-z]/.test(token);
  const hasUpper = /[A-Z]/.test(token);
  const hasDigit = /\d/.test(token);
  const hasSymbol = /[+/=~-]/.test(token);
  const entropy = shannonEntropy(token);
  if (entropy < 3.5) return false;
  if (hasDigit && (hasLower || hasUpper)) return true;
  if (hasLower && hasUpper && entropy >= 4.4) return true;
  if (hasSymbol && (hasLower || hasUpper) && entropy >= 4.0) return true;
  return false;
}

function mergeMatches(matches: SecretMatch[]): SecretMatch[] {
  if (matches.length <= 1) return matches;
  const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: SecretMatch[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const prev = merged[merged.length - 1]!;
    if (next.start < prev.end) {
      if (next.end > prev.end) prev.end = next.end;
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

export function detectComposerSecrets(text: string): SecretMatch[] {
  if (!text) return [];
  const matches: SecretMatch[] = [];
  const urls = urlRanges(text);
  let hasAwsKeyId = false;

  for (const { kind, pattern } of DIRECT_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (kind === "aws") hasAwsKeyId = true;
      matches.push({ start: match.index, end: match.index + match[0].length, kind });
    }
  }

  if (hasAwsKeyId) {
    AWS_SECRET_CANDIDATE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = AWS_SECRET_CANDIDATE.exec(text)) !== null) {
      const candidate = match[0];
      const start = match.index;
      const end = start + candidate.length;
      if (insideRanges(start, end, urls)) continue;
      if (GIT_SHA_PATTERN.test(candidate) || PATH_LIKE_PATTERN.test(candidate)) continue;
      if (shannonEntropy(candidate) >= 3.5 && /[a-z]/.test(candidate) && /[A-Z0-9/+=]/.test(candidate)) {
        matches.push({ start, end, kind: "aws-secret" });
      }
    }
  }

  CONTEXTUAL_TOKEN_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CONTEXTUAL_TOKEN_PATTERN.exec(text)) !== null) {
    const token = match[1]!;
    const tokenOffset = match[0].lastIndexOf(token);
    const start = match.index + tokenOffset;
    const end = start + token.length;
    if (insideRanges(start, end, urls)) continue;
    if (!isHighEntropyToken(token)) continue;
    matches.push({ start, end, kind: "high-entropy" });
  }

  return mergeMatches(matches);
}

export function redactComposerSecrets(text: string): string {
  const matches = detectComposerSecrets(text);
  if (matches.length === 0) return text;
  let out = "";
  let cursor = 0;
  for (const match of matches) {
    out += text.slice(cursor, match.start) + SECRET_PLACEHOLDER;
    cursor = match.end;
  }
  return out + text.slice(cursor);
}
