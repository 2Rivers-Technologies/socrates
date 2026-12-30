/**
 * Per-Vertical Deep Knowledge Tracing (DKT) Service with SQLite Persistence
 * and FSRS-6 Hybrid Weak/Fading Concept Prediction.
 *
 * Groups concepts strictly by vertical (`concepts.domain`, e.g., `medicine`,
 * `computer_science`, `engineering`, `physics`), loads chronological review_logs
 * and prerequisite edges, trains/persists per-vertical GRU-DKT models into
 * `dkt_vertical_models`, and fuses DKT latent mastery with FSRS-6 retrievability.
 */

import type Database from 'better-sqlite3';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import { GruDktModel } from './gru-dkt.js';
import { buildPrerequisiteReadoutMatrix, clamp, logit, sigmoid } from './math.js';
import type {
  ConceptGraphEdge,
  ConceptMasteryPrediction,
  CrossConceptRecommendation,
  CrossConceptRecommendationsOptions,
  CrossConceptRecommendationsResult,
  DktInteraction,
  OnlineUpdateVerticalDktOptions,
  OnlineUpdateVerticalDktResult,
  PredictVerticalMasteryOptions,
  PredictVerticalMasteryResult,
  RecommendationReason,
  SerializedGruDktWeights,
  TrainVerticalDktOptions,
  TrainVerticalDktResult,
  VerticalModelSource,
} from './types.js';

const MIN_LOGS_FOR_NEURAL_DKT = 3;
const MAX_WINDOW_LENGTH = 128;

// FSRS-6 default forgetting curve decay parameter w20 (gives R(S, S) === 0.90)
const FSRS6_DECAY = 0.1542;
const FSRS6_FACTOR = Math.pow(0.9, -1 / FSRS6_DECAY) - 1;

const CREATE_DKT_MODELS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS dkt_vertical_models (
  vertical TEXT PRIMARY KEY,
  model_version INTEGER NOT NULL DEFAULT 1,
  hidden_dim INTEGER NOT NULL,
  weights_json TEXT NOT NULL,
  concept_vocab_json TEXT NOT NULL,
  trained_samples INTEGER NOT NULL DEFAULT 0,
  validation_auc REAL,
  updated_at TEXT NOT NULL
);
`;

interface ConceptRow {
  id: string;
  title: string;
  domain: string;
  mastery_level: number;
  confidence_bias: number;
  last_tested_at: string | null;
}

interface EdgeRow {
  from_concept_id: string;
  to_concept_id: string;
  relation: ConceptGraphEdge['relation'];
  weight: number;
}

interface ReviewLogRow {
  id: string;
  card_id: string;
  session_id: string | null;
  was_correct: number;
  stated_confidence: number | null;
  reviewed_at: string;
  concept_id: string;
}

interface FsrsCardRow {
  concept_id: string;
  stability: number;
  reps: number;
  due_at: string;
  last_review_at: string | null;
}

interface PersistedDktModelRow {
  vertical: string;
  model_version: number;
  hidden_dim: number;
  weights_json: string;
  concept_vocab_json: string;
  trained_samples: number;
  validation_auc: number | null;
  updated_at: string;
}

interface VerticalDataset {
  concepts: ConceptRow[];
  conceptIds: string[];
  conceptIndex: Map<string, number>;
  edges: ConceptGraphEdge[];
  interactions: DktInteraction[];
  reviewCountByConcept: Map<string, number>;
  correctCountByConcept: Map<string, number>;
}

/**
 * Computes FSRS-6 power-law retrievability R(t, S) in [0, 1].
 */
export function computeFsrs6Retrievability(
  stability: number,
  elapsedDays: number,
): number {
  if (stability <= 0) return 0;
  const t = Math.max(0, elapsedDays);
  return clamp(Math.pow(1 + (FSRS6_FACTOR * t) / Math.max(0.1, stability), -FSRS6_DECAY), 0, 1);
}

/**
 * Ensures the `dkt_vertical_models` table exists (matching `0003_wave2.sql`).
 */
export function ensureDktModelsTable(db: Database.Database): void {
  db.exec(CREATE_DKT_MODELS_TABLE_SQL);
}

function hasDktModelsTable(db: Database.Database): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'dkt_vertical_models'`,
    )
    .get() as { present?: number } | undefined;
  return row?.present === 1;
}

