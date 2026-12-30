import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { runCloudBackup } from '../src/backup/backup-service.js';
import { exportCoursePackage } from '../src/courses/exporter.js';
import {
  CoursePackageValidationError,
  installCoursePackage,
  listCourseLessons,
  PrivacyBoundaryViolationError,
  readCourseLesson,
} from '../src/courses/package-loader.js';
import { ensureDataDirectories, runMigrations } from '../src/db/migrator.js';
import { SingleWriterQueue } from '../src/db/writer-queue.js';
import {
  applyStagedMasteryProposal,
  computeExamHorizonPriority,
  getDueReviewQueue,
  submitFsrsReview,
} from '../src/fsrs/scheduler.js';
import {
  containsEllipsisConcatenation,
  normalizeForGrounding,
  verifyExcerptAgainstSource,
  verifyMultipleSpans,
} from '../src/grounding/verifier.js';
import { importAnkiDeck } from '../src/importers/anki-importer.js';
import { importMirJsonl } from '../src/importers/mir-jsonl-importer.js';
import { ingestTextSource } from '../src/importers/text-source-importer.js';
import { LocalMcpServer } from '../src/mcp/mcp-server.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'socrates-slice2-'): string {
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

describe('Slice 2 — Carbon #7 Grounding Gate Verifier', () => {
  it('normalizes Unicode NFKC and de-hyphenates wrapped linebreaks', () => {
    const raw = 'El electro-\ncardiograma muestra elevación del ST y ﬂujo normal.';
    const normalized = normalizeForGrounding(raw);
    expect(normalized).toContain('electrocardiograma');
    expect(normalized).toContain('flujo');

    const res = verifyExcerptAgainstSource(
      'El electrocardiograma muestra elevación del ST y flujo normal.',
      raw,
    );
    expect(res.verified).toBe(true);
    expect(res.matchScore).toBe(1.0);
    expect(res.strategy).toBe('exact_normalized');
  });

  it('uses token n-gram fallback >= 0.85 for math equations & clinical tables', () => {
    const source =
      'Table 2: Parameter | Value | Unit. KV_cache_bytes = 2 * n_layers * n_kv_heads * d_head * seq_len * batch_size * bytes_per_param.';
    const excerpt =
      'KV_cache_bytes = 2 * n_layers * n_kv_heads * d_head * seq_len * batch_size * 2';
    const res = verifyExcerptAgainstSource(excerpt, source, 0.85);
    expect(res.verified).toBe(true);
    expect(res.matchScore).toBeGreaterThanOrEqual(0.85);
    expect(res.strategy).toBe('token_ngram');
    expect(res.matchedRange).not.toBeNull();
  });

  it('hard-rejects ellipsis concatenation ("...", "…", "[...]", "(...)")', () => {
    expect(containsEllipsisConcatenation('First clause ... second clause')).toBe(true);
    expect(containsEllipsisConcatenation('First clause … second clause')).toBe(true);
    expect(containsEllipsisConcatenation('First clause [...] second clause')).toBe(true);
    expect(containsEllipsisConcatenation('First clause (...) second clause')).toBe(true);

    const res = verifyExcerptAgainstSource(
      'Increased ventricular volume ... relieving pulmonary edema',
      'Increased ventricular volume stretches sarcomeres, relieving pulmonary edema',
    );
    expect(res.verified).toBe(false);
    expect(res.matchScore).toBe(0);
    expect(res.strategy).toBe('rejected_ellipsis');
  });

  it('rejects fabricated non-matching excerpts and verifies multiple spans independently', () => {
    const fabricated = verifyExcerptAgainstSource(
      'Beta blockers cure acute tension pneumothorax immediately.',
      'Needle decompression is indicated for tension pneumothorax.',
    );
    expect(fabricated.verified).toBe(false);
    expect(fabricated.matchScore).toBeLessThan(0.85);

    const multi = verifyMultipleSpans(
      [
        {
          sourceId: 'src-1',
          locator: 'p.10',
          excerpt: 'Needle decompression is indicated for tension pneumothorax.',
        },
        {
          sourceId: 'src-1',
          locator: 'p.11',
          excerpt: 'Completely unrelated fabricated claim.',
        },
      ],
      { 'src-1': 'Needle decompression is indicated for tension pneumothorax.' },
    );
    expect(multi.hasAtLeastOneVerified).toBe(true);
    expect(multi.allVerified).toBe(false);
    expect(multi.results[0]!.verification.verified).toBe(true);
    expect(multi.results[1]!.verification.verified).toBe(false);
  });
});

