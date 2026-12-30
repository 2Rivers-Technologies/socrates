import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDataDirectories, runMigrations } from '../src/db/migrator.js';
import { SingleWriterQueue } from '../src/db/writer-queue.js';
import {
  buildElaboratedRetrievalPrompt,
  deleteLessonVisualOverlay,
  evaluateDelayedExamAdaptation,
  generateSpecificSessionPraise,
  getDelayedUnassistedAccuracy,
  getWeeklyMilestoneProgress,
  listLessonVisualOverlays,
  saveLessonVisualOverlay,
  selectDelayedExamQuestions,
  submitFsrsReview,
  upsertWeeklyMilestone,
} from '../src/fsrs/scheduler.js';
import {
  applyKgImplicitReinforcementTx,
  buildMaintenanceExamQueue,
  computeRetrievability,
  getCompletedCoursesStatus,
  markCourseCompleted,
} from '../src/graph/kg-reinforcement.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'socrates-wave2-'): string {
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

async function setupDb(): Promise<{ wq: SingleWriterQueue; dbPath: string }> {
  const dataDir = makeTempDir();
  const { dbPath } = ensureDataDirectories(dataDir);
  const migration = runMigrations({ dataDir });
  expect(migration.applied).toContain('0003_wave2.sql');
  const wq = new SingleWriterQueue(dbPath);
  return { wq, dbPath };
}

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
    courseSlug?: string;
    conceptTitle?: string;
    mastery?: number;
    stability?: number;
    lastReviewAt?: string | null;
    dueAt?: string;
    lapses?: number;
    suspended?: number;
  } = {},
): Promise<SeededCard> {
  const conceptId = randomUUID();
  const questionId = randomUUID();
  const cardId = randomUUID();
  const courseId = opts.courseId ?? null;
  const nowIso = new Date().toISOString();

  await wq.writeTransaction((db) => {
    if (courseId && opts.courseSlug) {
      db.prepare(
        `INSERT OR IGNORE INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
         VALUES (?, ?, ?, 'Medicine', '1.0.0', '/tmp/wave2', ?, ?)`,
      ).run(courseId, opts.courseSlug, `Course ${opts.courseSlug}`, nowIso, nowIso);
    }
    db.prepare(
      `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks,
                             confidence_bias, last_tested_at, created_at, updated_at)
       VALUES (?, ?, ?, 'Medicine', ?, 0, 0.0, ?, ?, ?)`,
    ).run(
      conceptId,
      `wave2.${conceptId}`,
      opts.conceptTitle ?? 'Wave2 Concept',
      opts.mastery ?? 2,
      opts.lastReviewAt ?? null,
      nowIso,
      nowIso,
    );
    db.prepare(
      `INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json,
                                  correct_answer, explanation, verification_status, solver_verified)
       VALUES (?, ?, ?, 'mcq', ?, '["A","B"]', 'A', 'Because A', 'human_confirmed', 0)`,
    ).run(questionId, courseId, conceptId, `Stem for ${opts.conceptTitle ?? 'Wave2 Concept'}`);
    db.prepare(
      `INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type,
                               state, due_at, stability, difficulty, elapsed_days, scheduled_days,
                               reps, lapses, last_review_at, suspended)
       VALUES (?, ?, ?, NULL, ?, 'mcq', 2, ?, ?, 5.0, 1, 5, 2, ?, ?, ?)`,
    ).run(
      cardId,
      courseId,
      conceptId,
      questionId,
      opts.dueAt ?? nowIso,
      opts.stability ?? 5.0,
      opts.lapses ?? 0,
      opts.lastReviewAt ?? null,
      opts.suspended ?? 0,
    );
  });

  return { courseId, conceptId, questionId, cardId };
}

describe('Wave 2 — #14 Elaborated Retrieval', () => {
  it('requires a deterministic why/apply prompt only once reps >= 2', () => {
    for (const reps of [0, 1]) {
      const res = buildElaboratedRetrievalPrompt({
        reps,
        conceptTitle: 'Frank-Starling Law',
        stem: 'Increased preload increases stroke volume',
        domain: 'Medicine',
      });
      expect(res).toEqual({
        required: false,
        promptType: null,
        promptText: null,
        rubricCues: [],
      });
    }

    const prompt = buildElaboratedRetrievalPrompt({
      reps: 2,
      conceptTitle: 'Frank-Starling Law',
      stem: 'Increased preload increases stroke volume',
      domain: 'Medicine',
    });
    expect(prompt.required).toBe(true);
    expect(prompt.promptType).toBe('why_apply');
    expect(prompt.promptText).toContain('Frank-Starling Law');
    expect(prompt.promptText).toContain('Increased preload increases stroke volume');
    expect(prompt.promptText).toContain('Medicine');
    expect(prompt.promptText!.toLowerCase()).toContain('why');
    expect(prompt.promptText!.toLowerCase()).toContain('apply');
    expect(prompt.rubricCues.length).toBeGreaterThanOrEqual(2);
    expect(
      buildElaboratedRetrievalPrompt({
        reps: 3,
        conceptTitle: 'Frank-Starling Law',
        stem: 'Increased preload increases stroke volume',
        domain: 'Medicine',
      }),
    ).toEqual(prompt);
  });
});

