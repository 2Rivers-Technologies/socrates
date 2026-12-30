---
lesson_uuid: 22222222-2222-4222-8222-222222222303
title: Chinchilla Compute-Optimal Scaling & BF16/FP8 Training
order: 3
concept_ids: [concept-cs336-scaling-precision]
reading_minutes: 7
---

# Chinchilla Compute-Optimal Scaling & BF16/FP8 Training

Training frontier language models requires balancing **compute budget**, **parameter count**, **dataset size**, and **numerical precision**.

## 1. Chinchilla Compute-Optimal Scaling

:::visual{align=right sticky=true title="Compute-Optimal Rule of Thumb"}
For a fixed FLOP budget $C \approx 6 N D$, scaling parameter count $N$ and training tokens $D$ in equal proportion targets roughly **$D \approx 20 N$** tokens per parameter.
:::

Under Chinchilla compute-optimal scaling laws for a fixed FLOP budget $C \approx 6 N D$, model parameter count $N$ and training token count $D$ should be scaled in equal proportion, yielding roughly **20 training tokens per parameter** [^1].

$$L(x) = a \cdot x^{-b} + c$$

Use the interactive curve editor below to vary the reducible loss amplitude $a$, scaling exponent $b$, and irreducible entropy floor $c$, snapshot a **Ghost** curve to compare regimes, or solve the target curve-matching exercise:

![Chinchilla Scaling Law Interactive Curve](visuals/chinchilla-scaling-curve.schema.json)

## 2. BF16 and FP8 Mixed-Precision Training

- **BF16** preserves the 8-bit exponent range of FP32 while reducing activation and weight memory by half, avoiding the narrow dynamic range that often requires loss scaling in FP16 [^2].
- **FP8** training further halves tensor core operand bandwidth compared to BF16 by using delayed per-tensor or blockwise scaling factors to keep gradients and activations within representable E4M3 or E5M2 ranges [^3].

---
[^1]: `src-cs336-ref` · §3 Chinchilla Scaling (~20 tokens per parameter).
[^2]: `src-cs336-ref` · §3 Mixed Precision (BF16 8-bit exponent range).
[^3]: `src-cs336-ref` · §3 Mixed Precision (FP8 E4M3/E5M2 scaling).
