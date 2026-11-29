import { SourceError } from "../connected-reads.js";
import { EmailError, imapFailure, openImapClient } from "./client.js";
const PREVIEW_MAX = 300;
const FETCH_CHUNK = 50;
const MAX_FETCH_MESSAGES = 300;
const DAY_MS = 24 * 60 * 60_000;
const THREAD_EXPANSION_ROUNDS = 3;
const ADDRESS = /^[\w.+][\w.+-]*@[\w-]+(?:\.[\w-]+)+$/;
const FETCH_QUERY = {
    uid: true,
    envelope: true,
    internalDate: true,
    headers: ["message-id", "in-reply-to", "references"],
    source: { start: 0, maxLength: 8_192 },
};
const THREAD_FETCH_QUERY = {
    uid: true,
    envelope: true,
    internalDate: true,
    headers: ["message-id", "in-reply-to", "references"],
};
export function encodeEmailId(mailbox, uidValidity, uid) {
    const encodedBox = Buffer.from(mailbox, "utf8").toString("base64url");
    return `imap:${encodedBox}:${String(uidValidity)}:${uid}`;
}
export function decodeEmailId(id) {
    const match = /^imap:([A-Za-z0-9_-]+):(\d+):(\d+)$/.exec(id);
    if (!match)
        return null;
    const uid = Number(match[3]);
    if (!Number.isSafeInteger(uid) || uid <= 0)
        return null;
    let mailbox;
    try {
        mailbox = Buffer.from(match[1], "base64url").toString("utf8");
    }
    catch {
        return null;
    }
    if (!mailbox)
        return null;
    return { mailbox, uidValidity: match[2], uid };
}
function flat(value) {
    return value.replace(/[^\P{C}\s]/gu, "").replace(/\s+/g, " ").trim();
}
export function formatSender(list) {
    const first = list?.[0];
    if (!first)
        return "";
    const address = first.address?.trim() ?? "";
    const name = first.name ? flat(first.name) : "";
    if (name && address)
        return `${name} <${address}>`;
    return address || name;
}
export function addressOfSender(sender) {
    const candidate = (/<([^<>\s]+)>/.exec(sender)?.[1] ?? sender).trim().toLowerCase();
    return ADDRESS.test(candidate) ? candidate : "";
}
export function messageTimestamp(message) {
    for (const raw of [message.envelope?.date, message.internalDate]) {
        if (raw instanceof Date && Number.isFinite(raw.getTime()))
            return raw.getTime();
        if (typeof raw === "string") {
            const parsed = Date.parse(raw);
            if (Number.isFinite(parsed))
                return parsed;
        }
    }
    return 0;
}
function decodeQuotedPrintable(text) {
    const unfolded = text.replace(/=\r?\n/g, "");
    const bytes = [];
    for (let i = 0; i < unfolded.length; i += 1) {
        if (unfolded[i] === "=" && /^[0-9a-f]{2}/i.test(unfolded.slice(i + 1, i + 3))) {
            bytes.push(Number.parseInt(unfolded.slice(i + 1, i + 3), 16));
            i += 2;
        }
        else {
            bytes.push(unfolded.charCodeAt(i) & 0xff);
        }
    }
    return Buffer.from(bytes).toString("utf8");
}
function decodeBody(body, encoding, isHtml) {
    let text = body;
    const enc = encoding.trim().toLowerCase();
    if (enc === "base64") {
        try {
            text = Buffer.from(text.replace(/\s+/g, ""), "base64").toString("utf8");
        }
        catch { }
    }
    else if (enc === "quoted-printable") {
        text = decodeQuotedPrintable(text);
    }
    if (isHtml)
        text = text.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]*>/g, " ");
    return flat(text);
}
function headerField(headers, name) {
    const unfolded = headers.replace(/\r?\n[ \t]+/g, " ");
    const pattern = new RegExp(`^${name}:[ \\t]*(.*)$`, "im");
    return pattern.exec(unfolded)?.[1]?.trim() ?? "";
}
export function extractPreview(source, max = PREVIEW_MAX) {
    if (!source)
        return "";
    const raw = Buffer.isBuffer(source) ? source.toString("utf8") : source;
    const split = /\r?\n\r?\n/.exec(raw);
    if (!split)
        return flat(raw).slice(0, max);
    const topHeaders = raw.slice(0, split.index);
    const body = raw.slice(split.index + split[0].length);
    const contentType = headerField(topHeaders, "content-type");
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(contentType);
    if (boundaryMatch) {
        const boundary = boundaryMatch[1] ?? boundaryMatch[2] ?? "";
        const parts = body.split(`--${boundary}`).slice(1);
        let htmlFallback = "";
        for (const part of parts) {
            if (part.startsWith("--"))
                break;
            const partSplit = /\r?\n\r?\n/.exec(part);
            if (!partSplit)
                continue;
            const partHeaders = part.slice(0, partSplit.index);
            const partBody = part.slice(partSplit.index + partSplit[0].length);
            const partType = headerField(partHeaders, "content-type").toLowerCase();
            const partEnc = headerField(partHeaders, "content-transfer-encoding");
            if (!partType || partType.startsWith("text/plain")) {
                const text = decodeBody(partBody, partEnc, false);
                if (text)
                    return text.slice(0, max);
            }
            else if (!htmlFallback && partType.startsWith("text/html")) {
                htmlFallback = decodeBody(partBody, partEnc, true);
            }
        }
        return htmlFallback.slice(0, max);
    }
    const encoding = headerField(topHeaders, "content-transfer-encoding");
    return decodeBody(body, encoding, contentType.toLowerCase().startsWith("text/html")).slice(0, max);
}
function extractMessageIds(value) {
    if (!value)
        return [];
    const bracketed = [...value.matchAll(/<[^<>\s]+>/g)].map((match) => match[0]);
    if (bracketed.length)
        return bracketed;
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
}
function normalizeIdKey(value) {
    return value.trim().toLowerCase();
}
export function parseThreadingHeaders(rawHeaders, envelope) {
    const text = rawHeaders ? (Buffer.isBuffer(rawHeaders) ? rawHeaders.toString("utf8") : rawHeaders) : "";
    const messageId = extractMessageIds(envelope?.messageId || headerField(text, "message-id"))[0];
    const inReplyTo = extractMessageIds(envelope?.inReplyTo || headerField(text, "in-reply-to"))[0];
    const references = extractMessageIds(headerField(text, "references"));
    return {
        ...(messageId ? { messageId } : {}),
        ...(inReplyTo ? { inReplyTo } : {}),
        references,
    };
}
function parseMessage(mailbox, uidValidity, message) {
    const threading = parseThreadingHeaders(message.headers, message.envelope);
    return {
        id: encodeEmailId(mailbox, uidValidity, message.uid),
        uid: message.uid,
        at: messageTimestamp(message),
        from: formatSender(message.envelope?.from),
        subject: flat(message.envelope?.subject ?? ""),
        preview: extractPreview(message.source, PREVIEW_MAX),
        ...threading,
    };
}
export function computeThreadIds(items) {
    const parent = new Map();
    const display = new Map();
    const hasParent = new Set();
    const find = (key) => {
        let cur = key;
        while (parent.get(cur) !== cur)
            cur = parent.get(cur);
        let walk = key;
        while (parent.get(walk) !== cur) {
            const next = parent.get(walk);
            parent.set(walk, cur);
            walk = next;
        }
        return cur;
    };
    const ensure = (raw) => {
        const key = normalizeIdKey(raw);
        if (!parent.has(key)) {
            parent.set(key, key);
            display.set(key, raw.slice(0, 512));
        }
        return key;
    };
    const union = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb)
            parent.set(rb, ra);
    };
    const itemKeys = items.map((item) => {
        const chain = [...item.references, ...(item.inReplyTo ? [item.inReplyTo] : []), ...(item.messageId ? [item.messageId] : [])];
        const keys = chain.map(ensure);
        for (let i = 1; i < keys.length; i += 1) {
            union(keys[0], keys[i]);
            hasParent.add(keys[i]);
        }
        return { item, keys };
    });
    const roots = new Map();
    for (const { item, keys } of itemKeys) {
        if (!keys.length)
            continue;
        const comp = find(keys[0]);
        if (roots.has(comp))
            continue;
        const candidate = keys.find((key) => !hasParent.has(key)) ?? keys[0];
        roots.set(comp, display.get(candidate) ?? item.id);
    }
    // Prefer an ancestor without a parent when an earlier item in the array only had child edges.
    for (const { keys } of itemKeys) {
        if (!keys.length)
            continue;
        const comp = find(keys[0]);
        const rootCandidate = keys.find((key) => !hasParent.has(key));
        if (rootCandidate) {
            const current = roots.get(comp);
            if (current && hasParent.has(normalizeIdKey(current)))
                roots.set(comp, display.get(rootCandidate));
        }
    }
    const out = new Map();
    for (const { item, keys } of itemKeys) {
        out.set(item.id, keys.length ? (roots.get(find(keys[0])) ?? item.id) : item.id);
    }
    return out;
}
function toSourceError(error) {
    if (error instanceof SourceError)
        return error;
    const emailError = error instanceof EmailError ? error : imapFailure(error);
    if (emailError.code === "password") {
        return new SourceError("gmail", "The mail server did not accept this password; reconnect it in Connected apps.");
    }
    return new SourceError("gmail", emailError.message);
}
export function createEmailReadSession(deps) {
    let clientPromise = null;
    let closed = false;
    async function getClient() {
        if (closed)
            throw new SourceError("gmail", "the mail session is closed");
        const account = deps.account();
        if (!account)
            throw new SourceError("gmail", "not connected");
        clientPromise ??= (deps.connect ?? ((acc, guard) => openImapClient(acc, guard)))(account, deps.guard)
            .catch((error) => {
            clientPromise = null;
            throw toSourceError(error);
        });
        return clientPromise;
    }
    async function close() {
        if (closed)
            return;
        closed = true;
        const pending = clientPromise;
        clientPromise = null;
        if (!pending)
            return;
        try {
            const client = await pending;
            await client.logout().catch(() => client.close());
        }
        catch { }
    }
    return {
        async events() {
            throw new SourceError("googlecalendar", "not connected");
        },
        async commits() {
            throw new SourceError("github", "not connected");
        },
        async address() {
            const account = deps.account();
            if (!account)
                throw new SourceError("gmail", "not connected");
            return account.address.trim().toLowerCase();
        },
        async emails(sinceMs, limit) {
            if (!Number.isFinite(sinceMs))
                throw new SourceError("gmail", "the time window was not a finite time");
            const client = await getClient();
            try {
                const lock = await client.getMailboxLock("INBOX", { readOnly: true });
                try {
                    const box = client.mailbox;
                    if (!box || box.exists === 0)
                        return { emails: [], more: false };
                    const uidValidity = String(box.uidValidity ?? 0);
                    // IMAP SEARCH SINCE is date-granular in the server's timezone; look back one full day, then filter by exact ms.
                    const searchSince = new Date(Math.max(0, sinceMs - DAY_MS));
                    const rawUids = (await client.search({ since: searchSince }, { uid: true })) || [];
                    const uids = [...new Set(rawUids)].sort((a, b) => b - a);
                    const matched = [];
                    let fetchedCount = 0;
                    let index = 0;
                    while (index < uids.length && fetchedCount < MAX_FETCH_MESSAGES && matched.length <= limit) {
                        const chunk = uids.slice(index, index + Math.min(FETCH_CHUNK, MAX_FETCH_MESSAGES - fetchedCount));
                        index += chunk.length;
                        fetchedCount += chunk.length;
                        for await (const raw of client.fetch(chunk, FETCH_QUERY, { uid: true })) {
                            const parsed = parseMessage("INBOX", uidValidity, raw);
                            if (parsed.at >= sinceMs)
                                matched.push(parsed);
                        }
                    }
                    const threadIds = computeThreadIds(matched);
                    const newest = matched
                        .map((item) => ({
                        id: item.id,
                        threadId: threadIds.get(item.id) ?? item.id,
                        at: item.at,
                        from: item.from,
                        subject: item.subject,
                        preview: item.preview,
                    }))
                        .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
                    const more = newest.length > limit || index < uids.length;
                    return { emails: newest.slice(0, limit), more };
                }
                finally {
                    lock.release();
                }
            }
            catch (error) {
                throw toSourceError(error);
            }
        },
        async message(id) {
            const decoded = decodeEmailId(id);
            if (!decoded)
                return null;
            const client = await getClient();
            try {
                let lock;
                try {
                    lock = await client.getMailboxLock(decoded.mailbox, { readOnly: true });
                }
                catch (error) {
                    if (imapFailure(error).code === "not-found")
                        return null;
                    throw error;
                }
                try {
                    const box = client.mailbox;
                    if (!box || String(box.uidValidity ?? 0) !== decoded.uidValidity)
                        return null;
                    const fetched = await client.fetchOne(String(decoded.uid), FETCH_QUERY, { uid: true });
                    if (!fetched)
                        return null;
                    const parsed = parseMessage(decoded.mailbox, decoded.uidValidity, fetched);
                    const threadIds = computeThreadIds([parsed]);
                    return {
                        id: parsed.id,
                        threadId: threadIds.get(parsed.id) ?? parsed.id,
                        at: parsed.at,
                        from: parsed.from,
                        subject: parsed.subject,
                        preview: parsed.preview,
                    };
                }
                finally {
                    lock.release();
                }
            }
            catch (error) {
                throw toSourceError(error);
            }
        },
        async thread(threadId) {
            const decoded = decodeEmailId(threadId);
            if (decoded) {
                const single = await this.message(threadId);
                return single ? [{ id: single.id, at: single.at, from: addressOfSender(single.from) }] : [];
            }
            const client = await getClient();
            try {
                const mailboxes = ["INBOX"];
                try {
                    const boxes = await client.list();
                    const sent = boxes.find((box) => box.specialUse?.toLowerCase() === "\\sent");
                    if (sent && !mailboxes.includes(sent.path))
                        mailboxes.push(sent.path);
                }
                catch { }
                const known = new Map([[normalizeIdKey(threadId), threadId]]);
                const searched = new Set();
                const found = new Map();
                for (let round = 0; round < THREAD_EXPANSION_ROUNDS; round += 1) {
                    const pending = [...known.entries()].filter(([key]) => !searched.has(key));
                    if (!pending.length)
                        break;
                    for (const [key] of pending)
                        searched.add(key);
                    for (const mailbox of mailboxes) {
                        let lock;
                        try {
                            lock = await client.getMailboxLock(mailbox, { readOnly: true });
                        }
                        catch {
                            continue;
                        }
                        try {
                            const box = client.mailbox;
                            if (!box || box.exists === 0)
                                continue;
                            const uidValidity = String(box.uidValidity ?? 0);
                            const uids = new Set();
                            for (const [, rawId] of pending) {
                                for (const headerName of ["message-id", "in-reply-to", "references"]) {
                                    try {
                                        const matched = (await client.search({ header: { [headerName]: rawId } }, { uid: true })) || [];
                                        for (const uid of matched)
                                            uids.add(uid);
                                    }
                                    catch { }
                                }
                            }
                            const toFetch = [...uids].filter((uid) => !found.has(encodeEmailId(mailbox, uidValidity, uid)));
                            if (!toFetch.length)
                                continue;
                            for await (const raw of client.fetch(toFetch, THREAD_FETCH_QUERY, { uid: true })) {
                                const parsed = parseMessage(mailbox, uidValidity, raw);
                                found.set(parsed.id, { id: parsed.id, at: parsed.at, from: addressOfSender(parsed.from) });
                                for (const ref of [...parsed.references, ...(parsed.inReplyTo ? [parsed.inReplyTo] : []), ...(parsed.messageId ? [parsed.messageId] : [])]) {
                                    const key = normalizeIdKey(ref);
                                    if (!known.has(key))
                                        known.set(key, ref);
                                }
                            }
                        }
                        finally {
                            lock.release();
                        }
                    }
                }
                return [...found.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
            }
            catch (error) {
                throw toSourceError(error);
            }
        },
        close,
    };
}
