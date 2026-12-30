import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { DueReviewCard, FsrsRating } from '@socrates/contracts';
import { type Card, fsrs, type Grade, Rating, State } from 'ts-fsrs';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import { applyKgImplicitReinforcementTx } from '../graph/kg-reinforcement.js';

const fsrsEngine = fsrs();

const DAY_MS = 86_400_000;

export type ReviewRetrievalMode =
  | 'standard'
  | 'elaborated_why_apply'
  | 'delayed_unassisted_exam'
  | 'maintenance_exam'
  | 'point_identify_3d'
  | 'curve_match';

export interface ExamTargetInput {
  examDate: string;
  targetRetention: number;
}

export interface CardPriorityInput {
  dueAt: string;
  lastReviewAt?: string | null;
  stability: number;
  state: number;
  reps: number;
}

/**
 * Read-time priority scorer combining due status, overdue ratio,
 * FSRS retrievability, and upcoming exam urgency.
 * Never mutates or clamps underlying FSRS stability.
 */
export function computeExamHorizonPriority(
  card: CardPriorityInput,
  examTarget: ExamTargetInput | null,
  now: Date = new Date(),
): number {
  const nowMs = now.getTime();
  const dueMs = Date.parse(card.dueAt);
  const overdueHours = (nowMs - dueMs) / 3_600_000;
  const isDue = overdueHours >= 0;

  // Base score: due cards always rank >= 100; upcoming cards rank < 100
  let score = isDue
    ? 100 + Math.min(60, overdueHours * 0.5)
    : Math.max(0, 50 + overdueHours * 0.25);

  // Low retrievability boost (pure FSRS power-law forgetting curve)
  if (card.stability > 0 && card.reps > 0) {
    const lastMs = card.lastReviewAt ? Date.parse(card.lastReviewAt) : dueMs - card.stability * 86_400_000;
    const elapsedDays = Math.max(0, (nowMs - lastMs) / 86_400_000);
    const retrievability = Math.pow(1 + elapsedDays / (9 * Math.max(0.1, card.stability)), -1);
    score += (1 - retrievability) * 35;
  } else if (card.state === State.New) {
    score += 5;
  }

  // Exam horizon urgency boost
  if (examTarget) {
    const examMs = Date.parse(examTarget.examDate);
    const daysRemaining = Math.ceil((examMs - nowMs) / 86_400_000);
    const retentionWeight = examTarget.targetRetention / 0.9;
    if (daysRemaining <= 0) {
      score += 45 * retentionWeight;
    } else if (daysRemaining <= 30) {
      score += ((31 - daysRemaining) / 30) * 40 * retentionWeight;
    } else if (daysRemaining <= 90) {
      score += ((91 - daysRemaining) / 90) * 10 * retentionWeight;
    }
  }

  return Number(score.toFixed(4));
}

export interface ReviewLoadWarning {
  level: 'elevated' | 'high';
  threshold: 50 | 100;
  dailyCount: number;
  message: string;
}

/**
 * Soft, purely informational memory-retention warning based on daily review
 * volume. Never blocks the user and never frames load as burnout.
 */
export function evaluateDailyReviewLoadWarning(
  dailyReviewCount: number,
): ReviewLoadWarning | null {
  if (dailyReviewCount <= 50) {
    return null;
  }
  if (dailyReviewCount <= 100) {
    return {
      level: 'elevated',
      threshold: 50,
      dailyCount: dailyReviewCount,
      message:
        'High daily review volume (>50/day): retroactive interference and context overlap can reduce per-item memory retention.',
    };
  }
  return {
    level: 'high',
    threshold: 100,
    dailyCount: dailyReviewCount,
    message:
      'Very high daily review volume (>100/day): heavy within-day interference can measurably degrade retention per item compared to spreading reviews across days.',
  };
}

export interface GetDueQueueOptions {
  courseId?: string;
  limit?: number;
  now?: Date;
  dailyTarget?: number;
  reviewedToday?: number;
}

