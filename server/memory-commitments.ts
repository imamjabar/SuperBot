import type { BriefRow } from "./host/brief-cards.ts";
import { recordMemoryChange } from "./memory-journal.ts";
import { detectMemoryInjection } from "./memory-trust.ts";
import { memoryDate, readMemoryTopic, writeMemoryTopic } from "./workspace.ts";

export const COMMITMENTS_TOPIC = "commitments.md";
export const COMMITMENTS_PATH = `memory/${COMMITMENTS_TOPIC}`;

export interface ExtractedCommitment {
  text: string;
  dueDate: string;
  dueTime?: string;
  rawTime: string;
}

export interface CommitmentItem {
  createdDate: string;
  dueDate: string;
  dueTime?: string;
  doneDate?: string;
  threadId?: string;
  text: string;
  status: "open" | "done";
}

export interface CommitmentsDoc {
  open: CommitmentItem[];
  done: CommitmentItem[];
}

const HEDGE_OR_NON_PROMISE =
  /\b(?:if\s+you(?:'d|\s+would|\s+want|\s+like)|would\s+you\s+like|do\s+you\s+want|should\s+i|could\s+i|can\s+i|might|maybe|perhaps|possibly|i\s+could|i\s+can\b|you\s+should|you\s+could|you\s+can|kalau\s+(?:mau|kamu|anda)|mungkin|bisa\s+saja|sebaiknya|apakah\s+(?:mau|perlu)|mau\s+(?:saya|aku))\b/i;

const EN_PROMISE =
  /\b(?:i'll|i\s+will|i'm\s+going\s+to|i\s+am\s+going\s+to|i\s+promise(?:\s+to)?|i'll\s+make\s+sure\s+to)\s+(?:remind|check|follow\s*up|send|update|ping|get\s+back|notify|review|report|look\s+into|circle\s+back|message|email|draft|prepare|verify|monitor|watch|run|schedule|share|let\s+you\s+know|revisit|recheck|deliver|finish|complete)\b/i;

const ID_PROMISE =
  /\b(?:(?:saya|aku)\s+(?:akan|bakal|janji(?:\s+akan)?)|nanti\s+(?:saya|aku)\s+(?:akan\s+)?)\s*(?:ingatkan|mengingatkan|cek|mengecek|periksa|memeriksa|kirim|mengirim(?:kan)?|kabari|mengabari|follow\s*up|update|pantau|memantau|tinjau|meninjau|laporkan|melaporkan|hubungi|menghubungi|buatkan|siapkan|menyiapkan|verifikasi|selesaikan|menyelesaikan|bagikan|membagikan)\b/i;

const WEEKDAYS: Record<string, number> = {
  sunday: 0, sun: 0, minggu: 0, ahad: 0,
  monday: 1, mon: 1, senin: 1,
  tuesday: 2, tue: 2, tues: 2, selasa: 2,
  wednesday: 3, wed: 3, rabu: 3,
  thursday: 4, thu: 4, thurs: 4, kamis: 4,
  friday: 5, fri: 5, jumat: 5, "jum'at": 5,
  saturday: 6, sat: 6, sabtu: 6,
};

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, januari: 0,
  feb: 1, february: 1, februari: 1,
  mar: 2, march: 2, maret: 2,
  apr: 3, april: 3,
  may: 4, mei: 4,
  jun: 5, june: 5, juni: 5,
  jul: 6, july: 6, juli: 6,
  aug: 7, august: 7, agustus: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, oktober: 9,
  nov: 10, november: 10,
  dec: 11, december: 11, desember: 11,
};

function addDays(base: Date, days: number): Date {
  const next = new Date(base.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

function formatClock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function parseClock(sentence: string): { time: string; hour: number; minute: number; raw: string } | null {
  const en = /\b(?:at|by)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(sentence);
  if (en) {
    let hour = Number(en[1]);
    const minute = en[2] ? Number(en[2]) : 0;
    const meridiem = en[3]?.toLowerCase();
    if (meridiem === "pm" && hour < 12) hour += 12;
    if (meridiem === "am" && hour === 12) hour = 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { time: formatClock(hour, minute), hour, minute, raw: en[0] };
    }
  }
  const id = /\b(?:jam|pukul)\s+(\d{1,2})(?:[:.](\d{2}))?(?:\s*(pagi|siang|sore|malam|wib|wita|wit))?\b/i.exec(sentence);
  if (id) {
    let hour = Number(id[1]);
    const minute = id[2] ? Number(id[2]) : 0;
    const period = id[3]?.toLowerCase();
    if ((period === "sore" || period === "malam") && hour >= 1 && hour <= 11) hour += 12;
    if (period === "siang" && hour >= 1 && hour <= 5) hour += 12;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { time: formatClock(hour, minute), hour, minute, raw: id[0] };
    }
  }
  return null;
}

function resolveTimeExpression(sentence: string, now: Date): { dueDate: string; dueTime?: string; rawTime: string } | null {
  const clock = parseClock(sentence);

  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(sentence);
  if (iso) {
    const parsed = new Date(`${iso[1]}T00:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      return { dueDate: iso[1]!, ...(clock ? { dueTime: clock.time } : {}), rawTime: iso[0] };
    }
  }

  const dayAfter = /\b(?:day\s+after\s+tomorrow|lusa)\b/i.exec(sentence);
  if (dayAfter) {
    return { dueDate: memoryDate(addDays(now, 2)), ...(clock ? { dueTime: clock.time } : {}), rawTime: dayAfter[0] };
  }

  const tomorrow = /\b(?:tomorrow|besok)\b/i.exec(sentence);
  if (tomorrow) {
    return { dueDate: memoryDate(addDays(now, 1)), ...(clock ? { dueTime: clock.time } : {}), rawTime: tomorrow[0] };
  }

  const todayMatch = /\b(?:today|tonight|this\s+(?:afternoon|evening|morning)|hari\s+ini|malam\s+ini|sore\s+ini|siang\s+ini|pagi\s+ini)\b/i.exec(sentence);
  if (todayMatch) {
    return { dueDate: memoryDate(now), ...(clock ? { dueTime: clock.time } : {}), rawTime: todayMatch[0] };
  }

  const inDays = /\b(?:in\s+(\d{1,3})\s+days?|(\d{1,3})\s+hari\s+lagi)\b/i.exec(sentence);
  if (inDays) {
    const days = Number(inDays[1] ?? inDays[2]);
    if (days >= 1 && days <= 365) {
      return { dueDate: memoryDate(addDays(now, days)), ...(clock ? { dueTime: clock.time } : {}), rawTime: inDays[0] };
    }
  }

  const inHours = /\b(?:in\s+(\d{1,2})\s+hours?|(\d{1,2})\s+jam\s+lagi)\b/i.exec(sentence);
  if (inHours) {
    const hours = Number(inHours[1] ?? inHours[2]);
    if (hours >= 1 && hours <= 72) {
      const target = new Date(now.getTime() + hours * 60 * 60_000);
      return { dueDate: memoryDate(target), dueTime: formatClock(target.getHours(), target.getMinutes()), rawTime: inHours[0] };
    }
  }

  const nextWeek = /\b(?:next\s+week|minggu\s+depan|pekan\s+depan)\b/i.exec(sentence);
  if (nextWeek) {
    return { dueDate: memoryDate(addDays(now, 7)), ...(clock ? { dueTime: clock.time } : {}), rawTime: nextWeek[0] };
  }

  const monthFirst = /\b(jan(?:uary|uari)?|feb(?:ruary|ruari)?|mar(?:ch|et)?|apr(?:il)?|may|mei|jun(?:e|i)?|jul(?:y|i)?|aug(?:ust)?|agustus|sep(?:t|tember)?|oct(?:ober)?|oktober|nov(?:ember)?|dec(?:ember)?|desember)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i.exec(sentence);
  const dayFirst = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary|uari)?|feb(?:ruary|ruari)?|mar(?:ch|et)?|apr(?:il)?|may|mei|jun(?:e|i)?|jul(?:y|i)?|aug(?:ust)?|agustus|sep(?:t|tember)?|oct(?:ober)?|oktober|nov(?:ember)?|dec(?:ember)?|desember)\b/i.exec(sentence);
  if (monthFirst || dayFirst) {
    const monthName = (monthFirst ? monthFirst[1] : dayFirst![2])!.toLowerCase();
    const dayNum = Number(monthFirst ? monthFirst[2] : dayFirst![1]);
    const monthIdx = MONTHS[monthName];
    if (monthIdx !== undefined && dayNum >= 1 && dayNum <= 31) {
      let year = now.getFullYear();
      let candidate = new Date(year, monthIdx, dayNum);
      if (memoryDate(candidate) < memoryDate(now)) {
        year += 1;
        candidate = new Date(year, monthIdx, dayNum);
      }
      if (candidate.getMonth() === monthIdx) {
        return { dueDate: memoryDate(candidate), ...(clock ? { dueTime: clock.time } : {}), rawTime: (monthFirst ?? dayFirst)![0] };
      }
    }
  }

  const weekday =
    /\b(?:(?:on|by|next|this|hari)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu)(?:\s+(?:depan|ini))?\b/i.exec(sentence);
  if (weekday) {
    const targetDay = WEEKDAYS[weekday[1]!.toLowerCase()];
    if (targetDay !== undefined) {
      let diff = (targetDay - now.getDay() + 7) % 7;
      if (diff === 0 || /\b(?:next|depan)\b/i.test(weekday[0])) diff = diff === 0 ? 7 : diff;
      return { dueDate: memoryDate(addDays(now, diff)), ...(clock ? { dueTime: clock.time } : {}), rawTime: weekday[0] };
    }
  }

  if (clock) {
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const targetMinutes = clock.hour * 60 + clock.minute;
    const targetDate = targetMinutes > nowMinutes ? now : addDays(now, 1);
    return { dueDate: memoryDate(targetDate), dueTime: clock.time, rawTime: clock.raw };
  }

  return null;
}

function splitSentences(text: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    for (const part of trimmed.split(/(?<=[.!?])\s+/)) {
      const clean = part.replace(/\s+/g, " ").trim();
      if (clean) out.push(clean);
    }
  }
  return out;
}

export function extractCommitments(replyText: string, now: Date = new Date()): ExtractedCommitment[] {
  if (!replyText.trim()) return [];
  const results: ExtractedCommitment[] = [];
  const seen = new Set<string>();
  for (const sentence of splitSentences(replyText)) {
    if (sentence.endsWith("?")) continue;
    if (HEDGE_OR_NON_PROMISE.test(sentence)) continue;
    if (!EN_PROMISE.test(sentence) && !ID_PROMISE.test(sentence)) continue;
    const when = resolveTimeExpression(sentence, now);
    if (!when) continue;
    if (detectMemoryInjection(sentence)) continue;
    const text = sentence.slice(0, 240);
    const key = `${when.dueDate}|${text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ text, dueDate: when.dueDate, ...(when.dueTime ? { dueTime: when.dueTime } : {}), rawTime: when.rawTime });
  }
  return results;
}

const COMPLETION_CUE =
  /\b(?:done|completed|finished|all\s+set|checked|sent|reminded|updated|reviewed|verified|shared|prepared|here(?:'s| is)\s+the\s+(?:update|report|check|reminder|summary)|as\s+promised|following\s+up|sudah\s+(?:saya\s+|aku\s+)?(?:cek|periksa|kirim|kirimkan|ingatkan|update|selesai|selesaikan|lakukan|siapkan|bagikan|verifikasi|kabari)|selesai|beres|sudah\s+selesai|sesuai\s+janji)\b/i;

const COMPLETION_NEGATED =
  /\b(?:not\s+done|not\s+yet|haven't|hasn't|didn't|couldn't|unable\s+to|still\s+pending|belum\s+(?:selesai|sempat|bisa|cek|periksa|kirim|ingatkan))\b/i;

const DONE_STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "will", "tomorrow", "today", "next", "week", "hour", "hours",
  "remind", "check", "follow", "send", "update", "done", "completed", "finished", "checked", "sent", "reminded",
  "you", "your", "about", "into", "back", "sure", "make", "promised",
  "saya", "aku", "akan", "besok", "hari", "ini", "jam", "pukul", "sudah", "selesai", "cek", "kirim", "ingatkan",
  "yang", "dan", "untuk", "dengan", "pada", "dari", "nanti", "lagi", "depan", "sesuai", "janji",
]);

function commitmentTokens(text: string): string[] {
  const words = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => word.length >= 3 && !DONE_STOPWORDS.has(word)))];
}

