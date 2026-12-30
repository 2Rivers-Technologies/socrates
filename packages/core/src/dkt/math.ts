/**
 * Deterministic Float64 typed-array math primitives, optimizers, graph builders,
 * and ROC-AUC evaluation for Socrates Deep Knowledge Tracing (DKT).
 */

import type { ConceptGraphEdge } from './types.js';

/**
 * Deterministic 32-bit Mulberry32 PRNG returning floats in [0, 1).
 */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function zeros(length: number): Float64Array {
  return new Float64Array(length);
}

/**
 * Glorot / Xavier uniform initialization in [-sqrt(6 / (rows + cols)), +sqrt(6 / (rows + cols))].
 */
export function xavierInit(
  rows: number,
  cols: number,
  rng: () => number,
): Float64Array {
  const out = new Float64Array(rows * cols);
  const limit = Math.sqrt(6 / Math.max(1, rows + cols));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = (rng() * 2 - 1) * limit;
  }
  return out;
}

/**
 * Numerically stable logistic sigmoid.
 */
export function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

/**
 * Numerically stable logit-domain binary cross-entropy:
 *   max(z, 0) - z * y + log(1 + exp(-|z|))
 */
export function binaryCrossEntropyFromLogit(logit: number, target: number): number {
  const absZ = Math.abs(logit);
  return Math.max(logit, 0) - logit * target + Math.log1p(Math.exp(-absZ));
}

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function logit(prob: number): number {
  const p = clamp(prob, 1e-6, 1 - 1e-6);
  return Math.log(p / (1 - p));
}

/**
 * Row-major matrix-vector multiply: out = mat * vec (overwrites out).
 */
export function matVec(
  mat: Float64Array,
  rows: number,
  cols: number,
  vec: Float64Array,
  out: Float64Array,
): void {
  for (let r = 0; r < rows; r += 1) {
    let sum = 0;
    const offset = r * cols;
    for (let c = 0; c < cols; c += 1) {
      sum += mat[offset + c] * vec[c];
    }
    out[r] = sum;
  }
}

/**
 * Row-major matrix-vector multiply plus bias: out = mat * vec + bias (overwrites out).
 */
export function matVecAdd(
  mat: Float64Array,
  rows: number,
  cols: number,
  vec: Float64Array,
  bias: Float64Array,
  out: Float64Array,
): void {
  for (let r = 0; r < rows; r += 1) {
    let sum = bias[r];
    const offset = r * cols;
    for (let c = 0; c < cols; c += 1) {
      sum += mat[offset + c] * vec[c];
    }
    out[r] = sum;
  }
}

/**
 * Accumulates transpose matrix-vector multiply: out += mat^T * vec.
 */
export function matTransVecAdd(
  mat: Float64Array,
  rows: number,
  cols: number,
  vec: Float64Array,
  out: Float64Array,
): void {
  for (let r = 0; r < rows; r += 1) {
    const vr = vec[r];
    if (vr === 0) continue;
    const offset = r * cols;
    for (let c = 0; c < cols; c += 1) {
      out[c] += mat[offset + c] * vr;
    }
  }
}

/**
 * Accumulates outer product: out += a (lenA) x b (lenB), row-major [lenA, lenB].
 */
export function outerAdd(
  a: Float64Array,
  lenA: number,
  b: Float64Array,
  lenB: number,
  out: Float64Array,
): void {
  for (let r = 0; r < lenA; r += 1) {
    const ar = a[r];
    if (ar === 0) continue;
    const offset = r * lenB;
    for (let c = 0; c < lenB; c += 1) {
      out[offset + c] += ar * b[c];
    }
  }
}

/**
 * Computes global L2 norm across a list of parameter/gradient tensors.
 */
export function globalL2Norm(arrays: Float64Array[]): number {
  let sumSq = 0;
  for (let i = 0; i < arrays.length; i += 1) {
    const arr = arrays[i];
    for (let j = 0; j < arr.length; j += 1) {
      const v = arr[j];
      sumSq += v * v;
    }
  }
  return Math.sqrt(sumSq);
}

/**
 * Clips gradients in-place so their global L2 norm does not exceed maxNorm.
 * Returns the original (pre-clip) global L2 norm.
 */
export function clipGlobalNorm(grads: Float64Array[], maxNorm: number): number {
  const norm = globalL2Norm(grads);
  if (maxNorm > 0 && norm > maxNorm && Number.isFinite(norm)) {
    const scale = maxNorm / (norm + 1e-12);
    for (let i = 0; i < grads.length; i += 1) {
      const g = grads[i];
      for (let j = 0; j < g.length; j += 1) {
        g[j] *= scale;
      }
    }
  }
  return norm;
}

