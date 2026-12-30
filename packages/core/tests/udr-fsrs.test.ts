import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDataDirectories, runMigrations } from '../src/db/migrator.js';
import { SingleWriterQueue } from '../src/db/writer-queue.js';
import {
  evaluateDailyReviewLoadWarning,
  getCalibrationSummary,
  getDueReviewQueue,
  recordDelayedJol,
  setCourseDailyReviewTarget,
  submitFsrsReview,
} from '../src/fsrs/scheduler.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'socrates-udr-'): string {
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

interface SeededCard {
  courseId: string | null;
  conceptId: string;
  questionId: string;
  cardId: string;
}

async function seedCard(
  wq: SingleWriterQueue,
  opts: {
    courseId?: string | null;
    conceptTitle?: string;
    dueAt?: string;
    mastery?: number;
    course?: boolean;
  } = {},
): Promise<SeededCard> {
  const conceptId = randomUUID();
  const questionId = randomUUID();
  const cardId = randomUUID();
  const actualCourseId = opts.course
    ? `course-${conceptId}`
    : opts.courseId === undefined
      ? null
      : opts.courseId;

  await wq.writeTransaction((db) => {
    const nowIso = opts.dueAt ?? new Date().toISOString();
    if (opts.course) {
      db.prepare(
        `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
         VALUES (?, ?, 'UDR Course', 'Medicine', '1.0.0', '/tmp/udr', ?, ?)`,
      ).run(actualCourseId!, `udr-${conceptId}`, nowIso, nowIso);
    }
    db.prepare(
      `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks,
                             confidence_bias, last_tested_at, created_at, updated_at)
       VALUES (?, ?, ?, 'Medicine', ?, 0, 0.0, ?, ?, ?)`,
    ).run(
      conceptId,
      `udr.${conceptId}`,
      opts.conceptTitle ?? 'UDR Concept',
      opts.mastery ?? 2,
      nowIso,
      nowIso,
      nowIso,
    );
    db.prepare(
      `INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json,
                                  correct_answer, explanation, verification_status, solver_verified)
       VALUES (?, ?, ?, 'mcq', 'What is it?', '["A","B"]', 'A', 'Because A', 'human_confirmed', 0)`,
    ).run(questionId, actualCourseId, conceptId);
    db.prepare(
      `INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type,
                               state, due_at, stability, difficulty, elapsed_days, scheduled_days,
                               reps, lapses, suspended)
       VALUES (?, ?, ?, NULL, ?, 'mcq', 2, ?, 5.0, 5.0, 1, 5, 2, 0, 0)`,
    ).run(cardId, actualCourseId, conceptId, questionId, nowIso);
  });

  const row = await wq.read((db) =>
    db.prepare('SELECT course_id FROM fsrs_cards WHERE id = ?').get(cardId) as {
      course_id: string | null;
    },
  );

  return { courseId: row.course_id, conceptId, questionId, cardId };
}