function loadVerticalDataset(db: Database.Database, vertical: string): VerticalDataset {
  const concepts = db
    .prepare(
      `SELECT id, title, domain, mastery_level, confidence_bias, last_tested_at
       FROM concepts
       WHERE domain = ? AND deprecated_at IS NULL
       ORDER BY created_at ASC, id ASC`,
    )
    .all(vertical) as ConceptRow[];

  const conceptIds = concepts.map((c) => c.id);
  const conceptIndex = new Map<string, number>();
  for (let i = 0; i < conceptIds.length; i += 1) {
    conceptIndex.set(conceptIds[i], i);
  }

  const edgeRows = db
    .prepare(
      `SELECT e.from_concept_id, e.to_concept_id, e.relation, e.weight
       FROM concept_edges e
       JOIN concepts c_from ON c_from.id = e.from_concept_id
       JOIN concepts c_to ON c_to.id = e.to_concept_id
       WHERE c_from.domain = ? AND c_to.domain = ?
         AND c_from.deprecated_at IS NULL AND c_to.deprecated_at IS NULL
       ORDER BY e.from_concept_id ASC, e.to_concept_id ASC, e.relation ASC`,
    )
    .all(vertical, vertical) as EdgeRow[];

  const edges: ConceptGraphEdge[] = edgeRows.map((r) => ({
    fromConceptId: r.from_concept_id,
    toConceptId: r.to_concept_id,
    relation: r.relation,
    weight: r.weight,
  }));

  const logRows = db
    .prepare(
      `SELECT
         rl.id,
         rl.card_id,
         rl.session_id,
         rl.was_correct,
         rl.stated_confidence,
         rl.reviewed_at,
         fc.concept_id
       FROM review_logs rl
       JOIN fsrs_cards fc ON fc.id = rl.card_id
       JOIN concepts c ON c.id = fc.concept_id
       WHERE c.domain = ? AND c.deprecated_at IS NULL
       ORDER BY rl.reviewed_at ASC, rl.rowid ASC`,
    )
    .all(vertical) as ReviewLogRow[];

  const interactions: DktInteraction[] = [];
  const lastSeenMsByConcept = new Map<string, number>();
  const reviewCountByConcept = new Map<string, number>();
  const correctCountByConcept = new Map<string, number>();

  for (const row of logRows) {
    const idx = conceptIndex.get(row.concept_id);
    if (idx === undefined) continue;

    const tsMs = Date.parse(row.reviewed_at);
    const prevMs = lastSeenMsByConcept.get(row.concept_id);
    const elapsedDays =
      prevMs !== undefined && Number.isFinite(tsMs) && Number.isFinite(prevMs)
        ? Math.max(0, (tsMs - prevMs) / 86_400_000)
        : 0;
    if (Number.isFinite(tsMs)) {
      lastSeenMsByConcept.set(row.concept_id, tsMs);
    }

    const wasCorrect = row.was_correct === 1;
    interactions.push({
      conceptIdx: idx,
      wasCorrect,
      elapsedDays,
      statedConfidence: row.stated_confidence,
    });

    reviewCountByConcept.set(
      row.concept_id,
      (reviewCountByConcept.get(row.concept_id) ?? 0) + 1,
    );
    if (wasCorrect) {
      correctCountByConcept.set(
        row.concept_id,
        (correctCountByConcept.get(row.concept_id) ?? 0) + 1,
      );
    }
  }

  return {
    concepts,
    conceptIds,
    conceptIndex,
    edges,
    interactions,
    reviewCountByConcept,
    correctCountByConcept,
  };
}

/**
 * Segments long chronological interaction streams into overlapping windows
 * so BPTT stays fast and bounded while preserving recent context.
 */
