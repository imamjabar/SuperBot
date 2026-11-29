import { describe, expect, it } from "vitest";

import { basicTokenize, CLS_TOKEN, MAX_SEQUENCE_LENGTH, parseVocab, SEP_TOKEN, UNK_TOKEN, WordPieceTokenizer } from "./wordpiece.ts";

const MINI_VOCAB = [
  "[PAD]",
  "[UNK]",
  "[CLS]",
  "[SEP]",
  "hello",
  "world",
  "!",
  ",",
  ".",
  "cafe",
  "un",
  "##believ",
  "##able",
  "play",
  "##ing",
  "quick",
  "fox",
  "你",
  "好",
].join("\n");

describe("WordPieceTokenizer", () => {
  it("lowercases, strips accents, splits punctuation and CJK characters", () => {
    expect(basicTokenize("Hello, Café! 你好.")).toEqual(["hello", ",", "cafe", "!", "你", "好", "."]);
  });

  it("splits unknown whole words into greedy longest-match ## subwords and falls back to [UNK]", () => {
    const tokenizer = WordPieceTokenizer.fromVocabText(MINI_VOCAB);
    expect(tokenizer.wordpieceTokenize("unbelievable")).toEqual(["un", "##believ", "##able"]);
    expect(tokenizer.wordpieceTokenize("playing")).toEqual(["play", "##ing"]);
    expect(tokenizer.wordpieceTokenize("xyzzy")).toEqual([UNK_TOKEN]);
  });

  it("wraps with [CLS] and [SEP] and returns matching int64 tensors", () => {
    const vocab = parseVocab(MINI_VOCAB);
    const tokenizer = new WordPieceTokenizer(vocab);
    const out = tokenizer.tokenize("Hello, unbelievable Café!");
    expect(out.tokens).toEqual([CLS_TOKEN, "hello", ",", "un", "##believ", "##able", "cafe", "!", SEP_TOKEN]);
    expect([...out.inputIds]).toEqual([2n, 4n, 7n, 10n, 11n, 12n, 9n, 6n, 3n]);
    expect([...out.attentionMask]).toEqual(Array.from({ length: out.tokens.length }, () => 1n));
    expect([...out.tokenTypeIds]).toEqual(Array.from({ length: out.tokens.length }, () => 0n));
  });

  it("truncates to maxLength while preserving [CLS] and trailing [SEP]", () => {
    const tokenizer = WordPieceTokenizer.fromVocabText(MINI_VOCAB);
    const longText = Array.from({ length: 300 }, () => "hello").join(" ");
    const defaultCap = tokenizer.tokenize(longText);
    expect(defaultCap.tokens).toHaveLength(MAX_SEQUENCE_LENGTH);
    expect(defaultCap.tokens[0]).toBe(CLS_TOKEN);
    expect(defaultCap.tokens.at(-1)).toBe(SEP_TOKEN);

    const smallCap = tokenizer.tokenize("hello world quick fox", 4);
    expect(smallCap.tokens).toEqual([CLS_TOKEN, "hello", "world", SEP_TOKEN]);
  });
});