export function getDueReviewQueue(
  db: Database.Database,
  options: GetDueQueueOptions = {},
): {
  cards: DueReviewCard[];
  totalDue: number;
  reviewedToday: number;
  dailyTarget: number;
  reviewLoadWarning: ReviewLoadWarning | null;
} {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const limit = options.limit ?? 25;

  const whereClause = options.courseId
    ? 'WHERE f.suspended = 0 AND f.course_id = ?'
    : 'WHERE f.suspended = 0';
  const queryParams = options.courseId ? [options.courseId] : [];

  const rows = db
    .prepare(
      `SELECT
         f.id AS card_id,
         f.course_id,
         co.title AS course_title,
         f.concept_id,
         c.title AS concept_title,
         f.proposition_id,
         f.question_id,
         f.card_type,
         f.state,
         f.due_at,
         f.stability,
         f.difficulty,
         f.reps,
         f.lapses,
         f.last_review_at,
         p.statement AS prop_statement,
         p.correction AS prop_correction,
         p.verification_status AS prop_verification_status,
         q.kind AS q_kind,
         q.stem AS q_stem,
         q.options_json AS q_options_json,
         q.correct_answer AS q_correct_answer,
         q.explanation AS q_explanation,
         q.verification_status AS q_verification_status,
         q.source_locator AS q_source_locator,
         q.source_excerpt AS q_source_excerpt
       FROM fsrs_cards f
       JOIN concepts c ON c.id = f.concept_id
       LEFT JOIN courses co ON co.id = f.course_id
       LEFT JOIN propositions p ON p.id = f.proposition_id
       LEFT JOIN question_bank q ON q.id = f.question_id
       ${whereClause}`,
    )
    .all(...queryParams) as Array<{
    card_id: string;
    course_id: string | null;
    course_title: string | null;
    concept_id: string;
    concept_title: string;
    proposition_id: string | null;
    question_id: string | null;
    card_type: 'dynamic_recall' | 'mcq' | 'anki_import' | 'socratic_prompt';
    state: number;
    due_at: string;
    stability: number;
    difficulty: number;
    reps: number;
    lapses: number;
    last_review_at: string | null;
    prop_statement: string | null;
    prop_correction: string | null;
    prop_verification_status: 'verified_source' | 'human_confirmed' | 'unverified' | null;
    q_kind: string | null;
    q_stem: string | null;
    q_options_json: string | null;
    q_correct_answer: string | null;
    q_explanation: string | null;
    q_verification_status: 'verified_source' | 'human_confirmed' | 'unverified' | null;
    q_source_locator: string | null;
    q_source_excerpt: string | null;
  }>;

  // Load nearest exam target per course
  const examTargetByCourse = new Map<string, { examDate: string; targetRetention: number }>();
  const examRows = db
    .prepare(
      `SELECT course_id, exam_date, target_retention
       FROM exam_targets
       ORDER BY exam_date ASC`,
    )
    .all() as Array<{
    course_id: string;
    exam_date: string;
    target_retention: number;
  }>;
  for (const er of examRows) {
    if (!examTargetByCourse.has(er.course_id)) {
      examTargetByCourse.set(er.course_id, {
        examDate: er.exam_date,
        targetRetention: er.target_retention,
      });
    }
  }

  const propSourceStmt = db.prepare(
    `SELECT locator, excerpt
     FROM proposition_sources
     WHERE proposition_id = ?
     ORDER BY match_score DESC
     LIMIT 1`,
  );

  let totalDue = 0;
  const scoredCards: DueReviewCard[] = [];

  for (const r of rows) {
    if (r.due_at <= nowIso) {
      totalDue += 1;
    }

    const examTarget = r.course_id ? (examTargetByCourse.get(r.course_id) ?? null) : null;
    const examDaysRemaining = examTarget
      ? Math.ceil((Date.parse(examTarget.examDate) - nowMs) / 86_400_000)
      : null;

    const priorityScore = computeExamHorizonPriority(
      {
        dueAt: r.due_at,
        lastReviewAt: r.last_review_at,
        stability: r.stability,
        state: r.state,
        reps: r.reps,
      },
      examTarget,
      now,
    );

    let stem = '';
    let options: string[] | null = null;
    let correctAnswer = '';
    let explanation = '';
    let verificationStatus: 'verified_source' | 'human_confirmed' | 'unverified' = 'unverified';
    let sourceLocator: string | null = null;
    let sourceExcerpt: string | null = null;

    if (r.question_id && r.q_stem !== null) {
      stem = r.q_stem;
      options = r.q_options_json ? (JSON.parse(r.q_options_json) as string[]) : null;
      correctAnswer = r.q_correct_answer ?? '';
      explanation = r.q_explanation ?? '';
      verificationStatus = r.q_verification_status ?? 'unverified';
      sourceLocator = r.q_source_locator;
      sourceExcerpt = r.q_source_excerpt;
    } else if (r.proposition_id && r.prop_statement !== null) {
      stem = r.prop_statement;
      correctAnswer = r.prop_correction ?? r.prop_statement;
      explanation = r.prop_statement;
      verificationStatus = r.prop_verification_status ?? 'unverified';
      const propSource = propSourceStmt.get(r.proposition_id) as
        | { locator: string; excerpt: string }
        | undefined;
      if (propSource) {
        sourceLocator = propSource.locator;
        sourceExcerpt = propSource.excerpt;
      }
    }

    scoredCards.push({
      cardId: r.card_id,
      courseId: r.course_id,
      courseTitle: r.course_title,
      conceptId: r.concept_id,
      conceptTitle: r.concept_title,
      propositionId: r.proposition_id,
      questionId: r.question_id,
      cardType: r.card_type,
      state: r.state,
      dueAt: r.due_at,
      stability: r.stability,
      difficulty: r.difficulty,
      reps: r.reps,
      lapses: r.lapses,
      priorityScore,
      examDaysRemaining,
      stem,
      options,
      correctAnswer,
      explanation,
      verificationStatus,
      sourceLocator,
      sourceExcerpt,
      questionKind: r.q_kind,
    });
  }

  scoredCards.sort((a, b) => b.priorityScore - a.priorityScore);

  const todayUtc = nowIso.slice(0, 10);
  let reviewedToday = options.reviewedToday;
  if (reviewedToday === undefined) {
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM review_logs
         WHERE substr(reviewed_at, 1, 10) = ?`,
      )
      .get(todayUtc) as { count: number };
    reviewedToday = countRow.count;
  }

  let dailyTarget = options.dailyTarget;
  if (dailyTarget === undefined) {
    if (options.courseId) {
      const courseRow = db
        .prepare('SELECT daily_review_target FROM courses WHERE id = ?')
        .get(options.courseId) as { daily_review_target: number } | undefined;
      dailyTarget = courseRow?.daily_review_target ?? 30;
    } else {
      const courseIds = new Set(
        rows
          .map((r) => r.course_id)
          .filter((id): id is string => id !== null && id !== undefined),
      );
      if (courseIds.size === 1) {
        const [onlyCourseId] = [...courseIds];
        const courseRow = db
          .prepare('SELECT daily_review_target FROM courses WHERE id = ?')
          .get(onlyCourseId) as { daily_review_target: number } | undefined;
        dailyTarget = courseRow?.daily_review_target ?? 30;
      } else {
        dailyTarget = 30;
      }
    }
  }

  const cards = scoredCards.slice(0, limit);
  const effectiveDailyCount = Math.max(
    reviewedToday,
    Math.min(totalDue + reviewedToday, dailyTarget),
  );
  const reviewLoadWarning = evaluateDailyReviewLoadWarning(effectiveDailyCount);

  return {
    cards,
    totalDue,
    reviewedToday,
    dailyTarget,
    reviewLoadWarning,
  };
}

export async function setCourseDailyReviewTarget(
  writerQueue: SingleWriterQueue,
  courseId: string,
  target: number,
): Promise<{ courseId: string; dailyTarget: number }> {
  if (!Number.isInteger(target) || target < 1) {
    throw new Error('INVALID_DAILY_REVIEW_TARGET: target must be an integer >= 1');
  }

  return writerQueue.writeTransaction((db) => {
    const result = db
      .prepare('UPDATE courses SET daily_review_target = ?, updated_at = ? WHERE id = ?')
      .run(target, new Date().toISOString(), courseId);
    if (result.changes === 0) {
      throw new Error(`COURSE_NOT_FOUND: ${courseId}`);
    }
    return { courseId, dailyTarget: target };
  });
}

export interface SubmitFsrsReviewInput {
  cardId: string;
  rating: FsrsRating;
  wasCorrect: boolean;
  statedConfidence?: number;
  responseMs?: number;
  thinkingFieldText?: string;
  sessionId?: string;
  sourceEvent?: 'fsrs_review' | 'alvar_check' | 'socratic_synthetic_again' | 'offline_drill';
  retrievalMode?: ReviewRetrievalMode;
  unassisted?: boolean;
  now?: Date;
}

export interface SubmitFsrsReviewResult {
  cardId: string;
  newState: number;
  newDueAt: string;
  newStability: number;
  newDifficulty: number;
  scheduledDays: number;
  sleepGateHeld: boolean;
  knowledgeCollapseProtected: boolean;
  consolidatedSessions: number;
  isConsolidated: boolean;
}

export async function submitFsrsReview(
  writerQueue: SingleWriterQueue,
  input: SubmitFsrsReviewInput,
): Promise<SubmitFsrsReviewResult> {
  return writerQueue.writeTransaction((db) => {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();

    const cardRow = db
      .prepare(
        `SELECT id, concept_id, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, last_review_at
         FROM fsrs_cards
         WHERE id = ?`,
      )
      .get(input.cardId) as
      | {
          id: string;
          concept_id: string;
          state: number;
          due_at: string;
          stability: number;
          difficulty: number;
          elapsed_days: number;
          scheduled_days: number;
          reps: number;
          lapses: number;
          last_review_at: string | null;
        }
      | undefined;

    if (!cardRow) {
      throw new Error(`FSRS_CARD_NOT_FOUND: ${input.cardId}`);
    }

    const conceptRow = db
      .prepare(
        `SELECT id, mastery_level, independent_checks, last_tested_at,
                confidence_bias, calibration_samples,
                consolidated_sessions, last_consolidated_date, is_consolidated
         FROM concepts
         WHERE id = ?`,
      )
      .get(cardRow.concept_id) as {
      id: string;
      mastery_level: number;
      independent_checks: number;
      last_tested_at: string | null;
      confidence_bias: number;
      calibration_samples: number;
      consolidated_sessions: number;
      last_consolidated_date: string | null;
      is_consolidated: number;
    };

    const tsCard: Card = {
      due: new Date(cardRow.due_at),
      stability: cardRow.stability,
      difficulty: cardRow.difficulty,
      scheduled_days: cardRow.scheduled_days,
      reps: cardRow.reps,
      lapses: cardRow.lapses,
      learning_steps: 0,
      state: cardRow.state as State,
      last_review: cardRow.last_review_at ? new Date(cardRow.last_review_at) : undefined,
    };

    const elapsedDays = cardRow.last_review_at
      ? Math.max(0, Math.floor((now.getTime() - Date.parse(cardRow.last_review_at)) / 86_400_000))
      : 0;

    const nextResult = fsrsEngine.next(tsCard, now, input.rating as Grade);
    const updatedCard = nextResult.card;

    // LHTL Knowledge-Collapse Protection (#19 sleep gate removed: learners can
    // complete a topic in one sitting; consolidation is tracked separately).
    let newMastery = conceptRow.mastery_level;
    const sleepGateHeld = false;
    let knowledgeCollapseProtected = false;

    if (input.rating === Rating.Again) {
      if (conceptRow.mastery_level >= 3) {
        // Never reset straight to 0 on a single lapse; drop at most 1 level
        knowledgeCollapseProtected = true;
        newMastery = Math.max(1, conceptRow.mastery_level - 1);
      } else {
        newMastery = Math.max(0, conceptRow.mastery_level - 1);
      }
    } else if (input.rating >= Rating.Good && input.wasCorrect) {
      newMastery = Math.min(5, conceptRow.mastery_level + 1);
    }

    // Task #4: Successive-relearning 3-session consolidation criterion.
    let newConsolidatedSessions = conceptRow.consolidated_sessions;
    let newLastConsolidatedDate = conceptRow.last_consolidated_date;
    let newIsConsolidated = conceptRow.is_consolidated;

    if (input.wasCorrect && input.rating >= Rating.Good) {
      const spacedFromLast =
        conceptRow.last_consolidated_date === null ||
        now.getTime() - Date.parse(conceptRow.last_consolidated_date) >= 12 * 3_600_000;
      if (spacedFromLast) {
        newConsolidatedSessions += 1;
        newLastConsolidatedDate = nowIso;
        newIsConsolidated = newConsolidatedSessions >= 3 ? 1 : 0;
      }
    } else if (input.rating === Rating.Again) {
      if (newIsConsolidated === 1) {
        newIsConsolidated = 0;
        newConsolidatedSessions = Math.max(1, newConsolidatedSessions - 1);
      }
    }

    // Task #6: Live running-mean confidence-bias calibration.
    let newConfidenceBias = conceptRow.confidence_bias;
    let newCalibrationSamples = conceptRow.calibration_samples;
    if (input.statedConfidence !== undefined && !Number.isNaN(input.statedConfidence)) {
      const error = input.statedConfidence - (input.wasCorrect ? 1 : 0);
      const newSamples = conceptRow.calibration_samples + 1;
      newConfidenceBias =
        (conceptRow.confidence_bias * conceptRow.calibration_samples + error) / newSamples;
      newCalibrationSamples = newSamples;
    }

    const newDueAt = updatedCard.due.toISOString();

    db.prepare(
      `UPDATE fsrs_cards
       SET state = ?, due_at = ?, stability = ?, difficulty = ?,
           elapsed_days = ?, scheduled_days = ?, reps = ?, lapses = ?, last_review_at = ?
       WHERE id = ?`,
    ).run(
      updatedCard.state,
      newDueAt,
      updatedCard.stability,
      updatedCard.difficulty,
      elapsedDays,
      updatedCard.scheduled_days,
      updatedCard.reps,
      updatedCard.lapses,
      nowIso,
      cardRow.id,
    );

    const lastPracticeMs = cardRow.last_review_at
      ? Date.parse(cardRow.last_review_at)
      : conceptRow.last_tested_at
        ? Date.parse(conceptRow.last_tested_at)
        : null;
    const elapsedSinceLastDays =
      lastPracticeMs !== null && Number.isFinite(lastPracticeMs)
        ? Number(Math.max(0, (now.getTime() - lastPracticeMs) / DAY_MS).toFixed(4))
        : null;
    const reviewLogId = randomUUID();
    const retrievalMode: ReviewRetrievalMode = input.retrievalMode ?? 'standard';
    const unassisted = input.unassisted === undefined ? 1 : input.unassisted ? 1 : 0;

    db.prepare(
      `INSERT INTO review_logs (
         id, card_id, session_id, rating, source_event, stated_confidence,
         was_correct, response_ms, thinking_field_text,
         state_before, stability_before, difficulty_before, scheduled_days_after, reviewed_at,
         retrieval_mode, elapsed_since_last_days, unassisted
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      reviewLogId,
      cardRow.id,
      input.sessionId ?? null,
      input.rating,
      input.sourceEvent ?? 'fsrs_review',
      input.statedConfidence ?? null,
      input.wasCorrect ? 1 : 0,
      input.responseMs ?? null,
      input.thinkingFieldText ?? null,
      cardRow.state,
      cardRow.stability,
      cardRow.difficulty,
      updatedCard.scheduled_days,
      nowIso,
      retrievalMode,
      elapsedSinceLastDays,
      unassisted,
    );

    db.prepare(
      `UPDATE concepts
       SET mastery_level = ?,
           independent_checks = independent_checks + ?,
           last_tested_at = ?,
           updated_at = ?,
           consolidated_sessions = ?,
           last_consolidated_date = ?,
           is_consolidated = ?,
           confidence_bias = ?,
           calibration_samples = ?
       WHERE id = ?`,
    ).run(
      newMastery,
      input.wasCorrect ? 1 : 0,
      nowIso,
      nowIso,
      newConsolidatedSessions,
      newLastConsolidatedDate,
      newIsConsolidated,
      newConfidenceBias,
      newCalibrationSamples,
      conceptRow.id,
    );

    // #16 KG implicit prerequisite reinforcement on successful recall.
    if (input.wasCorrect && input.rating >= Rating.Good) {
      applyKgImplicitReinforcementTx(db, {
        sourceConceptId: conceptRow.id,
        reviewLogId,
        now: nowIso,
        maxDepth: 2,
      });
    }

    return {
      cardId: cardRow.id,
      newState: updatedCard.state,
      newDueAt,
      newStability: updatedCard.stability,
      newDifficulty: updatedCard.difficulty,
      scheduledDays: updatedCard.scheduled_days,
      sleepGateHeld,
      knowledgeCollapseProtected,
      consolidatedSessions: newConsolidatedSessions,
      isConsolidated: newIsConsolidated === 1,
    };
  });
}

