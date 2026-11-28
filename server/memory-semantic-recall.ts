import type { DatabaseSync } from "node:sqlite";

import { backgroundVectorIndexer, defaultMemoryEmbedder } from "./memory-embedder.ts";
import { searchMemoryVectors, type TextEmbedder } from "./memory-vectors.ts";
import {
  buildRecall,
  conversationPassages,
  memoryPassages,
  recallQuery,
  renderRecall,
  topicPassages,
  type RecallInput,
  type RecallPassage,
  type RecallResult,
} from "./recall.ts";

export const SEMANTIC_MIN_COSINE = 0.6;
export const SEMANTIC_RRF_K = 60;
export const SEMANTIC_MAX_RESULTS = 14;

export function fuseReciprocalRank<T>(
  lists: readonly (readonly T[])[],
  keyOf: (item: T) => string,
  opts: { k?: number; limit?: number } = {},
): T[] {
  const k = opts.k ?? SEMANTIC_RRF_K;
  const limit = opts.limit ?? SEMANTIC_MAX_RESULTS;
  const entries = new Map<string, { item: T; score: number; order: number }>();
  let order = 0;

  for (const list of lists) {
    const seenInList = new Set<string>();
    let rank = 0;
    for (const item of list) {
      const key = keyOf(item);
      if (seenInList.has(key)) continue;
      seenInList.add(key);
      rank += 1;
      const contrib = 1 / (k + rank);
      const existing = entries.get(key);
      if (existing) {
        existing.score += contrib;
      } else {
        entries.set(key, { item, score: contrib, order: order++ });
      }
    }
  }

  return [...entries.values()]
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((entry) => entry.item);
}

function normalizeSnippet(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function keywordMemoryCandidates(memoryIds: readonly string[], query: string): RecallPassage[] {
  const topics = memoryIds.flatMap((id) => topicPassages(id, query));
  const matches = memoryIds.flatMap((id) => memoryPassages(id, query));
  const named = topics.map((topic) => matches.find((match) => match.label === topic.label) ?? topic);
  const namedFiles = new Set(named.map((passage) => passage.label));
  return [...named, ...matches.filter((passage) => !namedFiles.has(passage.label))].slice(0, SEMANTIC_MAX_RESULTS);
}

export interface SemanticRecallOptions {
  semanticEnabled?: boolean;
  embedder?: TextEmbedder | null;
  minCosine?: number;
  k?: number;
  maxResults?: number;
  database?: DatabaseSync;
  scheduleBackgroundIndex?: boolean;
}

export async function buildSemanticRecall(
  input: RecallInput,
  opts: SemanticRecallOptions = {},
): Promise<RecallResult | null> {
  if (opts.semanticEnabled === false) return buildRecall(input);

  const query = recallQuery(input.message);
  if (!query) return null;

  const memoryIds = input.memoryIds?.length ? input.memoryIds : [input.botId];
  const embedder = opts.embedder !== undefined ? opts.embedder : defaultMemoryEmbedder();

  if (opts.scheduleBackgroundIndex !== false && embedder) {
    for (const id of memoryIds) {
      try {
        backgroundVectorIndexer.scheduleBot(id, { database: opts.database });
      } catch {
      }
    }
  }

  if (!embedder || !embedder.ready()) {
    embedder?.ensureModel?.();
    return buildRecall(input);
  }

  let queryVector: Float32Array | undefined;
  try {
    const vectors = await embedder.embed([query]);
    queryVector = vectors[0];
  } catch {
    return buildRecall(input);
  }
  if (!queryVector) return buildRecall(input);

  const maxResults = opts.maxResults ?? SEMANTIC_MAX_RESULTS;
  const keywordMemory = keywordMemoryCandidates(memoryIds, query);
  const vectorHits = searchMemoryVectors(memoryIds, queryVector, {
    minCosine: opts.minCosine ?? SEMANTIC_MIN_COSINE,
    limit: maxResults,
    database: opts.database,
  });

  const vectorMemory: RecallPassage[] = vectorHits.map((hit) => ({
    source: "memory",
    label: hit.path,
    at: hit.at,
    snippet: hit.text,
  }));

  const conversations = conversationPassages(input, query);

  if (!vectorMemory.length && !keywordMemory.length && !conversations.length) return null;

  // Map a vector entry onto its matching keyword passage key when the file-level FTS snippet already contains it,
  // so dual keyword+vector matches receive summed RRF scores.
  const keywordKeysByLabel = new Map<string, Array<{ key: string; norm: string }>>();
  const keyOfKeyword = (passage: RecallPassage): string => {
    const norm = normalizeSnippet(passage.snippet);
    const key = `${passage.source}|${passage.label}|${norm.slice(0, 120)}`;
    const list = keywordKeysByLabel.get(passage.label) ?? [];
    list.push({ key, norm });
    keywordKeysByLabel.set(passage.label, list);
    return key;
  };
  const resolvedKeywordKeys = new WeakMap<RecallPassage, string>();
  for (const p of keywordMemory) resolvedKeywordKeys.set(p, keyOfKeyword(p));

  const passageKey = (passage: RecallPassage): string => {
    const preset = resolvedKeywordKeys.get(passage);
    if (preset) return preset;
    const norm = normalizeSnippet(passage.snippet);
    const sameFile = keywordKeysByLabel.get(passage.label);
    if (sameFile) {
      const overlap = sameFile.find((entry) => entry.norm.includes(norm) || norm.includes(entry.norm));
      if (overlap) return overlap.key;
    }
    return `${passage.source}|${passage.label}|${norm.slice(0, 120)}`;
  };

  const memoryBudget = Math.max(1, maxResults - conversations.length);
  const fusedMemory = fuseReciprocalRank([keywordMemory, vectorMemory], passageKey, {
    k: opts.k ?? SEMANTIC_RRF_K,
    limit: memoryBudget,
  });

  return renderRecall([...fusedMemory, ...conversations].slice(0, maxResults));
}