describe('Slice 2 — Carbon #9 & #11 Course Package Loader & Exporter', () => {
  function writeCourseFixture(
    dir: string,
    opts: {
      courseUuid: string;
      slug: string;
      version: string;
      lessonUuid: string;
      lessonRelPath: string;
      frontmatterUuid?: string;
      includeRemovedConcept?: boolean;
      survivingConceptMasteryNote?: string;
    },
  ): void {
    fs.mkdirSync(path.join(dir, 'lessons'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'sources', 'refs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'questions'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'visuals'), { recursive: true });

    const conceptIds = opts.includeRemovedConcept
      ? ['concept-surviving', 'concept-removed']
      : ['concept-surviving'];

    fs.writeFileSync(
      path.join(dir, 'course.json'),
      JSON.stringify(
        {
          schemaVersion: '1.0',
          courseUuid: opts.courseUuid,
          slug: opts.slug,
          title: 'Cardiology Test Course',
          domain: 'Medicine · MIR',
          contentVersion: opts.version,
          licence: 'MIT',
          authors: ['TwoRivers'],
          lessons: [
            {
              lessonUuid: opts.lessonUuid,
              order: 1,
              title: 'Lesson 1: Preload & Afterload',
              relativePath: opts.lessonRelPath,
              conceptIds,
            },
          ],
        },
        null,
        2,
      ),
    );

    const fmUuid = opts.frontmatterUuid ?? opts.lessonUuid;
    fs.writeFileSync(
      path.join(dir, opts.lessonRelPath),
      `---
lesson_uuid: ${fmUuid}
title: Lesson 1: Preload & Afterload
order: 1
concept_ids: [${conceptIds.join(', ')}]
reading_minutes: 5
---

# Preload & Afterload

Venous return determines ventricular preload and stroke volume.

![Diagram](visuals/preload.svg)
`,
    );

    fs.writeFileSync(
      path.join(dir, 'visuals', 'preload.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>',
    );

    const refText =
      'Venous return determines left ventricular end-diastolic volume and stroke volume. ' +
      'Afterload opposes ventricular ejection during systole.';
    fs.writeFileSync(path.join(dir, 'sources', 'refs', 'cardio.txt'), refText);

    fs.writeFileSync(
      path.join(dir, 'sources', 'index.json'),
      JSON.stringify({
        sources: [
          {
            id: 'src-cardio',
            kind: 'official_key',
            title: 'Cardio Reference',
            uriOrPath: 'sources/refs/cardio.txt',
          },
        ],
      }),
    );

    const concepts: Array<Record<string, unknown>> = [
      {
        id: 'concept-surviving',
        canonicalKey: 'cardio.preload',
        title: 'Ventricular Preload',
        targetLevel: 4,
        propositions: [
          {
            id: 'prop-surviving',
            kind: 'fact',
            statement: 'Venous return determines LVEDV and stroke volume.',
            sources: [
              {
                sourceId: 'src-cardio',
                locator: '§1.1',
                excerpt:
                  'Venous return determines left ventricular end-diastolic volume and stroke volume.',
              },
            ],
          },
        ],
      },
    ];

    if (opts.includeRemovedConcept) {
      concepts.push({
        id: 'concept-removed',
        canonicalKey: 'cardio.afterload_old',
        title: 'Deprecated Afterload Concept',
        targetLevel: 3,
        propositions: [
          {
            id: 'prop-removed',
            kind: 'fact',
            statement: 'Afterload opposes ventricular ejection during systole.',
            sources: [
              {
                sourceId: 'src-cardio',
                locator: '§1.2',
                excerpt: 'Afterload opposes ventricular ejection during systole.',
              },
            ],
          },
        ],
      });
    }

    fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify({ concepts, edges: [] }));

    fs.writeFileSync(
      path.join(dir, 'questions', 'bank.jsonl'),
      JSON.stringify({
        id: 'q-preload-1',
        conceptId: 'concept-surviving',
        kind: 'mcq',
        stem: 'What determines left ventricular end-diastolic volume?',
        options: ['Venous return', 'Bronchial tone'],
        correctAnswer: 'Venous return',
        explanation: 'Venous return fills the ventricle during diastole.',
        sourceId: 'src-cardio',
        sourceLocator: '§1.1',
        sourceExcerpt:
          'Venous return determines left ventricular end-diastolic volume and stroke volume.',
      }) + '\n',
    );
  }

  it('rejects private files with PrivacyBoundaryViolationError and mismatched lesson_uuid', async () => {
    const dataDir = makeTempDir('socrates-data-');
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);

    try {
      // 1. Private file rejection
      const dirtyCourse = makeTempDir('socrates-dirty-');
      writeCourseFixture(dirtyCourse, {
        courseUuid: randomUUID(),
        slug: 'dirty-course',
        version: '1.0.0',
        lessonUuid: 'lesson-1',
        lessonRelPath: 'lessons/01.md',
      });
      fs.writeFileSync(path.join(dirtyCourse, 'knowledge.db'), 'secret');

      await expect(installCoursePackage(wq, dataDir, dirtyCourse)).rejects.toThrow(
        PrivacyBoundaryViolationError,
      );

      const recCourse = makeTempDir('socrates-rec-');
      writeCourseFixture(recCourse, {
        courseUuid: randomUUID(),
        slug: 'rec-course',
        version: '1.0.0',
        lessonUuid: 'lesson-1',
        lessonRelPath: 'lessons/01.md',
      });
      fs.mkdirSync(path.join(recCourse, 'recordings'));
      fs.writeFileSync(path.join(recCourse, 'recordings', 'voice.wav'), 'audio');

      await expect(installCoursePackage(wq, dataDir, recCourse)).rejects.toThrow(
        PrivacyBoundaryViolationError,
      );

      // 2. Mismatched lesson_uuid rejection
      const badUuidCourse = makeTempDir('socrates-baduuid-');
      writeCourseFixture(badUuidCourse, {
        courseUuid: randomUUID(),
        slug: 'bad-uuid-course',
        version: '1.0.0',
        lessonUuid: 'lesson-expected',
        lessonRelPath: 'lessons/01.md',
        frontmatterUuid: 'lesson-wrong',
      });

      await expect(installCoursePackage(wq, dataDir, badUuidCourse)).rejects.toThrow(
        CoursePackageValidationError,
      );
    } finally {
      await wq.close();
    }
  });

  it('upgrades v1 -> v2 preserving surviving mastery, deprecating removed concepts, re-anchoring margins, and exporting cleanly', async () => {
    const dataDir = makeTempDir('socrates-data-');
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);

    try {
      const courseUuid = randomUUID();
      const lessonUuid = randomUUID();
      const v1Dir = makeTempDir('socrates-v1-');

      writeCourseFixture(v1Dir, {
        courseUuid,
        slug: 'cardio-pkg',
        version: '1.0.0',
        lessonUuid,
        lessonRelPath: 'lessons/01-intro.md',
        includeRemovedConcept: true,
      });

      const res1 = await installCoursePackage(wq, dataDir, v1Dir);
      expect(res1.importedLessons).toBe(1);
      expect(res1.importedConcepts).toBe(2);
      expect(res1.importedQuestions).toBe(1);

      // Set learner mastery on surviving concept & create a margin thread on lessonUuid
      await wq.writeTransaction((db) => {
        db.prepare(`UPDATE concepts SET mastery_level = 4 WHERE id = 'concept-surviving'`).run();
        db.prepare(
          `INSERT INTO margin_threads (id, target_type, target_id, content_version, anchor_quote, anchor_status, mode, resolved, created_at)
           VALUES ('thread-1', 'course_lesson', ?, '1.0.0', 'Venous return determines ventricular preload', 'attached', 'when_you_ask', 0, ?)`,
        ).run(lessonUuid, new Date().toISOString());
      });

      // Read lesson & visuals
      const lessonView = wq.read((db) => readCourseLesson(db, dataDir, courseUuid, lessonUuid));
      expect(lessonView.visuals).toHaveLength(1);
      expect(lessonView.visuals[0]!.kind).toBe('layered-svg');
      expect(lessonView.citations.length).toBeGreaterThanOrEqual(1);
      expect(lessonView.completed).toBe(false); // concept-removed is mastery 0

      // Upgrade v1 -> v2: rename lesson file, keep lessonUuid, remove concept-removed
      const v2Dir = makeTempDir('socrates-v2-');
      writeCourseFixture(v2Dir, {
        courseUuid,
        slug: 'cardio-pkg',
        version: '2.0.0',
        lessonUuid,
        lessonRelPath: 'lessons/01-renamed-preload.md',
        includeRemovedConcept: false,
      });

      const res2 = await installCoursePackage(wq, dataDir, v2Dir);
      expect(res2.contentVersion).toBe('2.0.0');
      expect(res2.deprecatedCount).toBeGreaterThanOrEqual(1);

      wq.read((db) => {
        const surviving = db
          .prepare(`SELECT mastery_level, deprecated_at FROM concepts WHERE id = 'concept-surviving'`)
          .get() as { mastery_level: number; deprecated_at: string | null };
        expect(surviving.mastery_level).toBe(4);
        expect(surviving.deprecated_at).toBeNull();

        const removed = db
          .prepare(`SELECT deprecated_at FROM concepts WHERE id = 'concept-removed'`)
          .get() as { deprecated_at: string | null };
        expect(removed.deprecated_at).not.toBeNull();

        const removedCard = db
          .prepare(`SELECT suspended, suspend_reason FROM fsrs_cards WHERE concept_id = 'concept-removed'`)
          .get() as { suspended: number; suspend_reason: string | null };
        expect(removedCard.suspended).toBe(1);
        expect(removedCard.suspend_reason).toBe('content_deprecated');

        const thread = db
          .prepare(`SELECT anchor_status, content_version FROM margin_threads WHERE id = 'thread-1'`)
          .get() as { anchor_status: string; content_version: string };
        expect(thread.anchor_status).toBe('attached');
        expect(thread.content_version).toBe('2.0.0');
      });

      const lessonList = wq.read((db) => listCourseLessons(db, dataDir, courseUuid));
      expect(lessonList.lessons[0]!.completed).toBe(true);

      // Export course core cleanly
      const exportDir = path.join(makeTempDir('socrates-export-'), 'cardio-pkg');
      const expRes = wq.read((db) => exportCoursePackage(db, dataDir, courseUuid, exportDir));
      expect(expRes.fileCount).toBeGreaterThanOrEqual(5);
      expect(fs.existsSync(path.join(exportDir, 'course.json'))).toBe(true);
      expect(fs.existsSync(path.join(exportDir, 'knowledge.db'))).toBe(false);
    } finally {
      await wq.close();
    }
  });
});