export function detectCompletedCommitments(
  replyText: string,
  openItems: readonly CommitmentItem[],
  threadId: string,
): CommitmentItem[] {
  const threadOpen = openItems.filter((item) => item.status === "open" && item.threadId === threadId);
  if (!threadOpen.length || !replyText.trim()) return [];
  if (!COMPLETION_CUE.test(replyText) || COMPLETION_NEGATED.test(replyText)) return [];
  // Do not mark an item done if the reply is only making a new future promise without reporting completion.
  const sentences = splitSentences(replyText);
  const reportingSentences = sentences.filter((s) => COMPLETION_CUE.test(s) && !COMPLETION_NEGATED.test(s) && !EN_PROMISE.test(s) && !ID_PROMISE.test(s));
  if (!reportingSentences.length) return [];

  const reportText = reportingSentences.join(" ");
  const reportTerms = new Set(commitmentTokens(reportText));
  const explicitAll = /\b(?:as\s+promised|all\s+done|sesuai\s+janji|semua\s+sudah\s+selesai|sudah\s+beres)\b/i.test(reportText);
  if (threadOpen.length === 1 && explicitAll) return [threadOpen[0]!];

  const matched = threadOpen.filter((item) => {
    const itemTerms = commitmentTokens(item.text);
    if (!itemTerms.length) return explicitAll || threadOpen.length === 1;
    return itemTerms.some((term) => reportTerms.has(term));
  });
  if (matched.length) return matched;
  if (threadOpen.length === 1) return [threadOpen[0]!];
  return [];
}