function chunkSequenceForBptt(
  sequence: DktInteraction[],
  maxWindow = MAX_WINDOW_LENGTH,
): DktInteraction[][] {
  if (sequence.length <= maxWindow) {
    return sequence.length >= 2 ? [sequence] : [];
  }
  const stride = Math.max(16, Math.floor(maxWindow / 2));
  const chunks: DktInteraction[][] = [];
  for (let start = 0; start < sequence.length - 1; start += stride) {
    const end = Math.min(sequence.length, start + maxWindow);
    const slice = sequence.slice(start, end);
    if (slice.length >= 2) {
      chunks.push(slice);
    }
    if (end === sequence.length) break;
  }
  return chunks;
}

function loadFsrsRetrievabilityByConcept(
  db: Database.Database,
  vertical: string,
  now: Date,
): Map<string, number> {
  const nowMs = now.getTime();
  const rows = db
    .prepare(
      `SELECT fc.concept_id, fc.stability, fc.reps, fc.due_at, fc.last_review_at
       FROM fsrs_cards fc
       JOIN concepts c ON c.id = fc.concept_id
       WHERE c.domain = ? AND c.deprecated_at IS NULL AND fc.suspended = 0`,
    )
    .all(vertical) as FsrsCardRow[];

  const perConcept = new Map<string, number[]>();
  for (const row of rows) {
    if (row.reps <= 0 || row.stability <= 0) continue;
    const dueMs = Date.parse(row.due_at);
    const lastMs = row.last_review_at
      ? Date.parse(row.last_review_at)
      : Number.isFinite(dueMs)
        ? dueMs - row.stability * 86_400_000
        : nowMs;
    const elapsedDays = Number.isFinite(lastMs) ? Math.max(0, (nowMs - lastMs) / 86_400_000) : 0;
    const r = computeFsrs6Retrievability(row.stability, elapsedDays);
    const bucket = perConcept.get(row.concept_id);
    if (bucket) {
      bucket.push(r);
    } else {
      perConcept.set(row.concept_id, [r]);
    }
  }

  const out = new Map<string, number>();
  for (const [conceptId, values] of perConcept.entries()) {
    if (values.length === 0) continue;
    let sum = 0;
    let minVal = 1;
    for (const v of values) {
      sum += v;
      if (v < minVal) minVal = v;
    }
    const meanVal = sum / values.length;
    // Conservative blend favors flagging the most fragile card under a concept
    out.set(conceptId, Number((0.6 * minVal + 0.4 * meanVal).toFixed(6)));
  }
  return out;
}

function loadPersistedModel(
  db: Database.Database,
  vertical: string,
): { row: PersistedDktModelRow; model: GruDktModel } | null {
  if (!hasDktModelsTable(db)) return null;

  const row = db
    .prepare(
      `SELECT vertical, model_version, hidden_dim, weights_json, concept_vocab_json,
              trained_samples, validation_auc, updated_at
       FROM dkt_vertical_models
       WHERE vertical = ?`,
    )
    .get(vertical) as PersistedDktModelRow | undefined;

  if (!row) return null;

  try {
    const parsed = JSON.parse(row.weights_json) as SerializedGruDktWeights;
    const model = GruDktModel.deserializeWeights(parsed);
    return { row, model };
  } catch {
    return null;
  }
}

