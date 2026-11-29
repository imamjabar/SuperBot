import { createHash } from "node:crypto";
import { isExpired, parseMemoryEntries, withoutExpired, withoutSuperseded } from "./memory-entries.js";
import { topicBody } from "./memory-topics.js";
import { messageDb } from "./message-db.js";
import { isMemorySeed, memoryDate, memoryFilesOnDisk, readMemoryText, workspaceDir } from "./workspace.js";
import { join } from "node:path";
export const VECTOR_DIMS = 384;
export const VECTOR_BATCH_SIZE = 16;
const BACKGROUND_DELAY_MS = 50;
export function l2Normalize(vec) {
    let sum = 0;
    for (let i = 0; i < vec.length; i += 1)
        sum += vec[i] * vec[i];
    const norm = Math.sqrt(sum);
    const out = new Float32Array(vec.length);
    if (norm === 0 || !Number.isFinite(norm))
        return out;
    for (let i = 0; i < vec.length; i += 1)
        out[i] = vec[i] / norm;
    return out;
}
export function cosineSimilarity(a, b) {
    const len = Math.min(a.length, b.length);
    if (len === 0)
        return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < len; i += 1) {
        const va = a[i];
        const vb = b[i];
        dot += va * vb;
        normA += va * va;
        normB += vb * vb;
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 || !Number.isFinite(denom) ? 0 : dot / denom;
}
export function encodeVector(vec) {
    return new Uint8Array(vec.buffer.slice(vec.byteOffset, vec.byteOffset + vec.byteLength));
}
export function decodeVector(blob) {
    const copy = new Uint8Array(blob.byteLength);
    copy.set(blob);
    return new Float32Array(copy.buffer);
}
export function entryTextHash(text) {
    return createHash("sha256").update(text, "utf8").digest("hex");
}
function isEmbeddablePath(path) {
    return path !== "memory/archive.md" && !path.startsWith("memory/log/");
}
export function isRecallableVectorPath(path) {
    return path !== "MEMORY.md" && isEmbeddablePath(path);
}
export function extractIndexableEntries(path, rawText, mtimeMs, today) {
    if (!isEmbeddablePath(path))
        return [];
    if (path === "MEMORY.md" && isMemorySeed(rawText))
        return [];
    const cleaned = withoutSuperseded(withoutExpired(rawText, today).text);
    const dated = parseMemoryEntries(cleaned);
    const datedLines = new Set();
    const rawBodies = [];
    for (const entry of dated) {
        for (let i = entry.line; i < entry.end; i += 1)
            datedLines.add(i);
        if (entry.struck || isExpired(entry, today))
            continue;
        if (entry.body.trim())
            rawBodies.push(entry.body.trim());
    }
    const withoutDated = cleaned
        .split("\n")
        .filter((_, index) => !datedLines.has(index))
        .join("\n");
    const bodyOnly = topicBody(withoutDated);
    let inFence = false;
    for (const line of bodyOnly.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("```")) {
            inFence = !inFence;
            continue;
        }
        if (inFence || !trimmed || trimmed.startsWith("#"))
            continue;
        const text = trimmed.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim();
        if (text.length >= 4)
            rawBodies.push(text);
    }
    const seenId = new Map();
    const out = [];
    const at = Math.trunc(mtimeMs);
    for (const text of rawBodies) {
        const hash = entryTextHash(text);
        const base = `${path}#${hash.slice(0, 16)}`;
        const count = (seenId.get(base) ?? 0) + 1;
        seenId.set(base, count);
        const entryId = count === 1 ? base : `${base}#${count}`;
        out.push({ entryId, path, text, textHash: hash, at });
    }
    return out;
}
export function listVectorHashes(botId, database = messageDb()) {
    const rows = database
        .prepare("SELECT entry_id, path, text_hash FROM memory_vectors WHERE bot_id = ?")
        .all(botId);
    return new Map(rows.map((row) => [row.entry_id, { path: row.path, textHash: row.text_hash }]));
}
export function upsertMemoryVector(botId, entry, vector, database = messageDb(), now = Date.now()) {
    database
        .prepare("INSERT INTO memory_vectors (bot_id, entry_id, path, text, text_hash, at, vector, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(bot_id, entry_id) DO UPDATE SET path = excluded.path, text = excluded.text, " +
        "text_hash = excluded.text_hash, at = excluded.at, vector = excluded.vector, updated_at = excluded.updated_at")
        .run(botId, entry.entryId, entry.path, entry.text, entry.textHash, entry.at, encodeVector(vector), now);
}
export function deleteVectorEntries(botId, entryIds, database = messageDb()) {
    if (!entryIds.length)
        return;
    const stmt = database.prepare("DELETE FROM memory_vectors WHERE bot_id = ? AND entry_id = ?");
    for (const id of entryIds)
        stmt.run(botId, id);
}
export function deleteBotMemoryVectors(botId, database = messageDb()) {
    database.prepare("DELETE FROM memory_vectors WHERE bot_id = ?").run(botId);
}
export function readStoredVectorsForBot(botId, opts = {}) {
    const database = opts.database ?? messageDb();
    const rows = (opts.path
        ? database
            .prepare("SELECT bot_id, entry_id, path, text, text_hash, at, vector, updated_at FROM memory_vectors WHERE bot_id = ? AND path = ?")
            .all(botId, opts.path)
        : database
            .prepare("SELECT bot_id, entry_id, path, text, text_hash, at, vector, updated_at FROM memory_vectors WHERE bot_id = ?")
            .all(botId));
    return rows
        .filter((row) => !opts.recallOnly || isRecallableVectorPath(row.path))
        .map((row) => ({
        botId: row.bot_id,
        entryId: row.entry_id,
        path: row.path,
        text: row.text,
        textHash: row.text_hash,
        at: row.at,
        vector: decodeVector(row.vector),
        updatedAt: row.updated_at,
    }));
}
export function searchMemoryVectors(botIds, queryVector, opts = {}) {
    const minCosine = opts.minCosine ?? 0.6;
    const limit = opts.limit ?? 14;
    const hits = [];
    for (const botId of botIds) {
        for (const row of readStoredVectorsForBot(botId, { recallOnly: true, database: opts.database })) {
            const cosine = cosineSimilarity(queryVector, row.vector);
            if (cosine >= minCosine) {
                hits.push({
                    botId: row.botId,
                    entryId: row.entryId,
                    path: row.path,
                    text: row.text,
                    at: row.at,
                    cosine,
                });
            }
        }
    }
    hits.sort((a, b) => b.cosine - a.cosine || b.at - a.at);
    return hits.slice(0, limit);
}
export function diffBotEntries(botId, opts = {}) {
    const today = opts.today ?? memoryDate();
    const database = opts.database ?? messageDb();
    const existing = listVectorHashes(botId, database);
    const liveIds = new Set();
    const missing = [];
    const root = workspaceDir(botId);
    for (const file of memoryFilesOnDisk(botId)) {
        if (!isEmbeddablePath(file.path))
            continue;
        let raw;
        try {
            raw = readMemoryText(join(root, file.path));
        }
        catch {
            continue;
        }
        for (const entry of extractIndexableEntries(file.path, raw, file.mtimeMs, today)) {
            liveIds.add(entry.entryId);
            const stored = existing.get(entry.entryId);
            if (!stored || stored.textHash !== entry.textHash || stored.path !== entry.path) {
                missing.push(entry);
            }
        }
    }
    const staleIds = [];
    for (const id of existing.keys()) {
        if (!liveIds.has(id))
            staleIds.push(id);
    }
    return { staleIds, missing };
}
export async function syncMemoryVectors(botId, embedder, opts = {}) {
    const database = opts.database ?? messageDb();
    const { staleIds, missing } = diffBotEntries(botId, { today: opts.today, database });
    deleteVectorEntries(botId, staleIds, database);
    if (!missing.length || !embedder.ready())
        return { embedded: 0, pruned: staleIds.length };
    const batchSize = opts.batchSize ?? VECTOR_BATCH_SIZE;
    let embedded = 0;
    for (let i = 0; i < missing.length; i += batchSize) {
        const batch = missing.slice(i, i + batchSize);
        const vectors = await embedder.embed(batch.map((entry) => entry.text));
        const now = Date.now();
        for (let j = 0; j < batch.length; j += 1) {
            const vec = vectors[j];
            if (!vec)
                continue;
            upsertMemoryVector(botId, batch[j], vec, database, now);
            embedded += 1;
        }
    }
    return { embedded, pruned: staleIds.length };
}
export class BackgroundVectorIndexer {
    queue = new Map();
    timer = null;
    running = false;
    getEmbedder;
    delayMs;
    batchSize;
    constructor(getEmbedder, opts = {}) {
        this.getEmbedder = getEmbedder;
        this.delayMs = opts.delayMs ?? BACKGROUND_DELAY_MS;
        this.batchSize = opts.batchSize ?? VECTOR_BATCH_SIZE;
    }
    scheduleBot(botId, opts = {}) {
        const embedder = this.getEmbedder();
        if (!embedder)
            return 0;
        const database = opts.database ?? messageDb();
        const { staleIds, missing } = diffBotEntries(botId, { today: opts.today, database });
        deleteVectorEntries(botId, staleIds, database);
        if (!missing.length)
            return 0;
        embedder.ensureModel?.();
        for (const entry of missing) {
            this.queue.set(`${botId}\u0000${entry.entryId}`, { botId, entry });
        }
        this.kick();
        return missing.length;
    }
    kick() {
        if (this.running || this.timer || !this.queue.size)
            return;
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.drain();
        }, this.delayMs);
        this.timer.unref?.();
    }
    async drain() {
        if (this.running || !this.queue.size)
            return;
        const embedder = this.getEmbedder();
        if (!embedder || !embedder.ready())
            return;
        this.running = true;
        try {
            const batch = [];
            for (const [key, job] of this.queue) {
                this.queue.delete(key);
                batch.push(job);
                if (batch.length >= this.batchSize)
                    break;
            }
            if (!batch.length)
                return;
            const vectors = await embedder.embed(batch.map((job) => job.entry.text));
            const database = messageDb();
            const now = Date.now();
            for (let i = 0; i < batch.length; i += 1) {
                const vec = vectors[i];
                if (!vec)
                    continue;
                upsertMemoryVector(batch[i].botId, batch[i].entry, vec, database, now);
            }
        }
        catch {
            // Background indexing is best-effort; keyword recall remains active.
        }
        finally {
            this.running = false;
            if (this.queue.size)
                this.kick();
        }
    }
    pendingCount() {
        return this.queue.size;
    }
    stop() {
        if (this.timer)
            clearTimeout(this.timer);
        this.timer = null;
        this.queue.clear();
    }
}