const COMMITMENT_LINE =
  /^- (\d{4}-\d{2}-\d{2}) · due (\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?(?: · done (\d{4}-\d{2}-\d{2}))?(?: · \[thread:([^\]]+)\])? · (.*)$/;

export function parseCommitmentsFile(markdown: string): CommitmentsDoc {
  const open: CommitmentItem[] = [];
  const done: CommitmentItem[] = [];
  let section: "open" | "done" | null = null;
  for (const raw of markdown.split("\n")) {
    const trimmed = raw.trim();
    if (/^##\s+Open\b/i.test(trimmed)) {
      section = "open";
      continue;
    }
    if (/^##\s+Done\b/i.test(trimmed)) {
      section = "done";
      continue;
    }
    if (trimmed.startsWith("## ")) {
      section = null;
      continue;
    }
    if (!section) continue;
    const m = COMMITMENT_LINE.exec(trimmed);
    if (!m) continue;
    const item: CommitmentItem = {
      createdDate: m[1]!,
      dueDate: m[2]!,
      ...(m[3] ? { dueTime: m[3] } : {}),
      ...(m[4] ? { doneDate: m[4] } : {}),
      ...(m[5] ? { threadId: m[5] } : {}),
      text: m[6]!.trim(),
      status: section,
    };
    if (section === "open") open.push(item);
    else done.push(item);
  }
  return { open, done };
}

