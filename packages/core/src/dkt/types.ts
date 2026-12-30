/**
 * Types for Socrates Per-Vertical Deep Knowledge Tracing (DKT) Engine.
 *
 * Pure TypeScript, zero-native-dependency sequence-level latent mastery model
 * combining a Gated Recurrent Unit (GRU) with prerequisite-graph structural
 * embeddings, analytical BPTT, and ONNX-exportable tensor serialization.
 */

export type ConceptEdgeRelation = 'requires' | 'part_of' | 'related' | 'contrasts_with';

export interface ConceptGraphEdge {
  /** Dependent / source concept ID (for 'requires', fromConceptId requires toConceptId). */
  fromConceptId: string;
  /** Prerequisite / target concept ID. */
  toConceptId: string;
  relation: ConceptEdgeRelation;
  weight?: number;
}

export interface DktInteraction {
  /** 0-based index into the model's conceptIds vocabulary. */
  conceptIdx: number;
  /** Whether the learner answered the item correctly. */
  wasCorrect: boolean;
  /** Elapsed days since previous review of this concept (defaults to 0). */
  elapsedDays?: number;
  /** Learner's stated confidence in [0, 1] (defaults to 0.5 when absent). */
  statedConfidence?: number | null;
}

export interface RawConceptInteraction {
  conceptId: string;
  wasCorrect: boolean;
  elapsedDays?: number;
  statedConfidence?: number | null;
  reviewedAt?: string;
}

export interface GruDktConfig {
  /** Ordered vocabulary of concept IDs belonging to a vertical. */
  conceptIds: string[];
  /** Recurrent GRU hidden dimension H (default: 24, recommended 16..64). */
  hiddenDim?: number;
  /** Input interaction embedding dimension D (default: 16). */
  inputDim?: number;
  /** Graph propagation strength alpha for E_graph = E + alpha * A_norm * E (default: 0.25). */
  graphAlpha?: number;
  /** Prerequisite readout smoothing beta for zero-shot/dependent transfer (default: 0.35). */
  readoutBeta?: number;
  /** Concept edges within the vertical for structural & prerequisite propagation. */
  edges?: ConceptGraphEdge[];
  /** Deterministic PRNG seed for Xavier initialization (default: 42). */
  seed?: number;
  /** L2 weight decay coefficient applied to non-bias weight tensors (default: 1e-4). */
  l2Lambda?: number;
  /** Global gradient norm clip threshold (default: 5.0). */
  maxGradNorm?: number;
}

export interface GruDktForwardResult {
  hiddenStates: Float64Array[];
  rawLogits: Float64Array[];
  logits: Float64Array[];
  probabilities: Float64Array[];
  finalHidden: Float64Array;
  finalProbabilities: Float64Array;
}

export interface GruDktParameters {
  /** Interaction embeddings [2N, D]: rows 0..N-1 = incorrect, rows N..2N-1 = correct. */
  E: Float64Array;
  /** Continuous feature projection [2, D] for [log(1 + elapsedDays), confidence]. */
  W_c: Float64Array;
  /** Reset gate input weights [H, D]. */
  W_r: Float64Array;
  /** Reset gate recurrent weights [H, H]. */
  U_r: Float64Array;
  /** Reset gate bias [H]. */
  b_r: Float64Array;
  /** Update gate input weights [H, D]. */
  W_z: Float64Array;
  /** Update gate recurrent weights [H, H]. */
  U_z: Float64Array;
  /** Update gate bias [H]. */
  b_z: Float64Array;
  /** Candidate hidden input weights [H, D]. */
  W_h: Float64Array;
  /** Candidate hidden recurrent weights [H, H]. */
  U_h: Float64Array;
  /** Candidate hidden bias [H]. */
  b_h: Float64Array;
  /** Readout weights [N, H]. */
  W_out: Float64Array;
  /** Readout bias [N]. */
  b_out: Float64Array;
}

export type GruDktParamKey = keyof GruDktParameters;

export type GruDktGradients = GruDktParameters;

export interface DktStepPrediction {
  conceptIdx: number;
  target: number;
  prob: number;
}

