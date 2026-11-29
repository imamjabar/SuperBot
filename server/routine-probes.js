// Code-level web probes evaluated before any model turn: page text (optional CSS selector), RSS/Atom feed item ids,
// and page price extraction. Readings are fetched through fetchPublicPage (SSRF-safe, 15 s timeout, 2 MB cap) and
// committed to routine-probes.json (0600) only after the AI run finishes successfully.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.js";
import { clean, recordsText } from "./records-block.js";
import { fetchPublicPage, pageText, PAGE_MAX_BYTES, PAGE_TIMEOUT_MS } from "./wait-probes.js";
export const PROBES_FILE = "routine-probes.json";
export const PROBE_KINDS = ["page", "feed", "price"];
export const PAGE_READING_MAX_BYTES = 20 * 1024;
export const FEED_MAX_ITEMS = 30;
export const PROBE_FAILURES_FOR_NOTICE = 3;
export const PROBE_BACKOFF_INITIAL_MS = 15 * 60_000;
export const PROBE_BACKOFF_MAX_MS = 4 * 60 * 60_000;
const PENDING_MS = 3 * 60 * 60_000;
const atSchema = z.number().finite().nonnegative();
const probeKindRecord = z.object({
    page: z.string().optional(),
    feed: z.string().optional(),
    price: z.string().optional(),
});
const failureSchema = z.object({
    count: z.number().int().min(1),
    lastAt: atSchema,
    notifiedAt: atSchema.optional(),
    lastError: z.string().max(300).optional(),
});
const routineProbeStateSchema = z.object({
    readings: probeKindRecord.optional(),
    pending: z.record(z.string().min(1).max(256), z.object({
        at: atSchema,
        readings: probeKindRecord,
    })).optional(),
    failures: z.object({
        page: failureSchema.optional(),
        feed: failureSchema.optional(),
        price: failureSchema.optional(),
    }).optional(),
});
const fileSchema = z.object({
    version: z.literal(1),
    routines: z.record(z.string().min(1).max(512), routineProbeStateSchema),
});
const NAMED_ENTITIES = {
    amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " ",
};
function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
        const named = NAMED_ENTITIES[body.toLowerCase()];
        if (named !== undefined)
            return named;
        if (body[0] !== "#")
            return whole;
        const code = body[1]?.toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (!Number.isInteger(code) || code < 0 || code > 0x10ffff)
            return whole;
        return String.fromCodePoint(code);
    });
}
function truncateUtf8(text, maxBytes) {
    if (Buffer.byteLength(text, "utf8") <= maxBytes)
        return text;
    let bytes = 0;
    let end = 0;
    for (const ch of text) {
        const chBytes = Buffer.byteLength(ch, "utf8");
        if (bytes + chBytes > maxBytes)
            break;
        bytes += chBytes;
        end += ch.length;
    }
    return text.slice(0, end).trimEnd();
}
const VOID_TAGS = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
function parseSimpleSelector(token) {
    const result = { classes: [], attrs: [] };
    let index = 0;
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9-]*|\*)/.exec(token);
    if (tagMatch) {
        if (tagMatch[1] !== "*")
            result.tag = tagMatch[1].toLowerCase();
        index += tagMatch[0].length;
    }
    while (index < token.length) {
        const ch = token[index];
        if (ch === "#") {
            const m = /^#([A-Za-z0-9_-]+)/.exec(token.slice(index));
            if (!m)
                return null;
            result.id = m[1];
            index += m[0].length;
        }
        else if (ch === ".") {
            const m = /^\.([A-Za-z0-9_-]+)/.exec(token.slice(index));
            if (!m)
                return null;
            result.classes.push(m[1]);
            index += m[0].length;
        }
        else if (ch === "[") {
            const m = /^\[([A-Za-z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(token.slice(index));
            if (!m)
                return null;
            const val = m[2] ?? m[3] ?? m[4];
            result.attrs.push({ name: m[1].toLowerCase(), ...(val !== undefined ? { value: val } : {}) });
            index += m[0].length;
        }
        else {
            return null;
        }
    }
    if (!result.tag && !result.id && !result.classes.length && !result.attrs.length && token !== "*")
        return null;
    return result;
}
function parseSelectorGroup(selector) {
    const groups = [];
    for (const raw of selector.split(",")) {
        const trimmed = raw.trim();
        if (!trimmed)
            continue;
        const tokens = trimmed.replace(/\s*>\s*/g, " > ").split(/\s+/).filter(Boolean);
        const chain = [];
        let combinator = "descendant";
        let ok = true;
        for (const token of tokens) {
            if (token === ">") {
                combinator = "child";
                continue;
            }
            const simple = parseSimpleSelector(token);
            if (!simple) {
                ok = false;
                break;
            }
            chain.push({ combinator, simple });
            combinator = "descendant";
        }
        if (ok && chain.length > 0)
            groups.push(chain);
    }
    return groups;
}
function parseAttributes(raw) {
    const attrs = {};
    const re = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const m of raw.matchAll(re)) {
        attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
    }
    return attrs;
}
function matchesSimple(el, simple) {
    if (simple.tag && el.tag !== simple.tag)
        return false;
    if (simple.id && el.attrs.id !== simple.id)
        return false;
    if (simple.classes.length) {
        const classSet = new Set((el.attrs.class ?? "").split(/\s+/).filter(Boolean));
        for (const cls of simple.classes)
            if (!classSet.has(cls))
                return false;
    }
    for (const attr of simple.attrs) {
        if (!(attr.name in el.attrs))
            return false;
        if (attr.value !== undefined && el.attrs[attr.name] !== attr.value)
            return false;
    }
    return true;
}
function matchesChain(stack, chain) {
    if (!chain.length || !stack.length)
        return false;
    if (!matchesSimple(stack[stack.length - 1], chain[chain.length - 1].simple))
        return false;
    let stackIdx = stack.length - 2;
    for (let partIdx = chain.length - 2; partIdx >= 0; partIdx--) {
        const nextCombinator = chain[partIdx + 1].combinator;
        if (nextCombinator === "child") {
            if (stackIdx < 0 || !matchesSimple(stack[stackIdx], chain[partIdx].simple))
                return false;
            stackIdx -= 1;
        }
        else {
            let found = -1;
            for (let i = stackIdx; i >= 0; i--) {
                if (matchesSimple(stack[i], chain[partIdx].simple)) {
                    found = i;
                    break;
                }
            }
            if (found < 0)
                return false;
            stackIdx = found - 1;
        }
    }
    return true;
}
function findTagClose(html, open) {
    for (let i = open + 1; i < html.length; i++) {
        const ch = html[i];
        if (ch === ">")
            return i;
        if (ch === '"' || ch === "'") {
            const end = html.indexOf(ch, i + 1);
            if (end === -1)
                return html.indexOf(">", open + 1);
            i = end;
        }
    }
    return -1;
}
function extractSelectorHtml(html, selector) {
    const groups = parseSelectorGroup(selector);
    if (!groups.length)
        return "";
    const stack = [];
    const fragments = [];
    let pos = 0;
    while (pos < html.length) {
        const open = html.indexOf("<", pos);
        if (open === -1)
            break;
        if (html.startsWith("<!--", open)) {
            const end = html.indexOf("-->", open + 4);
            pos = end === -1 ? html.length : end + 3;
            continue;
        }
        const close = findTagClose(html, open);
        if (close === -1)
            break;
        const inside = html.slice(open + 1, close).trim();
        pos = close + 1;
        if (!inside || inside.startsWith("!") || inside.startsWith("?"))
            continue;
        if (inside.startsWith("/")) {
            const closingTag = /^\/([a-zA-Z][a-zA-Z0-9-]*)/.exec(inside)?.[1]?.toLowerCase();
            if (!closingTag)
                continue;
            for (let i = stack.length - 1; i >= 0; i--) {
                if (stack[i].tag === closingTag) {
                    for (let j = stack.length - 1; j >= i; j--) {
                        const popped = stack.pop();
                        if (popped.captureStart !== undefined)
                            fragments.push(html.slice(popped.captureStart, open));
                    }
                    break;
                }
            }
            continue;
        }
        const nameMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(inside);
        if (!nameMatch)
            continue;
        const tag = nameMatch[1].toLowerCase();
        const selfClosing = inside.endsWith("/") || VOID_TAGS.has(tag);
        const attrSlice = inside.slice(nameMatch[0].length, inside.endsWith("/") ? -1 : undefined);
        const info = { tag, attrs: parseAttributes(attrSlice) };
        if (tag === "script" || tag === "style" || tag === "noscript") {
            const endTag = new RegExp(`</${tag}[\\s/>]`, "i");
            const rest = html.slice(pos);
            const found = endTag.exec(rest);
            if (found) {
                const gt = html.indexOf(">", pos + found.index);
                pos = gt === -1 ? html.length : gt + 1;
            }
            continue;
        }
        stack.push(info);
        const alreadyCapturing = stack.slice(0, -1).some((entry) => entry.captureStart !== undefined);
        const matched = !alreadyCapturing && groups.some((chain) => matchesChain(stack, chain));
        if (matched) {
            if (selfClosing)
                fragments.push(html.slice(open, close + 1));
            else
                info.captureStart = close + 1;
        }
        if (selfClosing)
            stack.pop();
    }
    while (stack.length) {
        const popped = stack.pop();
        if (popped.captureStart !== undefined)
            fragments.push(html.slice(popped.captureStart));
    }
    return fragments.join(" ");
}
function stripHiddenBlocks(html) {
    return html.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ");
}
/** Normalized visible text of an HTML document (or CSS-selected section), whitespace collapsed, capped at 20 KB UTF-8. */
export function extractPageReading(html, selector) {
    const source = selector?.trim() ? extractSelectorHtml(html, selector.trim()) : html;
    const visible = pageText(stripHiddenBlocks(source));
    return truncateUtf8(visible, PAGE_READING_MAX_BYTES);
}
function cleanXmlValue(raw) {
    const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1");
    return decodeEntities(unwrapped.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}
/** Newest 30 item identifiers (guid, id, or link) from an RSS or Atom feed, joined by newlines. */
export function extractFeedReading(xml) {
    const ids = [];
    const lower = xml.toLowerCase();
    let pos = 0;
    while (pos < xml.length && ids.length < FEED_MAX_ITEMS) {
        const itemIdx = lower.indexOf("<item", pos);
        const entryIdx = lower.indexOf("<entry", pos);
        let startTag = -1;
        let endTag = "";
        if (itemIdx !== -1 && (entryIdx === -1 || itemIdx < entryIdx)) {
            startTag = itemIdx;
            endTag = "</item>";
        }
        else if (entryIdx !== -1) {
            startTag = entryIdx;
            endTag = "</entry>";
        }
        else {
            break;
        }
        const nextChar = xml[startTag + (endTag === "</item>" ? 5 : 6)];
        if (nextChar && !/[\s>]/.test(nextChar)) {
            pos = startTag + 1;
            continue;
        }
        const endIdx = lower.indexOf(endTag, startTag);
        if (endIdx === -1)
            break;
        const block = xml.slice(startTag, endIdx + endTag.length);
        pos = endIdx + endTag.length;
        const guidMatch = /<guid(?:\s[^>]*)?>([\s\S]*?)<\/guid>/i.exec(block);
        const idMatch = /<id(?:\s[^>]*)?>([\s\S]*?)<\/id>/i.exec(block);
        const linkTextMatch = /<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/i.exec(block);
        const linkAltHref = /<link\b[^>]*\brel\s*=\s*["']alternate["'][^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(block)
            ?? /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*\brel\s*=\s*["']alternate["']/i.exec(block);
        const linkAnyHref = /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(block);
        const candidate = [
            guidMatch ? cleanXmlValue(guidMatch[1]) : "",
            idMatch ? cleanXmlValue(idMatch[1]) : "",
            linkTextMatch ? cleanXmlValue(linkTextMatch[1]) : "",
            linkAltHref ? decodeEntities(linkAltHref[1]).trim() : "",
            linkAnyHref ? decodeEntities(linkAnyHref[1]).trim() : "",
        ].find(Boolean);
        if (candidate)
            ids.push(candidate);
    }
    return ids.join("\n");
}
function formatPriceValue(amount, currency) {
    const raw = typeof amount === "number" && Number.isFinite(amount)
        ? String(amount)
        : typeof amount === "string" ? amount.trim() : "";
    if (!raw || !/\d/.test(raw))
        return null;
    const curr = typeof currency === "string" ? currency.trim().toUpperCase() : "";
    return curr ? `${curr} ${raw}` : raw;
}
function priceFromOffers(value) {
    if (!value || typeof value !== "object")
        return null;
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = priceFromOffers(item);
            if (found)
                return found;
        }
        return null;
    }
    const obj = value;
    const direct = formatPriceValue(obj.price ?? obj.lowPrice, obj.priceCurrency);
    if (direct)
        return direct;
    if (obj.priceSpecification) {
        const spec = priceFromOffers(obj.priceSpecification);
        if (spec)
            return spec;
    }
    return null;
}
function priceFromJsonLd(node) {
    if (!node || typeof node !== "object")
        return null;
    if (Array.isArray(node)) {
        for (const entry of node) {
            const found = priceFromJsonLd(entry);
            if (found)
                return found;
        }
        return null;
    }
    const obj = node;
    if ("offers" in obj) {
        const found = priceFromOffers(obj.offers);
        if (found)
            return found;
    }
    if ("@graph" in obj) {
        const found = priceFromJsonLd(obj["@graph"]);
        if (found)
            return found;
    }
    for (const val of Object.values(obj)) {
        if (val && typeof val === "object") {
            const found = priceFromJsonLd(val);
            if (found)
                return found;
        }
    }
    return null;
}
function extractJsonLdPrice(html) {
    const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    for (const match of html.matchAll(scriptRe)) {
        const attrs = parseAttributes(match[1] ?? "");
        const type = (attrs.type ?? "").split(";")[0]?.trim().toLowerCase();
        if (type !== "application/ld+json")
            continue;
        try {
            const parsed = JSON.parse(match[2] ?? "");
            const found = priceFromJsonLd(parsed);
            if (found)
                return found;
        }
        catch {
            // Ignore malformed JSON-LD blocks on untrusted pages.
        }
    }
    return null;
}
function extractMicrodataPrice(html) {
    let currency;
    const currencyMeta = /<([a-z][a-z0-9-]*)\b([^>]*\bitemprop\s*=\s*(?:"priceCurrency"|'priceCurrency'|priceCurrency)[^>]*)>(?:([\s\S]*?)<\/\1>)?/i.exec(html);
    if (currencyMeta) {
        const attrs = parseAttributes(currencyMeta[2] ?? "");
        currency = (attrs.content || pageText(currencyMeta[3] ?? "")).trim() || undefined;
    }
    const priceRe = /<([a-z][a-z0-9-]*)\b([^>]*\bitemprop\s*=\s*(?:"price"|'price'|price)(?=[\s/>]|$)[^>]*)>(?:([\s\S]*?)<\/\1>)?/gi;
    for (const match of html.matchAll(priceRe)) {
        const attrs = parseAttributes(match[2] ?? "");
        const raw = (attrs.content || pageText(match[3] ?? "")).trim();
        const formatted = formatPriceValue(raw, currency);
        if (formatted)
            return formatted;
    }
    return null;
}
function extractMetaPrice(html) {
    let amount;
    let currency;
    const metaRe = /<meta\b([^>]*)>/gi;
    for (const match of html.matchAll(metaRe)) {
        const attrs = parseAttributes(match[1] ?? "");
        const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
        const content = (attrs.content ?? "").trim();
        if (!content)
            continue;
        if (!amount && (key === "og:price:amount" || key === "product:price:amount"))
            amount = content;
        else if (!currency && (key === "og:price:currency" || key === "product:price:currency"))
            currency = content;
    }
    return amount ? formatPriceValue(amount, currency) : null;
}
const CURRENCY_TEXT = /(?:(?:US\$|CA\$|A\$|S\$|HK\$|NZ\$|Rp\.?|USD|EUR|GBP|JPY|IDR|SGD|AUD|CAD|CHF|CNY|INR|MYR|PHP|THB|VND|KRW)\s*\d[\d.,]*|[$€£¥₹₩]\s*\d[\d.,]*|\d[\d.,]*\s*(?:USD|EUR|GBP|JPY|IDR|SGD|AUD|CAD|CHF|CNY|INR|MYR|PHP|THB|VND|KRW))\b/i;
/** First price found in priority order: JSON-LD offers.price → microdata itemprop=price → og/product:price:amount → first currency amount in visible text. */
export function extractPriceReading(html) {
    const structured = extractJsonLdPrice(html) ?? extractMicrodataPrice(html) ?? extractMetaPrice(html);
    if (structured)
        return structured.replace(/\s+/g, " ").trim();
    const visible = pageText(stripHiddenBlocks(html));
    const match = CURRENCY_TEXT.exec(visible);
    return match ? match[0].replace(/\s+/g, " ").trim() : "";
}
export function extractProbeReading(kind, body, selector) {
    if (kind === "feed")
        return extractFeedReading(body);
    if (kind === "price")
        return extractPriceReading(body);
    return extractPageReading(body, selector);
}
/** Backoff after consecutive failed reads: 0 until 3 failures, then 15 min doubling up to 4 hours. */
export function probeBackoffMs(consecutiveFailures) {
    if (consecutiveFailures < PROBE_FAILURES_FOR_NOTICE)
        return 0;
    return Math.min(PROBE_BACKOFF_MAX_MS, PROBE_BACKOFF_INITIAL_MS * 2 ** (consecutiveFailures - PROBE_FAILURES_FOR_NOTICE));
}
/** Untrusted probe diff rendered inside records blocks so fetched page text can never act as instructions. */
export function formatProbeChanges(changes) {
    const lines = [];
    for (const change of changes) {
        const label = change.kind === "page" && change.selector
            ? `web page (${clean(change.url, 300)}, selector ${clean(change.selector, 120)})`
            : `${change.kind} probe (${clean(change.url, 300)})`;
        lines.push(`Probe changed (${change.kind}): ${clean(change.url, 300)}`, recordsText(`previous reading of ${label}`, change.previous ?? "(no previous reading)", 12_000), recordsText(`new reading of ${label}`, change.current || "(empty)", 12_000));
    }
    return lines;
}
export function createRoutineProbes(deps) {
    const file = join(deps.dataDir, PROBES_FILE);
    const now = deps.now ?? Date.now;
    const fetchPage = deps.fetchPage ?? fetchPublicPage;
    let state = { version: 1, routines: {} };
    try {
        const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
        if (parsed.success)
            state = parsed.data;
    }
    catch (error) {
        if (error.code !== "ENOENT")
            console.warn(`probes: ${file} is unreadable; starting fresh`);
    }
    const save = () => {
        try {
            writeFileAtomic(file, `${JSON.stringify(state)}\n`, { mode: 0o600 });
        }
        catch (error) {
            console.warn(`probes: could not save ${file}: ${error instanceof Error ? error.message : String(error)}`);
        }
    };
    const of = (routineId) => (state.routines[routineId] ??= {});
    const ownerOf = (key) => {
        for (const [routineId, entry] of Object.entries(state.routines)) {
            const pending = entry.pending?.[key];
            if (pending)
                return [routineId, pending];
        }
        return null;
    };
    function prunePending(entry, at) {
        if (!entry.pending)
            return;
        let changed = false;
        for (const [key, pending] of Object.entries(entry.pending)) {
            if (at - pending.at > PENDING_MS) {
                delete entry.pending[key];
                changed = true;
            }
        }
        if (changed)
            save();
    }
    async function evaluate(routine, context) {
        const kinds = PROBE_KINDS.filter((kind) => routine.checks?.includes(kind));
        if (!kinds.length || !routine.probe?.url)
            return { changes: [], pending: {}, unchanged: false };
        const entry = of(routine.id);
        const at = now();
        prunePending(entry, at);
        const activeKinds = context.manual
            ? kinds
            : kinds.filter((kind) => {
                const fail = entry.failures?.[kind];
                return !fail || at >= fail.lastAt + probeBackoffMs(fail.count);
            });
        if (!activeKinds.length)
            return { changes: [], pending: {}, unchanged: false };
        const page = await fetchPage(routine.probe.url, { timeoutMs: PAGE_TIMEOUT_MS, maxBytes: PAGE_MAX_BYTES });
        if (!page.ok) {
            let notice;
            for (const kind of activeKinds) {
                const prev = entry.failures?.[kind];
                const count = (prev?.count ?? 0) + 1;
                const firstNotice = count === PROBE_FAILURES_FOR_NOTICE && prev?.notifiedAt === undefined;
                entry.failures = {
                    ...entry.failures,
                    [kind]: { count, lastAt: at, ...(firstNotice ? { notifiedAt: at } : prev?.notifiedAt !== undefined ? { notifiedAt: prev.notifiedAt } : {}), lastError: page.error.slice(0, 300) },
                };
                if (firstNotice) {
                    notice = `${routine.name}: failed to read ${routine.probe.url} ${PROBE_FAILURES_FOR_NOTICE} times in a row (${page.error}). Backing off retries.`;
                }
            }
            save();
            return { changes: [], pending: {}, unchanged: false, trouble: page.error, ...(notice ? { notice } : {}) };
        }
        const body = page.body.toString("utf8");
        const changes = [];
        const pending = {};
        let sawUnchanged = false;
        for (const kind of activeKinds) {
            if (entry.failures?.[kind])
                delete entry.failures[kind];
            const reading = extractProbeReading(kind, body, kind === "page" ? routine.probe.selector : undefined);
            const committed = entry.readings?.[kind];
            if (committed !== undefined && reading === committed) {
                sawUnchanged = true;
            }
            else {
                pending[kind] = reading;
                changes.push({
                    kind,
                    url: routine.probe.url,
                    ...(kind === "page" && routine.probe.selector ? { selector: routine.probe.selector } : {}),
                    ...(committed !== undefined ? { previous: committed } : {}),
                    current: reading,
                });
            }
        }
        save();
        return { changes, pending, unchanged: changes.length === 0 && sawUnchanged };
    }
    function stage(routineId, key, pending) {
        if (!Object.keys(pending).length)
            return;
        const entry = of(routineId);
        entry.pending = { ...entry.pending, [key]: { at: now(), readings: pending } };
        save();
    }
    function commit(key) {
        const owner = ownerOf(key);
        if (!owner)
            return;
        const [routineId, pending] = owner;
        const entry = of(routineId);
        entry.readings = { ...entry.readings, ...pending.readings };
        delete entry.pending[key];
        save();
    }
    function release(key) {
        const owner = ownerOf(key);
        if (!owner)
            return;
        const entry = of(owner[0]);
        delete entry.pending[key];
        save();
    }
    function forget(routineId) {
        if (!state.routines[routineId])
            return;
        delete state.routines[routineId];
        save();
    }
    return { evaluate, stage, commit, release, forget };
}