describe('Wave 2 — #15 Programmatic Delayed-Exam Adaptation', () => {
  it('maps elapsed days to transfer tiers without ever withholding lessons', () => {
    const standardNull = evaluateDelayedExamAdaptation({
      elapsedDaysSinceLastPractice: null,
      conceptId: 'k1',
    });
    expect(standardNull.tier).toBe('standard');
    expect(standardNull.hintsAllowed).toBe(true);
    expect(standardNull.aiAssistAllowed).toBe(true);
    expect(standardNull.retrievalMode).toBe('standard');
    expect(standardNull.lessonsWithheld).toBe(false);

    const standard6 = evaluateDelayedExamAdaptation({
      elapsedDaysSinceLastPractice: 6.9,
      conceptId: 'k1',
      unseenQuestionIds: ['q1'],
    });
    expect(standard6.tier).toBe('standard');
    expect(standard6.unseenQuestionIds).toEqual(['q1']);

    const week1 = evaluateDelayedExamAdaptation({
      elapsedDaysSinceLastPractice: 7,
      conceptId: 'k1',
    });
    expect(week1.tier).toBe('transfer_1w');
    expect(week1.hintsAllowed).toBe(false);
    expect(week1.aiAssistAllowed).toBe(false);
    expect(week1.retrievalMode).toBe('delayed_unassisted_exam');
    expect(week1.lessonsWithheld).toBe(false);

    expect(
      evaluateDelayedExamAdaptation({ elapsedDaysSinceLastPractice: 29, conceptId: 'k1' }).tier,
    ).toBe('transfer_1w');
    expect(
      evaluateDelayedExamAdaptation({ elapsedDaysSinceLastPractice: 30, conceptId: 'k1' }).tier,
    ).toBe('transfer_1m');
    expect(
      evaluateDelayedExamAdaptation({ elapsedDaysSinceLastPractice: 179, conceptId: 'k1' }).tier,
    ).toBe('transfer_1m');
    expect(
      evaluateDelayedExamAdaptation({ elapsedDaysSinceLastPractice: 180, conceptId: 'k1' }).tier,
    ).toBe('transfer_6m');
    expect(
      evaluateDelayedExamAdaptation({ elapsedDaysSinceLastPractice: 400, conceptId: 'k1' })
        .retrievalMode,
    ).toBe('delayed_unassisted_exam');
  });

  it('selects unseen tier-matched questions with fallback and tracks delayed unassisted accuracy', async () => {
    const { wq } = await setupDb();
    try {
      const now = new Date('2026-06-15T12:00:00.000Z');
      const courseId = randomUUID();
      const conceptId = randomUUID();
      const lastPractice = new Date(now.getTime() - 40 * 86_400_000).toISOString();

      await wq.writeTransaction((db) => {
        db.prepare(
          `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
           VALUES (?, 'delayed-course', 'Delayed Course', 'Medicine', '1.0.0', '/tmp/d', ?, ?)`,
        ).run(courseId, lastPractice, lastPractice);
        db.prepare(
          `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks,
                                 confidence_bias, last_tested_at, created_at, updated_at)
           VALUES (?, 'delayed.concept', 'Delayed Concept', 'Medicine', 3, 1, 0.0, ?, ?, ?)`,
        ).run(conceptId, lastPractice, lastPractice, lastPractice);
        db.prepare(
          `INSERT INTO course_concept_map (course_id, course_version, course_slug, concept_id, target_level)
           VALUES (?, '1.0.0', 'delayed/lesson', ?, 4)`,
        ).run(courseId, conceptId);

        const insertQuestion = db.prepare(
          `INSERT INTO question_bank (
             id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation,
             verification_status, solver_verified, exam_tier, interaction_type, metadata_json
           ) VALUES (?, ?, ?, 'mcq', ?, '["A","B"]', 'A', 'Exp', 'human_confirmed', 0, ?, 'standard', '{}')`,
        );
        insertQuestion.run('q-month', courseId, conceptId, 'Transfer month stem', 'transfer_1m');
        insertQuestion.run('q-standard', courseId, conceptId, 'Standard stem', 'standard');
        insertQuestion.run('q-seen', courseId, conceptId, 'Seen month stem', 'transfer_1m');
        insertQuestion.run('q-week', courseId, conceptId, 'Transfer week stem', 'transfer_1w');

        // Mark q-seen as already reviewed so it is not selected as unseen.
        db.prepare(
          `INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type,
                                   state, due_at, stability, difficulty, elapsed_days, scheduled_days,
                                   reps, lapses, suspended)
           VALUES ('card-seen', ?, ?, NULL, 'q-seen', 'mcq', 2, ?, 5.0, 5.0, 1, 5, 2, 0, 0)`,
        ).run(courseId, conceptId, lastPractice);
        db.prepare(
          `INSERT INTO review_logs (id, card_id, session_id, rating, source_event, was_correct,
                                    state_before, stability_before, difficulty_before,
                                    scheduled_days_after, reviewed_at, retrieval_mode, elapsed_since_last_days, unassisted)
           VALUES ('log-seen', 'card-seen', NULL, 3, 'fsrs_review', 1, 2, 5.0, 5.0, 6, ?, 'standard', 1.0, 1)`,
        ).run(lastPractice);
      });

      const selected = wq.read((db) =>
        selectDelayedExamQuestions(db, { courseId, now }),
      );
      expect(selected.tier).toBe('transfer_1m');
      expect(selected.hintsAllowed).toBe(false);
      expect(selected.aiAssistAllowed).toBe(false);
      expect(selected.retrievalMode).toBe('delayed_unassisted_exam');
      expect(selected.lessonsWithheld).toBe(false);
      expect(selected.questions.map((q) => q.id)).toEqual(['q-month']);

      // Change last_tested_at to 8 days ago -> transfer_1w; q-seen is excluded, q-week matched.
      const weekAgo = new Date(now.getTime() - 8 * 86_400_000).toISOString();
      await wq.writeTransaction((db) => {
        db.prepare('UPDATE concepts SET last_tested_at = ? WHERE id = ?').run(weekAgo, conceptId);
      });
      const selectedWeek = wq.read((db) =>
        selectDelayedExamQuestions(db, { courseId, conceptIds: [conceptId], now }),
      );
      expect(selectedWeek.tier).toBe('transfer_1w');
      expect(selectedWeek.questions.map((q) => q.id)).toEqual(['q-week']);

      // Remove tier-matched unseen question -> fallback to other unseen question_bank items.
      await wq.writeTransaction((db) => {
        db.prepare("UPDATE question_bank SET deprecated_at = '2026-01-01T00:00:00Z' WHERE id = 'q-week'").run();
      });
      const fallback = wq.read((db) =>
        selectDelayedExamQuestions(db, { courseId, conceptIds: [conceptId], now }),
      );
      expect(fallback.tier).toBe('transfer_1w');
      expect(fallback.questions.map((q) => q.id)).toEqual(['q-month', 'q-standard']);

      // Seed delayed unassisted logs across horizons and check accuracy summary.
      const baseCard = wq.read(
        (db) =>
          db.prepare('SELECT id FROM fsrs_cards WHERE id = ?').get('card-seen') as { id: string },
      );
      await wq.writeTransaction((db) => {
        const insertLog = db.prepare(
          `INSERT INTO review_logs (id, card_id, session_id, rating, source_event, was_correct,
                                    state_before, stability_before, difficulty_before,
                                    scheduled_days_after, reviewed_at, retrieval_mode, elapsed_since_last_days, unassisted)
           VALUES (?, ?, NULL, ?, 'fsrs_review', ?, 2, 5.0, 5.0, 6, ?, 'delayed_unassisted_exam', ?, 1)`,
        );
        insertLog.run('d-week-ok', baseCard.id, 3, 1, now.toISOString(), 10);
        insertLog.run('d-month-bad', baseCard.id, 1, 0, now.toISOString(), 45);
        insertLog.run('d-month6-ok', baseCard.id, 4, 1, now.toISOString(), 200);
      });

      const accuracy = wq.read((db) => getDelayedUnassistedAccuracy(db, courseId));
      expect(accuracy.totalAttempts).toBe(3);
      expect(accuracy.correctCount).toBe(2);
      expect(accuracy.accuracyPct).toBeCloseTo(66.67, 2);
      expect(accuracy.byHorizon.week1.totalAttempts).toBe(1);
      expect(accuracy.byHorizon.week1.correctCount).toBe(1);
      expect(accuracy.byHorizon.week1.accuracyPct).toBe(100);
      expect(accuracy.byHorizon.month1.totalAttempts).toBe(1);
      expect(accuracy.byHorizon.month1.correctCount).toBe(0);
      expect(accuracy.byHorizon.month1.accuracyPct).toBe(0);
      expect(accuracy.byHorizon.month6.totalAttempts).toBe(1);
      expect(accuracy.byHorizon.month6.accuracyPct).toBe(100);
    } finally {
      await wq.close();
    }
  });
});