export interface AdamState {
  step: number;
  m: Float64Array[];
  v: Float64Array[];
}

export function createAdamState(params: Float64Array[]): AdamState {
  return {
    step: 0,
    m: params.map((p) => new Float64Array(p.length)),
    v: params.map((p) => new Float64Array(p.length)),
  };
}

/**
 * In-place Adam optimizer update step.
 */
export function adamStep(
  params: Float64Array[],
  grads: Float64Array[],
  state: AdamState,
  learningRate: number,
  beta1 = 0.9,
  beta2 = 0.999,
  eps = 1e-8,
): void {
  state.step += 1;
  const biasCorr1 = 1 - Math.pow(beta1, state.step);
  const biasCorr2 = 1 - Math.pow(beta2, state.step);

  for (let i = 0; i < params.length; i += 1) {
    const p = params[i];
    const g = grads[i];
    const m = state.m[i];
    const v = state.v[i];
    for (let j = 0; j < p.length; j += 1) {
      const gj = g[j];
      const mj = beta1 * m[j] + (1 - beta1) * gj;
      const vj = beta2 * v[j] + (1 - beta2) * gj * gj;
      m[j] = mj;
      v[j] = vj;
      const mHat = mj / biasCorr1;
      const vHat = vj / biasCorr2;
      p[j] -= (learningRate * mHat) / (Math.sqrt(vHat) + eps);
    }
  }
}

/**
 * In-place SGD optimizer update step.
 */
export function sgdStep(
  params: Float64Array[],
  grads: Float64Array[],
  learningRate: number,
): void {
  for (let i = 0; i < params.length; i += 1) {
    const p = params[i];
    const g = grads[i];
    for (let j = 0; j < p.length; j += 1) {
      p[j] -= learningRate * g[j];
    }
  }
}

/**
 * Exact ROC-AUC via average-rank Mann-Whitney U statistic.
 * Handles tied prediction scores cleanly.
 * Returns null if labels are empty or contain only a single class.
 */
export function computeRocAuc(
  labels: ArrayLike<number>,
  scores: ArrayLike<number>,
): number | null {
  const n = Math.min(labels.length, scores.length);
  if (n < 2) return null;

  let nPos = 0;
  let nNeg = 0;
  const pairs: Array<{ score: number; label: number }> = new Array(n);

  for (let i = 0; i < n; i += 1) {
    const label = labels[i] > 0.5 ? 1 : 0;
    if (label === 1) nPos += 1;
    else nNeg += 1;
    pairs[i] = { score: scores[i], label };
  }

  if (nPos === 0 || nNeg === 0) {
    return null;
  }

  // Sort ascending by score
  pairs.sort((a, b) => a.score - b.score);

  let posRankSum = 0;
  let i = 0;
  while (i < n) {
    let j = i + 1;
    while (j < n && pairs[j].score === pairs[i].score) {
      j += 1;
    }
    // 1-indexed average rank for tie block [i, j)
    const avgRank = (i + 1 + j) / 2;
    let posInTie = 0;
    for (let k = i; k < j; k += 1) {
      if (pairs[k].label === 1) posInTie += 1;
    }
    posRankSum += posInTie * avgRank;
    i = j;
  }

  const uStat = posRankSum - (nPos * (nPos + 1)) / 2;
  return clamp(uStat / (nPos * nNeg), 0, 1);
}

const STRUCTURAL_RELATION_WEIGHTS: Partial<Record<ConceptGraphEdge['relation'], number>> = {
  requires: 1.0,
  part_of: 0.7,
  related: 0.4,
};

/**
 * Builds row-normalized structural adjacency matrix A_norm of shape [N, N]
 * from concept_edges where relation IN ('requires', 'part_of', 'related').
 *
 * Used for graph-propagated input embeddings:
 *   E_graph = (I + alpha * A_norm) * E
 */
