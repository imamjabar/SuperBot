// One IMAP IDLE connection per watched account+mailbox. Skips pre-existing mail on start, dedupes by UID, caps each
// wake at 20 events, and reconnects with 5s->5m exponential backoff. Never logs passwords or message bodies.
import { EmailError, imapFailure, openImapClient } from "./client.js";
import { computeThreadIds, encodeEmailId, extractPreview, formatSender, messageTimestamp, parseThreadingHeaders } from "./reads.js";
export const INITIAL_BACKOFF_MS = 5_000;
export const MAX_BACKOFF_MS = 5 * 60_000;
export const MAX_EVENTS_PER_WAKE = 20;
const PREVIEW_MAX = 300;
const SEEN_UID_CAP = 2_000;
const IDLE_SOCKET_TIMEOUT_MS = 30 * 60_000;
const FETCH_QUERY = {
    uid: true,
    envelope: true,
    internalDate: true,
    headers: ["message-id", "in-reply-to", "references"],
    source: { start: 0, maxLength: 8_192 },
};
function defaultSleep(ms, signal) {
    return new Promise((resolve) => {
        if (signal.aborted)
            return resolve();
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
}
function watchKey(address, mailbox) {
    const box = mailbox.toLowerCase() === "inbox" ? "INBOX" : mailbox;
    return `${address.trim().toLowerCase()}\0${box}`;
}
export function createEmailWatcher(deps) {
    const connect = deps.connect ?? ((account, guard) => openImapClient(account, guard, { autoIdle: true, socketTimeout: IDLE_SOCKET_TIMEOUT_MS }));
    const sleep = deps.sleep ?? defaultSleep;
    const now = deps.now ?? Date.now;
    const log = deps.log ?? ((line) => console.warn(`email watch: ${line}`));
    const active = new Map();
    async function initialHighWater(client, mailbox) {
        const lock = await client.getMailboxLock(mailbox, { readOnly: true });
        try {
            const box = client.mailbox;
            if (!box)
                return { uidValidity: "0", highUid: 0 };
            const uidValidity = String(box.uidValidity ?? 0);
            if (box.exists === 0)
                return { uidValidity, highUid: 0 };
            if (typeof box.uidNext === "number" && box.uidNext > 1)
                return { uidValidity, highUid: box.uidNext - 1 };
            const all = (await client.search({ all: true }, { uid: true })) || [];
            return { uidValidity, highUid: all.length ? Math.max(...all) : 0 };
        }
        finally {
            lock.release();
        }
    }
    async function fetchNewMessages(watch, client) {
        if (watch.abort.signal.aborted)
            return;
        const lock = await client.getMailboxLock(watch.mailbox, { readOnly: true });
        const parsedList = [];
        try {
            const box = client.mailbox;
            if (!box || box.exists === 0)
                return;
            const uidValidity = String(box.uidValidity ?? 0);
            if (watch.uidValidity !== null && watch.uidValidity !== uidValidity) {
                // UIDVALIDITY changed: reset high-water mark to avoid replaying the whole mailbox.
                watch.uidValidity = uidValidity;
                watch.seenUids.clear();
                const all = (await client.search({ all: true }, { uid: true })) || [];
                watch.lastSeenUid = all.length ? Math.max(...all) : 0;
                return;
            }
            watch.uidValidity = uidValidity;
            const floor = watch.lastSeenUid ?? 0;
            const found = (await client.search({ uid: `${floor + 1}:*` }, { uid: true })) || [];
            // RFC 3501 SEARCH UID n:* always includes the highest UID even when it is below n.
            const fresh = [...new Set(found)].filter((uid) => uid > floor && !watch.seenUids.has(uid)).sort((a, b) => a - b);
            if (!fresh.length)
                return;
            const batch = fresh.length > MAX_EVENTS_PER_WAKE ? fresh.slice(-MAX_EVENTS_PER_WAKE) : fresh;
            const maxFresh = fresh.at(-1);
            for await (const raw of client.fetch(batch, FETCH_QUERY, { uid: true })) {
                if (raw.uid <= floor || watch.seenUids.has(raw.uid))
                    continue;
                const threading = parseThreadingHeaders(raw.headers, raw.envelope);
                parsedList.push({
                    uid: raw.uid,
                    id: encodeEmailId(watch.mailbox, uidValidity, raw.uid),
                    at: messageTimestamp(raw) || now(),
                    from: formatSender(raw.envelope?.from),
                    subject: (raw.envelope?.subject ?? "").replace(/[^\P{C}\s]/gu, "").replace(/\s+/g, " ").trim(),
                    preview: extractPreview(raw.source, PREVIEW_MAX),
                    ...threading,
                });
            }
            watch.lastSeenUid = Math.max(floor, maxFresh);
        }
        finally {
            lock.release();
        }
        if (!parsedList.length || watch.abort.signal.aborted)
            return;
        parsedList.sort((a, b) => a.uid - b.uid);
        const threadIds = computeThreadIds(parsedList);
        for (const item of parsedList) {
            if (watch.seenUids.has(item.uid))
                continue;
            watch.seenUids.add(item.uid);
            if (watch.seenUids.size > SEEN_UID_CAP) {
                const oldest = watch.seenUids.values().next().value;
                if (oldest !== undefined)
                    watch.seenUids.delete(oldest);
            }
            deps.onMessage({
                id: item.id,
                uid: item.uid,
                mailbox: watch.mailbox,
                account: watch.account.address,
                from: item.from,
                subject: item.subject,
                date: new Date(item.at).toISOString(),
                at: item.at,
                preview: item.preview,
                ...(item.messageId ? { messageId: item.messageId } : {}),
                threadId: threadIds.get(item.id) ?? item.id,
            });
        }
    }
    async function runLoop(watch) {
        let backoffMs = INITIAL_BACKOFF_MS;
        const { signal } = watch.abort;
        while (!signal.aborted) {
            let client = null;
            const startedAt = now();
            try {
                client = await connect(watch.account, deps.guard);
                if (signal.aborted) {
                    await client.logout().catch(() => client?.close());
                    return;
                }
                watch.client = client;
                const { uidValidity, highUid } = await initialHighWater(client, watch.mailbox);
                if (watch.lastSeenUid === null || watch.uidValidity !== uidValidity) {
                    watch.uidValidity = uidValidity;
                    watch.lastSeenUid = highUid;
                    watch.seenUids.clear();
                }
                else if (highUid > watch.lastSeenUid) {
                    // Catch messages that arrived during a reconnect gap.
                    await fetchNewMessages(watch, client);
                }
                backoffMs = INITIAL_BACKOFF_MS;
                let fetching = false;
                let pendingWake = false;
                const pump = () => {
                    if (signal.aborted || !client)
                        return;
                    if (fetching) {
                        pendingWake = true;
                        return;
                    }
                    fetching = true;
                    void (async () => {
                        try {
                            do {
                                pendingWake = false;
                                await fetchNewMessages(watch, client);
                            } while (pendingWake && !signal.aborted);
                        }
                        catch (error) {
                            const failed = error instanceof EmailError ? error : imapFailure(error);
                            log(`${watch.account.address} fetch failed (${failed.code})`);
                        }
                        finally {
                            fetching = false;
                        }
                    })();
                };
                await new Promise((resolve) => {
                    let settled = false;
                    const finish = () => {
                        if (settled)
                            return;
                        settled = true;
                        client?.off?.("exists", onExists);
                        client?.off?.("close", finish);
                        client?.off?.("error", onError);
                        signal.removeEventListener("abort", finish);
                        resolve();
                    };
                    const onExists = () => pump();
                    const onError = (error) => {
                        const failed = error instanceof EmailError ? error : imapFailure(error);
                        if (failed.code === "password")
                            deps.onAuthError?.(watch.account.address);
                        finish();
                    };
                    client.on("exists", onExists);
                    client.on("close", finish);
                    client.on("error", onError);
                    signal.addEventListener("abort", finish, { once: true });
                });
            }
            catch (error) {
                const failed = error instanceof EmailError ? error : imapFailure(error);
                if (failed.code === "password")
                    deps.onAuthError?.(watch.account.address);
                if (!signal.aborted)
                    log(`${watch.account.address} disconnected (${failed.code}); retrying in ${Math.round(backoffMs / 1000)}s`);
            }
            finally {
                if (client) {
                    watch.client = null;
                    await client.logout().catch(() => client?.close());
                }
            }
            if (signal.aborted)
                break;
            const delay = now() - startedAt > MAX_BACKOFF_MS ? INITIAL_BACKOFF_MS : backoffMs;
            backoffMs = Math.min(MAX_BACKOFF_MS, delay * 2);
            await sleep(delay, signal);
        }
    }
    function stopWatch(watch) {
        watch.abort.abort();
        const client = watch.client;
        watch.client = null;
        if (client)
            void client.logout().catch(() => client.close());
        return watch.done;
    }
    return {
        sync(targets) {
            const wanted = new Map();
            for (const target of targets) {
                const key = watchKey(target.account.address, target.mailbox);
                if (!wanted.has(key))
                    wanted.set(key, target);
            }
            for (const [key, watch] of active) {
                if (!wanted.has(key)) {
                    active.delete(key);
                    void stopWatch(watch);
                }
                else {
                    // Refresh credentials/server info if the account was updated.
                    watch.account = wanted.get(key).account;
                }
            }
            for (const [key, target] of wanted) {
                if (active.has(key))
                    continue;
                const watch = {
                    key,
                    account: target.account,
                    mailbox: target.mailbox,
                    abort: new AbortController(),
                    client: null,
                    lastSeenUid: null,
                    uidValidity: null,
                    seenUids: new Set(),
                    done: Promise.resolve(),
                };
                watch.done = runLoop(watch).catch(() => { });
                active.set(key, watch);
            }
        },
        activeCount() {
            return active.size;
        },
        async stopAll() {
            const watches = [...active.values()];
            active.clear();
            await Promise.all(watches.map((watch) => stopWatch(watch)));
        },
    };
}
