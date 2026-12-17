import { randomUUID } from 'node:crypto';
import { createEmptyCard } from 'ts-fsrs';
import { z } from 'zod';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import { verifyExcerptAgainstSource } from '../grounding/verifier.js';

const MirJsonlRowSchema = z.object({
  stem: z.string().min(1),
  options: z.array(z.string()).nullable().optional(),
  correct_answer: z.string().min(1).optional(),
  correctAnswer: z.string().min(1).optional(),
  explanation: z.string().default(''),
  source_id: z.string().min(1).optional(),
  sourceId: z.string().min(1).optional(),
  source_locator: z.string().optional(),
  sourceLocator: z.string().optional(),
  source_excerpt: z.string().optional(),
  sourceExcerpt: z.string().optional(),
  concept_id: z.string().min(1).optional(),
  conceptId: z.string().min(1).optional(),
  tags: z.array(z.string()).default([]),
});

export interface ImportMirJsonlInput {
  courseId?: string;
  jsonlText: string;
  confirmOfficialKey: boolean;
  sourceTextsById?: Record<string, string>;
}

export interface ImportMirJsonlResult {
  importedCount: number;
  skippedCount: number;
  createdCardsCount: number;
}

export async function importMirJsonl(
  writerQueue: SingleWriterQueue,
  input: ImportMirJsonlInput,
): Promise<ImportMirJsonlResult> {
  const lines = input.jsonlText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  return writerQueue.writeTransaction((db) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const emptyCard = createEmptyCard(now);

    let fallbackConceptId: string | null = null;
    const ensureFallbackConcept = (): string => {
      if (fallbackConceptId) return fallbackConceptId;
      const canonicalKey = input.courseId
        ? `mir.import.${input.courseId}`
        : 'mir.import.standalone';
      const existing = db
        .prepare('SELECT id FROM concepts WHERE canonical_key = ?')
        .get(canonicalKey) as { id: string } | undefined;
      if (existing) {
        fallbackConceptId = existing.id;
        return fallbackConceptId;
      }
      fallbackConceptId = randomUUID();
      db.prepare(
        `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, created_at, updated_at)
         VALUES (?, ?, 'MIR Imported Questions', 'Medicine · MIR', 0, 0, 0.0, ?, ?)`,
      ).run(fallbackConceptId, canonicalKey, nowIso, nowIso);
      return fallbackConceptId;
    };

    const checkSourceExists = db.prepare('SELECT id FROM sources WHERE id = ?');
    const checkConceptExists = db.prepare('SELECT id FROM concepts WHERE id = ?');

    const insertQuestion = db.prepare(`
      INSERT INTO question_bank (
        id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation,
        source_id, source_locator, source_excerpt, match_score, verification_status, solver_verified, tags_json
      ) VALUES (?, ?, ?, 'clinical_vignette', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertFsrsCard = db.prepare(`
      INSERT INTO fsrs_cards (
        id, course_id, concept_id, proposition_id, question_id, card_type,
        state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended
      ) VALUES (?, ?, ?, NULL, ?, 'mcq', ?, ?, ?, ?, 0, ?, ?, ?, 0)
    `);

    let importedCount = 0;
    let skippedCount = 0;
    let createdCardsCount = 0;

    for (const line of lines) {
      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(line);
      } catch {
        skippedCount += 1;
        continue;
      }

      const parsed = MirJsonlRowSchema.safeParse(parsedRaw);
      if (!parsed.success) {
        skippedCount += 1;
        continue;
      }

      const row = parsed.data;
      const correctAnswer = row.correct_answer ?? row.correctAnswer;
      if (!correctAnswer) {
        skippedCount += 1;
        continue;
      }

      const sourceId = row.source_id ?? row.sourceId ?? null;
      const sourceLocator = row.source_locator ?? row.sourceLocator ?? null;
      const sourceExcerpt = row.source_excerpt ?? row.sourceExcerpt ?? null;
      const requestedConceptId = row.concept_id ?? row.conceptId;

      const conceptId =
        requestedConceptId && checkConceptExists.get(requestedConceptId)
          ? requestedConceptId
          : ensureFallbackConcept();

      let verificationStatus: 'verified_source' | 'human_confirmed' | 'unverified' = 'unverified';
      let matchScore: number | null = null;
      let effectiveSourceId: string | null =
        sourceId && checkSourceExists.get(sourceId) ? sourceId : null;

      if (sourceId && sourceExcerpt && input.sourceTextsById?.[sourceId]) {
        const verify = verifyExcerptAgainstSource(
          sourceExcerpt,
          input.sourceTextsById[sourceId]!,
          0.85,
        );
        matchScore = verify.matchScore;
        if (verify.verified && verify.matchScore >= 0.85 && effectiveSourceId) {
          verificationStatus = 'verified_source';
        }
      }

      if (verificationStatus === 'unverified' && input.confirmOfficialKey) {
        verificationStatus = 'human_confirmed';
      }

      const questionId = randomUUID();
      insertQuestion.run(
        questionId,
        input.courseId ?? null,
        conceptId,
        row.stem,
        row.options ? JSON.stringify(row.options) : null,
        correctAnswer,
        row.explanation,
        effectiveSourceId,
        sourceLocator,
        sourceExcerpt,
        matchScore,
        verificationStatus,
        verificationStatus === 'verified_source' ? 1 : 0,
        JSON.stringify(row.tags),
      );
      importedCount += 1;

      // Grounding Gate: ONLY create active FSRS cards for verified_source or human_confirmed
      if (verificationStatus === 'verified_source' || verificationStatus === 'human_confirmed') {
        insertFsrsCard.run(
          randomUUID(),
          input.courseId ?? null,
          conceptId,
          questionId,
          emptyCard.state,
          nowIso,
          emptyCard.stability,
          emptyCard.difficulty,
          emptyCard.scheduled_days,
          emptyCard.reps,
          emptyCard.lapses,
        );
        createdCardsCount += 1;
      }
    }

    return {
      importedCount,
      skippedCount,
      createdCardsCount,
    };
  });
}