export interface CalibrationSummary {
  totalSamples: number;
  meanPredictedPct: number;
  meanActualPct: number;
  biasPct: number;
  interpretation: 'overconfident' | 'underconfident' | 'calibrated' | 'insufficient_data';
  topMiscalibratedConcepts: Array<{
    conceptId: string;
    title: string;
    biasPct: number;
    samples: number;
  }>;
}

export function getCalibrationSummary(
  db: Database.Database,
  courseId?: string,
): CalibrationSummary {
  const logRows = courseId
    ? (db
        .prepare(
          `SELECT rl.stated_confidence AS stated_confidence, rl.was_correct AS was_correct
           FROM review_logs rl
           JOIN fsrs_cards f ON f.id = rl.card_id
           WHERE rl.stated_confidence IS NOT NULL AND f.course_id = ?`,
        )
        .all(courseId) as Array<{ stated_confidence: number; was_correct: number }>)
    : (db
        .prepare(
          `SELECT stated_confidence, was_correct
           FROM review_logs
           WHERE stated_confidence IS NOT NULL`,
        )
        .all() as Array<{ stated_confidence: number; was_correct: number }>);

  const totalSamples = logRows.length;
  let meanPredictedPct = 0;
  let meanActualPct = 0;
  if (totalSamples > 0) {
    const sumPredicted = logRows.reduce((acc, row) => acc + row.stated_confidence, 0);
    const sumActual = logRows.reduce((acc, row) => acc + row.was_correct, 0);
    meanPredictedPct = (sumPredicted / totalSamples) * 100;
    meanActualPct = (sumActual / totalSamples) * 100;
  }
  const biasPct = meanPredictedPct - meanActualPct;

  let interpretation: CalibrationSummary['interpretation'];
  if (totalSamples === 0) {
    interpretation = 'insufficient_data';
  } else if (biasPct > 10) {
    interpretation = 'overconfident';
  } else if (biasPct < -10) {
    interpretation = 'underconfident';
  } else {
    interpretation = 'calibrated';
  }

  const conceptRows = courseId
    ? (db
        .prepare(
          `SELECT c.id AS concept_id, c.title AS title,
                  c.confidence_bias AS confidence_bias,
                  c.calibration_samples AS calibration_samples
           FROM concepts c
           WHERE c.calibration_samples > 0
             AND (
               EXISTS (
                 SELECT 1 FROM course_concept_map ccm
                 WHERE ccm.concept_id = c.id AND ccm.course_id = ?
               )
               OR EXISTS (
                 SELECT 1 FROM fsrs_cards f
                 WHERE f.concept_id = c.id AND f.course_id = ?
               )
             )
           ORDER BY ABS(c.confidence_bias) DESC, c.calibration_samples DESC`,
        )
        .all(courseId, courseId) as Array<{
        concept_id: string;
        title: string;
        confidence_bias: number;
        calibration_samples: number;
      }>)
    : (db
        .prepare(
          `SELECT id AS concept_id, title,
                  confidence_bias, calibration_samples
           FROM concepts
           WHERE calibration_samples > 0
           ORDER BY ABS(confidence_bias) DESC, calibration_samples DESC`,
        )
        .all() as Array<{
        concept_id: string;
        title: string;
        confidence_bias: number;
        calibration_samples: number;
      }>);

  const topMiscalibratedConcepts = conceptRows.map((row) => ({
    conceptId: row.concept_id,
    title: row.title,
    biasPct: row.confidence_bias * 100,
    samples: row.calibration_samples,
  }));

  return {
    totalSamples,
    meanPredictedPct,
    meanActualPct,
    biasPct,
    interpretation,
    topMiscalibratedConcepts,
  };
}