describe('Wave 2 — #19 Sleep Gate Removal + Review Metadata + KG Trigger', () => {
  it('promotes mastery same-day with sleepGateHeld false and writes retrieval metadata', async () => {
    const { wq } = await setupDb();
    try {
      const now = new Date('2026-06-01T12:00:00.000Z');
      const seeded = await seedCard(wq, {
        mastery: 3,
        lastReviewAt: new Date(now.getTime() - 2 * 86_400_000).toISOString(),
        dueAt: now.toISOString(),
      });

      const res = await submitFsrsReview(wq, {
        cardId: seeded.cardId,
        rating: 3,
        wasCorrect: true,
        retrievalMode: 'elaborated_why_apply',
        unassisted: false,
        now,
      });
      expect(res.sleepGateHeld).toBe(false);

      const row = wq.read(
        (db) =>
          db
            .prepare(
              `SELECT c.mastery_level AS mastery_level,
                      rl.retrieval_mode AS retrieval_mode,
                      rl.unassisted AS unassisted,
                      rl.elapsed_since_last_days AS elapsed_since_last_days
               FROM concepts c
               JOIN fsrs_cards f ON f.concept_id = c.id
               JOIN review_logs rl ON rl.card_id = f.id
               WHERE f.id = ?`,
            )
            .get(seeded.cardId) as {
            mastery_level: number;
            retrieval_mode: string;
            unassisted: number;
            elapsed_since_last_days: number;
          },
      );
      expect(row.mastery_level).toBe(4);
      expect(row.retrieval_mode).toBe('elaborated_why_apply');
      expect(row.unassisted).toBe(0);
      expect(row.elapsed_since_last_days).toBeCloseTo(2, 1);
      // 3-session consolidation remains intact and does not block mastery.
      expect(res.consolidatedSessions).toBe(1);
      expect(res.isConsolidated).toBe(false);
    } finally {
      await wq.close();
    }
  });

  it('triggers KG implicit prerequisite reinforcement inside submitFsrsReview', async () => {
    const { wq } = await setupDb();
    try {
      const now = new Date('2026-06-10T12:00:00.000Z');
      const source = await seedCard(wq, {
        conceptTitle: 'Source Concept',
      });
      const prereq = await seedCard(wq, {
        conceptTitle: 'Prerequisite Concept',
        stability: 10,
        lastReviewAt: new Date(now.getTime() - 20 * 86_400_000).toISOString(),
        dueAt: new Date(now.getTime() - 86_400_000).toISOString(),
      });

      await wq.writeTransaction((db) => {
        db.prepare(
          `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
           VALUES (?, ?, 'requires', 1.0)`,
        ).run(source.conceptId, prereq.conceptId);
      });

      const before = wq.read(
        (db) =>
          db
            .prepare('SELECT stability, reps, due_at FROM fsrs_cards WHERE id = ?')
            .get(prereq.cardId) as { stability: number; reps: number; due_at: string },
      );

      const res = await submitFsrsReview(wq, {
        cardId: source.cardId,
        rating: 3,
        wasCorrect: true,
        now,
      });
      expect(res.sleepGateHeld).toBe(false);

      const after = wq.read((db) => {
        const card = db
          .prepare('SELECT stability, reps, due_at FROM fsrs_cards WHERE id = ?')
          .get(prereq.cardId) as { stability: number; reps: number; due_at: string };
        const audit = db
          .prepare(
            `SELECT review_log_id, credit_factor, stability_before, stability_after
             FROM kg_implicit_reinforcements
             WHERE source_concept_id = ? AND prereq_concept_id = ?`,
          )
          .get(source.conceptId, prereq.conceptId) as {
          review_log_id: string;
          credit_factor: number;
          stability_before: number;
          stability_after: number;
        };
        const log = db
          .prepare('SELECT id FROM review_logs WHERE card_id = ?')
          .get(source.cardId) as { id: string };
        return { card, audit, log };
      });

      expect(after.card.stability).toBeCloseTo(before.stability * (1 + 0.35 * 0.25), 6);
      expect(after.card.reps).toBe(before.reps); // implicit credit never inflates reps
      expect(Date.parse(after.card.due_at)).toBeGreaterThanOrEqual(Date.parse(before.due_at));
      expect(after.audit.review_log_id).toBe(after.log.id);
      expect(after.audit.credit_factor).toBeCloseTo(0.35, 6);
      expect(after.audit.stability_before).toBeCloseTo(before.stability, 6);
      expect(after.audit.stability_after).toBeCloseTo(after.card.stability, 6);
    } finally {
      await wq.close();
    }
  });
});