describe('Slice 2 — FSRS + Exam Horizon + LHTL + Stale Overwrite Guard', () => {
  it('scores exam urgency without mutating stability, enforces Sleep-Gate & Knowledge-Collapse Protection, and guards stale proposals', async () => {
    const dataDir = makeTempDir('socrates-fsrs-');
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);

    try {
      const now = new Date('2026-06-01T12:00:00.000Z');
      const urgentScore = computeExamHorizonPriority(
        { dueAt: now.toISOString(), stability: 2.0, state: 2, reps: 3 },
        { examDate: new Date(now.getTime() + 5 * 86_400_000).toISOString(), targetRetention: 0.93 },
        now,
      );
      const relaxedScore = computeExamHorizonPriority(
        { dueAt: now.toISOString(), stability: 2.0, state: 2, reps: 3 },
        { examDate: new Date(now.getTime() + 180 * 86_400_000).toISOString(), targetRetention: 0.93 },
        now,
      );
      expect(urgentScore).toBeGreaterThan(relaxedScore);

      // Seed a grounded concept + question + FSRS card
      const conceptId = randomUUID();
      const questionId = randomUUID();
      const cardId = randomUUID();

      await wq.writeTransaction((db) => {
        const nowIso = now.toISOString();
        db.prepare(
          `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, last_tested_at, created_at, updated_at)
           VALUES (?, 'test.sleep_gate', 'Sleep Gate Concept', 'CS', 3, 2, 0.0, ?, ?, ?)`,
        ).run(conceptId, new Date(now.getTime() - 2 * 3_600_000).toISOString(), nowIso, nowIso);

        db.prepare(
          `INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation, verification_status, solver_verified)
           VALUES (?, NULL, ?, 'mcq', 'Test stem', '["A","B"]', 'A', 'Because A', 'human_confirmed', 0)`,
        ).run(questionId, conceptId);

        db.prepare(
          `INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended)
           VALUES (?, NULL, ?, NULL, ?, 'mcq', 2, ?, 5.0, 5.0, 1, 5, 2, 0, 0)`,
        ).run(cardId, conceptId, questionId, nowIso);
      });

      const queue = wq.read((db) => getDueReviewQueue(db, { now }));
      expect(queue.totalDue).toBe(1);
      expect(queue.cards[0]!.cardId).toBe(cardId);

      // Same-day review (2h): #19 removed the 12h sleep gate, so Good promotes 3 -> 4 immediately
      const sameDayRes = await submitFsrsReview(wq, {
        cardId,
        rating: 3,
        wasCorrect: true,
        now,
      });
      expect(sameDayRes.sleepGateHeld).toBe(false);
      expect(sameDayRes.knowledgeCollapseProtected).toBe(false);

      const masteryAfterSameDay = wq.read(
        (db) =>
          (db.prepare('SELECT mastery_level FROM concepts WHERE id = ?').get(conceptId) as {
            mastery_level: number;
          }).mastery_level,
      );
      expect(masteryAfterSameDay).toBe(4);

      // Next spaced review: Good promotes 4 -> 5 without any sleep-gate hold
      const nextDay = new Date(now.getTime() + 14 * 3_600_000);
      const nextDayRes = await submitFsrsReview(wq, {
        cardId,
        rating: 3,
        wasCorrect: true,
        now: nextDay,
      });
      expect(nextDayRes.sleepGateHeld).toBe(false);

      const masteryAfterNextDay = wq.read(
        (db) =>
          (db.prepare('SELECT mastery_level FROM concepts WHERE id = ?').get(conceptId) as {
            mastery_level: number;
          }).mastery_level,
      );
      expect(masteryAfterNextDay).toBe(5);

      // Lapse (Again) at mastery 5 -> Knowledge-Collapse Protection drops by at most 1 (to 4, never 0)
      const lapseDay = new Date(nextDay.getTime() + 24 * 3_600_000);
      const lapseRes = await submitFsrsReview(wq, {
        cardId,
        rating: 1,
        wasCorrect: false,
        now: lapseDay,
      });
      expect(lapseRes.knowledgeCollapseProtected).toBe(true);

      const masteryAfterLapse = wq.read(
        (db) =>
          (db.prepare('SELECT mastery_level FROM concepts WHERE id = ?').get(conceptId) as {
            mastery_level: number;
          }).mastery_level,
      );
      expect(masteryAfterLapse).toBe(4);

      // Carbon #9: Stale proposal created before last_tested_at is skipped
      const staleRes = await applyStagedMasteryProposal(wq, {
        conceptId,
        proposedMasteryLevel: 1,
        createdAt: new Date(lapseDay.getTime() - 60_000).toISOString(),
      });
      expect(staleRes.applied).toBe(false);
      expect(staleRes.reason).toBe('stale_proposal');

      // Newer proposal succeeds
      const freshRes = await applyStagedMasteryProposal(wq, {
        conceptId,
        proposedMasteryLevel: 5,
        createdAt: new Date(lapseDay.getTime() + 60_000).toISOString(),
      });
      expect(freshRes.applied).toBe(true);
      expect(freshRes.newMasteryLevel).toBe(5);
    } finally {
      await wq.close();
    }
  });
});

