/**
 * Genuine GRU-based Deep Knowledge Tracing (DKT) neural network with:
 *   - Classic Piech et al. interaction encoding x_t = conceptIdx + (correct ? N : 0)
 *   - Continuous timing & confidence features [log(1 + elapsedDays), confidence]
 *   - Prerequisite-graph structural embeddings E_graph = (I + alpha * A_norm) * E
 *   - Differentiable prerequisite readout propagation M_readout for zero-shot transfer
 *   - Exact analytical Backpropagation Through Time (BPTT)
 *   - Global gradient norm clipping + L2 regularization + Adam/SGD optimizers
 *   - Deterministic seeded initialization & ONNX-ready tensor serialization
 */

import {
  adamStep,
  type AdamState,
  binaryCrossEntropyFromLogit,
  buildNormalizedAdjacency,
  buildPrerequisiteReadoutMatrix,
  clamp,
  clipGlobalNorm,
  computeRocAuc,
  createAdamState,
  createMulberry32,
  matTransVecAdd,
  matVecAdd,
  outerAdd,
  sgdStep,
  sigmoid,
  xavierInit,
  zeros,
} from './math.js';
import type {
  ConceptGraphEdge,
  DktInteraction,
  DktStepPrediction,
  EvaluationResult,
  GruDktConfig,
  GruDktForwardResult,
  GruDktGradients,
  GruDktLossAndGradResult,
  GruDktParamKey,
  GruDktParameters,
  OnlineUpdateOptions,
  OnlineUpdateResult,
  RawConceptInteraction,
  SerializedGruDktWeights,
  SerializedTensor,
  TrainEpochsOptions,
  TrainEpochsResult,
} from './types.js';

export const GRU_DKT_PARAM_KEYS: readonly GruDktParamKey[] = [
  'E',
  'W_c',
  'W_r',
  'U_r',
  'b_r',
  'W_z',
  'U_z',
  'b_z',
  'W_h',
  'U_h',
  'b_h',
  'W_out',
  'b_out',
] as const;

const WEIGHT_DECAY_KEYS: ReadonlySet<GruDktParamKey> = new Set<GruDktParamKey>([
  'E',
  'W_c',
  'W_r',
  'U_r',
  'W_z',
  'U_z',
  'W_h',
  'U_h',
  'W_out',
]);

interface StepCache {
  xIdx: number;
  f0: number;
  f1: number;
  inp: Float64Array;
  hPrev: Float64Array;
  r: Float64Array;
  z: Float64Array;
  g: Float64Array;
  hTilde: Float64Array;
  h: Float64Array;
  rawLogits: Float64Array;
  logits: Float64Array;
  probs: Float64Array;
}

export class GruDktModel {
  readonly conceptIds: readonly string[];
  readonly conceptIndex: ReadonlyMap<string, number>;
  readonly numConcepts: number;
  readonly hiddenDim: number;
  readonly inputDim: number;
  readonly graphAlpha: number;
  readonly readoutBeta: number;
  readonly l2Lambda: number;
  readonly maxGradNorm: number;
  readonly edges: readonly ConceptGraphEdge[];

  readonly params: GruDktParameters;

  /** Row-normalized structural adjacency [N, N] for E_graph = (I + alpha * A_norm) * E. */
  readonly adjacencyNorm: Float64Array;
  /** Prerequisite readout propagation matrix [N, N] for logits = M_readout * rawLogits. */
  readonly readoutMatrix: Float64Array;

  #adamState: AdamState | null = null;

