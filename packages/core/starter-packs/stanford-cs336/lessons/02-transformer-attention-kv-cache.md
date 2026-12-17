---
lesson_uuid: 22222222-2222-4222-8222-222222222302
title: Scaled Dot-Product Attention & KV Cache Memory Accounting
order: 2
concept_ids: [concept-cs336-attention, concept-cs336-kv-cache]
reading_minutes: 8
---

# Scaled Dot-Product Attention & KV Cache Memory Accounting

Inference efficiency in autoregressive Transformers is dominated by **KV-cache memory bandwidth** and capacity.

![KV Cache Flow](visuals/kv-cache-flow.json)

## 1. Scaled Dot-Product Attention

Scaled dot-product attention computes:

$$\text{Attention}(Q, K, V) = \text{softmax}\left(\frac{Q K^T}{\sqrt{d_k}}\right) V$$

Dividing by $\sqrt{d_k}$ prevents dot-product variance from growing linearly with head dimension $d_k$ and saturating the softmax gradient [^1].

## 2. KV-Cache Memory Accounting & GQA

During autoregressive decoding, KV-cache memory scales linearly with batch size, sequence length, number of layers, key-value head count, and head dimension [^2]:

$$\text{KV\_cache\_bytes} = 2 \cdot n_{\text{layers}} \cdot n_{\text{kv\_heads}} \cdot d_{\text{head}} \cdot \text{seq\_len} \cdot \text{batch\_size} \cdot \text{bytes\_per\_element}$$

**Grouped-Query Attention (GQA)** reduces KV-cache memory footprint relative to Multi-Head Attention (MHA) by having multiple query heads share a smaller number of key and value heads [^3].

---
[^1]: `src-cs336-ref` · §2 Scaled Attention ($1/\sqrt{d_k}$ variance scaling).
[^2]: `src-cs336-ref` · §2 KV Cache Accounting (Exact byte formula).
[^3]: `src-cs336-ref` · §2 Grouped-Query Attention (Shared K/V heads).