describe('Wave 2 — #16 KG Implicit Reinforcement & Completed Courses', () => {
  it('computes FSRS retrievability and propagates decayed credit up to maxDepth cycle-safely', async () => {
    const { wq } = await setupDb();
    try {
      expect(computeRetrievability(10, 0)).toBe(1);
      expect(computeRetrievability(10, 10)).toBeCloseTo(Math.pow(1 + 10 / 90, -1), 6);
      expect(computeRetrievability(10, -5)).toBe(1);
      expect(computeRetrievability(0.01, 0)).toBe(1);
      expect(computeRetrievability(10, 10)).toBeGreaterThan(computeRetrievability(10, 50));

      const now = new Date('2026-06-20T12:00:00.000Z');
      const nowIso = now.toISOString();
      const cards = await Promise.all([
        seedCard(wq, { conceptTitle: 'Source' }),
        seedCard(wq, {
          conceptTitle: 'Depth 1 Prereq',
          stability: 8,
          lastReviewAt: new Date(now.getTime() - 5 * 86_400_000).toISOString(),
          dueAt: nowIso,
        }),
        seedCard(wq, {
          conceptTitle: 'Depth 2 Prereq',
          stability: 4,
          lastReviewAt: new Date(now.getTime() - 10 * 86_400_000).toISOString(),
          dueAt: nowIso,
        }),
        seedCard(wq, {
          conceptTitle: 'Suspended Prereq',
          stability: 4,
          lastReviewAt: new Date(now.getTime() - 10 * 86_400_000).toISOString(),
          suspended: 1,
        }),
      ]);
      const [source, d1, d2, suspended] = cards;

      await wq.writeTransaction((db) => {
        db.prepare(
          `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
           VALUES (?, ?, 'requires', 1.0)`,
        ).run(source.conceptId, d1.conceptId);
        db.prepare(
          `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
           VALUES (?, ?, 'requires', 1.0)`,
        ).run(d1.conceptId, d2.conceptId);
        db.prepare(
          `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
           VALUES (?, ?, 'requires', 1.0)`,
        ).run(d1.conceptId, suspended.conceptId);
        // Cycle back to source must be ignored safely.
        db.prepare(
          `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
           VALUES (?, ?, 'requires', 1.0)`,
        ).run(d2.conceptId, source.conceptId);

        const res = applyKgImplicitReinforcementTx(db, {
          sourceConceptId: source.conceptId,
          reviewLogId: null,
          now: nowIso,
          maxDepth: 2,
        });
        expect(res.creditedPrereqIds).toEqual([d1.conceptId, d2.conceptId]);
        expect(res.creditedCardsCount).toBe(2);
        expect(res.records).toHaveLength(2);
      });

      const afterD1 = wq.read(
        (db) =>
          db.prepare('SELECT stability, reps FROM fsrs_cards WHERE id = ?').get(d1.cardId) as {
            stability: number;
            reps: number;
          },
      );
      const afterD2 = wq.read(
        (db) =>
          db.prepare('SELECT stability, reps FROM fsrs_cards WHERE id = ?').get(d2.cardId) as {
            stability: number;
            reps: number;
          },
      );
      const afterSuspended = wq.read(
        (db) =>
          db.prepare('SELECT stability FROM fsrs_cards WHERE id = ?').get(suspended.cardId) as {
            stability: number;
          },
      );
      expect(afterD1.stability).toBeCloseTo(8 * (1 + 0.35 * 0.25), 6);
      expect(afterD1.reps).toBe(2);
      expect(afterD2.stability).toBeCloseTo(4 * (1 + 0.175 * 0.25), 6);
      expect(afterSuspended.stability).toBe(4);

      const audit = wq.read(
        (db) =>
          db
            .prepare('SELECT COUNT(*) AS count FROM kg_implicit_reinforcements')
            .get() as { count: number },
      );
      expect(audit.count).toBe(2);
    } finally {
      await wq.close();
    }
  });

  it('tracks completed courses, fading concepts, implicit lifts, and maintenance exam queue order', async () => {
    const { wq } = await setupDb();
    try {
      const now = new Date('2026-06-25T12:00:00.000Z');
      const nowIso = now.toISOString();
      const courseId = randomUUID();
      const courseOtherId = randomUUID();

      const fading = await seedCard(wq, {
        courseId,
        courseSlug: 'cardio-complete',
        conceptTitle: 'Fading Concept',
        stability: 10,
        lastReviewAt: new Date(now.getTime() - 35 * 86_400_000).toISOString(),
        dueAt: nowIso,
      });
      const fresher = await seedCard(wq, {
        courseId,
        courseSlug: 'cardio-complete',
        conceptTitle: 'Fresher Concept',
        stability: 30,
        lastReviewAt: new Date(now.getTime() - 1 * 86_400_000).toISOString(),
        dueAt: nowIso,
      });
      const notCompleted = await seedCard(wq, {
        courseId: courseOtherId,
        courseSlug: 'other-course',
        conceptTitle: 'Other Concept',
      });

      await markCourseCompleted(wq, courseId, true);

      const status = wq.read((db) => getCompletedCoursesStatus(db, { now }));
      expect(status.totalCompletedCourses).toBe(1);
      expect(status.totalFadingConcepts).toBe(1);
      expect(status.completedCourses).toHaveLength(1);
      expect(status.courses).toHaveLength(1);
      const c = status.completedCourses[0]!;
      expect(c.courseId).toBe(courseId);
      expect(c.slug).toBe('cardio-complete');
      expect(c.completedAt).not.toBeNull();
      expect(c.totalConcepts).toBe(2);
      expect(c.fadingConceptsCount).toBe(1);
      expect(c.needsMaintenance).toBe(true);
      expect(c.fadingConcepts[0]!.conceptId).toBe(fading.conceptId);
      expect(c.fadingConcepts[0]!.retrievability).toBeLessThan(0.8);
      expect(c.fadingConcepts.some((f) => f.conceptId === fresher.conceptId)).toBe(false);
      expect(c.averageRetrievability).toBeGreaterThan(0.7);

      expect(
        wq.read((db) => getCompletedCoursesStatus(db, { now })).totalCompletedCourses,
      ).toBe(1);

      const queue = wq.read((db) =>
        buildMaintenanceExamQueue(db, { courseId, limit: 15, now }),
      );
      expect(queue).toHaveLength(1);
      expect(queue[0]!.conceptId).toBe(fading.conceptId);
      expect(queue[0]!.stem).toContain('Fading Concept');

      // Not-completed courses are excluded until marked complete.
      expect(notCompleted.courseId).toBe(courseOtherId);
      await markCourseCompleted(wq, courseId, false);
      const afterUncomplete = wq.read((db) => getCompletedCoursesStatus(db, { now }));
      expect(afterUncomplete.totalCompletedCourses).toBe(0);
      expect(afterUncomplete.totalFadingConcepts).toBe(0);

      // Reinforce a fading concept across threshold via source concept -> skip in maintenance queue.
      await markCourseCompleted(wq, courseId, true);
      const reinforceSource = await seedCard(wq, {
        courseId: courseOtherId,
        conceptTitle: 'Newer Course Source',
        stability: 5,
        lastReviewAt: nowIso,
        dueAt: nowIso,
      });
      // Put fading card at r ~0.787 (stability 10, elapsed 24.3d) so max implicit lift pushes it >0.80.
      const crossTime = new Date(now.getTime() - 24.3 * 86_400_000).toISOString();
      await wq.writeTransaction((db) => {
        db.prepare('UPDATE fsrs_cards SET stability = 10, last_review_at = ? WHERE id = ?').run(
          crossTime,
          fading.cardId,
        );
        db.prepare(
          `INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
           VALUES (?, ?, 'requires', 2.0)`,
        ).run(reinforceSource.conceptId, fading.conceptId);
        applyKgImplicitReinforcementTx(db, {
          sourceConceptId: reinforceSource.conceptId,
          reviewLogId: null,
          now,
          maxDepth: 1,
        });
      });

      const liftedStatus = wq.read((db) => getCompletedCoursesStatus(db, { now }));
      const liftedCourse = liftedStatus.completedCourses.find((x) => x.courseId === courseId)!;
      expect(liftedCourse.fadingConcepts.some((f) => f.conceptId === fading.conceptId)).toBe(false);
      expect(liftedCourse.fadingConceptsCount).toBe(0);
      expect(liftedCourse.needsMaintenance).toBe(false);
      expect(liftedCourse.fadingConcepts[0]?.implicitCreditCount ?? 0).toBe(0);

      const afterLiftQueue = wq.read((db) =>
        buildMaintenanceExamQueue(db, { courseId, limit: 15, now }),
      );
      expect(afterLiftQueue).toHaveLength(0);
    } finally {
      await wq.close();
    }
  });
});