export interface GruDktLossAndGradResult {
  /** Total objective: bceLoss + l2Loss. */
  loss: number;
  /** Mean binary cross-entropy loss across all next-step targets. */
  bceLoss: number;
  /** L2 regularization penalty: 0.5 * l2Lambda * sum(w^2). */
  l2Loss: number;
  /** Total number of next-step prediction targets evaluated. */
  stepCount: number;
  /** Exact analytical BPTT gradients matching every parameter tensor. */
  grads: GruDktGradients;
  /** Per-step target and predicted probability pairs. */
  predictions: DktStepPrediction[];
}

export type DktOptimizerKind = 'adam' | 'sgd';

export interface TrainEpochsOptions {
  epochs?: number;
  learningRate?: number;
  optimizer?: DktOptimizerKind;
  l2Lambda?: number;
  maxGradNorm?: number;
  validationSequences?: DktInteraction[][];
}

export interface TrainEpochsResult {
  epochsRun: number;
  initialLoss: number;
  finalLoss: number;
  lossHistory: number[];
  trainedSteps: number;
  trainAuc: number | null;
  validationAuc: number | null;
}

export interface OnlineUpdateOptions {
  steps?: number;
  learningRate?: number;
  optimizer?: DktOptimizerKind;
  l2Lambda?: number;
  maxGradNorm?: number;
}

export interface OnlineUpdateResult {
  loss: number;
  stepCount: number;
  gradNorm: number;
}

export interface EvaluationResult {
  loss: number;
  accuracy: number;
  rocAuc: number | null;
  stepCount: number;
}

export interface SerializedTensor {
  name: GruDktParamKey;
  shape: number[];
  dtype: 'float64';
  data: number[];
}

export interface SerializedGruDktWeights {
  format: 'socrates-gru-dkt-v1';
  onnxExportReady: true;
  conceptIds: string[];
  hiddenDim: number;
  inputDim: number;
  graphAlpha: number;
  readoutBeta: number;
  l2Lambda: number;
  maxGradNorm: number;
  edges: ConceptGraphEdge[];
  tensors: Record<GruDktParamKey, SerializedTensor>;
}

export interface TrainVerticalDktOptions {
  vertical: string;
  hiddenDim?: number;
  inputDim?: number;
  epochs?: number;
  learningRate?: number;
  seed?: number;
  l2Lambda?: number;
  graphAlpha?: number;
  readoutBeta?: number;
  now?: Date;
}

export interface TrainVerticalDktResult {
  vertical: string;
  conceptCount: number;
  trainedSamples: number;
  initialLoss: number;
  finalLoss: number;
  trainAuc: number | null;
  validationAuc: number | null;
  modelVersion: number;
  persisted: boolean;
}

export interface OnlineUpdateVerticalDktOptions {
  vertical: string;
  learningRate?: number;
  steps?: number;
  now?: Date;
  seed?: number;
}

export interface OnlineUpdateVerticalDktResult {
  vertical: string;
  updated: boolean;
  loss: number | null;
  stepCount: number;
  modelVersion: number | null;
}

export type VerticalModelSource = 'persisted' | 'on_the_fly' | 'graph_prior_fallback';

export interface PredictVerticalMasteryOptions {
  vertical: string;
  now?: Date;
  fadingThreshold?: number;
  seed?: number;
}

export interface ConceptMasteryPrediction {
  conceptId: string;
  title: string;
  dktMasteryProb: number;
  fsrsRetrievability: number | null;
  combinedRisk: number;
  isUntested: boolean;
  reviewCount: number;
  weakPrerequisites: string[];
  predictedFading: boolean;
}

export interface PredictVerticalMasteryResult {
  vertical: string;
  modelSource: VerticalModelSource;
  modelVersion: number | null;
  trainedSamples: number;
  validationAuc: number | null;
  predictions: ConceptMasteryPrediction[];
}

export interface CrossConceptRecommendationsOptions {
  vertical: string;
  limit?: number;
  threshold?: number;
  now?: Date;
  seed?: number;
}

export type RecommendationReason =
  | 'untested_weak_prerequisites'
  | 'dkt_fading'
  | 'fsrs_fading'
  | 'low_mastery';

export interface CrossConceptRecommendation extends ConceptMasteryPrediction {
  reason: RecommendationReason;
  weakPrerequisiteTitles: string[];
}

export interface CrossConceptRecommendationsResult {
  vertical: string;
  modelSource: VerticalModelSource;
  recommendations: CrossConceptRecommendation[];
}
