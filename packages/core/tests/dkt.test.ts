import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrator.js';
import { SingleWriterQueue } from '../src/db/writer-queue.js';
import {
  binaryCrossEntropyFromLogit,
  computeFsrs6Retrievability,
  computeRocAuc,
  createMulberry32,
  getCrossConceptRecommendations,
  GRU_DKT_PARAM_KEYS,
  GruDktModel,
  onlineUpdateVerticalDkt,
  predictVerticalMastery,
  predictWeakUntestedConcepts,
  sigmoid,
  trainVerticalDkt,
  type ConceptGraphEdge,
  type DktInteraction,
  type SerializedGruDktWeights,
} from '../src/dkt/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'socrates-dkt-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Generates realistic synthetic student interaction trajectories over a
 * 6-concept prerequisite graph with latent skill states and prerequisite transfer.
 */
function generateSyntheticCorrelatedSequences(
  numLearners: number,
  seqLen: number,
  seed: number,
): {
  conceptIds: string[];
  edges: ConceptGraphEdge[];
  sequences: DktInteraction[][];
} {
  const conceptIds = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'];
  // Chain: c0 -> c1 -> c2 and c3 -> c4 -> c5, plus c2 requires c3
  const edges: ConceptGraphEdge[] = [
    { fromConceptId: 'c1', toConceptId: 'c0', relation: 'requires', weight: 1.0 },
    { fromConceptId: 'c2', toConceptId: 'c1', relation: 'requires', weight: 1.0 },
    { fromConceptId: 'c4', toConceptId: 'c3', relation: 'requires', weight: 1.0 },
    { fromConceptId: 'c5', toConceptId: 'c4', relation: 'requires', weight: 1.0 },
    { fromConceptId: 'c2', toConceptId: 'c3', relation: 'related', weight: 0.6 },
  ];

  const prereqOf: Record<number, number | null> = {
    0: null,
    1: 0,
    2: 1,
    3: null,
    4: 3,
    5: 4,
  };

  const rng = createMulberry32(seed);
  const sequences: DktInteraction[][] = [];

  for (let s = 0; s < numLearners; s += 1) {
    // Learner has two underlying cluster aptitudes (strong or weak per track)
    const trackA = rng() < 0.5 ? -2.2 : 2.2;
    const trackB = rng() < 0.5 ? -2.2 : 2.2;
    const mastery = [
      trackA + (rng() - 0.5) * 0.4,
      trackA - 0.2 + (rng() - 0.5) * 0.4,
      trackA - 0.4 + (rng() - 0.5) * 0.4,
      trackB + (rng() - 0.5) * 0.4,
      trackB - 0.2 + (rng() - 0.5) * 0.4,
      trackB - 0.4 + (rng() - 0.5) * 0.4,
    ];

    const seq: DktInteraction[] = [];
    for (let t = 0; t < seqLen; t += 1) {
      const cIdx = Math.floor(rng() * conceptIds.length);
      const prereq = prereqOf[cIdx];
      const effectiveLogit =
        prereq !== null ? 0.65 * mastery[cIdx] + 0.35 * mastery[prereq] : mastery[cIdx];
      const pCorrect = sigmoid(effectiveLogit);
      const wasCorrect = rng() < pCorrect;

      seq.push({
        conceptIdx: cIdx,
        wasCorrect,
        elapsedDays: Math.floor(rng() * 5),
        statedConfidence: Math.max(0.05, Math.min(0.95, pCorrect + (rng() - 0.5) * 0.15)),
      });

      // Learning / forgetting dynamics
      if (wasCorrect) {
        mastery[cIdx] += 0.35;
      } else {
        mastery[cIdx] -= 0.2;
      }
    }
    sequences.push(seq);
  }

  return { conceptIds, edges, sequences };
}

/**
 * Helper to insert a fully grounded concept + proposition + FSRS card
 * respecting all Socrates Carbon SQLite grounding triggers.
 */