describe('Slice 2 — Carbon #8 worker_thread VACUUM INTO Cloud Backup', () => {
  it('creates an atomic SQLite snapshot in a worker_thread without -wal/-shm, mirrors notes only, and prunes old snapshots', async () => {
    const dataDir = makeTempDir('socrates-backup-data-');
    const cloudDir = makeTempDir('socrates-backup-cloud-');
    const { dbPath, privateDir } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);

    try {
      await wq.writeTransaction((db) => {
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, created_at, updated_at)
           VALUES ('c-backup-1', 'backup.test', 'Backup Verification Concept', 'CS', 2, 1, 0.0, ?, ?)`,
        ).run(nowIso, nowIso);
      });

      // Create private/notes/*.md and private/recordings/* (recordings must NOT be mirrored)
      fs.mkdirSync(path.join(privateDir, 'notes'), { recursive: true });
      fs.mkdirSync(path.join(privateDir, 'recordings'), { recursive: true });
      fs.writeFileSync(path.join(privateDir, 'notes', 'study-note.md'), '# My Note\n');
      fs.writeFileSync(path.join(privateDir, 'recordings', 'secret.wav'), 'binary-audio');

      // Run 3 backups with maxSnapshots = 2 to verify rolling pruning
      const r1 = await runCloudBackup({ dataDir, targetCloudDir: cloudDir, maxSnapshots: 2 });
      await new Promise((r) => setTimeout(r, 20));
      const r2 = await runCloudBackup({ dataDir, targetCloudDir: cloudDir, maxSnapshots: 2 });
      await new Promise((r) => setTimeout(r, 20));
      const r3 = await runCloudBackup({ dataDir, targetCloudDir: cloudDir, maxSnapshots: 2 });

      expect(r1.bytes).toBeGreaterThan(0);
      expect(r2.mirroredNotesCount).toBe(1);
      expect(r3.prunedCount).toBe(1);

      const snapshotsDir = path.join(cloudDir, 'snapshots');
      const snapshotFiles = fs.readdirSync(snapshotsDir);
      expect(snapshotFiles.length).toBe(2);
      expect(snapshotFiles.some((f) => f.endsWith('-wal') || f.endsWith('-shm'))).toBe(false);

      // Verify snapshot opens cleanly in better-sqlite3 with full data
      const snapDb = new Database(r3.snapshotPath, { readonly: true });
      try {
        const row = snapDb
          .prepare(`SELECT title FROM concepts WHERE id = 'c-backup-1'`)
          .get() as { title: string } | undefined;
        expect(row?.title).toBe('Backup Verification Concept');
      } finally {
        snapDb.close();
      }

      // Verify notes mirrored and recordings excluded
      expect(fs.existsSync(path.join(cloudDir, 'notes', 'study-note.md'))).toBe(true);
      expect(fs.existsSync(path.join(cloudDir, 'recordings'))).toBe(false);
    } finally {
      await wq.close();
    }
  });
});

describe('Slice 2 — Carbon #1 & #2 Importers & Opt-In MCP Server', () => {
  it('supports standalone Anki imports, MIR JSONL grounding, text source ingestion, and opt-in MCP server', async () => {
    const dataDir = makeTempDir('socrates-mcp-data-');
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    const mcp = new LocalMcpServer({ writerQueue: wq, port: 0 });

    try {
      // 1. Standalone Anki import (null course_id)
      const ankiUnconfirmed = await importAnkiDeck(wq, {
        deckName: 'MIR Pharmacology',
        humanConfirmed: false,
        notes: [
          {
            guid: 'anki-guid-1',
            frontHtml: '<p>Mechanism of <b>furosemide</b>?</p>',
            backHtml: '<p>Inhibits NKCC2 in thick ascending limb</p>',
            tags: ['nephro'],
          },
        ],
      });
      expect(ankiUnconfirmed.stagedCount).toBe(1);
      expect(ankiUnconfirmed.promotedCount).toBe(0);

      const ankiConfirmed = await importAnkiDeck(wq, {
        deckName: 'MIR Pharmacology',
        humanConfirmed: true,
        notes: [
          {
            guid: 'anki-guid-1',
            frontHtml: '<p>Mechanism of <b>furosemide</b>?</p>',
            backHtml: '<p>Inhibits NKCC2 in thick ascending limb</p>',
            tags: ['nephro'],
          },
        ],
      });
      expect(ankiConfirmed.stagedCount).toBe(0); // idempotent on note_guid
      expect(ankiConfirmed.promotedCount).toBe(1);

      // 2. Text source ingestion + MIR JSONL import
      const sourceText =
        '# Acute Kidney Injury\n\nLoop diuretics inhibit the Na-K-2Cl cotransporter in the thick ascending limb.';
      const ingested = await ingestTextSource(wq, {
        kind: 'official_key',
        title: 'Nephrology Key',
        rawText: sourceText,
      });
      expect(ingested.headings).toEqual([{ level: 1, title: 'Acute Kidney Injury' }]);
      expect(ingested.sha256).toHaveLength(64);

      const jsonlText = [
        JSON.stringify({
          stem: 'Where do loop diuretics act?',
          options: ['Thick ascending limb', 'Distal tubule'],
          correct_answer: 'Thick ascending limb',
          explanation: 'Inhibits NKCC2.',
          source_id: ingested.sourceId,
          source_locator: '§1',
          source_excerpt:
            'Loop diuretics inhibit the Na-K-2Cl cotransporter in the thick ascending limb.',
        }),
        JSON.stringify({
          stem: 'Unverified question without source or confirmation',
          options: ['Yes', 'No'],
          correct_answer: 'Yes',
          explanation: 'None',
        }),
      ].join('\n');

      const mirRes = await importMirJsonl(wq, {
        jsonlText,
        confirmOfficialKey: false,
        sourceTextsById: { [ingested.sourceId]: sourceText },
      });
      expect(mirRes.importedCount).toBe(2);
      expect(mirRes.createdCardsCount).toBe(1); // unverified row did NOT create an FSRS card!

      // 3. Opt-In Local MCP Server
      expect(mcp.isRunning).toBe(false);
      const started = await mcp.start();
      expect(mcp.isRunning).toBe(true);

      const callMcp = async (method: string, params: Record<string, unknown> = {}) => {
        const resp = await fetch(started.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${started.authToken}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }),
        });
        return (await resp.json()) as { result: unknown; error?: unknown };
      };

      const toolsList = (await callMcp('tools/list')).result as {
        tools: Array<{ name: string }>;
      };
      expect(toolsList.tools.map((t) => t.name)).toEqual([
        'graph.search',
        'graph.get_concept',
        'graph.upsert_mastery',
        'review.get_due',
        'course.list',
      ]);

      const searchRes = (await callMcp('tools/call', {
        name: 'graph.search',
        arguments: { query: 'Pharmacology' },
      })) as { result: { content: Array<{ text: string }> } };
      const parsedSearch = JSON.parse(searchRes.result.content[0]!.text) as {
        concepts: Array<{ id: string; title: string }>;
      };
      expect(parsedSearch.concepts.length).toBeGreaterThanOrEqual(1);

      const dueRes = (await callMcp('tools/call', {
        name: 'review.get_due',
        arguments: { limit: 10 },
      })) as { result: { content: Array<{ text: string }> } };
      const parsedDue = JSON.parse(dueRes.result.content[0]!.text) as { totalDue: number };
      expect(parsedDue.totalDue).toBe(2);

      const courseListRes = (await callMcp('tools/call', {
        name: 'course.list',
        arguments: {},
      })) as { result: { content: Array<{ text: string }> } };
      expect(courseListRes.result.content[0]!.text).toContain('courses');

      const masteryRes = (await callMcp('tools/call', {
        name: 'graph.upsert_mastery',
        arguments: {
          conceptId: ankiConfirmed.deckConceptId,
          proposedMasteryLevel: 2,
          createdAt: new Date().toISOString(),
        },
      })) as { result: { content: Array<{ text: string }> } };
      const parsedMastery = JSON.parse(masteryRes.result.content[0]!.text) as {
        staged: boolean;
        applied: boolean;
        status: string;
        proposalId: string;
      };
      expect(parsedMastery.staged).toBe(true);
      expect(parsedMastery.applied).toBe(false);
      expect(parsedMastery.status).toBe('awaiting_user_approval');
      expect(parsedMastery.proposalId).toBeTruthy();

      await mcp.stop();
      expect(mcp.isRunning).toBe(false);
    } finally {
      if (mcp.isRunning) {
        await mcp.stop();
      }
      await wq.close();
    }
  });
});