describe('Wave 2 — #5 Weekly Milestone Contracts & Specific Verbal Praise', () => {
  it('upserts weekly milestones and computes week-scoped progress percentages', async () => {
    const { wq } = await setupDb();
    try {
      const weekNow = new Date('2026-06-17T12:00:00.000Z'); // Wednesday; Monday = 2026-06-15
      const courseId = randomUUID();
      const seeded = await seedCard(wq, {
        courseId,
        courseSlug: 'milestone-course',
        conceptTitle: 'Milestone Concept',
        mastery: 4,
        lastReviewAt: '2026-06-16T10:00:00.000Z',
        dueAt: '2026-06-16T10:00:00.000Z',
      });
      await wq.writeTransaction((db) => {
        db.prepare(`UPDATE concepts SET mastery_level = 4, last_tested_at = '2026-06-16T10:00:00.000Z' WHERE id = ?`).run(
          seeded.conceptId,
        );
        db.prepare(
          `INSERT INTO study_sessions (id, course_id, mode, pinned_provider, started_at, ended_at, summary_json, graph_synced)
           VALUES ('sess-ms', ?, 'review_strengthen', 'offline', '2026-06-16T09:00:00.000Z', '2026-06-16T09:30:00.000Z', '{}', 0)`,
        ).run(courseId);
        db.prepare(
          `INSERT INTO review_logs (id, card_id, session_id, rating, source_event, was_correct,
                                    state_before, stability_before, difficulty_before,
                                    scheduled_days_after, reviewed_at)
           VALUES ('rl-ms', ?, 'sess-ms', 3, 'fsrs_review', 1, 2, 5.0, 5.0, 6, '2026-06-16T09:10:00.000Z')`,
        ).run(seeded.cardId);
      });

      const created = await upsertWeeklyMilestone(wq, {
        courseId,
        weekStartIso: '2026-06-15',
        targetReviews: 10,
        targetSessions: 2,
        targetConcepts: 4,
        notes: 'Focus on physiology',
      });
      expect(created.courseId).toBe(courseId);
      expect(created.weekStartIso).toBe('2026-06-15');
      expect(created.targetReviews).toBe(10);
      expect(created.notes).toBe('Focus on physiology');

      const updated = await upsertWeeklyMilestone(wq, {
        courseId,
        weekStartIso: '2026-06-15',
        targetReviews: 4,
        targetSessions: 2,
        targetConcepts: 2,
      });
      expect(updated.id).toBe(created.id); // unique course+week index upserted in place
      expect(updated.targetReviews).toBe(4);

      const progress = wq.read((db) =>
        getWeeklyMilestoneProgress(db, { courseId, now: weekNow }),
      );
      expect(progress.milestoneId).toBe(created.id);
      expect(progress.weekStartIso).toBe('2026-06-15');
      expect(progress.weekEndIso).toBe('2026-06-22');
      expect(progress.completedReviews).toBe(1);
      expect(progress.completedSessions).toBe(1);
      expect(progress.masteredConcepts).toBe(1);
      expect(progress.reviewPct).toBe(25);
      expect(progress.sessionPct).toBe(50);
      expect(progress.conceptPct).toBe(50);
      expect(progress.overallPct).toBeCloseTo((25 + 50 + 50) / 3, 1);
      expect(progress.isMet).toBe(false);
      expect(progress.hasExplicitContract).toBe(true);

      // Unset week/course gets sensible defaults.
      const fallback = wq.read((db) =>
        getWeeklyMilestoneProgress(db, { courseId: 'missing-course', now: weekNow }),
      );
      expect(fallback.hasExplicitContract).toBe(false);
      expect(fallback.targetReviews).toBe(100);
      expect(fallback.targetSessions).toBe(5);
      expect(fallback.targetConcepts).toBe(5);
    } finally {
      await wq.close();
    }
  });

  it('generates deterministic specific praise citing repaired misconceptions, consolidation, delayed wins, and next focus', async () => {
    const { wq } = await setupDb();
    try {
      const repaired = await seedCard(wq, {
        conceptTitle: 'Frank-Starling Law',
        mastery: 4,
        lapses: 1,
      });
      const missed = await seedCard(wq, {
        conceptTitle: 'Afterload Concept',
        mastery: 2,
      });
      await wq.writeTransaction((db) => {
        db.prepare(`UPDATE concepts SET is_consolidated = 1, consolidated_sessions = 3 WHERE id = ?`).run(
          repaired.conceptId,
        );
        db.prepare(
          `INSERT INTO study_sessions (id, course_id, mode, pinned_provider, started_at, ended_at, summary_json, graph_synced)
           VALUES ('sess-praise', NULL, 'review_strengthen', 'offline', '2026-06-16T09:00:00.000Z', '2026-06-16T09:30:00.000Z', '{}', 0)`,
        ).run();
        // Prior miss on the repaired card before this session.
        db.prepare(
          `INSERT INTO review_logs (id, card_id, session_id, rating, source_event, was_correct,
                                    state_before, stability_before, difficulty_before,
                                    scheduled_days_after, reviewed_at)
           VALUES ('rl-prior-miss', ?, NULL, 1, 'fsrs_review', 0, 1, 2.0, 5.0, 1, '2026-06-10T09:00:00.000Z')`,
        ).run(repaired.cardId);
        db.prepare(
          `INSERT INTO review_logs (id, card_id, session_id, rating, source_event, was_correct,
                                    state_before, stability_before, difficulty_before,
                                    scheduled_days_after, reviewed_at, retrieval_mode, elapsed_since_last_days, unassisted)
           VALUES ('rl-praise-ok', ?, 'sess-praise', 3, 'fsrs_review', 1, 2, 5.0, 5.0, 6, '2026-06-16T09:05:00.000Z', 'delayed_unassisted_exam', 12, 1)`,
        ).run(repaired.cardId);
        db.prepare(
          `INSERT INTO review_logs (id, card_id, session_id, rating, source_event, was_correct,
                                    state_before, stability_before, difficulty_before,
                                    scheduled_days_after, reviewed_at)
           VALUES ('rl-praise-miss', ?, 'sess-praise', 1, 'fsrs_review', 0, 2, 3.0, 5.0, 1, '2026-06-16T09:10:00.000Z')`,
        ).run(missed.cardId);
      });

      const praise = wq.read((db) => generateSpecificSessionPraise(db, 'sess-praise'));
      expect(praise.headline).toContain('1/2 correct');
      expect(praise.headline).toContain('1 misconception repaired');
      expect(praise.headline).not.toMatch(/great job/i);
      expect(praise.repairedConcepts).toEqual(['Frank-Starling Law']);
      expect(
        praise.specificWins.some(
          (w) => w.includes('Frank-Starling Law') && w.toLowerCase().includes('repaired'),
        ),
      ).toBe(true);
      expect(
        praise.specificWins.some(
          (w) => w.includes('Consolidated Frank-Starling Law') && w.includes('3 spaced sessions'),
        ),
      ).toBe(true);
      expect(
        praise.specificWins.some(
          (w) => w.includes('Delayed unassisted exam accuracy: 1/1 correct'),
        ),
      ).toBe(true);
      expect(praise.nextFocus).toContain('Afterload Concept');
      expect(praise.nextFocus).toContain('1 miss');

      const praiseAgain = wq.read((db) => generateSpecificSessionPraise(db, 'sess-praise'));
      expect(praiseAgain).toEqual(praise);

      const empty = wq.read((db) => generateSpecificSessionPraise(db, 'missing-session'));
      expect(empty.headline).toContain('missing-session');
      expect(empty.specificWins).toEqual([]);
      expect(empty.nextFocus).toBeNull();
    } finally {
      await wq.close();
    }
  });
});

