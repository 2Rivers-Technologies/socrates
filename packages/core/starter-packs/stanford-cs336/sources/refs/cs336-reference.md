# Stanford CS336: Language Modeling From Scratch — MIT Technical Reference

## §1. Byte-Pair Encoding (BPE) & Vocabulary Trade-offs

Byte-level BPE initializes a 256-byte vocabulary and iteratively merges the most frequent adjacent byte or token pair across the training corpus.

Because every UTF-8 string decomposes into bytes 0 through 255 in the base vocabulary, byte-level BPE guarantees zero out-of-vocabulary unknown tokens on arbitrary Unicode text.

Increasing the BPE vocabulary size reduces sequence length in tokens per document, which lowers attention compute per document, at the cost of a larger token embedding and LM-head output projection matrix.

## §2. Scaled Dot-Product Attention & KV Cache Memory Accounting

Scaled dot-product attention computes softmax(Q K^T / sqrt(d_k)) V, where dividing by sqrt(d_k) prevents dot-product variance from growing linearly with head dimension d_k and saturating the softmax gradient.

During autoregressive decoding, KV-cache memory scales linearly with batch size, sequence length, number of layers, key-value head count, and head dimension according to KV_cache_bytes = 2 * n_layers * n_kv_heads * d_head * seq_len * batch_size * bytes_per_element.

Grouped-Query Attention (GQA) reduces KV-cache memory footprint relative to Multi-Head Attention (MHA) by having multiple query heads share a smaller number of key and value heads.

## §3. Chinchilla Compute-Optimal Scaling & Mixed Precision

Under Chinchilla compute-optimal scaling laws for a fixed FLOP budget C approx 6 N D, model parameter count N and training token count D should be scaled in equal proportion, yielding roughly 20 training tokens per parameter.

Mixed-precision training with BF16 preserves the 8-bit exponent range of FP32 while reducing activation and weight memory by half, avoiding the narrow dynamic range that often requires loss scaling in FP16.

FP8 training further halves tensor core operand bandwidth compared to BF16 by using delayed per-tensor or blockwise scaling factors to keep gradients and activations within representable E4M3 or E5M2 ranges.