function vocabMatches(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Trains a per-vertical GRU-DKT model over chronological `review_logs` +
 * `concept_edges` and persists the serialized weight tensors to SQLite
 * (`dkt_vertical_models`) via the single-writer queue.
 */
export async function trainVerticalDkt(
  db: Database.Database,
  writerQueue: SingleWriterQueue,
  options: TrainVerticalDktOptions,
): Promise<TrainVerticalDktResult> {
  const vertical = options.vertical.trim();
  if (!vertical) {
    throw new Error('trainVerticalDkt requires a non-empty vertical name.');
  }

  const dataset = loadVerticalDataset(db, vertical);
  if (dataset.conceptIds.length === 0) {
    return {
      vertical,
      conceptCount: 0,
      trainedSamples: 0,
      initialLoss: 0,
      finalLoss: 0,
      trainAuc: null,
      validationAuc: null,
      modelVersion: 0,
      persisted: false,
    };
  }

  const hiddenDim = options.hiddenDim ?? 24;
  const inputDim = options.inputDim ?? Math.min(24, Math.max(8, hiddenDim));
  const epochs = options.epochs ?? 45;
  const learningRate = options.learningRate ?? 0.02;
  const seed = options.seed ?? 42;
  const nowIso = (options.now ?? new Date()).toISOString();

  const model = new GruDktModel({
    conceptIds: dataset.conceptIds,
    hiddenDim,
    inputDim,
    graphAlpha: options.graphAlpha ?? 0.25,
    readoutBeta: options.readoutBeta ?? 0.35,
    edges: dataset.edges,
    seed,
    l2Lambda: options.l2Lambda ?? 1e-4,
  });

  const interactions = dataset.interactions;
  let initialLoss = 0;
  let finalLoss = 0;
  let trainAuc: number | null = null;
  let validationAuc: number | null = null;

  if (interactions.length >= 2) {
    // Chronological walk-forward validation when enough interactions exist
    if (interactions.length >= 10) {
      const splitIdx = Math.max(4, Math.floor(interactions.length * 0.8));
      const trainPrefix = interactions.slice(0, splitIdx);
      const valTail = interactions.slice(Math.max(0, splitIdx - 1));

      const evalModel = new GruDktModel({
        conceptIds: dataset.conceptIds,
        hiddenDim,
        inputDim,
        graphAlpha: options.graphAlpha ?? 0.25,
        readoutBeta: options.readoutBeta ?? 0.35,
        edges: dataset.edges,
        seed,
        l2Lambda: options.l2Lambda ?? 1e-4,
      });

      const valSplitTrain = evalModel.trainEpochs(chunkSequenceForBptt(trainPrefix), {
        epochs,
        learningRate,
        optimizer: 'adam',
        validationSequences: chunkSequenceForBptt(valTail),
      });
      validationAuc = valSplitTrain.validationAuc;
    }

    // Train production model on full vertical history
    const trainChunks = chunkSequenceForBptt(interactions);
    const fullResult = model.trainEpochs(trainChunks, {
      epochs,
      learningRate,
      optimizer: 'adam',
    });

    initialLoss = fullResult.initialLoss;
    finalLoss = fullResult.finalLoss;
    trainAuc = fullResult.trainAuc;
    if (validationAuc === null) {
      validationAuc = trainAuc;
    }
  }

  const serialized = model.serializeWeights();
  const weightsJson = JSON.stringify(serialized);
  const conceptVocabJson = JSON.stringify(dataset.conceptIds);
  const trainedSamples = Math.max(0, interactions.length - 1);

  const modelVersion = await writerQueue.writeTransaction((writeDb) => {
    ensureDktModelsTable(writeDb);

    const existing = writeDb
      .prepare('SELECT model_version FROM dkt_vertical_models WHERE vertical = ?')
      .get(vertical) as { model_version: number } | undefined;

    const nextVersion = (existing?.model_version ?? 0) + 1;

    writeDb
      .prepare(
        `INSERT INTO dkt_vertical_models (
           vertical, model_version, hidden_dim, weights_json, concept_vocab_json,
           trained_samples, validation_auc, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(vertical) DO UPDATE SET
           model_version = excluded.model_version,
           hidden_dim = excluded.hidden_dim,
           weights_json = excluded.weights_json,
           concept_vocab_json = excluded.concept_vocab_json,
           trained_samples = excluded.trained_samples,
           validation_auc = excluded.validation_auc,
           updated_at = excluded.updated_at`,
      )
      .run(
        vertical,
        nextVersion,
        hiddenDim,
        weightsJson,
        conceptVocabJson,
        trainedSamples,
        validationAuc,
        nowIso,
      );

    return nextVersion;
  });

  return {
    vertical,
    conceptCount: dataset.conceptIds.length,
    trainedSamples,
    initialLoss,
    finalLoss,
    trainAuc,
    validationAuc,
    modelVersion,
    persisted: true,
  };
}

/**
 * Performs a fast online incremental SGD update on an existing persisted
 * per-vertical GRU-DKT model using the latest chronological sequence window.
 */
export async function onlineUpdateVerticalDkt(
  db: Database.Database,
  writerQueue: SingleWriterQueue,
  options: OnlineUpdateVerticalDktOptions,
): Promise<OnlineUpdateVerticalDktResult> {
  const vertical = options.vertical.trim();
  const dataset = loadVerticalDataset(db, vertical);
  if (dataset.conceptIds.length === 0 || dataset.interactions.length < 2) {
    return {
      vertical,
      updated: false,
      loss: null,
      stepCount: 0,
      modelVersion: null,
    };
  }

  const persisted = loadPersistedModel(db, vertical);
  if (!persisted || !vocabMatches(persisted.model.conceptIds, dataset.conceptIds)) {
    const trained = await trainVerticalDkt(db, writerQueue, {
      vertical,
      seed: options.seed,
      now: options.now,
    });
    return {
      vertical,
      updated: trained.persisted,
      loss: trained.finalLoss,
      stepCount: trained.trainedSamples,
      modelVersion: trained.modelVersion,
    };
  }

  const recentWindow = dataset.interactions.slice(-MAX_WINDOW_LENGTH);
  const updateRes = persisted.model.onlineUpdate(recentWindow, {
    steps: options.steps ?? 2,
    learningRate: options.learningRate ?? 0.02,
    optimizer: 'sgd',
  });

  const weightsJson = JSON.stringify(persisted.model.serializeWeights());
  const nowIso = (options.now ?? new Date()).toISOString();
  const trainedSamples = Math.max(0, dataset.interactions.length - 1);

  const nextVersion = await writerQueue.writeTransaction((writeDb) => {
    ensureDktModelsTable(writeDb);
    const v = persisted.row.model_version + 1;
    writeDb
      .prepare(
        `UPDATE dkt_vertical_models
         SET model_version = ?, weights_json = ?, trained_samples = ?, updated_at = ?
         WHERE vertical = ?`,
      )
      .run(v, weightsJson, trainedSamples, nowIso, vertical);
    return v;
  });

  return {
    vertical,
    updated: true,
    loss: updateRes.loss,
    stepCount: updateRes.stepCount,
    modelVersion: nextVersion,
  };
}

/**
 * Computes graph-prior mastery probabilities when fewer than 3 review logs exist.
 */
function computeGraphPriorFallbackProbs(dataset: VerticalDataset): Float64Array {
  const n = dataset.concepts.length;
  const rawLogits = new Float64Array(n);

  for (let i = 0; i < n; i += 1) {
    const concept = dataset.concepts[i];
    const reviews = dataset.reviewCountByConcept.get(concept.id) ?? 0;
    const corrects = dataset.correctCountByConcept.get(concept.id) ?? 0;

    let priorProb: number;
    if (reviews > 0) {
      // Laplace-smoothed empirical accuracy blended with stored mastery_level
      const empirical = (corrects + 0.5) / (reviews + 1.0);
      const levelPrior = clamp(0.25 + 0.14 * concept.mastery_level, 0.15, 0.92);
      priorProb = 0.7 * empirical + 0.3 * levelPrior;
    } else if (concept.mastery_level > 0) {
      priorProb = clamp(0.35 + 0.12 * concept.mastery_level, 0.2, 0.9);
    } else {
      priorProb = 0.5;
    }
    rawLogits[i] = logit(priorProb);
  }

  const readout = buildPrerequisiteReadoutMatrix(dataset.conceptIds, dataset.edges, 0.45);
  const probs = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let z = 0;
    const offset = i * n;
    for (let j = 0; j < n; j += 1) {
      const mij = readout[offset + j];
      if (mij !== 0) z += mij * rawLogits[j];
    }
    probs[i] = sigmoid(z);
  }

  return probs;
}