export interface RecordDelayedJolInput {
  cardId: string;
  predictedRecall: number;
  now?: Date;
}

export interface RecordDelayedJolResult {
  cardId: string;
  delayedJolScore: number;
  recordedAt: string;
}

export async function recordDelayedJol(
  writerQueue: SingleWriterQueue,
  input: RecordDelayedJolInput,
): Promise<RecordDelayedJolResult> {
  if (
    !Number.isFinite(input.predictedRecall) ||
    input.predictedRecall < 0 ||
    input.predictedRecall > 1
  ) {
    throw new Error('INVALID_DELAYED_JOL_SCORE: predictedRecall must be between 0 and 1');
  }

  return writerQueue.writeTransaction((db) => {
    const row = db
      .prepare(
        `SELECT f.id AS id, q.kind AS question_kind
         FROM fsrs_cards f
         LEFT JOIN question_bank q ON q.id = f.question_id
         WHERE f.id = ?`,
      )
      .get(input.cardId) as { id: string; question_kind: string | null } | undefined;

    if (!row) {
      throw new Error(`FSRS_CARD_NOT_FOUND: ${input.cardId}`);
    }

    if (row.question_kind === 'problem_solving') {
      throw new Error(
        'DELAYED_JOL_FACTUAL_ONLY: delayed cue-only JOLs are restricted to factual cards',
      );
    }

    const recordedAt = (input.now ?? new Date()).toISOString();
    db.prepare(
      `UPDATE fsrs_cards
       SET delayed_jol_score = ?, delayed_jol_at = ?
       WHERE id = ?`,
    ).run(input.predictedRecall, recordedAt, row.id);

    return {
      cardId: row.id,
      delayedJolScore: input.predictedRecall,
      recordedAt,
    };
  });
}

export interface StagedMasteryProposal {
  conceptId: string;
  proposedMasteryLevel: number;
  createdAt: string;
}

export interface ApplyStagedMasteryResult {
  applied: boolean;
  reason?: 'stale_proposal' | 'concept_not_found';
  newMasteryLevel?: number;
}

/**
 * Carbon #9: Stale mastery overwrite guard.
 * Skips offline/staged mastery proposals created before the concept's last_tested_at.
 */
export async function applyStagedMasteryProposal(
  writerQueue: SingleWriterQueue,
  proposal: StagedMasteryProposal,
): Promise<ApplyStagedMasteryResult> {
  return writerQueue.writeTransaction((db) => {
    const row = db
      .prepare('SELECT id, mastery_level, last_tested_at FROM concepts WHERE id = ?')
      .get(proposal.conceptId) as
      | { id: string; mastery_level: number; last_tested_at: string | null }
      | undefined;

    if (!row) {
      return { applied: false, reason: 'concept_not_found' };
    }

    if (row.last_tested_at && proposal.createdAt < row.last_tested_at) {
      return { applied: false, reason: 'stale_proposal' };
    }

    const clamped = Math.max(0, Math.min(5, Math.round(proposal.proposedMasteryLevel)));
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE concepts SET mastery_level = ?, updated_at = ? WHERE id = ?').run(
      clamped,
      nowIso,
      row.id,
    );

    return {
      applied: true,
      newMasteryLevel: clamped,
    };
  });
}

// ============================================================================
// #14 Elaborated Retrieval ("Why / Apply") after reps >= 2
// ============================================================================

export interface BuildElaboratedRetrievalPromptInput {
  reps: number;
  conceptTitle: string;
  stem: string;
  domain?: string;
}

export interface ElaboratedRetrievalPrompt {
  required: boolean;
  promptType: 'why_apply' | null;
  promptText: string | null;
  rubricCues: string[];
}

/**
 * Deterministic, zero-AI elaborated retrieval prompt generator. A card that has
 * been successfully recalled at least twice (reps >= 2) automatically receives
 * a "Why / Apply" transfer prompt.
 */
export function buildElaboratedRetrievalPrompt(
  input: BuildElaboratedRetrievalPromptInput,
): ElaboratedRetrievalPrompt {
  if (Math.floor(input.reps) < 2) {
    return {
      required: false,
      promptType: null,
      promptText: null,
      rubricCues: [],
    };
  }

  const domainClause = input.domain ? ` in ${input.domain}` : '';
  return {
    required: true,
    promptType: 'why_apply',
    promptText: `Explain WHY the mechanism behind "${input.stem}" holds for ${input.conceptTitle}${domainClause}, then APPLY it to a novel boundary or perturbed scenario where one condition changes.`,
    rubricCues: [
      `States the causal mechanism linking ${input.conceptTitle} to its outcome`,
      'Applies the mechanism correctly to a novel or perturbed scenario',
      'Identifies boundary conditions where the rule no longer holds',
    ],
  };
}

// ============================================================================
// #15 Programmatic Delayed-Exam Adaptation (never withholds lessons)
// ============================================================================

export type DelayedExamTier = 'standard' | 'transfer_1w' | 'transfer_1m' | 'transfer_6m';

export interface EvaluateDelayedExamAdaptationInput {
  elapsedDaysSinceLastPractice: number | null;
  conceptId: string;
  unseenQuestionIds?: string[];
}

export interface EvaluateDelayedExamAdaptationResult {
  conceptId: string;
  tier: DelayedExamTier;
  elapsedDaysSinceLastPractice: number | null;
  hintsAllowed: boolean;
  aiAssistAllowed: boolean;
  retrievalMode: ReviewRetrievalMode;
  lessonsWithheld: false;
  unseenQuestionIds: string[];
}

/**
 * Programmatic adaptation based only on elapsed time since last practice.
 * This NEVER locks out lessons and is NOT a separate user-facing mode.
 */
export function evaluateDelayedExamAdaptation(
  input: EvaluateDelayedExamAdaptationInput,
): EvaluateDelayedExamAdaptationResult {
  const elapsed =
    input.elapsedDaysSinceLastPractice !== null &&
    Number.isFinite(input.elapsedDaysSinceLastPractice)
      ? Math.max(0, input.elapsedDaysSinceLastPractice)
      : null;

  let tier: DelayedExamTier = 'standard';
  if (elapsed !== null) {
    if (elapsed >= 180) {
      tier = 'transfer_6m';
    } else if (elapsed >= 30) {
      tier = 'transfer_1m';
    } else if (elapsed >= 7) {
      tier = 'transfer_1w';
    }
  }

  const isTransfer = tier !== 'standard';
  return {
    conceptId: input.conceptId,
    tier,
    elapsedDaysSinceLastPractice: elapsed,
    hintsAllowed: !isTransfer,
    aiAssistAllowed: !isTransfer,
    retrievalMode: isTransfer ? 'delayed_unassisted_exam' : 'standard',
    lessonsWithheld: false,
    unseenQuestionIds: [...(input.unseenQuestionIds ?? [])],
  };
}