function formatCommitmentLine(item: CommitmentItem): string {
  const due = item.dueTime ? `${item.dueDate} ${item.dueTime}` : item.dueDate;
  const done = item.status === "done" && item.doneDate ? ` · done ${item.doneDate}` : "";
  const thread = item.threadId ? ` · [thread:${item.threadId}]` : "";
  return `- ${item.createdDate} · due ${due}${done}${thread} · ${item.text.replace(/\s+/g, " ").trim()}`;
}

export function renderCommitmentsFile(doc: CommitmentsDoc): string {
  const lines = [
    "---",
    "title: Commitments",
    "aliases: [promises, follow-ups, reminders]",
    "---",
    "",
    "## Open",
    ...doc.open.map(formatCommitmentLine),
    "",
    "## Done",
    ...doc.done.map(formatCommitmentLine),
    "",
  ];
  return lines.join("\n");
}

function commitmentKey(item: Pick<CommitmentItem, "threadId" | "dueDate" | "text">): string {
  return `${item.threadId ?? ""}|${item.dueDate}|${item.text.toLowerCase().replace(/\s+/g, " ").trim()}`;
}

export function applyReplyToCommitments(
  doc: CommitmentsDoc,
  replyText: string,
  threadId: string,
  now: Date = new Date(),
): { doc: CommitmentsDoc; added: number; completed: number } {
  const today = memoryDate(now);
  const completedItems = new Set(detectCompletedCommitments(replyText, doc.open, threadId));
  const nextOpen: CommitmentItem[] = [];
  const nextDone: CommitmentItem[] = [...doc.done];
  for (const item of doc.open) {
    if (completedItems.has(item)) {
      nextDone.push({ ...item, status: "done", doneDate: today });
    } else {
      nextOpen.push(item);
    }
  }
  const existingKeys = new Set([...nextOpen, ...nextDone].map(commitmentKey));
  const extracted = extractCommitments(replyText, now);
  let added = 0;
  for (const promise of extracted) {
    const item: CommitmentItem = {
      createdDate: today,
      dueDate: promise.dueDate,
      ...(promise.dueTime ? { dueTime: promise.dueTime } : {}),
      threadId,
      text: promise.text,
      status: "open",
    };
    const key = commitmentKey(item);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    nextOpen.push(item);
    added += 1;
  }
  return { doc: { open: nextOpen, done: nextDone }, added, completed: completedItems.size };
}

