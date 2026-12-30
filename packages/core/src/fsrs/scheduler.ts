import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { DueReviewCard, FsrsRating } from '@socrates/contracts';
import { type Card, fsrs, type Grade, Rating, State } from 'ts-fsrs';
import type { SingleWriterQueue } from '../db/writer-queue.js';

const fsrsEngine = fsrs();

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

    // LHTL Knowledge-Collapse Protection & Sleep-Gated Mastery
    let newMastery = conceptRow.mastery_level;
    let sleepGateHeld = false;
    let knowledgeCollapseProtected = false;

    const hoursSinceLastTested = conceptRow.last_tested_at
      ? (now.getTime() - Date.parse(conceptRow.last_tested_at)) / 3_600_000
      : Number.POSITIVE_INFINITY;
    const sleepGateEligible = hoursSinceLastTested >= 12;

    if (input.rating === Rating.Again) {
      if (conceptRow.mastery_level >= 3) {
        // Never reset straight to 0 on a single lapse; drop at most 1 level
        knowledgeCollapseProtected = true;
        newMastery = Math.max(1, conceptRow.mastery_level - 1);
      } else {
        newMastery = Math.max(0, conceptRow.mastery_level - 1);
      }
    } else if (input.rating >= Rating.Good && input.wasCorrect) {
      if (conceptRow.mastery_level >= 3 && !sleepGateEligible) {
        // Hold promotion at level 3 on same-day cramming (<12h sleep gate)
        sleepGateHeld = true;
        newMastery = Math.min(3, conceptRow.mastery_level);
      } else {
        newMastery = Math.min(5, conceptRow.mastery_level + 1);
      }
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

    db.prepare(
      `INSERT INTO review_logs (
         id, card_id, session_id, rating, source_event, stated_confidence,
         was_correct, response_ms, thinking_field_text,
         state_before, stability_before, difficulty_before, scheduled_days_after, reviewed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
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
