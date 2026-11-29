import { redactSecretsInText } from "../redact.js";
import * as fish from "../tts/fish.js";
import * as tts from "../tts/index.js";
import { toUtterances, VOICE_FIRST_BLOCK_MAX_CHARS } from "../tts/speech-text.js";
import * as whisper from "../whisper-stt.js";
import { PASS } from "./table.js";
/** About six minutes of 16 kHz mono 16-bit PCM. */
export const TRANSCRIBE_MAX_BYTES = 12 * 1024 * 1024;
export function createTtsRoutes(deps) {
    return async ({ req, res, url, path, method, json, readBody }) => {
        if (!path.startsWith("/api/tts/"))
            return PASS;
        const cfg = deps.config();
        if (method === "POST" && path === "/api/tts/prepare") {
            const body = await readBody(req);
            // Replies speak while they are still being written, from text no stored message has scrubbed yet: held secrets
            // are known only here, so they are masked here. The first block is short so the first sound comes soon.
            const text = redactSecretsInText(String(body.text ?? ""));
            return json(res, 200, {
                ready: tts.voiceReady(cfg, typeof body.voiceId === "string" ? body.voiceId : undefined),
                utterances: toUtterances(text, { firstBlockMaxChars: VOICE_FIRST_BLOCK_MAX_CHARS }),
            });
        }
        if (method === "GET" && path === "/api/tts/voices") {
            try {
                const search = {
                    query: url.searchParams.get("q")?.slice(0, 200),
                    current: url.searchParams.get("current") ?? undefined,
                };
                return json(res, 200, { voices: await tts.listVoices(cfg, undefined, search) });
            }
            catch (e) {
                return json(res, 200, { voices: [], error: e instanceof Error ? e.message : String(e) });
            }
        }
        if (method === "POST" && path === "/api/tts/voices/add") {
            const body = await readBody(req);
            const id = (value) => (typeof value === "string" && /^[A-Za-z0-9]{1,128}$/.test(value) ? value : "");
            const publicOwnerId = id(body.publicOwnerId);
            const voiceId = id(body.voiceId);
            const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
            if (!publicOwnerId || !voiceId || !name)
                return json(res, 400, { error: "publicOwnerId, voiceId and name required" });
            try {
                return json(res, 200, { voiceId: await tts.addSharedVoice(cfg, publicOwnerId, voiceId, name) });
            }
            catch (e) {
                return json(res, 502, { error: e instanceof Error ? e.message : String(e) });
            }
        }
        if (method === "POST" && path === "/api/tts/speak") {
            const body = await readBody(req);
            const text = String(body.text ?? "").trim();
            if (!text)
                return json(res, 400, { error: "text required" });
            // A hard ceiling, so an arbitrary local request cannot turn the hosted voice account into an unbounded billable job.
            if (text.length > 500)
                return json(res, 413, { error: "voice utterances are limited to 500 characters" });
            try {
                const audio = await tts.speak(cfg, text, typeof body.voiceId === "string" ? body.voiceId : undefined);
                res.writeHead(200, {
                    "content-type": audio.mime,
                    "content-length": String(audio.bytes.byteLength),
                    "cache-control": "no-store",
                });
                res.end(Buffer.from(audio.bytes));
                return;
            }
            catch (e) {
                if (e instanceof tts.NoVoiceConfigured)
                    return json(res, 409, { error: e.message });
                return json(res, 502, { error: e instanceof Error ? e.message : String(e) });
            }
        }
        if (method === "POST" && path === "/api/tts/transcribe") {
            const rawType = req.headers["content-type"];
            const mime = (Array.isArray(rawType) ? rawType[0] : rawType)?.split(";")[0]?.trim().toLowerCase();
            if (mime !== "audio/wav") {
                req.resume();
                return json(res, 400, { error: "content-type must be audio/wav" });
            }
            const useWhisper = whisper.whisperConfigured();
            const key = cfg.tts?.fishKey;
            if (!useWhisper && !key) {
                req.resume();
                return json(res, 409, { error: "Add a Fish Audio key in Settings → API keys to talk to your bots here." });
            }
            const declared = Number(req.headers["content-length"] ?? 0);
            if (declared > TRANSCRIBE_MAX_BYTES) {
                req.resume();
                return json(res, 413, { error: `audio exceeds ${TRANSCRIBE_MAX_BYTES} bytes` });
            }
            const audio = await new Promise((resolve, reject) => {
                const chunks = [];
                let received = 0;
                // Answering before the upload is read to its end resets the connection on Windows instead of delivering the 413.
                req.on("data", (chunk) => {
                    received += chunk.byteLength;
                    if (received <= TRANSCRIBE_MAX_BYTES)
                        chunks.push(chunk);
                });
                req.on("end", () => resolve(received > TRANSCRIBE_MAX_BYTES ? null : Buffer.concat(chunks)));
                req.on("error", reject);
            });
            if (!audio)
                return json(res, 413, { error: `audio exceeds ${TRANSCRIBE_MAX_BYTES} bytes` });
            try {
                const language = url.searchParams.get("language")?.trim() || undefined;
                const text = useWhisper
                    ? await whisper.transcribe(audio, mime, language)
                    : await fish.transcribe(audio, mime, key);
                return json(res, 200, { text });
            }
            catch (e) {
                return json(res, 502, { error: e instanceof Error ? e.message : String(e) });
            }
        }
        if (method === "POST" && path === "/api/tts/whisper/warm") {
            if (!whisper.whisperConfigured()) {
                return json(res, 409, { error: "Whisper is not configured on this server." });
            }
            try {
                await whisper.warmWhisper();
                return json(res, 200, { status: "ready" });
            }
            catch (e) {
                return json(res, 502, { error: e instanceof Error ? e.message : String(e) });
            }
        }
        return PASS;
    };
}