/**
 * Collects direct and 2-hop transitive prerequisite concept IDs along `requires` edges.
 */
function buildPrerequisiteLookup(edges: ConceptGraphEdge[]): Map<string, string[]> {
  const direct = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.relation !== 'requires') continue;
    let set = direct.get(edge.fromConceptId);
    if (!set) {
      set = new Set<string>();
      direct.set(edge.fromConceptId, set);
    }
    set.add(edge.toConceptId);
  }

  const transitive = new Map<string, string[]>();
  for (const [dep, prereqs] of direct.entries()) {
    const combined = new Set<string>(prereqs);
    for (const p of prereqs) {
      const pPrereqs = direct.get(p);
      if (pPrereqs) {
        for (const pp of pPrereqs) {
          if (pp !== dep) combined.add(pp);
        }
      }
    }
    transitive.set(dep, Array.from(combined));
  }

  return transitive;
}

/**
 * Predicts per-concept latent mastery, FSRS-6 retrievability, combined risk,
 * weak prerequisites, and fading status across an entire vertical.
 */
export function predictVerticalMastery(
  db: Database.Database,
  options: PredictVerticalMasteryOptions,
): PredictVerticalMasteryResult {
  const vertical = options.vertical.trim();
  const now = options.now ?? new Date();
  const fadingThreshold = options.fadingThreshold ?? 0.65;

  const dataset = loadVerticalDataset(db, vertical);
  if (dataset.concepts.length === 0) {
    return {
      vertical,
      modelSource: 'graph_prior_fallback',
      modelVersion: null,
      trainedSamples: 0,
      validationAuc: null,
      predictions: [],
    };
  }

  const fsrsByConcept = loadFsrsRetrievabilityByConcept(db, vertical, now);
  const persisted = loadPersistedModel(db, vertical);

  let modelSource: VerticalModelSource;
  let modelVersion: number | null = null;
  let trainedSamples = Math.max(0, dataset.interactions.length - 1);
  let validationAuc: number | null = null;
  let dktProbs: Float64Array;

  if (
    persisted &&
    vocabMatches(persisted.model.conceptIds, dataset.conceptIds) &&
    dataset.interactions.length >= 1
  ) {
    modelSource = 'persisted';
    modelVersion = persisted.row.model_version;
    trainedSamples = persisted.row.trained_samples;
    validationAuc = persisted.row.validation_auc;
    dktProbs = persisted.model.predictMasteryArray(dataset.interactions);
  } else if (dataset.interactions.length >= MIN_LOGS_FOR_NEURAL_DKT) {
    modelSource = 'on_the_fly';
    const onTheFlyModel = new GruDktModel({
      conceptIds: dataset.conceptIds,
      hiddenDim: 24,
      inputDim: 16,
      graphAlpha: 0.25,
      readoutBeta: 0.35,
      edges: dataset.edges,
      seed: options.seed ?? 42,
    });
    const trainRes = onTheFlyModel.trainEpochs(chunkSequenceForBptt(dataset.interactions), {
      epochs: 35,
      learningRate: 0.02,
      optimizer: 'adam',
    });
    trainedSamples = trainRes.trainedSteps;
    validationAuc = trainRes.trainAuc;
    dktProbs = onTheFlyModel.predictMasteryArray(dataset.interactions);
  } else {
    modelSource = 'graph_prior_fallback';
    dktProbs = computeGraphPriorFallbackProbs(dataset);
  }

  const dktProbByConcept = new Map<string, number>();
  for (let i = 0; i < dataset.concepts.length; i += 1) {
    dktProbByConcept.set(dataset.concepts[i].id, dktProbs[i]);
  }

  const prereqsByConcept = buildPrerequisiteLookup(dataset.edges);
  const predictions: ConceptMasteryPrediction[] = [];

  for (let i = 0; i < dataset.concepts.length; i += 1) {
    const concept = dataset.concepts[i];
    const dktMasteryProb = Number(clamp(dktProbs[i], 0, 1).toFixed(6));
    const fsrsRetrievability = fsrsByConcept.get(concept.id) ?? null;
    const reviewCount = dataset.reviewCountByConcept.get(concept.id) ?? 0;
    const isUntested = reviewCount === 0 && fsrsRetrievability === null;

    const prereqs = prereqsByConcept.get(concept.id) ?? [];
    const weakPrerequisites = prereqs.filter((prereqId) => {
      const pDkt = dktProbByConcept.get(prereqId);
      const pFsrs = fsrsByConcept.get(prereqId);
      return (
        (pDkt !== undefined && pDkt < fadingThreshold) ||
        (pFsrs !== undefined && pFsrs < fadingThreshold)
      );
    });

    const dktRisk = 1 - dktMasteryProb;
    const rawCombinedRisk =
      fsrsRetrievability !== null
        ? 0.55 * dktRisk + 0.45 * (1 - fsrsRetrievability)
        : dktRisk;
    const combinedRisk = Number(clamp(rawCombinedRisk, 0, 1).toFixed(6));

    const predictedFading =
      dktMasteryProb < fadingThreshold ||
      (fsrsRetrievability !== null && fsrsRetrievability < fadingThreshold);

    predictions.push({
      conceptId: concept.id,
      title: concept.title,
      dktMasteryProb,
      fsrsRetrievability,
      combinedRisk,
      isUntested,
      reviewCount,
      weakPrerequisites,
      predictedFading,
    });
  }

  predictions.sort((a, b) => b.combinedRisk - a.combinedRisk || a.conceptId.localeCompare(b.conceptId));

  return {
    vertical,
    modelSource,
    modelVersion,
    trainedSamples,
    validationAuc,
    predictions,
  };
}

