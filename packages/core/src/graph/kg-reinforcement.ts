import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { SingleWriterQueue } from '../db/writer-queue.js';

const DAY_MS = 86_400_000;

/**
 * Standard FSRS power-law forgetting curve used to estimate current
 * retrievability from stability (days) and elapsed time (days).
 */
export function computeRetrievability(stabilityDays: number, elapsedDays: number): number {
  const stability = Math.max(0.1, stabilityDays);
  const elapsed = Math.max(0, elapsedDays);
  return Math.pow(1 + elapsed / (9 * stability), -1);
}

export interface KgImplicitReinforcementRecord {
  id: string;
  sourceConceptId: string;
  prereqConceptId: string;
  reviewLogId: string | null;
  cardId: string;
  depth: number;
  edgeWeight: number;
  creditFactor: number;
  stabilityBefore: number;
  stabilityAfter: number;
  dueAtBefore: string;
  dueAtAfter: string;
  creditedAt: string;
}

export interface ApplyKgImplicitReinforcementInput {
  sourceConceptId: string;
  reviewLogId?: string | null;
  now: string | Date;
  maxDepth?: number;
}

export interface ApplyKgImplicitReinforcementResult {
  creditedPrereqIds: string[];
  creditedCardsCount: number;
  records: KgImplicitReinforcementRecord[];
}

/**
 * #16 KG Implicit Prerequisite Reinforcement.
 * Traverses `requires` edges from an exercised concept up to maxDepth hops and
 * applies a decayed stability credit to any active, previously-reviewed cards
 * for prerequisite concepts. Never inflates reps and never touches suspended
 * cards. Must be called inside an existing SQLite transaction.
 */