export interface SelectDelayedExamQuestionsOptions {
  courseId: string;
  conceptIds?: string[];
  now?: Date | string;
}

export interface DelayedExamQuestionItem {
  id: string;
  courseId: string | null;
  conceptId: string | null;
  conceptTitle: string | null;
  kind: string;
  stem: string;
  options: string[] | null;
  correctAnswer: string;
  explanation: string;
  examTier: string;
  interactionType: string;
  metadata: Record<string, unknown>;
  verificationStatus: string;
  matchScore: number | null;
}

export interface SelectDelayedExamQuestionsResult {
  courseId: string;
  tier: DelayedExamTier;
  elapsedDaysSinceLastPractice: number | null;
  hintsAllowed: boolean;
  aiAssistAllowed: boolean;
  retrievalMode: ReviewRetrievalMode;
  lessonsWithheld: false;
  unseenQuestionIds: string[];
  questions: DelayedExamQuestionItem[];
}

function resolveNowDate(now?: Date | string): Date {
  if (!now) return new Date();
  return typeof now === 'string' ? new Date(now) : now;
}

function safeJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function safeJsonStringArray(raw: string | null): string[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as string[]) : null;
  } catch {
    return null;
  }
}

/**
 * Pulls unseen exam-style transfer questions matching the computed elapsed
 * tier, falling back to other unseen question_bank items for the course.
 */
export function selectDelayedExamQuestions(
  db: Database.Database,
  options: SelectDelayedExamQuestionsOptions,
): SelectDelayedExamQuestionsResult {
  const nowDate = resolveNowDate(options.now);
  const nowMs = nowDate.getTime();
  const conceptIds = options.conceptIds ?? [];

  let conceptRows: Array<{ id: string; title: string; last_tested_at: string | null }>;
  if (conceptIds.length > 0) {
    const placeholders = conceptIds.map(() => '?').join(', ');
    conceptRows = db
      .prepare(
        `SELECT id, title, last_tested_at
         FROM concepts
         WHERE id IN (${placeholders})`,
      )
      .all(...conceptIds) as Array<{
      id: string;
      title: string;
      last_tested_at: string | null;
    }>;
  } else {
    conceptRows = db
      .prepare(
        `SELECT DISTINCT c.id AS id, c.title AS title, c.last_tested_at AS last_tested_at
         FROM concepts c
         WHERE EXISTS (
           SELECT 1 FROM course_concept_map ccm
           WHERE ccm.course_id = ? AND ccm.concept_id = c.id
         ) OR EXISTS (
           SELECT 1 FROM fsrs_cards f
           WHERE f.course_id = ? AND f.concept_id = c.id
         )
         ORDER BY c.id ASC`,
      )
      .all(options.courseId, options.courseId) as Array<{
      id: string;
      title: string;
      last_tested_at: string | null;
    }>;
  }

  let latestPracticeMs: number | null = null;
  for (const row of conceptRows) {
    if (row.last_tested_at) {
      const ms = Date.parse(row.last_tested_at);
      if (Number.isFinite(ms) && (latestPracticeMs === null || ms > latestPracticeMs)) {
        latestPracticeMs = ms;
      }
    }
  }
  const lastLogRow = db
    .prepare(
      `SELECT MAX(rl.reviewed_at) AS max_reviewed
       FROM review_logs rl
       JOIN fsrs_cards f ON f.id = rl.card_id
       WHERE f.course_id = ?`,
    )
    .get(options.courseId) as { max_reviewed: string | null } | undefined;
  if (lastLogRow?.max_reviewed) {
    const ms = Date.parse(lastLogRow.max_reviewed);
    if (Number.isFinite(ms) && (latestPracticeMs === null || ms > latestPracticeMs)) {
      latestPracticeMs = ms;
    }
  }

  const elapsedDays =
    latestPracticeMs !== null
      ? Number(Math.max(0, (nowMs - latestPracticeMs) / DAY_MS).toFixed(4))
      : null;

  const adaptation = evaluateDelayedExamAdaptation({
    elapsedDaysSinceLastPractice: elapsedDays,
    conceptId: conceptIds.length === 1 ? conceptIds[0]! : options.courseId,
  });

  let whereSql = `q.course_id = ? AND q.deprecated_at IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM fsrs_cards f
      JOIN review_logs rl ON rl.card_id = f.id
      WHERE f.question_id = q.id
    )`;
  const params: unknown[] = [options.courseId];
  if (conceptIds.length > 0) {
    whereSql += ` AND q.concept_id IN (${conceptIds.map(() => '?').join(', ')})`;
    params.push(...conceptIds);
  }

  const rows = db
    .prepare(
      `SELECT q.id AS id, q.course_id AS course_id, q.concept_id AS concept_id,
              c.title AS concept_title, q.kind AS kind, q.stem AS stem,
              q.options_json AS options_json, q.correct_answer AS correct_answer,
              q.explanation AS explanation, q.exam_tier AS exam_tier,
              q.interaction_type AS interaction_type, q.metadata_json AS metadata_json,
              q.verification_status AS verification_status, q.match_score AS match_score
       FROM question_bank q
       LEFT JOIN concepts c ON c.id = q.concept_id
       WHERE ${whereSql}
       ORDER BY q.id ASC`,
    )
    .all(...params) as Array<{
    id: string;
    course_id: string | null;
    concept_id: string | null;
    concept_title: string | null;
    kind: string;
    stem: string;
    options_json: string | null;
    correct_answer: string;
    explanation: string;
    exam_tier: string;
    interaction_type: string;
    metadata_json: string | null;
    verification_status: string;
    match_score: number | null;
  }>;

  const exactTier = rows.filter((r) => r.exam_tier === adaptation.tier);
  const selected = exactTier.length > 0 ? exactTier : rows;

  const questions: DelayedExamQuestionItem[] = selected.map((r) => ({
    id: r.id,
    courseId: r.course_id,
    conceptId: r.concept_id,
    conceptTitle: r.concept_title,
    kind: r.kind,
    stem: r.stem,
    options: safeJsonStringArray(r.options_json),
    correctAnswer: r.correct_answer,
    explanation: r.explanation,
    examTier: r.exam_tier,
    interactionType: r.interaction_type,
    metadata: safeJsonObject(r.metadata_json),
    verificationStatus: r.verification_status,
    matchScore: r.match_score,
  }));

  return {
    courseId: options.courseId,
    tier: adaptation.tier,
    elapsedDaysSinceLastPractice: adaptation.elapsedDaysSinceLastPractice,
    hintsAllowed: adaptation.hintsAllowed,
    aiAssistAllowed: adaptation.aiAssistAllowed,
    retrievalMode: adaptation.retrievalMode,
    lessonsWithheld: false,
    unseenQuestionIds: questions.map((q) => q.id),
    questions,
  };
}

export interface DelayedAccuracyBucket {
  totalAttempts: number;
  attempts: number;
  correctCount: number;
  correct: number;
  accuracyPct: number;
}

export interface DelayedUnassistedAccuracy {
  totalAttempts: number;
  correctCount: number;
  accuracyPct: number;
  byHorizon: {
    week1: DelayedAccuracyBucket;
    month1: DelayedAccuracyBucket;
    month6: DelayedAccuracyBucket;
  };
}

function makeAccuracyBucket(attempts: number, correct: number): DelayedAccuracyBucket {
  return {
    totalAttempts: attempts,
    attempts,
    correctCount: correct,
    correct,
    accuracyPct: attempts > 0 ? Number(((correct / attempts) * 100).toFixed(2)) : 0,
  };
}