describe('Pedagogy UDR migration 0002_pedagogy_udr.sql', () => {
  it('applies additively and adds required columns/defaults/checks', () => {
    const dataDir = makeTempDir();
    const first = runMigrations({ dataDir });
    expect(first.applied).toContain('0001_init.sql');
    expect(first.applied).toContain('0002_pedagogy_udr.sql');

    const second = runMigrations({ dataDir });
    expect(second.applied).toEqual([]);
    expect(second.alreadyApplied).toContain('0002_pedagogy_udr.sql');

    const db = new Database(first.dbPath, { readonly: true });
    try {
      const conceptCols = (db.prepare('PRAGMA table_info(concepts)').all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      expect(conceptCols).toEqual(
        expect.arrayContaining([
          'consolidated_sessions',
          'last_consolidated_date',
          'is_consolidated',
          'calibration_samples',
        ]),
      );

      const cardCols = (db.prepare('PRAGMA table_info(fsrs_cards)').all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      expect(cardCols).toEqual(expect.arrayContaining(['delayed_jol_score', 'delayed_jol_at']));

      const courseCols = (db.prepare('PRAGMA table_info(courses)').all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      expect(courseCols).toContain('daily_review_target');
    } finally {
      db.close();
    }
  });

  it('enforces CHECK constraints on the new columns', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    try {
      const seeded = await seedCard(wq, { course: true });
      await wq.writeTransaction((db) => {
        db.prepare(
          `INSERT INTO concepts (id, canonical_key, title, domain, created_at, updated_at)
           VALUES ('c-default', 'default.test', 'Defaults', 'Medicine', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
        ).run();
        const defaults = db
          .prepare(
            `SELECT consolidated_sessions, last_consolidated_date, is_consolidated, calibration_samples
             FROM concepts WHERE id = 'c-default'`,
          )
          .get() as {
          consolidated_sessions: number;
          last_consolidated_date: string | null;
          is_consolidated: number;
          calibration_samples: number;
        };
        expect(defaults).toEqual({
          consolidated_sessions: 0,
          last_consolidated_date: null,
          is_consolidated: 0,
          calibration_samples: 0,
        });
      });

      await expect(
        wq.writeTransaction((db) => {
          db.prepare(`UPDATE concepts SET is_consolidated = 2 WHERE id = ?`).run(seeded.conceptId);
        }),
      ).rejects.toThrow(/CHECK constraint failed/);
      await expect(
        wq.writeTransaction((db) => {
          db.prepare(`UPDATE courses SET daily_review_target = 0 WHERE id = ?`).run(
            seeded.courseId!,
          );
        }),
      ).rejects.toThrow(/CHECK constraint failed/);
      await expect(
        wq.writeTransaction((db) => {
          db.prepare(`UPDATE fsrs_cards SET delayed_jol_score = 1.5 WHERE id = ?`).run(
            seeded.cardId,
          );
        }),
      ).rejects.toThrow(/CHECK constraint failed/);
    } finally {
      await wq.close();
    }
  });
});

describe('Task #3 — Daily review target & soft retention warnings', () => {
  it('evaluateDailyReviewLoadWarning returns null <=50, elevated 51..100, high >100 without burnout wording', () => {
    expect(evaluateDailyReviewLoadWarning(0)).toBeNull();
    expect(evaluateDailyReviewLoadWarning(50)).toBeNull();

    const elevated = evaluateDailyReviewLoadWarning(51);
    expect(elevated).not.toBeNull();
    expect(elevated!.level).toBe('elevated');
    expect(elevated!.threshold).toBe(50);
    expect(elevated!.dailyCount).toBe(51);
    expect(elevated!.message).toBe(
      'High daily review volume (>50/day): retroactive interference and context overlap can reduce per-item memory retention.',
    );

    expect(evaluateDailyReviewLoadWarning(100)!.level).toBe('elevated');

    const high = evaluateDailyReviewLoadWarning(101);
    expect(high).not.toBeNull();
    expect(high!.level).toBe('high');
    expect(high!.threshold).toBe(100);
    expect(high!.dailyCount).toBe(101);
    expect(high!.message).toBe(
      'Very high daily review volume (>100/day): heavy within-day interference can measurably degrade retention per item compared to spreading reviews across days.',
    );

    for (const warning of [elevated!, high!]) {
      expect(warning.message.toLowerCase()).not.toContain('burnout');
    }
  });

  it('supports user-selectable dailyTarget, computes reviewedToday, and warns softly without blocking', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    try {
      const now = new Date('2026-06-15T12:00:00.000Z');
      const seeded = await seedCard(wq, { course: true, dueAt: now.toISOString() });
      const courseId = seeded.courseId!;
      await seedCard(wq, { courseId, dueAt: now.toISOString() });
      await seedCard(wq, { courseId, dueAt: now.toISOString() });

      // Default target is 30.
      let queue = wq.read((db) => getDueReviewQueue(db, { courseId, now, limit: 100 }));
      expect(queue.totalDue).toBe(3);
      expect(queue.cards).toHaveLength(3);
      expect(queue.dailyTarget).toBe(30);
      expect(queue.reviewedToday).toBe(0);
      expect(queue.reviewLoadWarning).toBeNull();

      // User sets a larger target -> no hard cap, target persisted and read back.
      await setCourseDailyReviewTarget(wq, courseId, 80);
      queue = wq.read((db) => getDueReviewQueue(db, { courseId, now, limit: 100 }));
      expect(queue.dailyTarget).toBe(80);
      expect(queue.cards).toHaveLength(3);
      expect(queue.reviewLoadWarning).toBeNull();

      // reviewedToday can be passed explicitly for the soft warning thresholds.
      const elevatedQueue = wq.read((db) =>
        getDueReviewQueue(db, { courseId, now, limit: 100, reviewedToday: 55 }),
      );
      expect(elevatedQueue.reviewedToday).toBe(55);
      expect(elevatedQueue.reviewLoadWarning?.level).toBe('elevated');
      expect(elevatedQueue.cards).toHaveLength(3); // never blocks the queue

      const highQueue = wq.read((db) =>
        getDueReviewQueue(db, { courseId, now, limit: 100, reviewedToday: 101 }),
      );
      expect(highQueue.reviewLoadWarning?.level).toBe('high');

      // When not supplied, reviewedToday is derived from review_logs for today's UTC date.
      await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 3,
        wasCorrect: true,
        now,
      });
      const computedQueue = wq.read((db) => getDueReviewQueue(db, { courseId, now, limit: 100 }));
      expect(computedQueue.reviewedToday).toBe(1);
    } finally {
      await wq.close();
    }
  });

  it('rejects non-positive or non-integer daily targets', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    try {
      const seeded = await seedCard(wq, { course: true });
      await expect(setCourseDailyReviewTarget(wq, seeded.courseId!, 0)).rejects.toThrow(
        /INVALID_DAILY_REVIEW_TARGET/,
      );
      await expect(setCourseDailyReviewTarget(wq, seeded.courseId!, 2.5)).rejects.toThrow(
        /INVALID_DAILY_REVIEW_TARGET/,
      );
    } finally {
      await wq.close();
    }
  });
});

describe('Task #4 — Successive-relearning 3-session criterion', () => {
  it('counts only distinct >=12h-spaced successful recalls and consolidates at 3 sessions', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    try {
      const t0 = new Date('2026-06-01T08:00:00.000Z');
      const seeded = await seedCard(wq, { dueAt: t0.toISOString(), mastery: 2 });

      const r1 = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 3,
        wasCorrect: true,
        now: t0,
      });
      expect(r1.consolidatedSessions).toBe(1);
      expect(r1.isConsolidated).toBe(false);

      // Same-day repeat (<12h) does not increment.
      const sameDay = new Date(t0.getTime() + 2 * 3_600_000);
      const rSameDay = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 4,
        wasCorrect: true,
        now: sameDay,
      });
      expect(rSameDay.consolidatedSessions).toBe(1);
      expect(rSameDay.isConsolidated).toBe(false);

      // >=12h spaced successful recall increments to session 2.
      const session2 = new Date(t0.getTime() + 13 * 3_600_000);
      const r2 = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 3,
        wasCorrect: true,
        now: session2,
      });
      expect(r2.consolidatedSessions).toBe(2);
      expect(r2.isConsolidated).toBe(false);

      // Third spaced success consolidates.
      const session3 = new Date(session2.getTime() + 13 * 3_600_000);
      const r3 = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 3,
        wasCorrect: true,
        now: session3,
      });
      expect(r3.consolidatedSessions).toBe(3);
      expect(r3.isConsolidated).toBe(true);

      const persisted = wq.read(
        (db) =>
          db
            .prepare(
              `SELECT consolidated_sessions, is_consolidated, last_consolidated_date
               FROM concepts WHERE id = ?`,
            )
            .get(seeded.conceptId) as {
            consolidated_sessions: number;
            is_consolidated: number;
            last_consolidated_date: string;
          },
      );
      expect(persisted.consolidated_sessions).toBe(3);
      expect(persisted.is_consolidated).toBe(1);
      expect(persisted.last_consolidated_date).toBe(session3.toISOString());

      // A lapse removes consolidation status but preserves at least 1 session.
      const lapse = new Date(session3.getTime() + 3_600_000);
      const rLapse = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 1,
        wasCorrect: false,
        now: lapse,
      });
      expect(rLapse.isConsolidated).toBe(false);
      expect(rLapse.consolidatedSessions).toBe(2);
    } finally {
      await wq.close();
    }
  });

  it('does not increment on Hard or incorrect answers', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    try {
      const t0 = new Date('2026-06-01T08:00:00.000Z');
      const seeded = await seedCard(wq, { dueAt: t0.toISOString() });

      const hardRes = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 2, // Hard
        wasCorrect: true,
        now: t0,
      });
      expect(hardRes.consolidatedSessions).toBe(0);

      const wrongGood = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 3,
        wasCorrect: false,
        now: new Date(t0.getTime() + 13 * 3_600_000),
      });
      expect(wrongGood.consolidatedSessions).toBe(0);
      expect(wrongGood.isConsolidated).toBe(false);
    } finally {
      await wq.close();
    }
  });
});

describe('Task #6 — Confidence-bias calibration & delayed cue-only JOLs', () => {
  it('maintains a running mean confidence_bias/calibration_samples and summarizes calibration', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    try {
      const now = new Date('2026-06-10T10:00:00.000Z');
      const a = await seedCard(wq, { conceptTitle: 'Concept A', dueAt: now.toISOString() });
      const b = await seedCard(wq, { conceptTitle: 'Concept B', dueAt: now.toISOString() });

      // Empty summary before any confidence-tagged reviews.
      const empty = wq.read((db) => getCalibrationSummary(db));
      expect(empty.totalSamples).toBe(0);
      expect(empty.interpretation).toBe('insufficient_data');
      expect(empty.topMiscalibratedConcepts).toEqual([]);

      // Concept A: 0.9 confident but correct -> error -0.1; then 0.8 confident but wrong -> error +0.8.
      await submitFsrsReview(wq, {
        cardId: a.cardId,
        rating: 3,
        wasCorrect: true,
        statedConfidence: 0.9,
        now,
      });
      let conceptA = wq.read(
        (db) =>
          db
            .prepare(`SELECT confidence_bias, calibration_samples FROM concepts WHERE id = ?`)
            .get(a.conceptId) as { confidence_bias: number; calibration_samples: number },
      );
      expect(conceptA.calibration_samples).toBe(1);
      expect(conceptA.confidence_bias).toBeCloseTo(-0.1, 6);

      await submitFsrsReview(wq, {
        cardId: a.cardId,
        rating: 1,
        wasCorrect: false,
        statedConfidence: 0.8,
        now: new Date(now.getTime() + 3_600_000),
      });
      conceptA = wq.read(
        (db) =>
          db
            .prepare(`SELECT confidence_bias, calibration_samples FROM concepts WHERE id = ?`)
            .get(a.conceptId) as { confidence_bias: number; calibration_samples: number },
      );
      expect(conceptA.calibration_samples).toBe(2);
      expect(conceptA.confidence_bias).toBeCloseTo(0.35, 6);

      // Concept B: confidently predicts 0.3 but is correct -> error -0.7.
      await submitFsrsReview(wq, {
        cardId: b.cardId,
        rating: 3,
        wasCorrect: true,
        statedConfidence: 0.3,
        now: new Date(now.getTime() + 2 * 3_600_000),
      });

      // Reviews without statedConfidence must not alter calibration samples.
      await submitFsrsReview(wq, {
        cardId: b.cardId,
        rating: 3,
        wasCorrect: true,
        now: new Date(now.getTime() + 3 * 3_600_000),
      });

      const summary = wq.read((db) => getCalibrationSummary(db));
      expect(summary.totalSamples).toBe(3);
      expect(summary.meanPredictedPct).toBeCloseTo(((0.9 + 0.8 + 0.3) / 3) * 100, 6);
      expect(summary.meanActualPct).toBeCloseTo(((1 + 0 + 1) / 3) * 100, 6);
      expect(summary.biasPct).toBeCloseTo(0, 6);
      expect(summary.interpretation).toBe('calibrated');
      expect(summary.topMiscalibratedConcepts).toHaveLength(2);
      expect(summary.topMiscalibratedConcepts[0]!.conceptId).toBe(b.conceptId);
      expect(summary.topMiscalibratedConcepts[0]!.biasPct).toBeCloseTo(-70, 6);
      expect(summary.topMiscalibratedConcepts[0]!.samples).toBe(1);
      expect(summary.topMiscalibratedConcepts[1]!.conceptId).toBe(a.conceptId);
      expect(summary.topMiscalibratedConcepts[1]!.biasPct).toBeCloseTo(35, 6);
      expect(summary.topMiscalibratedConcepts[1]!.samples).toBe(2);

      // Add a strongly overconfident miss so interpretation flips.
      await submitFsrsReview(wq, {
        cardId: b.cardId,
        rating: 1,
        wasCorrect: false,
        statedConfidence: 1.0,
        now: new Date(now.getTime() + 4 * 3_600_000),
      });
      const over = wq.read((db) => getCalibrationSummary(db));
      expect(over.biasPct).toBeGreaterThan(10);
      expect(over.interpretation).toBe('overconfident');
    } finally {
      await wq.close();
    }
  });

  it('records delayed cue-only JOLs only for factual cards and validates score bounds', async () => {
    const dataDir = makeTempDir();
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    try {
      const seeded = await seedCard(wq);
      const recordedAt = new Date('2026-06-20T09:30:00.000Z');

      const res = await recordDelayedJol(wq, {
        cardId: seeded.cardId,
        predictedRecall: 0.72,
        now: recordedAt,
      });
      expect(res).toEqual({
        cardId: seeded.cardId,
        delayedJolScore: 0.72,
        recordedAt: recordedAt.toISOString(),
      });

      const persisted = wq.read(
        (db) =>
          db
            .prepare(`SELECT delayed_jol_score, delayed_jol_at FROM fsrs_cards WHERE id = ?`)
            .get(seeded.cardId) as {
            delayed_jol_score: number;
            delayed_jol_at: string;
          },
      );
      expect(persisted.delayed_jol_score).toBe(0.72);
      expect(persisted.delayed_jol_at).toBe(recordedAt.toISOString());

      await expect(
        recordDelayedJol(wq, { cardId: seeded.cardId, predictedRecall: -0.01 }),
      ).rejects.toThrow(/INVALID_DELAYED_JOL_SCORE/);
      await expect(
        recordDelayedJol(wq, { cardId: seeded.cardId, predictedRecall: 1.01 }),
      ).rejects.toThrow(/INVALID_DELAYED_JOL_SCORE/);
      await expect(
        recordDelayedJol(wq, { cardId: 'missing-card', predictedRecall: 0.5 }),
      ).rejects.toThrow(/FSRS_CARD_NOT_FOUND/);

      // Simulate a problem_solving question card (schema evolution owned elsewhere).
      const problemQuestionId = randomUUID();
      const problemCardId = randomUUID();
      await wq.writeTransaction((db) => {
        db.pragma('ignore_check_constraints = ON');
        db.prepare(
          `INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json,
                                      correct_answer, explanation, verification_status, solver_verified)
           VALUES (?, NULL, ?, 'problem_solving', 'Solve x', NULL, '42', 'Math', 'human_confirmed', 0)`,
        ).run(problemQuestionId, seeded.conceptId);
        db.prepare(
          `INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type,
                                   state, due_at, stability, difficulty, elapsed_days, scheduled_days,
                                   reps, lapses, suspended)
           VALUES (?, NULL, ?, NULL, ?, 'mcq', 2, ?, 5.0, 5.0, 1, 5, 2, 0, 0)`,
        ).run(problemCardId, seeded.conceptId, problemQuestionId, recordedAt.toISOString());
        db.pragma('ignore_check_constraints = OFF');
      });

      await expect(
        recordDelayedJol(wq, { cardId: problemCardId, predictedRecall: 0.8 }),
      ).rejects.toThrow(/DELAYED_JOL_FACTUAL_ONLY/);
    } finally {
      await wq.close();
    }
  });
});