export function applyKgImplicitReinforcementTx(
  db: Database.Database,
  input: ApplyKgImplicitReinforcementInput,
): ApplyKgImplicitReinforcementResult {
  const nowDate = typeof input.now === 'string' ? new Date(input.now) : input.now;
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();
  const maxDepth = Math.max(0, Math.floor(input.maxDepth ?? 2));

  let safeReviewLogId: string | null = null;
  if (input.reviewLogId) {
    const logExists = db
      .prepare('SELECT 1 AS ok FROM review_logs WHERE id = ?')
      .get(input.reviewLogId) as { ok: number } | undefined;
    if (logExists) {
      safeReviewLogId = input.reviewLogId;
    }
  }

  const selectEdges = db.prepare(
    `SELECT to_concept_id, weight
     FROM concept_edges
     WHERE from_concept_id = ? AND relation = 'requires'`,
  );
  const selectCards = db.prepare(
    `SELECT id, stability, due_at, last_review_at
     FROM fsrs_cards
     WHERE concept_id = ? AND suspended = 0 AND stability > 0`,
  );
  const updateCard = db.prepare(
    `UPDATE fsrs_cards
     SET stability = ?, due_at = ?, last_review_at = ?
     WHERE id = ?`,
  );
  const insertAudit = db.prepare(
    `INSERT INTO kg_implicit_reinforcements (
       id, source_concept_id, prereq_concept_id, review_log_id,
       credit_factor, stability_before, stability_after, credited_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const visited = new Set<string>([input.sourceConceptId]);
  const creditedPrereqIds: string[] = [];
  const records: KgImplicitReinforcementRecord[] = [];
  let creditedCardsCount = 0;

  let frontier: string[] = [input.sourceConceptId];
  for (let depth = 1; depth <= maxDepth && frontier.length > 0; depth += 1) {
    const nextFrontier: string[] = [];
    for (const currentConceptId of frontier) {
      const edges = selectEdges.all(currentConceptId) as Array<{
        to_concept_id: string;
        weight: number;
      }>;

      for (const edge of edges) {
        const prereqId = edge.to_concept_id;
        if (visited.has(prereqId)) continue;
        visited.add(prereqId);
        nextFrontier.push(prereqId);

        const edgeWeight = Number.isFinite(edge.weight) ? edge.weight : 1.0;
        const creditFactor = Math.min(0.6, (0.35 * edgeWeight) / depth);
        if (creditFactor <= 0) continue;

        const cards = selectCards.all(prereqId) as Array<{
          id: string;
          stability: number;
          due_at: string;
          last_review_at: string | null;
        }>;

        let creditedAnyForPrereq = false;
        for (const card of cards) {
          const stabilityBefore = card.stability;
          const stabilityAfter = stabilityBefore * (1 + creditFactor * 0.25);

          const oldDueMs = Date.parse(card.due_at);
          let targetDueMs: number;
          if (card.last_review_at) {
            targetDueMs = Date.parse(card.last_review_at) + stabilityAfter * DAY_MS;
            if (!Number.isFinite(targetDueMs) || targetDueMs <= nowMs) {
              targetDueMs = nowMs + stabilityAfter * 0.5 * DAY_MS;
            }
          } else {
            targetDueMs = nowMs + stabilityAfter * 0.5 * DAY_MS;
          }
          const dueAtMs = Math.max(
            Number.isFinite(oldDueMs) ? oldDueMs : nowMs,
            targetDueMs,
          );
          const dueAtAfter = new Date(dueAtMs).toISOString();
          const newLastReviewAt = card.last_review_at ?? nowIso;

          updateCard.run(stabilityAfter, dueAtAfter, newLastReviewAt, card.id);

          const reinforcementId = randomUUID();
          insertAudit.run(
            reinforcementId,
            input.sourceConceptId,
            prereqId,
            safeReviewLogId,
            creditFactor,
            stabilityBefore,
            stabilityAfter,
            nowIso,
          );

          records.push({
            id: reinforcementId,
            sourceConceptId: input.sourceConceptId,
            prereqConceptId: prereqId,
            reviewLogId: safeReviewLogId,
            cardId: card.id,
            depth,
            edgeWeight,
            creditFactor,
            stabilityBefore,
            stabilityAfter,
            dueAtBefore: card.due_at,
            dueAtAfter,
            creditedAt: nowIso,
          });
          creditedCardsCount += 1;
          creditedAnyForPrereq = true;
        }

        if (creditedAnyForPrereq) {
          creditedPrereqIds.push(prereqId);
        }
      }
    }
    frontier = nextFrontier;
  }

  return {
    creditedPrereqIds,
    creditedCardsCount,
    records,
  };
}

export async function markCourseCompleted(
  writerQueue: SingleWriterQueue,
  courseId: string,
  completed = true,
): Promise<{ courseId: string; completedAt: string | null }> {
  const now = new Date();
  const nowIso = now.toISOString();
  const completedAt = completed ? nowIso : null;

  return writerQueue.writeTransaction((db) => {
    const result = db
      .prepare('UPDATE courses SET completed_at = ?, updated_at = ? WHERE id = ?')
      .run(completedAt, nowIso, courseId);
    if (result.changes === 0) {
      throw new Error(`COURSE_NOT_FOUND: ${courseId}`);
    }
    return { courseId, completedAt };
  });
}

export interface FadingConceptStatus {
  conceptId: string;
  title: string;
  retrievability: number;
  lastReinforcedAt: string | null;
  implicitCreditCount: number;
}

export interface CompletedCourseStatus {
  courseId: string;
  slug: string;
  title: string;
  domain: string;
  completedAt: string;
  totalConcepts: number;
  fadingConceptsCount: number;
  fadingConcepts: FadingConceptStatus[];
  needsMaintenance: boolean;
  averageRetrievability: number;
}

export interface CompletedCoursesStatus {
  completedCourses: CompletedCourseStatus[];
  courses: CompletedCourseStatus[];
  totalCompletedCourses: number;
  totalFadingConcepts: number;
}

export interface GetCompletedCoursesStatusOptions {
  fadingThreshold?: number;
  now?: Date | string;
}

function resolveNow(now?: Date | string): Date {
  if (!now) return new Date();
  return typeof now === 'string' ? new Date(now) : now;
}

interface CourseConceptRow {
  id: string;
  title: string;
}

function getCourseConcepts(
  db: Database.Database,
  courseId: string,
): CourseConceptRow[] {
  return db
    .prepare(
      `SELECT DISTINCT c.id AS id, c.title AS title
       FROM concepts c
       WHERE c.deprecated_at IS NULL
         AND (
           EXISTS (
             SELECT 1 FROM course_concept_map ccm
             WHERE ccm.course_id = ? AND ccm.concept_id = c.id
           )
           OR EXISTS (
             SELECT 1 FROM fsrs_cards f
             WHERE f.course_id = ? AND f.concept_id = c.id
           )
         )
       ORDER BY c.title ASC, c.id ASC`,
    )
    .all(courseId, courseId) as CourseConceptRow[];
}

interface ConceptCardRow {
  id: string;
  concept_id: string;
  proposition_id: string | null;
  question_id: string | null;
  card_type: string;
  state: number;
  due_at: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  last_review_at: string | null;
}

function computeConceptRetrievability(
  cards: ConceptCardRow[],
  nowMs: number,
): number {
  if (cards.length === 0) return 0;
  let weakest = 1;
  for (const card of cards) {
    if (card.stability <= 0) {
      weakest = 0;
      continue;
    }
    const elapsedDays = card.last_review_at
      ? Math.max(0, (nowMs - Date.parse(card.last_review_at)) / DAY_MS)
      : 0;
    const r = computeRetrievability(card.stability, elapsedDays);
    if (r < weakest) weakest = r;
  }
  return weakest;
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}

export function getCompletedCoursesStatus(
  db: Database.Database,
  options: GetCompletedCoursesStatusOptions = {},
): CompletedCoursesStatus {
  const fadingThreshold = options.fadingThreshold ?? 0.80;
  const nowDate = resolveNow(options.now);
  const nowMs = nowDate.getTime();

  const courseRows = db
    .prepare(
      `SELECT id, slug, title, domain, completed_at
       FROM courses
       WHERE completed_at IS NOT NULL
       ORDER BY completed_at DESC, id ASC`,
    )
    .all() as Array<{
    id: string;
    slug: string;
    title: string;
    domain: string;
    completed_at: string;
  }>;

  const selectActiveCards = db.prepare(
    `SELECT id, concept_id, proposition_id, question_id, card_type, state,
            due_at, stability, difficulty, reps, lapses, last_review_at
     FROM fsrs_cards
     WHERE concept_id = ? AND suspended = 0
     ORDER BY id ASC`,
  );
  const selectImplicitStats = db.prepare(
    `SELECT COUNT(*) AS count, MAX(credited_at) AS last_credited_at
     FROM kg_implicit_reinforcements
     WHERE prereq_concept_id = ?`,
  );

  const completedCourses: CompletedCourseStatus[] = [];
  let totalFadingConcepts = 0;

  for (const course of courseRows) {
    const concepts = getCourseConcepts(db, course.id);
    const fadingConcepts: FadingConceptStatus[] = [];
    let retrievabilitySum = 0;

    for (const concept of concepts) {
      const cards = selectActiveCards.all(concept.id) as ConceptCardRow[];
      const retrievability = computeConceptRetrievability(cards, nowMs);
      retrievabilitySum += retrievability;

      const implicit = selectImplicitStats.get(concept.id) as {
        count: number;
        last_credited_at: string | null;
      };
      let lastReinforcedAt: string | null = implicit.last_credited_at;
      for (const card of cards) {
        if (
          card.last_review_at &&
          (lastReinforcedAt === null || card.last_review_at > lastReinforcedAt)
        ) {
          lastReinforcedAt = card.last_review_at;
        }
      }

      if (retrievability < fadingThreshold) {
        fadingConcepts.push({
          conceptId: concept.id,
          title: concept.title,
          retrievability: round4(retrievability),
          lastReinforcedAt,
          implicitCreditCount: implicit.count,
        });
      }
    }

    fadingConcepts.sort(
      (a, b) => a.retrievability - b.retrievability || a.conceptId.localeCompare(b.conceptId),
    );
    totalFadingConcepts += fadingConcepts.length;

    const averageRetrievability =
      concepts.length > 0 ? round4(retrievabilitySum / concepts.length) : 0;

    completedCourses.push({
      courseId: course.id,
      slug: course.slug,
      title: course.title,
      domain: course.domain,
      completedAt: course.completed_at,
      totalConcepts: concepts.length,
      fadingConceptsCount: fadingConcepts.length,
      fadingConcepts,
      needsMaintenance: fadingConcepts.length > 0,
      averageRetrievability,
    });
  }

  return {
    completedCourses,
    courses: completedCourses,
    totalCompletedCourses: completedCourses.length,
    totalFadingConcepts,
  };
}

export interface MaintenanceExamQueueItem {
  cardId: string | null;
  conceptId: string;
  conceptTitle: string;
  questionId: string | null;
  propositionId: string | null;
  cardType: string | null;
  state: number | null;
  dueAt: string | null;
  stability: number | null;
  reps: number | null;
  lapses: number | null;
  retrievability: number;
  conceptRetrievability: number;
  stem: string;
  options: string[] | null;
  correctAnswer: string;
  explanation: string;
}

export interface BuildMaintenanceExamQueueOptions {
  courseId: string;
  limit?: number;
  fadingThreshold?: number;
  now?: Date | string;
}

/**
 * #16 Maintenance Exam queue. Strictly prioritises the lowest-retrievability
 * concepts in a completed course, automatically skipping concepts that have
 * been lifted back above the fading threshold (e.g. by KG implicit
 * prerequisite reinforcement or recent review).
 */
export function buildMaintenanceExamQueue(
  db: Database.Database,
  options: BuildMaintenanceExamQueueOptions,
): MaintenanceExamQueueItem[] {
  const limit = Math.max(0, Math.floor(options.limit ?? 15));
  const fadingThreshold = options.fadingThreshold ?? 0.80;
  const nowDate = resolveNow(options.now);
  const nowMs = nowDate.getTime();

  if (limit === 0) return [];

  const concepts = getCourseConcepts(db, options.courseId);
  const selectCards = db.prepare(
    `SELECT f.id AS id, f.concept_id AS concept_id, f.proposition_id AS proposition_id,
            f.question_id AS question_id, f.card_type AS card_type, f.state AS state,
            f.due_at AS due_at, f.stability AS stability, f.difficulty AS difficulty,
            f.reps AS reps, f.lapses AS lapses, f.last_review_at AS last_review_at,
            p.statement AS prop_statement, p.correction AS prop_correction,
            q.stem AS q_stem, q.options_json AS q_options_json,
            q.correct_answer AS q_correct_answer, q.explanation AS q_explanation
     FROM fsrs_cards f
     LEFT JOIN propositions p ON p.id = f.proposition_id
     LEFT JOIN question_bank q ON q.id = f.question_id
     WHERE f.concept_id = ? AND f.suspended = 0
     ORDER BY f.id ASC`,
  );

  interface Candidate {
    conceptRetrievability: number;
    item: MaintenanceExamQueueItem;
  }
  const candidates: Candidate[] = [];

  for (const concept of concepts) {
    const cardRows = selectCards.all(concept.id) as Array<
      ConceptCardRow & {
        prop_statement: string | null;
        prop_correction: string | null;
        q_stem: string | null;
        q_options_json: string | null;
        q_correct_answer: string | null;
        q_explanation: string | null;
      }
    >;
    const conceptRetrievability = computeConceptRetrievability(cardRows, nowMs);
    if (conceptRetrievability >= fadingThreshold) continue;

    for (const card of cardRows) {
      const cardRetrievability =
        card.stability > 0
          ? computeRetrievability(
              card.stability,
              card.last_review_at
                ? Math.max(0, (nowMs - Date.parse(card.last_review_at)) / DAY_MS)
                : 0,
            )
          : 0;

      let stem = '';
      let options: string[] | null = null;
      let correctAnswer = '';
      let explanation = '';
      if (card.question_id && card.q_stem !== null) {
        stem = card.q_stem;
        options = card.q_options_json
          ? (JSON.parse(card.q_options_json) as string[])
          : null;
        correctAnswer = card.q_correct_answer ?? '';
        explanation = card.q_explanation ?? '';
      } else if (card.proposition_id && card.prop_statement !== null) {
        stem = card.prop_statement;
        correctAnswer = card.prop_correction ?? card.prop_statement;
        explanation = card.prop_statement;
      }

      candidates.push({
        conceptRetrievability,
        item: {
          cardId: card.id,
          conceptId: concept.id,
          conceptTitle: concept.title,
          questionId: card.question_id,
          propositionId: card.proposition_id,
          cardType: card.card_type,
          state: card.state,
          dueAt: card.due_at,
          stability: card.stability,
          reps: card.reps,
          lapses: card.lapses,
          retrievability: round4(cardRetrievability),
          conceptRetrievability: round4(conceptRetrievability),
          stem,
          options,
          correctAnswer,
          explanation,
        },
      });
    }

    // Fallback: if a fading concept has question_bank items but no active FSRS
    // card, still surface the question for the maintenance exam.
    if (cardRows.length === 0) {
      const questionRows = db
        .prepare(
          `SELECT id, stem, options_json, correct_answer, explanation
           FROM question_bank
           WHERE concept_id = ? AND deprecated_at IS NULL
           ORDER BY id ASC`,
        )
        .all(concept.id) as Array<{
        id: string;
        stem: string;
        options_json: string | null;
        correct_answer: string;
        explanation: string;
      }>;
      for (const q of questionRows) {
        candidates.push({
          conceptRetrievability,
          item: {
            cardId: null,
            conceptId: concept.id,
            conceptTitle: concept.title,
            questionId: q.id,
            propositionId: null,
            cardType: null,
            state: null,
            dueAt: null,
            stability: null,
            reps: null,
            lapses: null,
            retrievability: round4(conceptRetrievability),
            conceptRetrievability: round4(conceptRetrievability),
            stem: q.stem,
            options: q.options_json ? (JSON.parse(q.options_json) as string[]) : null,
            correctAnswer: q.correct_answer,
            explanation: q.explanation,
          },
        });
      }
    }
  }

  candidates.sort(
    (a, b) =>
      a.conceptRetrievability - b.conceptRetrievability ||
      a.item.retrievability - b.item.retrievability ||
      a.item.conceptId.localeCompare(b.item.conceptId) ||
      (a.item.cardId ?? a.item.questionId ?? '').localeCompare(
        b.item.cardId ?? b.item.questionId ?? '',
      ),
  );

  return candidates.slice(0, limit).map((c) => c.item);
}
