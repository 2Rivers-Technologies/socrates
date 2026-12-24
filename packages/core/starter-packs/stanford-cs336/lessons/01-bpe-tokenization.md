---
lesson_uuid: 22222222-2222-4222-8222-222222222301
title: Byte-Pair Encoding & Vocabulary Trade-offs
order: 1
concept_ids: [concept-cs336-bpe]
reading_minutes: 6
---

# Byte-Pair Encoding & Vocabulary Trade-offs

Language models operate on discrete token sequences rather than raw characters or arbitrary strings. **Byte-level BPE** is the standard tokenizer across modern LLMs.

## 1. Byte-Level BPE Training

Byte-level BPE initializes a **256-byte vocabulary** and iteratively merges the most frequent adjacent byte or token pair across the training corpus [^1].

![Interactive BPE & C Systems Code Lab](visuals/bpe-code-lab.lab.json)

Because every UTF-8 string decomposes into bytes `0..255` in the base vocabulary, byte-level BPE guarantees **zero out-of-vocabulary (`<unk>`) tokens** on arbitrary Unicode text [^2].

## 2. Vocabulary Size Trade-offs

Increasing the BPE vocabulary size $|V|$ reduces the sequence length in tokens per document, which lowers quadratic/linear attention compute per document—at the cost of a larger token embedding matrix and LM-head output projection ($|V| \times d_{\text{model}}$) [^3].

---
[^1]: `src-cs336-ref` · §1 BPE Tokenization (256-byte base & iterative merges).
[^2]: `src-cs336-ref` · §1 BPE Tokenization (Zero unknown tokens).
[^3]: `src-cs336-ref` · §1 Vocabulary Trade-offs (Sequence length vs embedding matrix).
