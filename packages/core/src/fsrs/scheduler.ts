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

export interface GetDueQueueOptions {
  courseId?: string;
  limit?: number;
  now?: Date;
}

export function getDueReviewQueue(
  db: Database.Database,
  options: GetDueQueueOptions = {},
): { cards: DueReviewCard[]; totalDue: number } {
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

  return {
    cards: scoredCards.slice(0, limit),
    totalDue,
  };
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
        `SELECT id, mastery_level, independent_checks, last_tested_at
         FROM concepts
         WHERE id = ?`,
      )
      .get(cardRow.concept_id) as {
      id: string;
      mastery_level: number;
      independent_checks: number;
      last_tested_at: string | null;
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
           updated_at = ?
       WHERE id = ?`,
    ).run(
      newMastery,
      input.wasCorrect ? 1 : 0,
      nowIso,
      nowIso,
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