function seedGroundedConceptWithCard(
  db: Database.Database,
  opts: {
    conceptId: string;
    title: string;
    domain: string;
    sourceId: string;
    masteryLevel?: number;
    stability?: number;
    reps?: number;
    lastReviewAt?: string | null;
    dueAt?: string;
    createCard?: boolean;
  },
): { cardId: string | null } {
  const now = '2026-12-01T10:00:00.000Z';
  db.prepare(
    `INSERT INTO concepts (id, title, domain, mastery_level, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(opts.conceptId, opts.title, opts.domain, opts.masteryLevel ?? 0, now, now);

  if (opts.createCard === false) {
    return { cardId: null };
  }

  const propId = `prop-${opts.conceptId}`;
  db.prepare(
    `INSERT INTO propositions (id, concept_id, kind, statement, verification_status, created_at, updated_at)
     VALUES (?, ?, 'fact', ?, 'verified_source', ?, ?)`,
  ).run(propId, opts.conceptId, `Core principle of ${opts.title}`, now, now);

  db.prepare(
    `INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
     VALUES (?, ?, '§1', ?, 1.0)`,
  ).run(propId, opts.sourceId, `Core principle of ${opts.title}`);

  const cardId = `card-${opts.conceptId}`;
  db.prepare(
    `INSERT INTO fsrs_cards (
       id, concept_id, proposition_id, card_type, state, due_at,
       stability, difficulty, elapsed_days, scheduled_days, reps, lapses, last_review_at, suspended
     ) VALUES (?, ?, ?, 'dynamic_recall', ?, ?, ?, 5.0, 0, 1, ?, 0, ?, 0)`,
  ).run(
    cardId,
    opts.conceptId,
    propId,
    (opts.reps ?? 0) > 0 ? 2 : 0,
    opts.dueAt ?? now,
    opts.stability ?? 0,
    opts.reps ?? 0,
    opts.lastReviewAt ?? null,
  );

  return { cardId };
}

function insertReviewLog(
  db: Database.Database,
  opts: {
    cardId: string;
    wasCorrect: boolean;
    reviewedAt: string;
    statedConfidence?: number;
  },
): void {
  db.prepare(
    `INSERT INTO review_logs (
       id, card_id, rating, source_event, stated_confidence, was_correct,
       state_before, stability_before, difficulty_before, scheduled_days_after, reviewed_at
     ) VALUES (?, ?, ?, 'fsrs_review', ?, ?, 2, 3.0, 5.0, 3, ?)`,
  ).run(
    randomUUID(),
    opts.cardId,
    opts.wasCorrect ? 3 : 1,
    opts.statedConfidence ?? (opts.wasCorrect ? 0.8 : 0.35),
    opts.wasCorrect ? 1 : 0,
    opts.reviewedAt,
  );
}

describe('DKT Math Primitives & Analytical BPTT Gradient Verification', () => {
  it('computes numerically stable sigmoid, BCE, FSRS-6 retrievability, and exact ROC-AUC with ties', () => {
    expect(sigmoid(0)).toBeCloseTo(0.5, 12);
    expect(sigmoid(50)).toBeCloseTo(1, 12);
    expect(sigmoid(-50)).toBeCloseTo(0, 12);

    expect(binaryCrossEntropyFromLogit(0, 1)).toBeCloseTo(Math.LN2, 12);
    expect(binaryCrossEntropyFromLogit(0, 0)).toBeCloseTo(Math.LN2, 12);
    expect(binaryCrossEntropyFromLogit(20, 1)).toBeLessThan(1e-8);
    expect(binaryCrossEntropyFromLogit(-20, 0)).toBeLessThan(1e-8);

    // FSRS-6 property: R(S, S) === 0.90
    expect(computeFsrs6Retrievability(10, 0)).toBeCloseTo(1.0, 6);
    expect(computeFsrs6Retrievability(10, 10)).toBeCloseTo(0.9, 6);
    expect(computeFsrs6Retrievability(10, 60)).toBeLessThan(0.75);

    // ROC-AUC edge cases & tied ranks
    expect(computeRocAuc([0, 0, 1, 1], [0.1, 0.2, 0.8, 0.9])).toBeCloseTo(1.0, 12);
    expect(computeRocAuc([1, 1, 0, 0], [0.1, 0.2, 0.8, 0.9])).toBeCloseTo(0.0, 12);
    expect(computeRocAuc([0, 1, 0, 1], [0.5, 0.5, 0.5, 0.5])).toBeCloseTo(0.5, 12);
    expect(computeRocAuc([1, 1, 1], [0.2, 0.5, 0.8])).toBeNull();
    expect(computeRocAuc([], [])).toBeNull();
  });

  it('matches finite-difference numerical gradients across ALL GRU-DKT tensors (< 1e-6 rel error)', () => {
    const conceptIds = ['c0', 'c1', 'c2'];
    const edges: ConceptGraphEdge[] = [
      { fromConceptId: 'c1', toConceptId: 'c0', relation: 'requires', weight: 1.0 },
      { fromConceptId: 'c2', toConceptId: 'c1', relation: 'requires', weight: 0.8 },
      { fromConceptId: 'c2', toConceptId: 'c0', relation: 'related', weight: 0.5 },
    ];

    const model = new GruDktModel({
      conceptIds,
      hiddenDim: 4,
      inputDim: 3,
      graphAlpha: 0.3,
      readoutBeta: 0.4,
      l2Lambda: 1e-3,
      edges,
      seed: 1337,
    });

    const sequences: DktInteraction[][] = [
      [
        { conceptIdx: 0, wasCorrect: true, elapsedDays: 0, statedConfidence: 0.8 },
        { conceptIdx: 1, wasCorrect: false, elapsedDays: 2.5, statedConfidence: 0.4 },
        { conceptIdx: 2, wasCorrect: true, elapsedDays: 1.0, statedConfidence: 0.7 },
        { conceptIdx: 0, wasCorrect: false, elapsedDays: 5.0, statedConfidence: 0.9 },
      ],
      [
        { conceptIdx: 2, wasCorrect: false, elapsedDays: 0.5, statedConfidence: 0.2 },
        { conceptIdx: 0, wasCorrect: true, elapsedDays: 3.0, statedConfidence: 0.65 },
        { conceptIdx: 1, wasCorrect: true, elapsedDays: 0.0, statedConfidence: 0.75 },
      ],
    ];

    const analytical = model.computeLossAndGradients(sequences, 1e-3);
    expect(analytical.stepCount).toBe(5);
    expect(Number.isFinite(analytical.loss)).toBe(true);

    const eps = 1e-6;
    let totalChecked = 0;
    let maxRelErr = 0;

    for (const key of GRU_DKT_PARAM_KEYS) {
      const paramArr = model.params[key];
      const gradArr = analytical.grads[key];
      expect(gradArr.length).toBe(paramArr.length);

      for (let i = 0; i < paramArr.length; i += 1) {
        const orig = paramArr[i];

        paramArr[i] = orig + eps;
        const lossPlus = model.computeLossAndGradients(sequences, 1e-3).loss;

        paramArr[i] = orig - eps;
        const lossMinus = model.computeLossAndGradients(sequences, 1e-3).loss;

        paramArr[i] = orig;

        const numericGrad = (lossPlus - lossMinus) / (2 * eps);
        const analyticGrad = gradArr[i];
        const denom = Math.max(1, Math.abs(numericGrad), Math.abs(analyticGrad));
        const relErr = Math.abs(analyticGrad - numericGrad) / denom;

        if (relErr > maxRelErr) {
          maxRelErr = relErr;
        }
        expect(
          relErr,
          `Gradient mismatch at ${key}[${i}]: analytic=${analyticGrad}, numeric=${numericGrad}`,
        ).toBeLessThan(1e-6);
        totalChecked += 1;
      }
    }

    expect(totalChecked).toBeGreaterThan(100);
    expect(maxRelErr).toBeLessThan(1e-6);
  });
});

describe('GRU-DKT Convergence, Cross-Concept Transfer & Serialization', () => {
  it('strictly reduces training loss and achieves ROC-AUC > 0.75 on held-out correlated skill sequences', () => {
    const { conceptIds, edges, sequences } = generateSyntheticCorrelatedSequences(70, 14, 2026);
    const trainSeqs = sequences.slice(0, 50);
    const valSeqs = sequences.slice(50);

    const model = new GruDktModel({
      conceptIds,
      hiddenDim: 20,
      inputDim: 14,
      graphAlpha: 0.25,
      readoutBeta: 0.35,
      edges,
      seed: 99,
      l2Lambda: 1e-4,
    });

    const result = model.trainEpochs(trainSeqs, {
      epochs: 55,
      learningRate: 0.025,
      optimizer: 'adam',
      validationSequences: valSeqs,
    });

    expect(result.trainedSteps).toBe(50 * 13);
    expect(result.finalLoss).toBeLessThan(result.initialLoss * 0.75);
    expect(result.lossHistory[result.lossHistory.length - 1]).toBeLessThan(result.lossHistory[0]);
    expect(result.trainAuc).not.toBeNull();
    expect(result.validationAuc).not.toBeNull();
    expect(result.validationAuc!).toBeGreaterThan(0.75);

    // Online single-sequence update runs cleanly with bounded gradients
    const onlineRes = model.onlineUpdate(valSeqs[0], { steps: 2, learningRate: 0.01 });
    expect(onlineRes.stepCount).toBe(13);
    expect(Number.isFinite(onlineRes.loss)).toBe(true);
    expect(Number.isFinite(onlineRes.gradNorm)).toBe(true);
  });

  it('transfers prerequisite struggle on concept A to untested dependent concept B and C', () => {
    const conceptIds = ['prereq-A', 'dependent-B', 'advanced-C', 'unrelated-D'];
    const edges: ConceptGraphEdge[] = [
      { fromConceptId: 'dependent-B', toConceptId: 'prereq-A', relation: 'requires', weight: 1.0 },
      { fromConceptId: 'advanced-C', toConceptId: 'dependent-B', relation: 'requires', weight: 1.0 },
    ];

    const model = new GruDktModel({
      conceptIds,
      hiddenDim: 16,
      inputDim: 12,
      graphAlpha: 0.3,
      readoutBeta: 0.45,
      edges,
      seed: 7,
    });

    // Train ONLY on prereq-A and unrelated-D (dependent-B & advanced-C are NEVER observed!)
    const trainSequences: DktInteraction[][] = [
      // Struggling on A persists
      [
        { conceptIdx: 0, wasCorrect: false, elapsedDays: 0 },
        { conceptIdx: 0, wasCorrect: false, elapsedDays: 1 },
        { conceptIdx: 0, wasCorrect: false, elapsedDays: 1 },
        { conceptIdx: 0, wasCorrect: false, elapsedDays: 2 },
        { conceptIdx: 0, wasCorrect: false, elapsedDays: 1 },
      ],
      // Mastering A persists
      [
        { conceptIdx: 0, wasCorrect: true, elapsedDays: 0 },
        { conceptIdx: 0, wasCorrect: true, elapsedDays: 1 },
        { conceptIdx: 0, wasCorrect: true, elapsedDays: 2 },
        { conceptIdx: 0, wasCorrect: true, elapsedDays: 3 },
        { conceptIdx: 0, wasCorrect: true, elapsedDays: 2 },
      ],
      // Unrelated D neutral/high
      [
        { conceptIdx: 3, wasCorrect: true, elapsedDays: 0 },
        { conceptIdx: 3, wasCorrect: true, elapsedDays: 1 },
        { conceptIdx: 3, wasCorrect: true, elapsedDays: 1 },
      ],
    ];

    model.trainEpochs(trainSequences, { epochs: 60, learningRate: 0.03, optimizer: 'adam' });

    const strugglingTrace: DktInteraction[] = [
      { conceptIdx: 0, wasCorrect: false, elapsedDays: 0 },
      { conceptIdx: 0, wasCorrect: false, elapsedDays: 1 },
      { conceptIdx: 0, wasCorrect: false, elapsedDays: 1 },
    ];
    const masteredTrace: DktInteraction[] = [
      { conceptIdx: 0, wasCorrect: true, elapsedDays: 0 },
      { conceptIdx: 0, wasCorrect: true, elapsedDays: 1 },
      { conceptIdx: 0, wasCorrect: true, elapsedDays: 2 },
    ];

    const strugglingPreds = model.predictMastery(strugglingTrace);
    const masteredPreds = model.predictMastery(masteredTrace);

    // Struggling on prerequisite A drops untested B and transitive C substantially
    expect(strugglingPreds.get('prereq-A')!).toBeLessThan(0.35);
    expect(strugglingPreds.get('dependent-B')!).toBeLessThan(0.45);
    expect(strugglingPreds.get('advanced-C')!).toBeLessThan(0.5);

    // Mastering prerequisite A lifts untested B and C well above the struggling state
    expect(masteredPreds.get('dependent-B')!).toBeGreaterThan(
      strugglingPreds.get('dependent-B')! + 0.2,
    );
    expect(masteredPreds.get('advanced-C')!).toBeGreaterThan(
      strugglingPreds.get('advanced-C')! + 0.15,
    );
  });

  it('round-trips ONNX-ready serialized weights with identical predictions (< 1e-9 diff)', () => {
    const { conceptIds, edges, sequences } = generateSyntheticCorrelatedSequences(12, 10, 55);
    const original = new GruDktModel({
      conceptIds,
      hiddenDim: 16,
      inputDim: 12,
      edges,
      seed: 123,
    });
    original.trainEpochs(sequences, { epochs: 15, learningRate: 0.02 });

    const snapshot = original.serializeWeights();
    expect(snapshot.format).toBe('socrates-gru-dkt-v1');
    expect(snapshot.onnxExportReady).toBe(true);
    expect(snapshot.tensors.W_r.shape).toEqual([16, 12]);
    expect(snapshot.tensors.U_r.shape).toEqual([16, 16]);
    expect(snapshot.tensors.E.shape).toEqual([2 * conceptIds.length, 12]);
    expect(snapshot.tensors.W_out.shape).toEqual([conceptIds.length, 16]);

    const json = JSON.stringify(snapshot);
    const parsed = JSON.parse(json) as SerializedGruDktWeights;
    const restored = GruDktModel.deserializeWeights(parsed);

    const probeSeq = sequences[0];
    const origProbs = original.predictMasteryArray(probeSeq);
    const restoredProbs = restored.predictMasteryArray(probeSeq);

    expect(restoredProbs.length).toBe(origProbs.length);
    for (let i = 0; i < origProbs.length; i += 1) {
      expect(Math.abs(origProbs[i] - restoredProbs[i])).toBeLessThan(1e-9);
    }
  });
});

describe('Per-Vertical SQLite DKT Service Integration', () => {
  it('trains, persists, predicts, recommends weak untested concepts, and isolates verticals', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = runMigrations({ dataDir });
    const writerQueue = new SingleWriterQueue(dbPath);
    const db = new Database(dbPath);

    try {
      const now = new Date('2026-12-30T12:00:00.000Z');

      // Seed a shared verified source
      db.prepare(
        `INSERT INTO sources (id, kind, title, retrieved_at)
         VALUES ('src-dkt-test', 'course_lesson', 'Verified Reference', '2026-12-01T00:00:00.000Z')`,
      ).run();

      // --- VERTICAL 1: medicine ---
      // Prerequisite chain: med-hf-raas -> med-frank-starling -> med-cardiac-cycle
      // Plus med-ecg-basics (tested earlier, now fading in FSRS)
      const medCardiac = seedGroundedConceptWithCard(db, {
        conceptId: 'med-cardiac-cycle',
        title: 'Cardiac Cycle Hemodynamics',
        domain: 'medicine',
        sourceId: 'src-dkt-test',
        stability: 1.5,
        reps: 6,
        lastReviewAt: '2026-12-29T12:00:00.000Z',
        dueAt: '2026-12-30T10:00:00.000Z',
      });
      seedGroundedConceptWithCard(db, {
        conceptId: 'med-frank-starling',
        title: 'Frank-Starling Mechanism',
        domain: 'medicine',
        sourceId: 'src-dkt-test',
        createCard: false, // Untested dependent!
      });
      seedGroundedConceptWithCard(db, {
        conceptId: 'med-hf-raas',
        title: 'Heart Failure RAAS Compensation',
        domain: 'medicine',
        sourceId: 'src-dkt-test',
        createCard: false, // Untested transitive dependent!
      });
      const medEcg = seedGroundedConceptWithCard(db, {
        conceptId: 'med-ecg-basics',
        title: 'ECG Waveform Basics',
        domain: 'medicine',
        sourceId: 'src-dkt-test',
        stability: 2.0,
        reps: 5,
        // 45 days elapsed on stability=2.0 => very low FSRS-6 retrievability!
        lastReviewAt: '2026-11-15T12:00:00.000Z',
        dueAt: '2026-11-17T12:00:00.000Z',
      });

      db.prepare(
        `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
         VALUES
           ('med-frank-starling', 'med-cardiac-cycle', 'requires', 1.0),
           ('med-hf-raas', 'med-frank-starling', 'requires', 1.0)`,
      ).run();

      // --- VERTICAL 2: computer_science ---
      const csBpe = seedGroundedConceptWithCard(db, {
        conceptId: 'cs-bpe',
        title: 'Byte-Pair Encoding',
        domain: 'computer_science',
        sourceId: 'src-dkt-test',
        stability: 25.0,
        reps: 6,
        lastReviewAt: '2026-12-28T12:00:00.000Z',
        dueAt: '2027-01-22T12:00:00.000Z',
      });
      const csAttn = seedGroundedConceptWithCard(db, {
        conceptId: 'cs-attention',
        title: 'Scaled Dot-Product Attention',
        domain: 'computer_science',
        sourceId: 'src-dkt-test',
        stability: 20.0,
        reps: 5,
        lastReviewAt: '2026-12-29T12:00:00.000Z',
        dueAt: '2027-01-18T12:00:00.000Z',
      });
      seedGroundedConceptWithCard(db, {
        conceptId: 'cs-kv-cache',
        title: 'KV Cache Inference Optimization',
        domain: 'computer_science',
        sourceId: 'src-dkt-test',
        createCard: false, // Untested, but prerequisites are strongly mastered!
      });
      db.prepare(
        `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
         VALUES
           ('cs-attention', 'cs-bpe', 'requires', 1.0),
           ('cs-kv-cache', 'cs-attention', 'requires', 1.0)`,
      ).run();

      // 1. Verify graceful fallback when < 3 review logs exist
      const fallbackPred = predictVerticalMastery(db, { vertical: 'medicine', now });
      expect(fallbackPred.modelSource).toBe('graph_prior_fallback');
      expect(fallbackPred.predictions).toHaveLength(4);

      // 2. Seed rich chronological review_logs for medicine:
      //    Learner initially gets ECG right (earlier), then repeatedly struggles on Cardiac Cycle
      const medTimeline: Array<{ cardId: string; ok: boolean; iso: string }> = [
        { cardId: medEcg.cardId!, ok: true, iso: '2026-11-10T09:00:00.000Z' },
        { cardId: medEcg.cardId!, ok: true, iso: '2026-11-11T09:00:00.000Z' },
        { cardId: medEcg.cardId!, ok: true, iso: '2026-11-13T09:00:00.000Z' },
        { cardId: medEcg.cardId!, ok: true, iso: '2026-11-14T09:00:00.000Z' },
        { cardId: medEcg.cardId!, ok: true, iso: '2026-11-15T12:00:00.000Z' },
        { cardId: medCardiac.cardId!, ok: false, iso: '2026-12-20T09:00:00.000Z' },
        { cardId: medCardiac.cardId!, ok: false, iso: '2026-12-22T09:00:00.000Z' },
        { cardId: medCardiac.cardId!, ok: false, iso: '2026-12-24T09:00:00.000Z' },
        { cardId: medCardiac.cardId!, ok: false, iso: '2026-12-26T09:00:00.000Z' },
        { cardId: medCardiac.cardId!, ok: false, iso: '2026-12-28T09:00:00.000Z' },
        { cardId: medCardiac.cardId!, ok: false, iso: '2026-12-29T12:00:00.000Z' },
      ];
      for (const item of medTimeline) {
        insertReviewLog(db, {
          cardId: item.cardId,
          wasCorrect: item.ok,
          reviewedAt: item.iso,
        });
      }

      // Seed strong mastery review_logs for computer_science (mixed start -> strong mastery)
      const csTimeline: Array<{ cardId: string; ok: boolean; iso: string }> = [
        { cardId: csBpe.cardId!, ok: false, iso: '2026-12-10T09:00:00.000Z' },
        { cardId: csBpe.cardId!, ok: true, iso: '2026-12-12T09:00:00.000Z' },
        { cardId: csBpe.cardId!, ok: true, iso: '2026-12-15T09:00:00.000Z' },
        { cardId: csAttn.cardId!, ok: true, iso: '2026-12-18T09:00:00.000Z' },
        { cardId: csBpe.cardId!, ok: true, iso: '2026-12-21T09:00:00.000Z' },
        { cardId: csAttn.cardId!, ok: true, iso: '2026-12-24T09:00:00.000Z' },
        { cardId: csBpe.cardId!, ok: true, iso: '2026-12-28T12:00:00.000Z' },
        { cardId: csAttn.cardId!, ok: true, iso: '2026-12-29T12:00:00.000Z' },
      ];
      for (const item of csTimeline) {
        insertReviewLog(db, {
          cardId: item.cardId,
          wasCorrect: item.ok,
          reviewedAt: item.iso,
        });
      }

      // 3. Train both verticals and persist into dkt_vertical_models
      const medTrain = await trainVerticalDkt(db, writerQueue, {
        vertical: 'medicine',
        hiddenDim: 16,
        epochs: 50,
        learningRate: 0.025,
        seed: 42,
        now,
      });
      expect(medTrain.persisted).toBe(true);
      expect(medTrain.conceptCount).toBe(4);
      expect(medTrain.trainedSamples).toBe(medTimeline.length - 1);
      expect(medTrain.finalLoss).toBeLessThan(medTrain.initialLoss);
      expect(medTrain.modelVersion).toBe(1);

      const csTrain = await trainVerticalDkt(db, writerQueue, {
        vertical: 'computer_science',
        hiddenDim: 16,
        epochs: 50,
        learningRate: 0.025,
        seed: 42,
        now,
      });
      expect(csTrain.persisted).toBe(true);
      expect(csTrain.conceptCount).toBe(3);
      expect(csTrain.modelVersion).toBe(1);

      // Verify both vertical models exist independently in SQLite
      const modelRows = db
        .prepare('SELECT vertical, model_version, hidden_dim, concept_vocab_json FROM dkt_vertical_models ORDER BY vertical ASC')
        .all() as Array<{
        vertical: string;
        model_version: number;
        hidden_dim: number;
        concept_vocab_json: string;
      }>;
      expect(modelRows).toHaveLength(2);
      expect(modelRows.map((r) => r.vertical)).toEqual(['computer_science', 'medicine']);
      expect(JSON.parse(modelRows[0].concept_vocab_json)).not.toContain('med-cardiac-cycle');
      expect(JSON.parse(modelRows[1].concept_vocab_json)).not.toContain('cs-bpe');

      // 4. Predict vertical mastery from persisted models
      const medPred = predictVerticalMastery(db, { vertical: 'medicine', now });
      expect(medPred.modelSource).toBe('persisted');
      expect(medPred.modelVersion).toBe(1);
      expect(medPred.predictions.map((p) => p.conceptId).sort()).toEqual([
        'med-cardiac-cycle',
        'med-ecg-basics',
        'med-frank-starling',
        'med-hf-raas',
      ]);

      const byId = new Map(medPred.predictions.map((p) => [p.conceptId, p]));
      const cardiac = byId.get('med-cardiac-cycle')!;
      const frankStarling = byId.get('med-frank-starling')!;
      const hfRaas = byId.get('med-hf-raas')!;
      const ecg = byId.get('med-ecg-basics')!;

      // Struggling prerequisite has very low DKT mastery
      expect(cardiac.dktMasteryProb).toBeLessThan(0.35);
      expect(cardiac.isUntested).toBe(false);
      expect(cardiac.fsrsRetrievability).not.toBeNull();

      // Untested dependents inherit low DKT mastery & flag weakPrerequisites!
      expect(frankStarling.isUntested).toBe(true);
      expect(frankStarling.fsrsRetrievability).toBeNull();
      expect(frankStarling.dktMasteryProb).toBeLessThan(0.5);
      expect(frankStarling.weakPrerequisites).toContain('med-cardiac-cycle');
      expect(frankStarling.predictedFading).toBe(true);

      expect(hfRaas.isUntested).toBe(true);
      expect(hfRaas.weakPrerequisites).toContain('med-cardiac-cycle');
      expect(hfRaas.weakPrerequisites).toContain('med-frank-starling');

      // ECG was answered well long ago => FSRS-6 retrievability decayed heavily!
      expect(ecg.fsrsRetrievability).not.toBeNull();
      expect(ecg.fsrsRetrievability!).toBeLessThan(0.75);

      // 5. Cross-concept recommendations surface weak untested dependents + fading cards
      const recs = getCrossConceptRecommendations(db, {
        vertical: 'medicine',
        limit: 10,
        threshold: 0.65,
        now,
      });
      expect(recs.modelSource).toBe('persisted');
      const frankRec = recs.recommendations.find((r) => r.conceptId === 'med-frank-starling');
      expect(frankRec).toBeDefined();
      expect(frankRec!.reason).toBe('untested_weak_prerequisites');
      expect(frankRec!.weakPrerequisiteTitles).toContain('Cardiac Cycle Hemodynamics');

      // Alias predictWeakUntestedConcepts returns matching results
      const aliasRecs = predictWeakUntestedConcepts(db, { vertical: 'medicine', now });
      expect(aliasRecs.recommendations.map((r) => r.conceptId)).toEqual(
        recs.recommendations.map((r) => r.conceptId),
      );

      // 6. Per-vertical isolation: computer_science stays strong despite medicine struggles!
      const csPred = predictVerticalMastery(db, { vertical: 'computer_science', now });
      expect(csPred.modelSource).toBe('persisted');
      const csById = new Map(csPred.predictions.map((p) => [p.conceptId, p]));
      expect(csById.get('cs-bpe')!.dktMasteryProb).toBeGreaterThan(0.75);
      expect(csById.get('cs-attention')!.dktMasteryProb).toBeGreaterThan(0.75);
      expect(csById.get('cs-kv-cache')!.isUntested).toBe(true);
      expect(csById.get('cs-kv-cache')!.dktMasteryProb).toBeGreaterThan(0.6);
      expect(csById.get('cs-kv-cache')!.weakPrerequisites).toHaveLength(0);

      // 7. Online incremental update after a new review bumps model_version
      insertReviewLog(db, {
        cardId: medCardiac.cardId!,
        wasCorrect: true,
        reviewedAt: '2026-12-30T11:30:00.000Z',
      });
      const online = await onlineUpdateVerticalDkt(db, writerQueue, {
        vertical: 'medicine',
        steps: 2,
        learningRate: 0.02,
        now,
      });
      expect(online.updated).toBe(true);
      expect(online.modelVersion).toBe(2);
      expect(online.loss).not.toBeNull();
    } finally {
      db.close();
      await writerQueue.close();
    }
  });
});
