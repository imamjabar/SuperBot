export const MAX_SEQUENCE_LENGTH = 256;
export const UNK_TOKEN = "[UNK]";
export const CLS_TOKEN = "[CLS]";
export const SEP_TOKEN = "[SEP]";
const MAX_WORD_CHARS = 100;
export function parseVocab(vocabText) {
    const vocab = new Map();
    const lines = vocabText.split(/\r?\n/);
    let index = 0;
    for (const raw of lines) {
        if (raw === "" && index === lines.length - 1)
            continue;
        vocab.set(raw, index);
        index += 1;
    }
    return vocab;
}
function isControl(code) {
    if (code === 0x09 || code === 0x0a || code === 0x0d)
        return false;
    return (code <= 0x1f) || (code >= 0x7f && code <= 0x9f);
}
function isWhitespace(code) {
    return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || /\s/u.test(String.fromCodePoint(code));
}
function isPunctuation(code) {
    if ((code >= 33 && code <= 47) || (code >= 58 && code <= 64) || (code >= 91 && code <= 96) || (code >= 123 && code <= 126)) {
        return true;
    }
    return /\p{P}/u.test(String.fromCodePoint(code));
}
function isCjk(code) {
    return ((code >= 0x4e00 && code <= 0x9fff)
        || (code >= 0x3400 && code <= 0x4dbf)
        || (code >= 0x20000 && code <= 0x2a6df)
        || (code >= 0x2a700 && code <= 0x2b73f)
        || (code >= 0x2b740 && code <= 0x2b81f)
        || (code >= 0x2b820 && code <= 0x2ceaf)
        || (code >= 0xf900 && code <= 0xfaff)
        || (code >= 0x2f800 && code <= 0x2fa1f));
}
function stripAccents(word) {
    return word.normalize("NFD").replace(/\p{Mn}+/gu, "");
}
export function basicTokenize(text) {
    let cleaned = "";
    for (const ch of text) {
        const code = ch.codePointAt(0);
        if (code === 0 || code === 0xfffd || isControl(code))
            continue;
        if (isWhitespace(code)) {
            cleaned += " ";
        }
        else if (isCjk(code)) {
            cleaned += ` ${ch} `;
        }
        else {
            cleaned += ch;
        }
    }
    const tokens = [];
    for (const piece of cleaned.trim().split(/\s+/)) {
        if (!piece)
            continue;
        const lowered = stripAccents(piece.toLowerCase());
        let current = "";
        for (const ch of lowered) {
            const code = ch.codePointAt(0);
            if (isPunctuation(code)) {
                if (current) {
                    tokens.push(current);
                    current = "";
                }
                tokens.push(ch);
            }
            else {
                current += ch;
            }
        }
        if (current)
            tokens.push(current);
    }
    return tokens;
}
export class WordPieceTokenizer {
    vocab;
    clsId;
    sepId;
    unkId;
    constructor(vocab) {
        this.vocab = vocab;
        this.clsId = vocab.get(CLS_TOKEN) ?? 101;
        this.sepId = vocab.get(SEP_TOKEN) ?? 102;
        this.unkId = vocab.get(UNK_TOKEN) ?? 100;
    }
    static fromVocabText(vocabText) {
        return new WordPieceTokenizer(parseVocab(vocabText));
    }
    wordpieceTokenize(word) {
        if (!word)
            return [];
        if (word.length > MAX_WORD_CHARS)
            return [UNK_TOKEN];
        const subTokens = [];
        let start = 0;
        while (start < word.length) {
            let end = word.length;
            let match = null;
            while (start < end) {
                const candidate = start > 0 ? `##${word.slice(start, end)}` : word.slice(start, end);
                if (this.vocab.has(candidate)) {
                    match = candidate;
                    break;
                }
                end -= 1;
            }
            if (match === null)
                return [UNK_TOKEN];
            subTokens.push(match);
            start = end;
        }
        return subTokens;
    }
    tokenize(text, maxLength = MAX_SEQUENCE_LENGTH) {
        const cap = Math.max(2, maxLength);
        const bodyCap = cap - 2;
        const pieces = [];
        for (const word of basicTokenize(text)) {
            for (const sub of this.wordpieceTokenize(word)) {
                if (pieces.length >= bodyCap)
                    break;
                pieces.push(sub);
            }
            if (pieces.length >= bodyCap)
                break;
        }
        const tokens = [CLS_TOKEN, ...pieces, SEP_TOKEN];
        const len = tokens.length;
        const inputIds = new BigInt64Array(len);
        const attentionMask = new BigInt64Array(len);
        const tokenTypeIds = new BigInt64Array(len);
        for (let i = 0; i < len; i += 1) {
            inputIds[i] = BigInt(this.vocab.get(tokens[i]) ?? this.unkId);
            attentionMask[i] = 1n;
            tokenTypeIds[i] = 0n;
        }
        return { inputIds, attentionMask, tokenTypeIds, tokens };
    }
}