export function getDelayedUnassistedAccuracy(
  db: Database.Database,
  courseId?: string,
): DelayedUnassistedAccuracy {
  const rows = courseId
    ? (db
        .prepare(
          `SELECT rl.was_correct AS was_correct,
                  rl.elapsed_since_last_days AS elapsed_since_last_days
           FROM review_logs rl
           JOIN fsrs_cards f ON f.id = rl.card_id
           WHERE rl.retrieval_mode = 'delayed_unassisted_exam'
             AND rl.unassisted = 1
             AND f.course_id = ?`,
        )
        .all(courseId) as Array<{
        was_correct: number;
        elapsed_since_last_days: number | null;
      }>)
    : (db
        .prepare(
          `SELECT was_correct, elapsed_since_last_days
           FROM review_logs
           WHERE retrieval_mode = 'delayed_unassisted_exam'
             AND unassisted = 1`,
        )
        .all() as Array<{
        was_correct: number;
        elapsed_since_last_days: number | null;
      }>);

  let totalAttempts = 0;
  let correctCount = 0;
  const horizons = {
    week1: { attempts: 0, correct: 0 },
    month1: { attempts: 0, correct: 0 },
    month6: { attempts: 0, correct: 0 },
  };

  for (const row of rows) {
    totalAttempts += 1;
    correctCount += row.was_correct === 1 ? 1 : 0;
    const elapsed = row.elapsed_since_last_days;
    if (elapsed === null || !Number.isFinite(elapsed)) continue;
    if (elapsed >= 180) {
      horizons.month6.attempts += 1;
      horizons.month6.correct += row.was_correct === 1 ? 1 : 0;
    } else if (elapsed >= 30) {
      horizons.month1.attempts += 1;
      horizons.month1.correct += row.was_correct === 1 ? 1 : 0;
    } else if (elapsed >= 7) {
      horizons.week1.attempts += 1;
      horizons.week1.correct += row.was_correct === 1 ? 1 : 0;
    }
  }

  return {
    totalAttempts,
    correctCount,
    accuracyPct: totalAttempts > 0 ? Number(((correctCount / totalAttempts) * 100).toFixed(2)) : 0,
    byHorizon: {
      week1: makeAccuracyBucket(horizons.week1.attempts, horizons.week1.correct),
      month1: makeAccuracyBucket(horizons.month1.attempts, horizons.month1.correct),
      month6: makeAccuracyBucket(horizons.month6.attempts, horizons.month6.correct),
    },
  };
}

// ============================================================================
// #5 Weekly Milestone Contracts & Specific Post-Session Verbal Praise
// ============================================================================

function getMondayUtcIso(date: Date): string {
  const utcDay = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const weekday = utcDay.getUTCDay(); // 0 = Sunday, 1 = Monday
  const diff = weekday === 0 ? -6 : 1 - weekday;
  utcDay.setUTCDate(utcDay.getUTCDate() + diff);
  return utcDay.toISOString().slice(0, 10);
}

function addDaysUtcIso(dateIso: string, days: number): string {
  const d = new Date(`${dateIso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function normalizeWeekStartIso(weekStartIso?: string): string {
  if (weekStartIso && /^\d{4}-\d{2}-\d{2}$/.test(weekStartIso)) {
    const parsed = new Date(`${weekStartIso}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return weekStartIso;
    }
  }
  return getMondayUtcIso(new Date());
}

export interface UpsertWeeklyMilestoneInput {
  courseId?: string | null;
  weekStartIso?: string;
  targetReviews?: number;
  targetSessions?: number;
  targetConcepts?: number;
  notes?: string | null;
}

