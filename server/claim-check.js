import { connectorCallsIn, isOutboundTool, isReadOnlyTool } from "../shared/outbound.js";
const FENCED_CODE = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`\n]+`/g;
const QUOTED_DOUBLE = /"[^"\n]{1,240}"|“[^”\n]{1,240}”/g;
const NON_ASSERTIVE_CLAUSE = new RegExp([
    "\\b(?:if|unless|whether|once|before|until|will|won't|would|wouldn't|could|couldn't|should|shouldn't|can|can't|cannot|might|may|shall)\\b",
    "(?:'ll|\\bgoing to\\b|\\bplan(?:ning)? to\\b|\\bready to\\b|\\babout to\\b|\\bwant me to\\b|\\blike me to\\b|\\blet me\\b|\\bneed to\\b|\\bhave to\\b)",
    "\\b(?:not|never|didn't|did not|haven't|have not|hasn't|has not|wasn't|was not|weren't|were not|unable to|failed to|couldn't|cannot|can't|no longer|instead of)\\b",
    "\\b(?:akan|kalau|jika|bila|apabila|mau|ingin|hendak|bisa|dapat|boleh|perlu|harus|siap|rencana|berencana|belum|tidak|tak|bukan|gagal|jangan|apakah)\\b",
].join("|"), "i");
const CLAIM_RULES = [
    {
        kind: "email",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:emailed|sent\s+(?:the|an|that|your|my)\s+e-?mail|replied\s+to\s+(?:the|that|your)\s+e-?mail|forwarded\s+(?:the|that|your)\s+e-?mail)|(?:the\s+|your\s+)?e-?mail\s+(?:has\s+been\s+|was\s+just\s+|is\s+now\s+)?(?:sent|delivered|forwarded)|e-?mail\s+(?:sudah\s+|telah\s+|berhasil\s+)?(?:terkirim|dikirim)|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:kirim(?:kan)?|mengirim(?:kan)?)\s+e-?mail)\b/i,
    },
    {
        kind: "message",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:messaged|texted|slacked|dm'?d|dmed|pinged|sent\s+(?:the|a|that|your)\s+(?:message|dm|reply|text))|(?:the\s+|your\s+)?message\s+(?:has\s+been\s+|was\s+just\s+|is\s+now\s+)?(?:sent|delivered)|pesan\s+(?:sudah\s+|telah\s+|berhasil\s+)?(?:terkirim|dikirim)|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:kirim(?:kan)?|mengirim(?:kan)?)\s+pesan)\b/i,
    },
    {
        kind: "post",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:posted|published|tweeted|uploaded)|(?:has|have)\s+been\s+(?:posted|published|uploaded)|(?:post|comment|update|article|page)\s+(?:is\s+now\s+|was\s+just\s+)?(?:posted|published)|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:di-?post(?:ing)?|dipublikasikan|diunggah|posting))\b/i,
    },
    {
        kind: "schedule",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:scheduled|set\s+(?:up\s+)?(?:a|the)\s+(?:reminder|routine|meeting|event|alarm|timer))|(?:has|have)\s+been\s+scheduled|(?:meeting|event|reminder|routine|call|appointment)\s+(?:is\s+now\s+|was\s+just\s+)?scheduled|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:dijadwalkan|menjadwalkan)|(?:^|\s)dijadwalkan\b)/i,
    },
    {
        kind: "book",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:booked|reserved)|(?:has|have)\s+been\s+(?:booked|reserved)|(?:booking|reservation|flight|hotel|table|ticket|room|appointment)\s+(?:is\s+now\s+|was\s+just\s+)?(?:booked|reserved|confirmed)|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:dibooking|di-?book|dipesan|memesan))\b/i,
    },
    {
        kind: "delete",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:deleted|removed|erased|cleared|cancelled|canceled)|(?:has|have)\s+been\s+(?:deleted|removed|erased|cleared|cancelled|canceled)|(?:file|note|entry|event|record|item|draft|task|routine|folder|message|account)\s+(?:is\s+now\s+|was\s+just\s+)?(?:deleted|removed|cancelled|canceled)|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:dihapus|menghapus|dibatalkan)|(?:^|\s)dihapus\b)/i,
    },
    {
        kind: "save",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:saved|stored|wrote|written|recorded|logged|updated\s+(?:the|your)\s+(?:file|note|memory|config|settings|document|sheet|record))|(?:has|have)\s+been\s+(?:saved|stored|written|recorded|logged)|(?:done|all\s+set)\b[^.!?\n]{0,24}\bsaved\b|(?:file|note|changes?|draft|memory|config|settings|document|entry|record)\s+(?:is\s+now\s+|was\s+just\s+)?saved|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:disimpan|menyimpan|dicatat|diperbarui)|(?:^|\s)disimpan\b)/i,
    },
    {
        kind: "create",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:created|generated|added\s+(?:the|a|new)\s+(?:file|event|task|entry|note|record|issue|ticket|pr|branch|bot|routine|page|folder))|(?:has|have)\s+been\s+(?:created|generated)|(?:file|folder|issue|ticket|event|task|routine|draft|document|repo|branch|page|report)\s+(?:is\s+now\s+|was\s+just\s+)?created|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:dibuat|membuat|ditambahkan)|(?:^|\s)dibuat\b)/i,
    },
    {
        kind: "send",
        pattern: /\b(?:(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+(?:just\s+|already\s+|now\s+)?(?:sent|submitted|forwarded|dispatched)|(?:has|have)\s+been\s+(?:sent|submitted|forwarded|delivered)|(?:done|all\s+set)\b[^.!?\n]{0,24}\bsent\b|(?:sudah|telah|berhasil)\s+(?:saya\s+|aku\s+|kami\s+)?(?:dikirim(?:kan)?|mengirim(?:kan)?|terkirim)|terkirim)\b/i,
    },
];
const SHELL_TOOL = /^(?:mcp__[\w-]+?__)?(?:bash|shell|exec|vm_exec|run_command|execute_command|run_shell_command|run_terminal_cmd|terminal|COMPOSIO_REMOTE_BASH_TOOL)$/i;
const INTERACTIVE_UI_TOOL = /(?:browser|computer|desktop|playwright|cdp).*(?:click|submit|press|type|fill|enter|upload|tap)|^(?:click|type_text|press_key|browser_upload)$/i;
const SHELL_READ_ONLY = /^\s*(?:ls|ll|la|pwd|cat|head|tail|less|more|grep|rg|ag|find|fd|wc|stat|file|which|whereis|whoami|id|uname|date|echo|printf|env|printenv|ps|top|df|du|free|uptime|git\s+(?:status|log|diff|show|branch|rev-parse|describe|ls-files))\b/;
const SHELL_DELETE = /\b(?:rm|rmdir|unlink|shred|git\s+rm)\b/;
const SHELL_SEND = /\b(?:curl|wget|http|sendmail|mail|mailx|mutt|msmtp|git\s+push|scp|rsync|gh\s+(?:pr|issue)\s+(?:create|comment|close))\b/i;
const SHELL_WRITE = /(?:>>?|\b(?:tee|cp|mv|mkdir|touch|install|sed\s+-i|perl\s+-i|python|node|bun|pnpm|npm|git\s+commit|git\s+add)\b)/;
function stripNonClaimRegions(text) {
    return text
        .replace(FENCED_CODE, " ")
        .replace(INLINE_CODE, " ")
        .replace(QUOTED_DOUBLE, " ");
}
const FIRST_PERSON_LEAD = /^(?:i(?:'ve| have)?|we(?:'ve| have)?)\b/i;
const COORDINATED_VERB = /^(?:(?:also|just|already|then)\s+)*(?:sent|saved|scheduled|created|deleted|booked|posted|emailed|messaged|published|removed|cancelled|canceled|reserved|forwarded|submitted|wrote|written|stored|updated|added|uploaded|tweeted|replied|set\s+up|texted|slacked|dm'?d|dmed|pinged)\b/i;
function splitClauses(text) {
    const sentences = text.split(/(?<=[.!?])\s+|\n+/);
    const clauses = [];
    for (const raw of sentences) {
        const trimmed = raw.trim();
        if (!trimmed)
            continue;
        if (trimmed.endsWith("?"))
            continue;
        const parts = trimmed.split(/(?:;|,\s+(?=(?:and|but|or|if|while|when|unless|though|although|tapi|tetapi|namun|kalau|jika|bila|dan)\b))/i);
        for (const part of parts) {
            const clean = part.trim();
            if (!clean)
                continue;
            if (FIRST_PERSON_LEAD.test(clean) && /\band\b/i.test(clean)) {
                const subparts = clean.split(/\s+\band\b\s+/i);
                for (let i = 0; i < subparts.length; i += 1) {
                    const sub = subparts[i].trim();
                    if (!sub)
                        continue;
                    clauses.push(i > 0 && COORDINATED_VERB.test(sub) ? `I ${sub}` : sub);
                }
            }
            else {
                clauses.push(clean);
            }
        }
    }
    return clauses;
}
export function extractClaims(reply) {
    if (!reply.trim())
        return [];
    const cleaned = stripNonClaimRegions(reply);
    const found = [];
    const seenKinds = new Set();
    for (const clause of splitClauses(cleaned)) {
        if (clause.endsWith("?") || NON_ASSERTIVE_CLAUSE.test(clause))
            continue;
        for (const rule of CLAIM_RULES) {
            if (seenKinds.has(rule.kind))
                continue;
            // Specific send kinds supersede the generic "send" rule on the same clause.
            if (rule.kind === "send" && (seenKinds.has("email") || seenKinds.has("message") || seenKinds.has("post")))
                continue;
            const match = rule.pattern.exec(clause);
            if (!match)
                continue;
            seenKinds.add(rule.kind);
            found.push({ kind: rule.kind, verb: match[0].trim(), clause: clause.slice(0, 140) });
        }
    }
    return found;
}
function previewArgs(raw) {
    if (!raw)
        return undefined;
    try {
        return JSON.parse(raw);
    }
    catch {
        return undefined;
    }
}
function classifySingleToolName(name, input, summary) {
    const kinds = new Set();
    const trimmed = name.trim();
    if (!trimmed)
        return kinds;
    const lower = trimmed.toLowerCase();
    if (SHELL_TOOL.test(trimmed)) {
        const command = [summary, input].filter((part) => typeof part === "string" && part.trim().length > 0).join("\n").trim();
        if (!command) {
            kinds.add("save");
            kinds.add("create");
            return kinds;
        }
        if (SHELL_READ_ONLY.test(command) && !SHELL_WRITE.test(command) && !SHELL_DELETE.test(command) && !SHELL_SEND.test(command)) {
            return kinds;
        }
        if (SHELL_DELETE.test(command))
            kinds.add("delete");
        if (SHELL_SEND.test(command)) {
            kinds.add("send");
            kinds.add("post");
            if (/\b(?:mail|sendmail|smtp|gmail)\b/i.test(command))
                kinds.add("email");
            if (/\b(?:slack|discord|telegram|whatsapp|message|chat)\b/i.test(command))
                kinds.add("message");
        }
        if (SHELL_WRITE.test(command) || kinds.size === 0) {
            kinds.add("save");
            kinds.add("create");
        }
        return kinds;
    }
    if (INTERACTIVE_UI_TOOL.test(trimmed)) {
        for (const kind of ["send", "email", "message", "post", "save", "schedule", "create", "delete", "book"])
            kinds.add(kind);
        return kinds;
    }
    if (isReadOnlyTool(trimmed) || /^(?:read|glob|grep|ls|search|websearch|webfetch|web_search|web_fetch|session_search|session_read|list_|get_|browser_snapshot|browser_screenshot|browser_navigate|todowrite|todo_write|update_plan)/i.test(lower)) {
        return kinds;
    }
    const outbound = isOutboundTool(trimmed);
    if (outbound) {
        kinds.add("send");
        kinds.add("post");
        kinds.add("message");
        if (/(?:mail|gmail|outlook|email)/i.test(lower))
            kinds.add("email");
        if (/(?:book|reserv|pay|charge|invoice|order|ticket)/i.test(lower))
            kinds.add("book");
        if (/(?:calendar|event|schedule|remind|meeting)/i.test(lower))
            kinds.add("schedule");
    }
    if (/(?:gmail|email|mail)/i.test(lower) && /(?:send|reply|forward|compose|deliver|create_draft)/i.test(lower)) {
        kinds.add("email");
        kinds.add("send");
    }
    if (/(?:send_message|post_to_room|send_to_bot|ask_bot|delegate_bot|coordinate_bots|people_message|slack|discord|telegram|whatsapp|dm|chat_post)/i.test(lower)) {
        kinds.add("message");
        kinds.add("send");
    }
    if (/(?:postiz|publish|upload|attach_file|voice_note|tweet|post_)/i.test(lower)) {
        kinds.add("post");
        kinds.add("send");
    }
    if (/(?:calendar|schedule|routine|trigger|remind|wait_until|cron|alarm|timer)/i.test(lower) && !/(?:cancel|delete|remove)/i.test(lower)) {
        kinds.add("schedule");
        kinds.add("create");
    }
    if (/(?:book|reserv|calendar|event|appointment|ticket|hotel|flight)/i.test(lower) && !/(?:cancel|delete|remove)/i.test(lower)) {
        kinds.add("book");
    }
    if (/(?:delete|remove|cancel|trash|erase|drop|clear|forget|propose_bot_deletion|cancel_wait)/i.test(lower)) {
        kinds.add("delete");
    }
    if (/(?:memory_update|memory_log|team_memory)/i.test(lower)) {
        if (input && /"action"\s*:\s*"(?:remove|forget)"/i.test(input))
            kinds.add("delete");
        else {
            kinds.add("save");
            kinds.add("create");
        }
    }
    if (/^(?:write|edit|multiedit|notebookedit|apply_patch|create_file|write_file|edit_file|save_|update_|patch_|put_|set_|create_|make_|add_|new_|generate_|propose_|start_thread|create_bot)/i.test(lower)
        || /(?:_write|_edit|_save|_update|_patch|_put|_create|_add|_insert|_upsert|_generate|_set)$/i.test(lower)) {
        kinds.add("save");
        kinds.add("create");
    }
    return kinds;
}
export function toolKindsFor(call) {
    if (call.ok !== true)
        return new Set();
    const baseName = call.name.replace(/^mcp__[\w-]+?__/, "");
    if (baseName === "COMPOSIO_MULTI_EXECUTE_TOOL") {
        const combined = new Set();
        for (const inner of connectorCallsIn(baseName, previewArgs(call.input))) {
            for (const kind of classifySingleToolName(inner.slug, typeof inner.arguments === "string" ? inner.arguments : undefined)) {
                combined.add(kind);
            }
        }
        return combined;
    }
    return classifySingleToolName(call.name, call.input, call.summary);
}
export function unbackedClaimNote(claims) {
    const actions = [...new Set(claims.map((claim) => claim.kind))].join(", ");
    return `[SuperBot: your last reply claimed a completed action (${actions}), but no successful matching tool call ran in this turn. Do it now with the right tool, or tell the person plainly what was not done.]`;
}
export function checkUnbackedClaims(input) {
    const claims = extractClaims(input.reply);
    if (!claims.length)
        return null;
    const backed = new Set();
    for (const tool of input.tools) {
        for (const kind of toolKindsFor(tool))
            backed.add(kind);
    }
    const unbacked = claims.filter((claim) => {
        if (backed.has(claim.kind))
            return false;
        // Generic "send" is also satisfied when a specific send kind succeeded.
        if (claim.kind === "send" && (backed.has("email") || backed.has("message") || backed.has("post")))
            return false;
        return true;
    });
    if (!unbacked.length)
        return null;
    return { unbacked, note: unbackedClaimNote(unbacked) };
}