/**
 * Highlights untested or fading concepts in a vertical whose DKT latent mastery
 * or FSRS-6 retrievability has dropped below `threshold` (default 0.65),
 * surfacing prerequisite-driven cross-concept risk.
 */
export function getCrossConceptRecommendations(
  db: Database.Database,
  options: CrossConceptRecommendationsOptions,
): CrossConceptRecommendationsResult {
  const limit = Math.max(1, options.limit ?? 10);
  const threshold = options.threshold ?? 0.65;

  const mastery = predictVerticalMastery(db, {
    vertical: options.vertical,
    now: options.now,
    fadingThreshold: threshold,
    seed: options.seed,
  });

  const titleById = new Map<string, string>(
    mastery.predictions.map((p) => [p.conceptId, p.title]),
  );

  const recommendations: CrossConceptRecommendation[] = [];
  for (const pred of mastery.predictions) {
    if (!pred.predictedFading) continue;

    let reason: RecommendationReason;
    if (pred.isUntested && pred.weakPrerequisites.length > 0) {
      reason = 'untested_weak_prerequisites';
    } else if (pred.fsrsRetrievability !== null && pred.fsrsRetrievability < threshold && pred.dktMasteryProb >= threshold) {
      reason = 'fsrs_fading';
    } else if (pred.dktMasteryProb < threshold && pred.reviewCount > 0) {
      reason = 'dkt_fading';
    } else {
      reason = 'low_mastery';
    }

    recommendations.push({
      ...pred,
      reason,
      weakPrerequisiteTitles: pred.weakPrerequisites.map((id) => titleById.get(id) ?? id),
    });
  }

  // Prioritize highest combined risk, breaking ties in favor of untested concepts with weak prerequisites
  recommendations.sort((a, b) => {
    const riskDiff = b.combinedRisk - a.combinedRisk;
    if (Math.abs(riskDiff) > 1e-6) return riskDiff;
    if (a.reason === 'untested_weak_prerequisites' && b.reason !== 'untested_weak_prerequisites') {
      return -1;
    }
    if (b.reason === 'untested_weak_prerequisites' && a.reason !== 'untested_weak_prerequisites') {
      return 1;
    }
    return a.conceptId.localeCompare(b.conceptId);
  });

  return {
    vertical: mastery.vertical,
    modelSource: mastery.modelSource,
    recommendations: recommendations.slice(0, limit),
  };
}

/**
 * Convenience alias focused on weak/untested concepts in a vertical,
 * returning the same hybrid DKT + FSRS-6 cross-concept recommendations.
 */
export function predictWeakUntestedConcepts(
  db: Database.Database,
  options: CrossConceptRecommendationsOptions,
): CrossConceptRecommendationsResult {
  return getCrossConceptRecommendations(db, options);
}
