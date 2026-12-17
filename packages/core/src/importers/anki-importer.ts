import { randomUUID } from 'node:crypto';
import { createEmptyCard } from 'ts-fsrs';
import type { SingleWriterQueue } from '../db/writer-queue.js';

export interface AnkiNoteInput {
  guid: string;
  frontHtml: string;
  backHtml: string;
  tags?: string[];
}

export interface ImportAnkiDeckInput {
  deckName: string;
  courseId?: string;
  notes: AnkiNoteInput[];
  humanConfirmed: boolean;
}

export interface ImportAnkiDeckResult {
  stagedCount: number;
  promotedCount: number;
  deckConceptId: string;
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyDeckName(deckName: string): string {
  const slug = deckName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'unnamed-deck';
}

/**
 * Carbon #1: Supports standalone Anki imports (nullable course_id),
 * stages notes idempotently in anki_staging, creates a synthetic deck-root
 * concept, and promotes to question_bank + fsrs_cards as 'human_confirmed'
 * only when humanConfirmed === true.
 */
export async function importAnkiDeck(
  writerQueue: SingleWriterQueue,
  input: ImportAnkiDeckInput,
): Promise<ImportAnkiDeckResult> {
  return writerQueue.writeTransaction((db) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const emptyCard = createEmptyCard(now);
    const canonicalKey = `anki.deck.${slugifyDeckName(input.deckName)}`;

    // 1. Ensure synthetic deck-root concept exists
    const existingConcept = db
      .prepare('SELECT id FROM concepts WHERE canonical_key = ?')
      .get(canonicalKey) as { id: string } | undefined;

    const deckConceptId = existingConcept?.id ?? randomUUID();
    if (!existingConcept) {
      db.prepare(
        `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, created_at, updated_at)
         VALUES (?, ?, ?, 'Anki Import', 0, 0, 0.0, ?, ?)`,
      ).run(deckConceptId, canonicalKey, `Anki Deck: ${input.deckName}`, nowIso, nowIso);
    }

    // 2. Stage notes idempotently into anki_staging
    const insertStaging = db.prepare(`
      INSERT INTO anki_staging (id, deck_name, course_id, note_guid, front_html, back_html, tags_json, mapped_question_id, imported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(note_guid) DO NOTHING
    `);

    let stagedCount = 0;
    for (const note of input.notes) {
      const res = insertStaging.run(
        randomUUID(),
        input.deckName,
        input.courseId ?? null,
        note.guid,
        note.frontHtml,
        note.backHtml,
        JSON.stringify(note.tags ?? []),
        nowIso,
      );
      stagedCount += res.changes;
    }

    // 3. Promote to question_bank + fsrs_cards when humanConfirmed === true
    let promotedCount = 0;
    if (input.humanConfirmed) {
      const unmappedRows = db
        .prepare(
          `SELECT id, course_id, front_html, back_html, tags_json
           FROM anki_staging
           WHERE deck_name = ? AND mapped_question_id IS NULL`,
        )
        .all(input.deckName) as Array<{
        id: string;
        course_id: string | null;
        front_html: string;
        back_html: string;
        tags_json: string;
      }>;

      const insertQuestion = db.prepare(`
        INSERT INTO question_bank (
          id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation,
          source_id, source_locator, source_excerpt, match_score, verification_status, solver_verified, tags_json
        ) VALUES (?, ?, ?, 'anki_basic', ?, NULL, ?, ?, NULL, NULL, NULL, NULL, 'human_confirmed', 0, ?)
      `);
      const markMapped = db.prepare(
        'UPDATE anki_staging SET mapped_question_id = ? WHERE id = ?',
      );
      const insertCard = db.prepare(`
        INSERT INTO fsrs_cards (
          id, course_id, concept_id, proposition_id, question_id, card_type,
          state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended
        ) VALUES (?, ?, ?, NULL, ?, 'anki_import', ?, ?, ?, ?, 0, ?, ?, ?, 0)
      `);

      for (const row of unmappedRows) {
        const questionId = randomUUID();
        const frontText = stripHtml(row.front_html) || '(empty front)';
        const backText = stripHtml(row.back_html) || '(empty back)';

        insertQuestion.run(
          questionId,
          input.courseId ?? row.course_id ?? null,
          deckConceptId,
          frontText,
          backText,
          backText,
          row.tags_json,
        );
        markMapped.run(questionId, row.id);

        insertCard.run(
          randomUUID(),
          input.courseId ?? row.course_id ?? null,
          deckConceptId,
          questionId,
          emptyCard.state,
          nowIso,
          emptyCard.stability,
          emptyCard.difficulty,
          emptyCard.scheduled_days,
          emptyCard.reps,
          emptyCard.lapses,
        );
        promotedCount += 1;
      }
    }

    return {
      stagedCount,
      promotedCount,
      deckConceptId,
    };
  });
}