  constructor(config: GruDktConfig, preloadedParams?: GruDktParameters) {
    if (!Array.isArray(config.conceptIds) || config.conceptIds.length === 0) {
      throw new Error('GruDktModel requires at least 1 conceptId in vocabulary.');
    }

    const unique = new Set(config.conceptIds);
    if (unique.size !== config.conceptIds.length) {
      throw new Error('GruDktModel conceptIds vocabulary must contain unique entries.');
    }

    const hiddenDim = config.hiddenDim ?? 24;
    const inputDim = config.inputDim ?? Math.min(24, Math.max(8, hiddenDim));
    if (!Number.isInteger(hiddenDim) || hiddenDim < 2 || hiddenDim > 128) {
      throw new Error(`Invalid hiddenDim ${hiddenDim}: must be an integer in [2, 128].`);
    }
    if (!Number.isInteger(inputDim) || inputDim < 2 || inputDim > 128) {
      throw new Error(`Invalid inputDim ${inputDim}: must be an integer in [2, 128].`);
    }

    this.conceptIds = [...config.conceptIds];
    const idxMap = new Map<string, number>();
    for (let i = 0; i < this.conceptIds.length; i += 1) {
      idxMap.set(this.conceptIds[i], i);
    }
    this.conceptIndex = idxMap;
    this.numConcepts = this.conceptIds.length;
    this.hiddenDim = hiddenDim;
    this.inputDim = inputDim;
    this.graphAlpha = clamp(config.graphAlpha ?? 0.25, 0, 2.0);
    this.readoutBeta = clamp(config.readoutBeta ?? 0.35, 0, 0.95);
    this.l2Lambda = Math.max(0, config.l2Lambda ?? 1e-4);
    this.maxGradNorm = Math.max(0.1, config.maxGradNorm ?? 5.0);
    this.edges = (config.edges ?? []).map((e) => ({
      fromConceptId: e.fromConceptId,
      toConceptId: e.toConceptId,
      relation: e.relation,
      weight: e.weight ?? 1.0,
    }));

    this.adjacencyNorm = buildNormalizedAdjacency([...this.conceptIds], [...this.edges]);
    this.readoutMatrix = buildPrerequisiteReadoutMatrix(
      [...this.conceptIds],
      [...this.edges],
      this.readoutBeta,
    );

    if (preloadedParams) {
      this.params = preloadedParams;
    } else {
      const rng = createMulberry32(config.seed ?? 42);
      const n = this.numConcepts;
      const h = this.hiddenDim;
      const d = this.inputDim;

      this.params = {
        E: xavierInit(2 * n, d, rng),
        W_c: xavierInit(2, d, rng),
        W_r: xavierInit(h, d, rng),
        U_r: xavierInit(h, h, rng),
        b_r: zeros(h),
        W_z: xavierInit(h, d, rng),
        U_z: xavierInit(h, h, rng),
        b_z: zeros(h),
        W_h: xavierInit(h, d, rng),
        U_h: xavierInit(h, h, rng),
        b_h: zeros(h),
        W_out: xavierInit(n, h, rng),
        b_out: zeros(n),
      };
    }
  }

  /**
   * Encodes concept-ID interactions into numeric vocabulary indices,
   * dropping interactions whose conceptId is not in this vertical's vocabulary.
   */
  encodeInteractions(raw: RawConceptInteraction[]): DktInteraction[] {
    const out: DktInteraction[] = [];
    for (const item of raw) {
      const idx = this.conceptIndex.get(item.conceptId);
      if (idx === undefined) continue;
      out.push({
        conceptIdx: idx,
        wasCorrect: item.wasCorrect,
        elapsedDays: item.elapsedDays,
        statedConfidence: item.statedConfidence,
      });
    }
    return out;
  }

  /**
   * Computes graph-enriched interaction embeddings:
   *   E_graph[b*N + i, :] = E[b*N + i, :] + alpha * sum_j A_norm[i, j] * E[b*N + j, :]
   * for both incorrect (b=0) and correct (b=1) interaction blocks.
   */
  computeGraphEmbeddings(): Float64Array {
    const n = this.numConcepts;
    const d = this.inputDim;
    const alpha = this.graphAlpha;
    const E = this.params.E;
    const out = new Float64Array(E);

    if (alpha === 0 || this.edges.length === 0) {
      return out;
    }

    const A = this.adjacencyNorm;
    for (let block = 0; block < 2; block += 1) {
      const rowBase = block * n;
      for (let i = 0; i < n; i += 1) {
        const aRowOffset = i * n;
        const dstOffset = (rowBase + i) * d;
        for (let j = 0; j < n; j += 1) {
          const aij = A[aRowOffset + j];
          if (aij === 0) continue;
          const weight = alpha * aij;
          const srcOffset = (rowBase + j) * d;
          for (let k = 0; k < d; k += 1) {
            out[dstOffset + k] += weight * E[srcOffset + k];
          }
        }
      }
    }

    return out;
  }