export function buildNormalizedAdjacency(
  conceptIds: string[],
  edges: ConceptGraphEdge[],
): Float64Array {
  const n = conceptIds.length;
  const mat = new Float64Array(n * n);
  if (n === 0 || edges.length === 0) return mat;

  const idxById = new Map<string, number>();
  for (let i = 0; i < n; i += 1) {
    idxById.set(conceptIds[i], i);
  }

  for (const edge of edges) {
    const relWeight = STRUCTURAL_RELATION_WEIGHTS[edge.relation];
    if (relWeight === undefined) continue;
    const fromIdx = idxById.get(edge.fromConceptId);
    const toIdx = idxById.get(edge.toConceptId);
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue;

    const w = Math.max(0, edge.weight ?? 1.0) * relWeight;
    if (w <= 0) continue;

    // Directed dependent -> prerequisite receives full weight; reverse receives attenuated message
    mat[fromIdx * n + toIdx] += w;
    if (edge.relation === 'related') {
      mat[toIdx * n + fromIdx] += w;
    } else {
      mat[toIdx * n + fromIdx] += w * 0.35;
    }
  }

  // Row-normalize so every row sum is <= 1
  for (let r = 0; r < n; r += 1) {
    let rowSum = 0;
    const offset = r * n;
    for (let c = 0; c < n; c += 1) {
      rowSum += mat[offset + c];
    }
    if (rowSum > 0) {
      for (let c = 0; c < n; c += 1) {
        mat[offset + c] /= rowSum;
      }
    }
  }

  return mat;
}

/**
 * Builds prerequisite-aware readout propagation matrix M_readout of shape [N, N].
 *
 * In Socrates's schema, `fromConceptId` REQUIRES `toConceptId` (so `toConceptId`
 * is the prerequisite). For any concept i with prerequisites (direct or 2-hop
 * transitive via `requires` / `part_of`), row i computes:
 *   logits[i] = (1 - beta) * rawLogits[i] + beta * sum_j P_req[i, j] * rawLogits[j]
 * Concepts with no prerequisites keep identity row `logits[i] = rawLogits[i]`.
 *
 * Because M_readout is linear and constant during forward/backward passes,
 * BPTT through M_readout is exact (`dRawLogits = M_readout^T * dLogits`) while
 * guaranteeing zero-shot cross-concept mastery transfer to untested dependents.
 */
export function buildPrerequisiteReadoutMatrix(
  conceptIds: string[],
  edges: ConceptGraphEdge[],
  beta: number,
): Float64Array {
  const n = conceptIds.length;
  const readout = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) {
    readout[i * n + i] = 1.0;
  }
  const clampedBeta = clamp(beta, 0, 0.95);
  if (n === 0 || edges.length === 0 || clampedBeta === 0) {
    return readout;
  }

  const idxById = new Map<string, number>();
  for (let i = 0; i < n; i += 1) {
    idxById.set(conceptIds[i], i);
  }

  // 1-hop prerequisite matrix P1[dependent, prereq]
  const p1 = new Float64Array(n * n);
  for (const edge of edges) {
    if (edge.relation !== 'requires' && edge.relation !== 'part_of') continue;
    const depIdx = idxById.get(edge.fromConceptId);
    const prereqIdx = idxById.get(edge.toConceptId);
    if (depIdx === undefined || prereqIdx === undefined || depIdx === prereqIdx) continue;
    const relScale = edge.relation === 'requires' ? 1.0 : 0.5;
    const w = Math.max(0, edge.weight ?? 1.0) * relScale;
    if (w > 0) {
      p1[depIdx * n + prereqIdx] += w;
    }
  }

  // Row-normalize P1
  for (let r = 0; r < n; r += 1) {
    let sum = 0;
    const offset = r * n;
    for (let c = 0; c < n; c += 1) sum += p1[offset + c];
    if (sum > 0) {
      for (let c = 0; c < n; c += 1) p1[offset + c] /= sum;
    }
  }

  // 2-hop decayed prerequisite coupling: P_multi = P1 + 0.45 * (P1 * P1), zero diagonal
  const pMulti = new Float64Array(n * n);
  for (let i = 0; i < n; i += 1) {
    const iOff = i * n;
    let rowSum = 0;
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue;
      let val = p1[iOff + j];
      let twoHop = 0;
      for (let k = 0; k < n; k += 1) {
        const pik = p1[iOff + k];
        if (pik !== 0) {
          twoHop += pik * p1[k * n + j];
        }
      }
      val += 0.45 * twoHop;
      if (val > 0) {
        pMulti[iOff + j] = val;
        rowSum += val;
      }
    }

    if (rowSum > 0) {
      for (let j = 0; j < n; j += 1) {
        readout[iOff + j] = i === j ? 1 - clampedBeta : clampedBeta * (pMulti[iOff + j] / rowSum);
      }
    }
  }

  return readout;
}