export interface WeeklyMilestoneRecord {
  id: string;
  courseId: string | null;
  weekStartIso: string;
  targetReviews: number;
  targetSessions: number;
  targetConcepts: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

interface WeeklyMilestoneRow {
  id: string;
  course_id: string | null;
  week_start_iso: string;
  target_reviews: number;
  target_sessions: number;
  target_concepts: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

function mapWeeklyMilestoneRow(row: WeeklyMilestoneRow): WeeklyMilestoneRecord {
  return {
    id: row.id,
    courseId: row.course_id,
    weekStartIso: row.week_start_iso,
    targetReviews: row.target_reviews,
    targetSessions: row.target_sessions,
    targetConcepts: row.target_concepts,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function upsertWeeklyMilestone(
  writerQueue: SingleWriterQueue,
  input: UpsertWeeklyMilestoneInput,
): Promise<WeeklyMilestoneRecord> {
  const courseId = input.courseId ?? null;
  const weekStartIso = normalizeWeekStartIso(input.weekStartIso);

  return writerQueue.writeTransaction((db) => {
    const existing = db
      .prepare(
        `SELECT id, course_id, week_start_iso, target_reviews, target_sessions,
                target_concepts, notes, created_at, updated_at
         FROM weekly_milestones
         WHERE COALESCE(course_id, '__global__') = ? AND week_start_iso = ?`,
      )
      .get(courseId ?? '__global__', weekStartIso) as WeeklyMilestoneRow | undefined;

    const targetReviews = input.targetReviews ?? existing?.target_reviews ?? 100;
    const targetSessions = input.targetSessions ?? existing?.target_sessions ?? 5;
    const targetConcepts = input.targetConcepts ?? existing?.target_concepts ?? 5;
    const notes = input.notes === undefined ? (existing?.notes ?? null) : input.notes;

    if (!Number.isInteger(targetReviews) || targetReviews < 1) {
      throw new Error('INVALID_WEEKLY_MILESTONE_TARGET: targetReviews must be an integer >= 1');
    }
    if (!Number.isInteger(targetSessions) || targetSessions < 1) {
      throw new Error('INVALID_WEEKLY_MILESTONE_TARGET: targetSessions must be an integer >= 1');
    }
    if (!Number.isInteger(targetConcepts) || targetConcepts < 0) {
      throw new Error('INVALID_WEEKLY_MILESTONE_TARGET: targetConcepts must be an integer >= 0');
    }

    const nowIso = new Date().toISOString();

    if (existing) {
      db.prepare(
        `UPDATE weekly_milestones
         SET target_reviews = ?, target_sessions = ?, target_concepts = ?,
             notes = ?, updated_at = ?
         WHERE id = ?`,
      ).run(targetReviews, targetSessions, targetConcepts, notes, nowIso, existing.id);
      return mapWeeklyMilestoneRow({
        ...existing,
        target_reviews: targetReviews,
        target_sessions: targetSessions,
        target_concepts: targetConcepts,
        notes,
        updated_at: nowIso,
      });
    }

    const id = randomUUID();
    db.prepare(
      `INSERT INTO weekly_milestones (
         id, course_id, week_start_iso, target_reviews, target_sessions,
         target_concepts, notes, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      courseId,
      weekStartIso,
      targetReviews,
      targetSessions,
      targetConcepts,
      notes,
      nowIso,
      nowIso,
    );

    return mapWeeklyMilestoneRow({
      id,
      course_id: courseId,
      week_start_iso: weekStartIso,
      target_reviews: targetReviews,
      target_sessions: targetSessions,
      target_concepts: targetConcepts,
      notes,
      created_at: nowIso,
      updated_at: nowIso,
    });
  });
}

export interface GetWeeklyMilestoneProgressOptions {
  courseId?: string | null;
  now?: Date | string;
}

export interface WeeklyMilestoneProgress {
  milestoneId: string | null;
  courseId: string | null;
  weekStartIso: string;
  weekEndIso: string;
  targetReviews: number;
  targetSessions: number;
  targetConcepts: number;
  completedReviews: number;
  completedSessions: number;
  masteredConcepts: number;
  reviewPct: number;
  sessionPct: number;
  conceptPct: number;
  overallPct: number;
  isMet: boolean;
  notes: string | null;
  hasExplicitContract: boolean;
}

function progressPct(actual: number, target: number): number {
  if (target <= 0) return 100;
  return Number(Math.min(100, (actual / target) * 100).toFixed(2));
}

export function getWeeklyMilestoneProgress(
  db: Database.Database,
  options: GetWeeklyMilestoneProgressOptions = {},
): WeeklyMilestoneProgress {
  const courseId = options.courseId ?? null;
  const nowDate = resolveNowDate(options.now);
  const weekStartIso = getMondayUtcIso(nowDate);
  const weekEndIso = addDaysUtcIso(weekStartIso, 7);

  let contract = db
    .prepare(
      `SELECT id, course_id, week_start_iso, target_reviews, target_sessions,
              target_concepts, notes, created_at, updated_at
       FROM weekly_milestones
       WHERE COALESCE(course_id, '__global__') = ? AND week_start_iso = ?`,
    )
    .get(courseId ?? '__global__', weekStartIso) as WeeklyMilestoneRow | undefined;

  if (!contract && courseId !== null) {
    contract = db
      .prepare(
        `SELECT id, course_id, week_start_iso, target_reviews, target_sessions,
                target_concepts, notes, created_at, updated_at
         FROM weekly_milestones
         WHERE COALESCE(course_id, '__global__') = '__global__' AND week_start_iso = ?`,
      )
      .get(weekStartIso) as WeeklyMilestoneRow | undefined;
  }

  const targetReviews = contract?.target_reviews ?? 100;
  const targetSessions = contract?.target_sessions ?? 5;
  const targetConcepts = contract?.target_concepts ?? 5;

  const reviewRow = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM review_logs rl
       JOIN fsrs_cards f ON f.id = rl.card_id
       WHERE substr(rl.reviewed_at, 1, 10) >= ?
         AND substr(rl.reviewed_at, 1, 10) < ?
         AND (? IS NULL OR f.course_id = ?)`,
    )
    .get(weekStartIso, weekEndIso, courseId, courseId) as { count: number };
  const completedReviews = reviewRow.count;

  const sessionRow = db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM study_sessions
       WHERE substr(started_at, 1, 10) >= ?
         AND substr(started_at, 1, 10) < ?
         AND (? IS NULL OR course_id = ?)`,
    )
    .get(weekStartIso, weekEndIso, courseId, courseId) as { count: number };
  const completedSessions = sessionRow.count;

  const conceptRow = db
    .prepare(
      `SELECT COUNT(DISTINCT c.id) AS count
       FROM concepts c
       WHERE c.mastery_level >= 4
         AND c.deprecated_at IS NULL
         AND substr(COALESCE(c.last_tested_at, c.updated_at), 1, 10) >= ?
         AND substr(COALESCE(c.last_tested_at, c.updated_at), 1, 10) < ?
         AND (
           ? IS NULL
           OR EXISTS (
             SELECT 1 FROM course_concept_map ccm
             WHERE ccm.concept_id = c.id AND ccm.course_id = ?
           )
           OR EXISTS (
             SELECT 1 FROM fsrs_cards f
             WHERE f.concept_id = c.id AND f.course_id = ?
           )
         )`,
    )
    .get(weekStartIso, weekEndIso, courseId, courseId, courseId) as { count: number };
  const masteredConcepts = conceptRow.count;

  const reviewPct = progressPct(completedReviews, targetReviews);
  const sessionPct = progressPct(completedSessions, targetSessions);
  const conceptPct = progressPct(masteredConcepts, targetConcepts);
  const overallPct = Number(((reviewPct + sessionPct + conceptPct) / 3).toFixed(2));
  const isMet =
    completedReviews >= targetReviews &&
    completedSessions >= targetSessions &&
    masteredConcepts >= targetConcepts;

  return {
    milestoneId: contract?.id ?? null,
    courseId: contract?.course_id ?? courseId,
    weekStartIso,
    weekEndIso,
    targetReviews,
    targetSessions,
    targetConcepts,
    completedReviews,
    completedSessions,
    masteredConcepts,
    reviewPct,
    sessionPct,
    conceptPct,
    overallPct,
    isMet,
    notes: contract?.notes ?? null,
    hasExplicitContract: Boolean(contract),
  };
}

export interface SpecificSessionPraiseResult {
  headline: string;
  specificWins: string[];
  repairedConcepts: string[];
  nextFocus: string | null;
}

/**
 * Deterministic, zero-AI post-session verbal praise citing concrete session
 * facts (repaired misconceptions, advanced/consolidated concepts, delayed
 * unassisted accuracy). Never returns generic praise.
 */
export function generateSpecificSessionPraise(
  db: Database.Database,
  sessionId: string,
): SpecificSessionPraiseResult {
  const logs = db
    .prepare(
      `SELECT rl.id AS id, rl.card_id AS card_id, rl.rating AS rating,
              rl.was_correct AS was_correct, rl.retrieval_mode AS retrieval_mode,
              rl.elapsed_since_last_days AS elapsed_since_last_days,
              rl.reviewed_at AS reviewed_at,
              f.concept_id AS concept_id, f.proposition_id AS proposition_id,
              f.question_id AS question_id, f.lapses AS lapses,
              c.title AS concept_title, c.mastery_level AS mastery_level,
              c.is_consolidated AS is_consolidated,
              c.consolidated_sessions AS consolidated_sessions,
              p.statement AS prop_statement,
              p.correction AS prop_correction,
              q.stem AS q_stem,
              q.correct_answer AS q_correct_answer
       FROM review_logs rl
       JOIN fsrs_cards f ON f.id = rl.card_id
       JOIN concepts c ON c.id = f.concept_id
       LEFT JOIN propositions p ON p.id = f.proposition_id
       LEFT JOIN question_bank q ON q.id = f.question_id
       WHERE rl.session_id = ?
       ORDER BY rl.reviewed_at ASC, rl.id ASC`,
    )
    .all(sessionId) as Array<{
    id: string;
    card_id: string;
    rating: number;
    was_correct: number;
    retrieval_mode: string;
    elapsed_since_last_days: number | null;
    reviewed_at: string;
    concept_id: string;
    proposition_id: string | null;
    question_id: string | null;
    lapses: number;
    concept_title: string;
    mastery_level: number;
    is_consolidated: number;
    consolidated_sessions: number;
    prop_statement: string | null;
    prop_correction: string | null;
    q_stem: string | null;
    q_correct_answer: string | null;
  }>;

  if (logs.length === 0) {
    return {
      headline: `No graded reviews were logged in session ${sessionId} yet.`,
      specificWins: [],
      repairedConcepts: [],
      nextFocus: null,
    };
  }

  const priorMissStmt = db.prepare(
    `SELECT COUNT(*) AS count
     FROM review_logs
     WHERE card_id = ?
       AND was_correct = 0
       AND reviewed_at < ?`,
  );

  const specificWins: string[] = [];
  const repairedConcepts: string[] = [];
  const repairedCards = new Set<string>();
  const conceptStats = new Map<
    string,
    { title: string; correct: number; total: number; misses: number; mastery: number; consolidated: boolean }
  >();
  const seenCorrectConcepts = new Set<string>();

  let totalAttempts = 0;
  let correctCount = 0;
  let delayedAttempts = 0;
  let delayedCorrect = 0;

  for (const log of logs) {
    totalAttempts += 1;
    const wasCorrect = log.was_correct === 1;
    if (wasCorrect) correctCount += 1;

    const stat = conceptStats.get(log.concept_id) ?? {
      title: log.concept_title,
      correct: 0,
      total: 0,
      misses: 0,
      mastery: log.mastery_level,
      consolidated: log.is_consolidated === 1,
    };
    stat.total += 1;
    if (wasCorrect) stat.correct += 1;
    else stat.misses += 1;
    stat.mastery = log.mastery_level;
    stat.consolidated = log.is_consolidated === 1;
    conceptStats.set(log.concept_id, stat);

    if (log.retrieval_mode === 'delayed_unassisted_exam') {
      delayedAttempts += 1;
      if (wasCorrect) delayedCorrect += 1;
    }

    if (wasCorrect && !repairedCards.has(log.card_id)) {
      const priorMissRow = priorMissStmt.get(log.card_id, log.reviewed_at) as {
        count: number;
      };
      const hadPriorMiss = priorMissRow.count > 0 || log.lapses > 0;
      if (hadPriorMiss) {
        repairedCards.add(log.card_id);
        if (!repairedConcepts.includes(log.concept_title)) {
          repairedConcepts.push(log.concept_title);
        }
        const excerpt = (
          log.prop_statement ??
          log.q_stem ??
          log.concept_title
        ).replace(/\s+/g, ' ').trim();
        const lapseDetail =
          log.lapses > 0
            ? ` (card had ${log.lapses} prior lapse${log.lapses === 1 ? '' : 's'})`
            : ' (previously missed)';
        specificWins.push(
          `Repaired misconception in ${log.concept_title}: "${excerpt}"${lapseDetail}.`,
        );
      }

      if (!seenCorrectConcepts.has(log.concept_id)) {
        seenCorrectConcepts.add(log.concept_id);
        if (log.is_consolidated === 1) {
          specificWins.push(
            `Consolidated ${log.concept_title} across 3 spaced sessions (mastery level ${log.mastery_level}).`,
          );
        } else {
          specificWins.push(
            `Advanced ${log.concept_title} to mastery level ${log.mastery_level} with a correct recall.`,
          );
        }
      }
    }
  }

  if (delayedAttempts > 0) {
    const delayedPct = Number(((delayedCorrect / delayedAttempts) * 100).toFixed(1));
    specificWins.push(
      `Delayed unassisted exam accuracy: ${delayedCorrect}/${delayedAttempts} correct (${delayedPct}%).`,
    );
  }

  const conceptCount = conceptStats.size;
  const headlineParts = [
    `Session ${sessionId}: ${correctCount}/${totalAttempts} correct across ${conceptCount} concept${conceptCount === 1 ? '' : 's'}`,
  ];
  if (repairedConcepts.length > 0) {
    headlineParts.push(`${repairedConcepts.length} misconception${repairedConcepts.length === 1 ? '' : 's'} repaired`);
  }
  if (delayedAttempts > 0) {
    headlineParts.push(
      `${delayedCorrect}/${delayedAttempts} delayed unassisted correct`,
    );
  }

  let nextFocus: string | null = null;
  let worst: { title: string; misses: number } | null = null;
  for (const stat of conceptStats.values()) {
    if (stat.misses > 0) {
      if (
        worst === null ||
        stat.misses > worst.misses ||
        (stat.misses === worst.misses && stat.title.localeCompare(worst.title) < 0)
      ) {
        worst = { title: stat.title, misses: stat.misses };
      }
    }
  }
  if (worst) {
    nextFocus = `Revisit ${worst.title} (${worst.misses} miss${worst.misses === 1 ? '' : 'es'} in this session).`;
  }

  return {
    headline: headlineParts.join(' · ') + '.',
    specificWins,
    repairedConcepts,
    nextFocus,
  };
}

// ============================================================================
// #8 Non-Destructive Lesson Visual Overlay CRUD
// ============================================================================

export type LessonVisualKind =
  | 'diagram'
  | 'interactive_schema'
  | 'layered_svg'
  | 'step_diagram'
  | 'explainer_clip'
  | 'three_cad';

export type LessonVisualLayoutAlign = 'center' | 'right_sticky';

export interface SaveLessonVisualOverlayInput {
  courseId: string;
  lessonId: string;
  anchorParagraphHash: string;
  anchorQuote: string;
  visualKind: LessonVisualKind;
  title: string;
  payloadJson: string;
  layoutAlign?: LessonVisualLayoutAlign;
  userConfirmed: boolean;
  estimatedUsd?: number;
  now?: Date | string;
}

export interface LessonVisualOverlayRecord {
  id: string;
  courseId: string;
  lessonId: string;
  anchorParagraphHash: string;
  anchorQuote: string;
  visualKind: LessonVisualKind;
  title: string;
  payloadJson: string;
  layoutAlign: LessonVisualLayoutAlign;
  userConfirmed: true;
  estimatedUsd: number;
  createdAt: string;
  deletedAt: string | null;
}

interface LessonVisualOverlayRow {
  id: string;
  course_id: string;
  lesson_id: string;
  anchor_paragraph_hash: string;
  anchor_quote: string;
  visual_kind: LessonVisualKind;
  title: string;
  payload_json: string;
  layout_align: LessonVisualLayoutAlign;
  user_confirmed: number;
  estimated_usd: number;
  created_at: string;
  deleted_at: string | null;
}

function mapOverlayRow(row: LessonVisualOverlayRow): LessonVisualOverlayRecord {
  return {
    id: row.id,
    courseId: row.course_id,
    lessonId: row.lesson_id,
    anchorParagraphHash: row.anchor_paragraph_hash,
    anchorQuote: row.anchor_quote,
    visualKind: row.visual_kind,
    title: row.title,
    payloadJson: row.payload_json,
    layoutAlign: row.layout_align,
    userConfirmed: true,
    estimatedUsd: row.estimated_usd,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
  };
}

export async function saveLessonVisualOverlay(
  writerQueue: SingleWriterQueue,
  input: SaveLessonVisualOverlayInput,
): Promise<LessonVisualOverlayRecord> {
  if (input.userConfirmed !== true) {
    throw new Error(
      'VISUAL_CONFIRMATION_REQUIRED: userConfirmed must be true before saving a visual overlay',
    );
  }

  const nowDate = resolveNowDate(input.now);
  const nowIso = nowDate.toISOString();
  const id = randomUUID();
  const layoutAlign = input.layoutAlign ?? 'center';
  const estimatedUsd = input.estimatedUsd ?? 0.0;

  return writerQueue.writeTransaction((db) => {
    db.prepare(
      `INSERT INTO lesson_visual_overlays (
         id, course_id, lesson_id, anchor_paragraph_hash, anchor_quote,
         visual_kind, title, payload_json, layout_align, user_confirmed,
         estimated_usd, created_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`,
    ).run(
      id,
      input.courseId,
      input.lessonId,
      input.anchorParagraphHash,
      input.anchorQuote,
      input.visualKind,
      input.title,
      input.payloadJson,
      layoutAlign,
      estimatedUsd,
      nowIso,
    );

    const row = db
      .prepare(
        `SELECT id, course_id, lesson_id, anchor_paragraph_hash, anchor_quote,
                visual_kind, title, payload_json, layout_align, user_confirmed,
                estimated_usd, created_at, deleted_at
         FROM lesson_visual_overlays
         WHERE id = ?`,
      )
      .get(id) as LessonVisualOverlayRow;
    return mapOverlayRow(row);
  });
}

export interface ListLessonVisualOverlaysOptions {
  courseId: string;
  lessonId: string;
}

export function listLessonVisualOverlays(
  db: Database.Database,
  options: ListLessonVisualOverlaysOptions,
): LessonVisualOverlayRecord[] {
  const rows = db
    .prepare(
      `SELECT id, course_id, lesson_id, anchor_paragraph_hash, anchor_quote,
              visual_kind, title, payload_json, layout_align, user_confirmed,
              estimated_usd, created_at, deleted_at
       FROM lesson_visual_overlays
       WHERE course_id = ? AND lesson_id = ? AND deleted_at IS NULL
       ORDER BY created_at ASC, id ASC`,
    )
    .all(options.courseId, options.lessonId) as LessonVisualOverlayRow[];
  return rows.map(mapOverlayRow);
}

export async function deleteLessonVisualOverlay(
  writerQueue: SingleWriterQueue,
  overlayId: string,
  now?: Date | string,
): Promise<{ deleted: boolean; overlayId: string; deletedAt: string }> {
  const deletedAt = resolveNowDate(now).toISOString();
  return writerQueue.writeTransaction((db) => {
    const res = db
      .prepare(
        `UPDATE lesson_visual_overlays
         SET deleted_at = ?
         WHERE id = ? AND deleted_at IS NULL`,
      )
      .run(deletedAt, overlayId);
    return { deleted: res.changes > 0, overlayId, deletedAt };
  });
}