  #computeReadout(h: Float64Array): {
    rawLogits: Float64Array;
    logits: Float64Array;
    probs: Float64Array;
  } {
    const n = this.numConcepts;
    const rawLogits = new Float64Array(n);
    matVecAdd(this.params.W_out, n, this.hiddenDim, h, this.params.b_out, rawLogits);

    const logits = new Float64Array(n);
    const M = this.readoutMatrix;
    for (let i = 0; i < n; i += 1) {
      let sum = 0;
      const offset = i * n;
      for (let j = 0; j < n; j += 1) {
        const mij = M[offset + j];
        if (mij !== 0) {
          sum += mij * rawLogits[j];
        }
      }
      logits[i] = sum;
    }

    const probs = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      probs[i] = sigmoid(logits[i]);
    }

    return { rawLogits, logits, probs };
  }

  #forwardWithCache(
    sequence: DktInteraction[],
    eGraph: Float64Array,
    initialHidden?: Float64Array,
  ): { caches: StepCache[]; finalHidden: Float64Array; finalProbs: Float64Array } {
    const n = this.numConcepts;
    const hDim = this.hiddenDim;
    const d = this.inputDim;
    const p = this.params;

    let hPrev = initialHidden ? new Float64Array(initialHidden) : zeros(hDim);
    const caches: StepCache[] = new Array(sequence.length);

    for (let t = 0; t < sequence.length; t += 1) {
      const step = sequence[t];
      if (step.conceptIdx < 0 || step.conceptIdx >= n) {
        throw new Error(
          `Interaction conceptIdx ${step.conceptIdx} out of bounds [0, ${n - 1}].`,
        );
      }

      const xIdx = step.conceptIdx + (step.wasCorrect ? n : 0);
      const f0 = Math.log1p(Math.max(0, step.elapsedDays ?? 0));
      const f1 =
        step.statedConfidence !== undefined && step.statedConfidence !== null
          ? clamp(step.statedConfidence, 0, 1)
          : 0.5;

      // Input vector: inp_t = E_graph[x_t] + f0 * W_c[0] + f1 * W_c[1]
      const inp = new Float64Array(d);
      const eOffset = xIdx * d;
      for (let k = 0; k < d; k += 1) {
        inp[k] = eGraph[eOffset + k] + f0 * p.W_c[k] + f1 * p.W_c[d + k];
      }

      // Reset gate: r_t = sigmoid(W_r * inp_t + U_r * h_{t-1} + b_r)
      const r = new Float64Array(hDim);
      for (let i = 0; i < hDim; i += 1) {
        let sum = p.b_r[i];
        const wOff = i * d;
        for (let k = 0; k < d; k += 1) sum += p.W_r[wOff + k] * inp[k];
        const uOff = i * hDim;
        for (let k = 0; k < hDim; k += 1) sum += p.U_r[uOff + k] * hPrev[k];
        r[i] = sigmoid(sum);
      }

      // Update gate: z_t = sigmoid(W_z * inp_t + U_z * h_{t-1} + b_z)
      const z = new Float64Array(hDim);
      for (let i = 0; i < hDim; i += 1) {
        let sum = p.b_z[i];
        const wOff = i * d;
        for (let k = 0; k < d; k += 1) sum += p.W_z[wOff + k] * inp[k];
        const uOff = i * hDim;
        for (let k = 0; k < hDim; k += 1) sum += p.U_z[uOff + k] * hPrev[k];
        z[i] = sigmoid(sum);
      }

      // Gated previous hidden: g_t = r_t (odot) h_{t-1}
      const g = new Float64Array(hDim);
      for (let i = 0; i < hDim; i += 1) {
        g[i] = r[i] * hPrev[i];
      }

      // Candidate hidden: h~_t = tanh(W_h * inp_t + U_h * g_t + b_h)
      const hTilde = new Float64Array(hDim);
      for (let i = 0; i < hDim; i += 1) {
        let sum = p.b_h[i];
        const wOff = i * d;
        for (let k = 0; k < d; k += 1) sum += p.W_h[wOff + k] * inp[k];
        const uOff = i * hDim;
        for (let k = 0; k < hDim; k += 1) sum += p.U_h[uOff + k] * g[k];
        hTilde[i] = Math.tanh(sum);
      }

      // New hidden state: h_t = (1 - z_t) * h_{t-1} + z_t * h~_t
      const h = new Float64Array(hDim);
      for (let i = 0; i < hDim; i += 1) {
        h[i] = (1 - z[i]) * hPrev[i] + z[i] * hTilde[i];
      }

      const { rawLogits, logits, probs } = this.#computeReadout(h);

      caches[t] = {
        xIdx,
        f0,
        f1,
        inp,
        hPrev,
        r,
        z,
        g,
        hTilde,
        h,
        rawLogits,
        logits,
        probs,
      };
      hPrev = h;
    }

    if (caches.length === 0) {
      const { probs } = this.#computeReadout(hPrev);
      return { caches, finalHidden: hPrev, finalProbs: probs };
    }

    const last = caches[caches.length - 1];
    return {
      caches,
      finalHidden: last.h,
      finalProbs: last.probs,
    };
  }

  /**
   * Runs a full forward pass over a sequence of learner interactions.
   */
  forwardSequence(
    sequence: DktInteraction[],
    initialHidden?: Float64Array,
  ): GruDktForwardResult {
    const eGraph = this.computeGraphEmbeddings();
    const { caches, finalHidden, finalProbs } = this.#forwardWithCache(
      sequence,
      eGraph,
      initialHidden,
    );

    return {
      hiddenStates: caches.map((c) => c.h),
      rawLogits: caches.map((c) => c.rawLogits),
      logits: caches.map((c) => c.logits),
      probabilities: caches.map((c) => c.probs),
      finalHidden,
      finalProbabilities: finalProbs,
    };
  }

  /**
   * Predicts next-step mastery probabilities for every concept in the vertical
   * after processing the learner's chronological interaction sequence.
   */
  predictMasteryArray(sequence: DktInteraction[]): Float64Array {
    return this.forwardSequence(sequence).finalProbabilities;
  }

  /**
   * Predicts next-step mastery probabilities keyed by conceptId.
   */
  predictMastery(sequence: DktInteraction[]): Map<string, number> {
    const probs = this.predictMasteryArray(sequence);
    const result = new Map<string, number>();
    for (let i = 0; i < this.numConcepts; i += 1) {
      result.set(this.conceptIds[i], probs[i]);
    }
    return result;
  }

  #createZeroGrads(): GruDktGradients {
    const n = this.numConcepts;
    const h = this.hiddenDim;
    const d = this.inputDim;
    return {
      E: zeros(2 * n * d),
      W_c: zeros(2 * d),
      W_r: zeros(h * d),
      U_r: zeros(h * h),
      b_r: zeros(h),
      W_z: zeros(h * d),
      U_z: zeros(h * h),
      b_z: zeros(h),
      W_h: zeros(h * d),
      U_h: zeros(h * h),
      b_h: zeros(h),
      W_out: zeros(n * h),
      b_out: zeros(n),
    };
  }

  /**
   * Computes exact mean binary cross-entropy + L2 regularization loss and
   * exact analytical Backpropagation Through Time (BPTT) gradients across
   * a batch of interaction sequences.
   */
  computeLossAndGradients(
    sequences: DktInteraction[][],
    l2Lambda: number = this.l2Lambda,
  ): GruDktLossAndGradResult {
    const n = this.numConcepts;
    const hDim = this.hiddenDim;
    const d = this.inputDim;
    const p = this.params;
    const grads = this.#createZeroGrads();
    const predictions: DktStepPrediction[] = [];

    let totalSteps = 0;
    for (const seq of sequences) {
      if (seq.length >= 2) {
        totalSteps += seq.length - 1;
      }
    }

    if (totalSteps === 0) {
      return {
        loss: 0,
        bceLoss: 0,
        l2Loss: 0,
        stepCount: 0,
        grads,
        predictions,
      };
    }

    const invK = 1 / totalSteps;
    const eGraph = this.computeGraphEmbeddings();
    const dEGraph = zeros(2 * n * d);
    const M = this.readoutMatrix;

    let bceSum = 0;

    // Reusable per-step scratch buffers for zero-GC-thrashing backward pass
    const dRawLogits = new Float64Array(n);
    const dh = new Float64Array(hDim);
    const dhNext = new Float64Array(hDim);
    const dpreH = new Float64Array(hDim);
    const dpreR = new Float64Array(hDim);
    const dpreZ = new Float64Array(hDim);
    const dg = new Float64Array(hDim);
    const dInp = new Float64Array(d);

    for (const seq of sequences) {
      if (seq.length < 2) continue;

      // Forward pass over steps 0 .. seq.length - 2 (predicting targets at 1 .. seq.length - 1)
      const prefix = seq.slice(0, seq.length - 1);
      const { caches } = this.#forwardWithCache(prefix, eGraph);

      // Accumulate forward loss & predictions
      for (let t = 0; t < caches.length; t += 1) {
        const nextStep = seq[t + 1];
        const targetConcept = nextStep.conceptIdx;
        if (targetConcept < 0 || targetConcept >= n) {
          throw new Error(
            `Target conceptIdx ${targetConcept} out of bounds [0, ${n - 1}].`,
          );
        }
        const targetY = nextStep.wasCorrect ? 1 : 0;
        const logitVal = caches[t].logits[targetConcept];
        const probVal = caches[t].probs[targetConcept];
        bceSum += binaryCrossEntropyFromLogit(logitVal, targetY);
        predictions.push({
          conceptIdx: targetConcept,
          target: targetY,
          prob: probVal,
        });
      }

      // Exact BPTT from t = T-2 down to 0
      dhNext.fill(0);

      for (let t = caches.length - 1; t >= 0; t -= 1) {
        const cache = caches[t];
        const nextStep = seq[t + 1];
        const targetConcept = nextStep.conceptIdx;
        const targetY = nextStep.wasCorrect ? 1 : 0;

        // 1. dL / dLogits[targetConcept] = (p[targetConcept] - y) / K
        const dLogitTarget = (cache.probs[targetConcept] - targetY) * invK;

        // 2. Through logits = M_readout * rawLogits => dRawLogits = M_readout^T * dLogits
        const mRowOffset = targetConcept * n;
        for (let j = 0; j < n; j += 1) {
          dRawLogits[j] = M[mRowOffset + j] * dLogitTarget;
        }

        // 3. Through rawLogits = W_out * h_t + b_out
        for (let j = 0; j < n; j += 1) {
          const drj = dRawLogits[j];
          if (drj === 0) continue;
          grads.b_out[j] += drj;
          const wOutOff = j * hDim;
          for (let k = 0; k < hDim; k += 1) {
            grads.W_out[wOutOff + k] += drj * cache.h[k];
          }
        }

        // dh_t = dhNext + W_out^T * dRawLogits
        dh.set(dhNext);
        matTransVecAdd(p.W_out, n, hDim, dRawLogits, dh);

        // 4. Through h_t = (1 - z_t) * h_{t-1} + z_t * h~_t
        //    and h~_t = tanh(pre_h_t)
        //    and z_t = sigmoid(pre_z_t)
        for (let i = 0; i < hDim; i += 1) {
          const dhi = dh[i];
          const zi = cache.z[i];
          const hTildeI = cache.hTilde[i];
          const dhTilde = zi * dhi;
          dpreH[i] = dhTilde * (1 - hTildeI * hTildeI);

          const dz = (hTildeI - cache.hPrev[i]) * dhi;
          dpreZ[i] = dz * zi * (1 - zi);
        }

        // 5. Candidate hidden weights & inputs: pre_h = W_h * inp + U_h * g + b_h
        for (let i = 0; i < hDim; i += 1) {
          grads.b_h[i] += dpreH[i];
        }
        outerAdd(dpreH, hDim, cache.inp, d, grads.W_h);
        outerAdd(dpreH, hDim, cache.g, hDim, grads.U_h);

        dg.fill(0);
        matTransVecAdd(p.U_h, hDim, hDim, dpreH, dg);

        dInp.fill(0);
        matTransVecAdd(p.W_h, hDim, d, dpreH, dInp);

        // 6 & 7. Through g_t = r_t * h_{t-1} and r_t = sigmoid(pre_r_t)
        for (let i = 0; i < hDim; i += 1) {
          const ri = cache.r[i];
          const dr = dg[i] * cache.hPrev[i];
          dpreR[i] = dr * ri * (1 - ri);
          grads.b_r[i] += dpreR[i];
        }
        outerAdd(dpreR, hDim, cache.inp, d, grads.W_r);
        outerAdd(dpreR, hDim, cache.hPrev, hDim, grads.U_r);
        matTransVecAdd(p.W_r, hDim, d, dpreR, dInp);

        // 8. Update gate weights & input gradients
        for (let i = 0; i < hDim; i += 1) {
          grads.b_z[i] += dpreZ[i];
        }
        outerAdd(dpreZ, hDim, cache.inp, d, grads.W_z);
        outerAdd(dpreZ, hDim, cache.hPrev, hDim, grads.U_z);
        matTransVecAdd(p.W_z, hDim, d, dpreZ, dInp);

        // 9. Combine dh_{t-1} for next BPTT step
        for (let i = 0; i < hDim; i += 1) {
          dhNext[i] = (1 - cache.z[i]) * dh[i] + dg[i] * cache.r[i];
        }
        matTransVecAdd(p.U_r, hDim, hDim, dpreR, dhNext);
        matTransVecAdd(p.U_z, hDim, hDim, dpreZ, dhNext);

        // 10. Through inp_t = E_graph[x_t] + f0 * W_c[0] + f1 * W_c[1]
        const eOffset = cache.xIdx * d;
        for (let k = 0; k < d; k += 1) {
          const dk = dInp[k];
          dEGraph[eOffset + k] += dk;
          grads.W_c[k] += cache.f0 * dk;
          grads.W_c[d + k] += cache.f1 * dk;
        }
      }
    }

    // 11. Exact backward through E_graph_b = (I + alpha * A_norm) * E_b:
    //     dE_b = dE_graph_b + alpha * A_norm^T * dE_graph_b
    grads.E.set(dEGraph);
    if (this.graphAlpha !== 0 && this.edges.length > 0) {
      const A = this.adjacencyNorm;
      const alpha = this.graphAlpha;
      for (let block = 0; block < 2; block += 1) {
        const rowBase = block * n;
        for (let i = 0; i < n; i += 1) {
          const aRowOffset = i * n;
          const srcOffset = (rowBase + i) * d;
          for (let j = 0; j < n; j += 1) {
            const aij = A[aRowOffset + j];
            if (aij === 0) continue;
            const weight = alpha * aij;
            const dstOffset = (rowBase + j) * d;
            for (let k = 0; k < d; k += 1) {
              grads.E[dstOffset + k] += weight * dEGraph[srcOffset + k];
            }
          }
        }
      }
    }

    // 12. L2 regularization on non-bias weights
    let l2SumSq = 0;
    if (l2Lambda > 0) {
      for (const key of WEIGHT_DECAY_KEYS) {
        const w = p[key];
        const g = grads[key];
        for (let i = 0; i < w.length; i += 1) {
          const wi = w[i];
          l2SumSq += wi * wi;
          g[i] += l2Lambda * wi;
        }
      }
    }

    const bceLoss = bceSum * invK;
    const l2Loss = 0.5 * l2Lambda * l2SumSq;
    return {
      loss: bceLoss + l2Loss,
      bceLoss,
      l2Loss,
      stepCount: totalSteps,
      grads,
      predictions,
    };
  }

  #paramList(): Float64Array[] {
    return GRU_DKT_PARAM_KEYS.map((k) => this.params[k]);
  }

  #gradList(grads: GruDktGradients): Float64Array[] {
    return GRU_DKT_PARAM_KEYS.map((k) => grads[k]);
  }

  /**
   * Trains the GRU-DKT network over one or more interaction sequences for multiple epochs.
   */
  trainEpochs(
    sequences: DktInteraction[][],
    options: TrainEpochsOptions = {},
  ): TrainEpochsResult {
    const epochs = Math.max(1, options.epochs ?? 40);
    const optimizer = options.optimizer ?? 'adam';
    const learningRate = options.learningRate ?? (optimizer === 'adam' ? 0.02 : 0.05);
    const l2Lambda = options.l2Lambda ?? this.l2Lambda;
    const maxGradNorm = options.maxGradNorm ?? this.maxGradNorm;

    const paramArrays = this.#paramList();
    if (optimizer === 'adam' && !this.#adamState) {
      this.#adamState = createAdamState(paramArrays);
    }

    const lossHistory: number[] = [];
    let trainedSteps = 0;
    let lastPredictions: DktStepPrediction[] = [];

    for (let epoch = 0; epoch < epochs; epoch += 1) {
      const { loss, stepCount, grads, predictions } = this.computeLossAndGradients(
        sequences,
        l2Lambda,
      );
      trainedSteps = stepCount;
      lossHistory.push(loss);
      lastPredictions = predictions;

      if (stepCount === 0) {
        break;
      }

      const gradArrays = this.#gradList(grads);
      clipGlobalNorm(gradArrays, maxGradNorm);

      if (optimizer === 'adam') {
        adamStep(paramArrays, gradArrays, this.#adamState!, learningRate);
      } else {
        sgdStep(paramArrays, gradArrays, learningRate);
      }
    }

    // Re-evaluate after final gradient step for accurate final loss & AUC
    const finalEval = this.evaluate(sequences);
    const trainAuc =
      finalEval.rocAuc ??
      computeRocAuc(
        lastPredictions.map((x) => x.target),
        lastPredictions.map((x) => x.prob),
      );

    let validationAuc: number | null = null;
    if (options.validationSequences && options.validationSequences.length > 0) {
      validationAuc = this.evaluate(options.validationSequences).rocAuc;
    }

    return {
      epochsRun: lossHistory.length,
      initialLoss: lossHistory[0] ?? 0,
      finalLoss: finalEval.stepCount > 0 ? finalEval.loss : (lossHistory[lossHistory.length - 1] ?? 0),
      lossHistory,
      trainedSteps,
      trainAuc,
      validationAuc,
    };
  }

  /**
   * Fast online single-sequence update after new learner reviews arrive.
   */
  onlineUpdate(
    sequence: DktInteraction[],
    options: OnlineUpdateOptions = {},
  ): OnlineUpdateResult {
    const steps = Math.max(1, options.steps ?? 1);
    const optimizer = options.optimizer ?? 'sgd';
    const learningRate = options.learningRate ?? (optimizer === 'adam' ? 0.01 : 0.03);
    const l2Lambda = options.l2Lambda ?? this.l2Lambda;
    const maxGradNorm = options.maxGradNorm ?? this.maxGradNorm;

    const paramArrays = this.#paramList();
    if (optimizer === 'adam' && !this.#adamState) {
      this.#adamState = createAdamState(paramArrays);
    }

    let lastLoss = 0;
    let lastStepCount = 0;
    let lastGradNorm = 0;

    for (let s = 0; s < steps; s += 1) {
      const { loss, stepCount, grads } = this.computeLossAndGradients([sequence], l2Lambda);
      lastLoss = loss;
      lastStepCount = stepCount;
      if (stepCount === 0) break;

      const gradArrays = this.#gradList(grads);
      lastGradNorm = clipGlobalNorm(gradArrays, maxGradNorm);
      if (optimizer === 'adam') {
        adamStep(paramArrays, gradArrays, this.#adamState!, learningRate);
      } else {
        sgdStep(paramArrays, gradArrays, learningRate);
      }
    }

    return {
      loss: lastLoss,
      stepCount: lastStepCount,
      gradNorm: lastGradNorm,
    };
  }

  /**
   * Evaluates next-step BCE loss, classification accuracy, and ROC-AUC on sequences.
   */
  evaluate(sequences: DktInteraction[][]): EvaluationResult {
    const eGraph = this.computeGraphEmbeddings();
    const targets: number[] = [];
    const probs: number[] = [];
    let bceSum = 0;
    let correctCount = 0;

    for (const seq of sequences) {
      if (seq.length < 2) continue;
      const prefix = seq.slice(0, seq.length - 1);
      const { caches } = this.#forwardWithCache(prefix, eGraph);

      for (let t = 0; t < caches.length; t += 1) {
        const nextStep = seq[t + 1];
        const c = nextStep.conceptIdx;
        const y = nextStep.wasCorrect ? 1 : 0;
        const logitVal = caches[t].logits[c];
        const probVal = caches[t].probs[c];
        bceSum += binaryCrossEntropyFromLogit(logitVal, y);
        targets.push(y);
        probs.push(probVal);
        if ((probVal >= 0.5 ? 1 : 0) === y) {
          correctCount += 1;
        }
      }
    }

    const stepCount = targets.length;
    if (stepCount === 0) {
      return { loss: 0, accuracy: 0, rocAuc: null, stepCount: 0 };
    }

    return {
      loss: bceSum / stepCount,
      accuracy: correctCount / stepCount,
      rocAuc: computeRocAuc(targets, probs),
      stepCount,
    };
  }

  /**
   * Serializes all model metadata and weight tensors to a clean, ONNX-exportable JSON snapshot.
   */
  serializeWeights(): SerializedGruDktWeights {
    const n = this.numConcepts;
    const h = this.hiddenDim;
    const d = this.inputDim;

    const shapes: Record<GruDktParamKey, number[]> = {
      E: [2 * n, d],
      W_c: [2, d],
      W_r: [h, d],
      U_r: [h, h],
      b_r: [h],
      W_z: [h, d],
      U_z: [h, h],
      b_z: [h],
      W_h: [h, d],
      U_h: [h, h],
      b_h: [h],
      W_out: [n, h],
      b_out: [n],
    };

    const tensors = {} as Record<GruDktParamKey, SerializedTensor>;
    for (const key of GRU_DKT_PARAM_KEYS) {
      tensors[key] = {
        name: key,
        shape: shapes[key],
        dtype: 'float64',
        data: Array.from(this.params[key]),
      };
    }

    return {
      format: 'socrates-gru-dkt-v1',
      onnxExportReady: true,
      conceptIds: [...this.conceptIds],
      hiddenDim: this.hiddenDim,
      inputDim: this.inputDim,
      graphAlpha: this.graphAlpha,
      readoutBeta: this.readoutBeta,
      l2Lambda: this.l2Lambda,
      maxGradNorm: this.maxGradNorm,
      edges: this.edges.map((e) => ({ ...e })),
      tensors,
    };
  }

  /**
   * Reconstructs an identical GruDktModel from a serialized weight snapshot.
   */
  static deserializeWeights(snapshot: SerializedGruDktWeights): GruDktModel {
    if (!snapshot || snapshot.format !== 'socrates-gru-dkt-v1') {
      throw new Error(
        `Unsupported DKT weights format: ${String((snapshot as { format?: unknown })?.format)}`,
      );
    }

    const n = snapshot.conceptIds.length;
    const h = snapshot.hiddenDim;
    const d = snapshot.inputDim;

    const expectedLengths: Record<GruDktParamKey, number> = {
      E: 2 * n * d,
      W_c: 2 * d,
      W_r: h * d,
      U_r: h * h,
      b_r: h,
      W_z: h * d,
      U_z: h * h,
      b_z: h,
      W_h: h * d,
      U_h: h * h,
      b_h: h,
      W_out: n * h,
      b_out: n,
    };

    const restored = {} as GruDktParameters;
    for (const key of GRU_DKT_PARAM_KEYS) {
      const tensor = snapshot.tensors?.[key];
      if (!tensor || !Array.isArray(tensor.data)) {
        throw new Error(`Missing serialized DKT tensor: ${key}`);
      }
      const expected = expectedLengths[key];
      if (tensor.data.length !== expected) {
        throw new Error(
          `Tensor ${key} length mismatch: expected ${expected}, got ${tensor.data.length}`,
        );
      }
      const arr = new Float64Array(expected);
      for (let i = 0; i < expected; i += 1) {
        const val = tensor.data[i];
        if (!Number.isFinite(val)) {
          throw new Error(`Non-finite value in serialized DKT tensor ${key}[${i}]`);
        }
        arr[i] = val;
      }
      restored[key] = arr;
    }

    return new GruDktModel(
      {
        conceptIds: snapshot.conceptIds,
        hiddenDim: snapshot.hiddenDim,
        inputDim: snapshot.inputDim,
        graphAlpha: snapshot.graphAlpha,
        readoutBeta: snapshot.readoutBeta,
        l2Lambda: snapshot.l2Lambda,
        maxGradNorm: snapshot.maxGradNorm,
        edges: snapshot.edges,
      },
      restored,
    );
  }
}
