import { DATA_DIR } from "./config.js";
import { appendDecision } from "./decision-log.js";
import { isExpired, parseMemoryEntries } from "./memory-entries.js";
import { recordMemoryChange } from "./memory-journal.js";
import { cosineSimilarity } from "./memory-vectors.js";
import { ARCHIVE_TOPIC, listMemoryTopics, readMemoryText, workspaceDir, writeMemoryFile, writeMemoryTopic } from "./workspace.js";
import { join } from "node:path";
export const NEAR_DUPE_COSINE = 0.95;
export const NEAR_DUPE_MAX_MERGES = 50;
const NEGATION_WORDS = new Set([
    // English
    "not", "never", "no", "none", "nothing", "neither", "nor", "without",
    "don't", "doesn't", "didn't", "won't", "wouldn't", "can't", "cannot", "couldn't",
    "shouldn't", "isn't", "aren't", "wasn't", "weren't", "haven't", "hasn't", "hadn't",
    "dont", "doesnt", "didnt", "wont", "cant", "couldnt", "shouldnt", "isnt", "arent", "wasnt", "werent",
    // Indonesian
    "tidak", "tak", "bukan", "jangan", "belum", "tanpa", "tiada", "gak", "ga", "nggak", "enggak",
]);
const COMMON_SENTENCE_STARTERS = new Set([
    "The", "A", "An", "I", "We", "They", "He", "She", "It", "This", "That", "These", "Those",
    "My", "Our", "Your", "His", "Her", "Their", "User", "Person", "Always", "Never", "Do", "Don't",
    "Prefer", "Prefers", "Like", "Likes", "Use", "Uses", "Work", "Works", "Live", "Lives", "Want", "Wants",
    "Keep", "Send", "Check", "Make", "Avoid", "Never", "No", "Not", "Meeting", "Project", "Team", "Client",
    "Note", "Fact", "Rule", "Reminder", "Schedule", "Weekly", "Daily", "Monthly",
    "Saya", "Aku", "Kamu", "Anda", "Dia", "Mereka", "Kita", "Kami", "Orang", "Pengguna",
    "Selalu", "Jangan", "Tidak", "Bukan", "Setiap", "Harus", "Bisa", "Suka", "Pakai", "Jadwal", "Rapat", "Catatan",
]);
const SELF_PRONOUNS = new Set(["I", "I'm", "I'll", "I've", "I'd"]);
function extractNumbers(text) {
    const matches = text.normalize("NFKC").match(/(?<![\p{L}\p{N}_])[-+]?\d+(?:[.,]\d+)?%?/gu) ?? [];
    return matches.map((m) => m.replace(/^\+/, "")).sort();
}
function extractNegations(text) {
    const words = text.normalize("NFKC").toLowerCase().replace(/[’']/g, "'").match(/[\p{L}]+(?:'[\p{L}]+)?/gu) ?? [];
    const found = new Set();
    for (const word of words) {
        if (NEGATION_WORDS.has(word))
            found.add(word);
    }
    return [...found].sort();
}
function extractProperNames(text, otherLowerWords) {
    const normalized = text.normalize("NFKC");
    const found = new Set();
    const regex = /\b([A-Z][\p{L}\p{N}'-]*)\b/gu;
    let match;
    while ((match = regex.exec(normalized)) !== null) {
        const word = match[1];
        if (SELF_PRONOUNS.has(word))
            continue;
        const before = normalized.slice(0, match.index);
        const atSentenceStart = before.trim().length === 0 || /(?:[.!?:;—–-]\s*)$/.test(before);
        const isAllCapsAcronym = /^[A-Z]{2,}$/.test(word);
        if (atSentenceStart && !isAllCapsAcronym) {
            if (COMMON_SENTENCE_STARTERS.has(word) || otherLowerWords.has(word.toLowerCase()))
                continue;
        }
        if (word.length < 2)
            continue;
        found.add(word.toLowerCase());
    }
    return [...found].sort();
}
function lowerWordsOf(text) {
    const words = text.normalize("NFKC").match(/\b[a-z][\p{L}\p{N}'-]*\b/gu) ?? [];
    return new Set(words);
}
function sameList(a, b) {
    if (a.length !== b.length)
        return false;
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i])
            return false;
    }
    return true;
}
export function mergeGuardReason(a, b) {
    if (!sameList(extractNumbers(a), extractNumbers(b)))
        return "numbers";
    if (!sameList(extractNegations(a), extractNegations(b)))
        return "negation";
    if (!sameList(extractProperNames(a, lowerWordsOf(b)), extractProperNames(b, lowerWordsOf(a))))
        return "proper-names";
    return null;
}
function isNewer(a, b) {
    if (a.date !== b.date)
        return a.date > b.date;
    return a.line > b.line;
}
export function planNearDuplicateMerges(entries, vectors, opts = {}) {
    const minCosine = opts.minCosine ?? NEAR_DUPE_COSINE;
    const maxMerges = opts.maxMerges ?? NEAR_DUPE_MAX_MERGES;
    if (entries.length < 2 || vectors.length !== entries.length || maxMerges <= 0)
        return [];
    const candidates = [];
    for (let i = 0; i < entries.length; i += 1) {
        const vi = vectors[i];
        if (!vi)
            continue;
        for (let j = i + 1; j < entries.length; j += 1) {
            const vj = vectors[j];
            if (!vj)
                continue;
            const cosine = cosineSimilarity(vi, vj);
            if (cosine < minCosine)
                continue;
            if (mergeGuardReason(entries[i].body, entries[j].body) !== null)
                continue;
            candidates.push({ i, j, cosine });
        }
    }
    candidates.sort((a, b) => b.cosine - a.cosine || a.i - b.i || a.j - b.j);
    const struckLines = new Set();
    const merges = [];
    for (const pair of candidates) {
        if (merges.length >= maxMerges)
            break;
        const a = entries[pair.i];
        const b = entries[pair.j];
        if (struckLines.has(a.line) || struckLines.has(b.line))
            continue;
        const [winner, loser] = isNewer(a, b) ? [a, b] : [b, a];
        struckLines.add(loser.line);
        merges.push({ winner, loser, cosine: pair.cosine });
    }
    return merges;
}
export function applyNearDuplicateMerges(text, merges, today) {
    if (!merges.length)
        return { text, merged: [] };
    const lines = text.split("\n");
    const applied = [];
    for (const merge of merges) {
        const { loser } = merge;
        if (loser.line < 0 || loser.line >= lines.length)
            continue;
        lines[loser.line] = `${loser.prefix}~~${loser.body}~~ · superseded ${today}`;
        applied.push(merge);
    }
    return { text: lines.join("\n"), merged: applied };
}
export async function runNearDuplicatePass(input) {
    const { botId, botName, today, embedder } = input;
    if (!embedder || !embedder.ready())
        return { merges: 0, files: [] };
    const writing = input.writing ?? ((_id, write) => write());
    const dataDir = input.dataDir ?? DATA_DIR;
    let remaining = input.maxMerges ?? NEAR_DUPE_MAX_MERGES;
    let totalMerges = 0;
    const touchedFiles = [];
    const targets = [
        { path: "MEMORY.md" },
        ...listMemoryTopics(botId)
            .filter((topic) => topic.name !== ARCHIVE_TOPIC && topic.name !== "commitments.md")
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((topic) => ({ path: `memory/${topic.name}`, topicName: topic.name })),
    ];
    for (const target of targets) {
        if (remaining <= 0)
            break;
        let before;
        try {
            before = readMemoryText(join(workspaceDir(botId), target.path));
        }
        catch {
            continue;
        }
        const live = parseMemoryEntries(before).filter((entry) => !entry.struck && !isExpired(entry, today));
        if (live.length < 2)
            continue;
        let vectors;
        try {
            vectors = await embedder.embed(live.map((entry) => entry.body));
        }
        catch {
            continue;
        }
        if (vectors.length !== live.length)
            continue;
        let current;
        try {
            current = readMemoryText(join(workspaceDir(botId), target.path));
        }
        catch {
            continue;
        }
        if (current !== before)
            continue;
        const merges = planNearDuplicateMerges(live, vectors, { maxMerges: remaining });
        if (!merges.length)
            continue;
        const { text: after, merged } = applyNearDuplicateMerges(before, merges, today);
        if (!merged.length)
            continue;
        writing(botId, () => {
            if (target.topicName)
                writeMemoryTopic(botId, target.topicName, after);
            else
                writeMemoryFile(botId, after);
        });
        recordMemoryChange(botId, { path: target.path, actor: "upkeep", via: "tidy", before, after });
        for (const item of merged) {
            appendDecision(dataDir, {
                threadId: "memory-upkeep",
                botId,
                botName,
                tool: "memory_dedupe",
                summary: `Merged near-duplicate in ${target.path} (cosine=${item.cosine.toFixed(3)}): struck "${item.loser.body.slice(0, 60)}" for "${item.winner.body.slice(0, 60)}"`,
                decision: "auto-approved",
                source: "memory-dedupe",
                rule: "near-duplicate-merge",
            });
        }
        totalMerges += merged.length;
        remaining -= merged.length;
        touchedFiles.push(target.path);
    }
    return { merges: totalMerges, files: touchedFiles };
}
