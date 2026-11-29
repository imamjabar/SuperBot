import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import * as ort from "onnxruntime-web";
import { MAX_SEQUENCE_LENGTH, WordPieceTokenizer } from "./wordpiece.js";
const DEFAULT_IDLE_EXIT_MS = 60_000;
const config = workerData;
const idleExitMs = config.idleExitMs ?? DEFAULT_IDLE_EXIT_MS;
let tokenizer = null;
let session = null;
let idleTimer = null;
function clearIdleTimer() {
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
}
function scheduleIdleExit() {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
        void shutdown();
    }, idleExitMs);
}
async function shutdown() {
    clearIdleTimer();
    const active = session;
    session = null;
    try {
        await active?.release();
    }
    catch {
    }
    process.exit(0);
}
async function ensureReady() {
    if (!tokenizer) {
        tokenizer = WordPieceTokenizer.fromVocabText(readFileSync(config.vocabPath, "utf8"));
    }
    if (!session) {
        ort.env.wasm.numThreads = 1;
        session = await ort.InferenceSession.create(config.modelPath, { executionProviders: ["wasm"] });
    }
    return { tokenizer, session };
}
function l2Normalize(vec) {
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
async function embedBatch(texts) {
    if (!texts.length)
        return [];
    const { tokenizer: tok, session: sess } = await ensureReady();
    const encoded = texts.map((text) => tok.tokenize(text, MAX_SEQUENCE_LENGTH));
    const batchSize = encoded.length;
    const maxLen = encoded.reduce((max, item) => Math.max(max, item.inputIds.length), 0);
    const inputIds = new BigInt64Array(batchSize * maxLen);
    const attentionMask = new BigInt64Array(batchSize * maxLen);
    const tokenTypeIds = new BigInt64Array(batchSize * maxLen);
    for (let b = 0; b < batchSize; b += 1) {
        const item = encoded[b];
        const offset = b * maxLen;
        inputIds.set(item.inputIds, offset);
        attentionMask.set(item.attentionMask, offset);
        tokenTypeIds.set(item.tokenTypeIds, offset);
    }
    const feeds = {
        input_ids: new ort.Tensor("int64", inputIds, [batchSize, maxLen]),
        attention_mask: new ort.Tensor("int64", attentionMask, [batchSize, maxLen]),
        token_type_ids: new ort.Tensor("int64", tokenTypeIds, [batchSize, maxLen]),
    };
    const outputs = await sess.run(feeds);
    const hidden = outputs.last_hidden_state ?? outputs[sess.outputNames[0]];
    if (!hidden)
        throw new Error("ONNX model returned no hidden state output");
    const data = hidden.data;
    const dims = hidden.dims;
    const seqLen = dims[1] ?? maxLen;
    const hiddenSize = dims[2] ?? Math.floor(data.length / (batchSize * seqLen));
    const vectors = [];
    for (let b = 0; b < batchSize; b += 1) {
        const start = b * seqLen * hiddenSize;
        vectors.push(l2Normalize(data.subarray(start, start + hiddenSize)));
    }
    return vectors;
}
let queue = Promise.resolve();
parentPort.on("message", (request) => {
    queue = queue.then(async () => {
        clearIdleTimer();
        try {
            const vectors = await embedBatch(request.texts);
            parentPort.postMessage({ id: request.id, vectors });
        }
        catch (error) {
            parentPort.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
        }
        finally {
            scheduleIdleExit();
        }
    });
});
scheduleIdleExit();