describe('Wave 2 — #8 Non-Destructive Lesson Visual Overlays', () => {
  it('requires explicit user confirmation, lists active overlays, and soft-deletes', async () => {
    const { wq } = await setupDb();
    try {
      const courseId = randomUUID();
      await wq.writeTransaction((db) => {
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
           VALUES (?, 'overlay-course', 'Overlay Course', 'Medicine', '1.0.0', '/tmp/overlay', ?, ?)`,
        ).run(courseId, nowIso, nowIso);
      });

      await expect(
        saveLessonVisualOverlay(wq, {
          courseId,
          lessonId: 'lesson-1',
          anchorParagraphHash: 'sha256-para-1',
          anchorQuote: 'Increased preload increases stroke volume',
          visualKind: 'layered_svg',
          title: 'Preload diagram',
          payloadJson: JSON.stringify({ svg: '<svg/>' }),
          layoutAlign: 'right_sticky',
          userConfirmed: false,
        }),
      ).rejects.toThrow(/VISUAL_CONFIRMATION_REQUIRED/);

      const saved = await saveLessonVisualOverlay(wq, {
        courseId,
        lessonId: 'lesson-1',
        anchorParagraphHash: 'sha256-para-1',
        anchorQuote: 'Increased preload increases stroke volume',
        visualKind: 'layered_svg',
        title: 'Preload diagram',
        payloadJson: JSON.stringify({ svg: '<svg/>' }),
        layoutAlign: 'right_sticky',
        userConfirmed: true,
        estimatedUsd: 0.02,
        now: new Date('2026-06-16T10:00:00.000Z'),
      });
      expect(saved.userConfirmed).toBe(true);
      expect(saved.layoutAlign).toBe('right_sticky');
      expect(saved.estimatedUsd).toBe(0.02);
      expect(saved.deletedAt).toBeNull();

      const saved2 = await saveLessonVisualOverlay(wq, {
        courseId,
        lessonId: 'lesson-1',
        anchorParagraphHash: 'sha256-para-2',
        anchorQuote: 'Afterload opposes ejection',
        visualKind: 'interactive_schema',
        title: 'Slider schema',
        payloadJson: '{}',
        userConfirmed: true,
        now: new Date('2026-06-16T10:01:00.000Z'),
      });

      const listed = wq.read((db) =>
        listLessonVisualOverlays(db, { courseId, lessonId: 'lesson-1' }),
      );
      expect(listed.map((o) => o.id)).toEqual([saved.id, saved2.id]);
      expect(listed[1]!.layoutAlign).toBe('center');

      const deletion = await deleteLessonVisualOverlay(wq, saved.id, '2026-06-17T00:00:00.000Z');
      expect(deletion.deletedAt).toBe('2026-06-17T00:00:00.000Z');

      const afterDelete = wq.read((db) =>
        listLessonVisualOverlays(db, { courseId, lessonId: 'lesson-1' }),
      );
      expect(afterDelete.map((o) => o.id)).toEqual([saved2.id]);

      const rawDeleted = wq.read(
        (db) =>
          db
            .prepare('SELECT deleted_at FROM lesson_visual_overlays WHERE id = ?')
            .get(saved.id) as { deleted_at: string | null },
      );
      expect(rawDeleted.deleted_at).toBe('2026-06-17T00:00:00.000Z');

      // Database-level CHECK still rejects direct unconfirmed inserts.
      await expect(
        wq.writeTransaction((db) => {
          db.prepare(
            `INSERT INTO lesson_visual_overlays (
               id, course_id, lesson_id, anchor_paragraph_hash, anchor_quote,
               visual_kind, title, payload_json, user_confirmed, estimated_usd, created_at
             ) VALUES ('bad', ?, 'lesson-1', 'h', 'q', 'diagram', 'Bad', '{}', 0, 0, '2026-06-16T00:00:00Z')`,
          ).run(courseId);
        }),
      ).rejects.toThrow(/CHECK constraint failed/);
    } finally {
      await wq.close();
    }
  });
});