export function observeBotCommitments(
  botId: string,
  threadId: string,
  replyText: string,
  now: Date = new Date(),
): { added: number; completed: number } {
  if (!replyText.trim()) return { added: 0, completed: 0 };
  const before = readMemoryTopic(botId, COMMITMENTS_TOPIC);
  const doc = before ? parseCommitmentsFile(before) : { open: [], done: [] };
  const updated = applyReplyToCommitments(doc, replyText, threadId, now);
  if (!updated.added && !updated.completed) return { added: 0, completed: 0 };
  const after = renderCommitmentsFile(updated.doc);
  writeMemoryTopic(botId, COMMITMENTS_TOPIC, after);
  recordMemoryChange(botId, { path: COMMITMENTS_PATH, actor: "bot", via: "commitments", threadId, before, after });
  return { added: updated.added, completed: updated.completed };
}

export interface CommitmentBriefSource {
  bots: readonly { id: string; name: string; hidden?: boolean; memoryEnabled?: boolean }[];
  taskByThread(botId: string, threadId: string): unknown;
}

export function briefCommitmentsForBots(source: CommitmentBriefSource, today: string): BriefRow[] {
  const rows: Array<{ rank: number; dueDate: string; row: BriefRow }> = [];
  for (const bot of source.bots) {
    if (bot.hidden || bot.memoryEnabled === false) continue;
    const raw = readMemoryTopic(bot.id, COMMITMENTS_TOPIC);
    if (!raw) continue;
    const { open } = parseCommitmentsFile(raw);
    for (const item of open) {
      const statusRank = item.dueDate < today ? 0 : item.dueDate === today ? 1 : 2;
      const dueLabel =
        item.dueDate < today
          ? `Overdue · due ${item.dueDate}${item.dueTime ? ` ${item.dueTime}` : ""}`
          : item.dueDate === today
            ? `Due today${item.dueTime ? ` ${item.dueTime}` : ""}`
            : `Due ${item.dueDate}${item.dueTime ? ` ${item.dueTime}` : ""}`;
      const canOpen = Boolean(item.threadId && source.taskByThread(bot.id, item.threadId));
      rows.push({
        rank: statusRank,
        dueDate: item.dueDate,
        row: {
          text: item.text,
          note: `${dueLabel} · ${bot.name}`,
          ...(canOpen ? { open: { botId: bot.id, threadId: item.threadId! } } : {}),
        },
      });
    }
  }
  rows.sort((a, b) => a.rank - b.rank || a.dueDate.localeCompare(b.dueDate));
  return rows.map((entry) => entry.row);
}
