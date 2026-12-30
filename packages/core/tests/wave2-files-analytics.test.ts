import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureDataDirectories, runMigrations } from '../src/db/migrator.js';
import { SingleWriterQueue } from '../src/db/writer-queue.js';
import {
  addCourseFile,
  CourseFilesError,
  deleteCourseFile,
  indexCourseFileIntoSources,
  listCourseFiles,
  readCourseFile,
  resolveCourseFilesDir,
} from '../src/files/course-files.js';
import {
  analyzeLearningPatterns,
  buildLearnerProfileSummary,
  exportLearnerProfileSummary,
} from '../src/analytics/learning-patterns.js';
import {
  computeAdaptiveLearningProfile,
  deleteCognitiveProfile,
  loadCognitiveProfile,
  parsePsychiatricIqReport,
  saveCognitiveProfile,
} from '../src/analytics/cognitive-profile.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'socrates-w2d-'): string {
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

function setupDataDir(): { dataDir: string; dbPath: string } {
  const dataDir = makeTempDir();
  const { dbPath } = ensureDataDirectories(dataDir);
  runMigrations({ dataDir });
  return { dataDir, dbPath };
}

describe('Wave 2 — #5 Course Files Service', () => {
  it('resolves only sanitized course ids under private/course-files', () => {
    const dataDir = makeTempDir();
    const dir = resolveCourseFilesDir(dataDir, 'course_123-abc');
    expect(dir).toBe(path.join(dataDir, 'private', 'course-files', 'course_123-abc'));

    for (const bad of ['', '../evil', 'a/b', 'a\\b', '..', 'course id', 'x'.repeat(129)]) {
      expect(() => resolveCourseFilesDir(dataDir, bad)).toThrow(/INVALID_COURSE_ID/);
    }
  });

  it('adds, lists recursively, reads and deletes files safely inside private storage', () => {
    const dataDir = makeTempDir();
    const courseId = 'mir-cardiology';

    const notes = addCourseFile(dataDir, {
      courseId,
      fileName: 'lecture-notes.md',
      content: '# Cardiac Output\n\nStroke volume depends on preload.',
    });
    expect(notes.relativePath).toBe('lecture-notes.md');
    expect(notes.fileName).toBe('lecture-notes.md');
    expect(notes.extension).toBe('.md');
    expect(notes.category).toBe('notes');
    expect(notes.sha256).toHaveLength(64);
    expect(notes.indexedSourceId).toBeNull();

    const image = addCourseFile(dataDir, {
      courseId,
      fileName: 'diagram.png',
      subfolder: 'assets/images',
      content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]),
    });
    expect(image.relativePath).toBe('assets/images/diagram.png');
    expect(image.category).toBe('image');

    const model = addCourseFile(dataDir, {
      courseId,
      fileName: 'heart.step',
      content: 'ISO-10303-21;',
    });
    expect(model.category).toBe('model_3d');

    const pdf = addCourseFile(dataDir, {
      courseId,
      fileName: 'book.pdf',
      content: Buffer.from('%PDF-1.7 fake'),
    });
    expect(pdf.category).toBe('pdf');

    // Strictly private boundary: nothing written to shareable courses/
    expect(fs.existsSync(path.join(dataDir, 'courses', courseId))).toBe(false);
    expect(
      fs.existsSync(path.join(dataDir, 'private', 'course-files', courseId, 'lecture-notes.md')),
    ).toBe(true);

    const listed = listCourseFiles(dataDir, courseId);
    expect(listed.map((entry) => entry.relativePath)).toEqual([
      'assets/images/diagram.png',
      'book.pdf',
      'heart.step',
      'lecture-notes.md',
    ]);

    const read = readCourseFile(dataDir, courseId, 'assets/images/diagram.png');
    expect(read.buffer.length).toBe(8);
    expect(read.entry.category).toBe('image');
    expect(read.entry.sha256).toBe(image.sha256);

    expect(deleteCourseFile(dataDir, courseId, 'heart.step')).toEqual({ deleted: true });
    expect(deleteCourseFile(dataDir, courseId, 'heart.step')).toEqual({ deleted: false });
    expect(listCourseFiles(dataDir, courseId).map((entry) => entry.relativePath)).not.toContain(
      'heart.step',
    );
  });

  it('rejects every path traversal vector', () => {
    const dataDir = makeTempDir();
    const courseId = 'safe-course';

    const cases: Array<() => unknown> = [
      () => addCourseFile(dataDir, { courseId, fileName: '../escape.txt', content: 'x' }),
      () => addCourseFile(dataDir, { courseId, fileName: '/etc/passwd', content: 'x' }),
      () =>
        addCourseFile(dataDir, {
          courseId,
          fileName: 'ok.txt',
          subfolder: '../outside',
          content: 'x',
        }),
      () => addCourseFile(dataDir, { courseId, fileName: 'bad\0.txt', content: 'x' }),
      () => addCourseFile(dataDir, { courseId, fileName: '..\\escape.txt', content: 'x' }),
      () => readCourseFile(dataDir, courseId, '../other/file.txt'),
      () => deleteCourseFile(dataDir, courseId, '/absolute.txt'),
    ];
    for (const run of cases) {
      expect(run).toThrow(CourseFilesError);
    }
  });

  it('indexes text and binary files into sources idempotently and cross-references listing', async () => {
    const { dataDir, dbPath } = setupDataDir();
    const wq = new SingleWriterQueue(dbPath);
    const courseId = randomUUID();
    const nowIso = new Date().toISOString();

    await wq.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
         VALUES (?, ?, 'Cardiology', 'Medicine', '1.0.0', ?, ?, ?)`,
      ).run(courseId, 'cardiology', dataDir, nowIso, nowIso);
    });

    addCourseFile(dataDir, {
      courseId,
      fileName: 'notes.md',
      content: '# Frank-Starling\n\nIncreased preload increases stroke volume.\n\n## Afterload',
    });
    const png = addCourseFile(dataDir, {
      courseId,
      fileName: 'diagram.png',
      content: Buffer.from([1, 2, 3, 4, 5]),
    });
    addCourseFile(dataDir, {
      courseId,
      fileName: 'textbook.pdf',
      content: Buffer.from('%PDF-1.7 fake'),
    });

    const textIndex = await indexCourseFileIntoSources(wq, dataDir, {
      courseId,
      relativePath: 'notes.md',
    });
    expect(textIndex.kind).toBe('user_note');
    expect(textIndex.headings.map((heading) => heading.title)).toEqual([
      'Frank-Starling',
      'Afterload',
    ]);
    expect(textIndex.excerpt).toContain('Increased preload');
    expect(textIndex.uriOrPath).toBe(`private/course-files/${courseId}/notes.md`);
    expect(textIndex.alreadyIndexed).toBe(false);
    expect(textIndex.metadata.category).toBe('notes');

    const secondIndex = await indexCourseFileIntoSources(wq, dataDir, {
      courseId,
      relativePath: 'notes.md',
    });
    expect(secondIndex.alreadyIndexed).toBe(true);
    expect(secondIndex.sourceId).toBe(textIndex.sourceId);

    const binaryIndex = await indexCourseFileIntoSources(wq, dataDir, {
      courseId,
      relativePath: 'diagram.png',
    });
    expect(binaryIndex.kind).toBe('course_lesson');
    expect(binaryIndex.metadata.privateRelativePath).toBe(
      `private/course-files/${courseId}/diagram.png`,
    );
    expect(binaryIndex.metadata.sizeBytes).toBe(5);
    expect(binaryIndex.metadata.category).toBe('image');

    const pdfIndex = await indexCourseFileIntoSources(wq, dataDir, {
      courseId,
      relativePath: 'textbook.pdf',
      extractedTextOverride: '# Chapter 1\nHeart failure',
    });
    expect(pdfIndex.kind).toBe('pdf');
    expect(pdfIndex.headings[0]?.title).toBe('Chapter 1');

    const db = new Database(dbPath);
    const listed = listCourseFiles(dataDir, courseId, db);
    const notesEntry = listed.find((entry) => entry.relativePath === 'notes.md')!;
    const pngEntry = listed.find((entry) => entry.relativePath === 'diagram.png')!;
    expect(notesEntry.indexedSourceId).toBe(textIndex.sourceId);
    expect(pngEntry.indexedSourceId).toBe(binaryIndex.sourceId);
    expect(pngEntry.indexedSourceId).not.toBeNull();
    expect(pngEntry.sha256).toBe(png.sha256);

    const count = db.prepare('SELECT COUNT(*) AS c FROM sources').get() as { c: number };
    expect(count.c).toBe(3);
    db.close();
    await wq.close();
  });
});

interface SeededReviewInput {
  id?: string;
  cardId: string;
  sessionId?: string | null;
  wasCorrect: number;
  statedConfidence?: number | null;
  responseMs?: number | null;
  reviewedAt: string;
  stabilityBefore?: number;
  scheduledDaysAfter?: number;
  retrievalMode?: string;
}

async function seedAnalyticsDb(wq: SingleWriterQueue): Promise<{ courseId: string }> {
  const courseId = randomUUID();
  const otherCourseId = randomUUID();
  const conceptA = randomUUID();
  const conceptB = randomUUID();
  const conceptC = randomUUID();
  const otherConcept = randomUUID();
  const cardA = randomUUID();
  const cardB = randomUUID();
  const otherCard = randomUUID();
  const questionA = randomUUID();
  const questionB = randomUUID();
  const otherQuestion = randomUUID();
  const session1 = randomUUID();
  const session2 = randomUUID();
  const nowIso = '2026-03-10T12:00:00.000Z';

  await wq.writeTransaction((db) => {
    for (const [id, slug] of [
      [courseId, 'analytics-course'],
      [otherCourseId, 'other-course'],
    ] as const) {
      db.prepare(
        `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
         VALUES (?, ?, ?, 'Medicine', '1.0.0', '/tmp', ?, ?)`,
      ).run(id, slug, slug, nowIso, nowIso);
    }

    const insertConcept = db.prepare(
      `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks,
                             confidence_bias, last_tested_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 0.0, ?, ?, ?)`,
    );
    insertConcept.run(conceptA, `a.${conceptA}`, 'Frank-Starling', 'Cardiology', 4, nowIso, nowIso, nowIso);
    insertConcept.run(conceptB, `b.${conceptB}`, 'Action Potential', 'Electrophysiology', 2, nowIso, nowIso, nowIso);
    insertConcept.run(conceptC, `c.${conceptC}`, 'Renal Clearance', 'Nephrology', 1, nowIso, nowIso, nowIso);
    insertConcept.run(otherConcept, `o.${otherConcept}`, 'Other Concept', 'Other', 3, nowIso, nowIso, nowIso);

    const insertQuestion = db.prepare(
      `INSERT INTO question_bank (id, course_id, concept_id, kind, stem, options_json,
                                  correct_answer, explanation, verification_status, solver_verified)
       VALUES (?, ?, ?, ?, ?, '["A","B"]', 'A', 'Because A', 'human_confirmed', 0)`,
    );
    insertQuestion.run(questionA, courseId, conceptA, 'mcq', 'Stem A');
    insertQuestion.run(questionB, courseId, conceptB, 'short_answer', 'Stem B');
    insertQuestion.run(otherQuestion, otherCourseId, otherConcept, 'mcq', 'Stem other');

    const insertCard = db.prepare(
      `INSERT INTO fsrs_cards (id, course_id, concept_id, question_id, card_type, state, due_at,
                               stability, difficulty, elapsed_days, scheduled_days, reps, lapses,
                               last_review_at, suspended)
       VALUES (?, ?, ?, ?, ?, 2, ?, ?, 5.0, 1, 5, 2, ?, ?, 0)`,
    );
    insertCard.run(cardA, courseId, conceptA, questionA, 'mcq', nowIso, 40, 0, nowIso);
    insertCard.run(cardB, courseId, conceptB, questionB, 'dynamic_recall', nowIso, 3, 3, nowIso);
    insertCard.run(otherCard, otherCourseId, otherConcept, otherQuestion, 'mcq', nowIso, 10, 0, nowIso);

    db.prepare(
      `INSERT INTO study_sessions (id, course_id, mode, started_at, ended_at)
       VALUES (?, ?, 'review_strengthen', ?, ?)`,
    ).run(session1, courseId, '2026-03-10T09:00:00.000Z', '2026-03-10T09:30:00.000Z');
    db.prepare(
      `INSERT INTO study_sessions (id, course_id, mode, started_at, ended_at)
       VALUES (?, ?, 'socratic_exam', ?, ?)`,
    ).run(session2, courseId, '2026-03-10T13:00:00.000Z', '2026-03-10T13:15:00.000Z');

    const insertReview = db.prepare(
      `INSERT INTO review_logs (id, card_id, session_id, rating, source_event, stated_confidence,
                                was_correct, response_ms, state_before, stability_before, difficulty_before,
                                scheduled_days_after, reviewed_at, retrieval_mode)
       VALUES (?, ?, ?, 3, 'fsrs_review', ?, ?, ?, 2, ?, 5.0, ?, ?, ?)`,
    );

    const rows: SeededReviewInput[] = [
      {
        cardId: cardA,
        sessionId: session1,
        wasCorrect: 1,
        statedConfidence: 0.9,
        responseMs: 4000,
        reviewedAt: '2026-03-10T10:00:00.000Z',
        stabilityBefore: 20,
        scheduledDaysAfter: 30,
        retrievalMode: 'standard',
      },
      {
        cardId: cardA,
        sessionId: session1,
        wasCorrect: 1,
        statedConfidence: 0.9,
        responseMs: 5000,
        reviewedAt: '2026-03-10T10:05:00.000Z',
        stabilityBefore: 25,
        scheduledDaysAfter: 35,
        retrievalMode: 'standard',
      },
      {
        cardId: cardB,
        sessionId: session2,
        wasCorrect: 0,
        statedConfidence: 0.9,
        responseMs: 15000,
        reviewedAt: '2026-03-10T14:00:00.000Z',
        stabilityBefore: 3,
        scheduledDaysAfter: 1,
        retrievalMode: 'elaborated_why_apply',
      },
      {
        cardId: cardB,
        sessionId: session2,
        wasCorrect: 0,
        statedConfidence: 0.5,
        responseMs: 20000,
        reviewedAt: '2026-03-10T21:00:00.000Z',
        stabilityBefore: 2,
        scheduledDaysAfter: 1,
        retrievalMode: 'elaborated_why_apply',
      },
    ];
    for (const row of rows) {
      insertReview.run(
        row.id ?? randomUUID(),
        row.cardId,
        row.sessionId ?? null,
        row.statedConfidence ?? null,
        row.wasCorrect,
        row.responseMs ?? null,
        row.stabilityBefore ?? 1,
        row.scheduledDaysAfter ?? 1,
        row.reviewedAt,
        row.retrievalMode ?? 'standard',
      );
    }

    // Review from another course to verify courseId filtering
    insertReview.run(
      randomUUID(),
      otherCard,
      null,
      0.95,
      1,
      2000,
      10,
      15,
      '2026-03-10T08:30:00.000Z',
      'standard',
    );
  });

  return { courseId };
}

describe('Wave 2 — #9 Learning Patterns Analyzer', () => {
  it('computes deterministic overview, errors, calibration, modality ROI, time-of-day and domains', async () => {
    const { dataDir, dbPath } = setupDataDir();
    const wq = new SingleWriterQueue(dbPath);
    const { courseId } = await seedAnalyticsDb(wq);
    const db = new Database(dbPath);

    const report = analyzeLearningPatterns(db, {
      courseId,
      now: new Date('2026-03-11T00:00:00.000Z'),
    });

    expect(report.overview.totalReviews).toBe(4);
    expect(report.overview.uniqueConceptsReviewed).toBe(2);
    expect(report.overview.overallAccuracyPct).toBe(50);
    expect(report.overview.meanResponseMs).toBe(11000);
    expect(report.overview.medianStabilityDays).toBe(21.5);
    expect(report.overview.activeSessionsCount).toBe(2);
    expect(report.overview.totalStudyMinutes).toBe(45);

    expect(report.fsrsStabilityDistribution.map((b) => b.bucket)).toEqual([
      '<1d',
      '1-7d',
      '7-30d',
      '30-90d',
      '>90d',
    ]);
    const b1to7 = report.fsrsStabilityDistribution.find((b) => b.bucket === '1-7d')!;
    expect(b1to7.cardCount).toBe(1);
    const b30to90 = report.fsrsStabilityDistribution.find((b) => b.bucket === '30-90d')!;
    expect(b30to90.cardCount).toBe(1);
    expect(b30to90.averageRetrievability).toBeGreaterThan(0.9);

    expect(report.errorBreakdown.totalMisses).toBe(2);
    expect(report.errorBreakdown.highConfidenceMisses).toBe(1);
    expect(report.errorBreakdown.repeatLapseConcepts).toHaveLength(1);
    expect(report.errorBreakdown.repeatLapseConcepts[0]!.title).toBe('Action Potential');
    expect(report.errorBreakdown.repeatLapseConcepts[0]!.lapses).toBe(3);
    expect(report.errorBreakdown.byQuestionKind).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'mcq', attempts: 2, accuracyPct: 100 }),
        expect.objectContaining({ kind: 'short_answer', attempts: 2, accuracyPct: 0 }),
      ]),
    );

    expect(report.confidenceCalibration.totalSamples).toBe(4);
    expect(report.confidenceCalibration.meanPredictedPct).toBe(80);
    expect(report.confidenceCalibration.meanActualPct).toBe(50);
    expect(report.confidenceCalibration.biasPct).toBe(30);
    expect(report.confidenceCalibration.buckets.reduce((sum, b) => sum + b.count, 0)).toBe(4);

    const modalities = report.modalityRoi.map((m) => m.modality);
    expect(modalities).toContain('mcq');
    expect(modalities).toContain('elaborated_why_apply');
    const mcqRoi = report.modalityRoi.find((m) => m.modality === 'mcq')!;
    const elaboratedRoi = report.modalityRoi.find((m) => m.modality === 'elaborated_why_apply')!;
    expect(mcqRoi.accuracyPct).toBe(100);
    expect(mcqRoi.roiScore).toBeGreaterThan(elaboratedRoi.roiScore);

    expect(report.timeOfDayRetention).toHaveLength(6);
    expect(report.timeOfDayRetention.find((b) => b.bucket === '08-12')!.attempts).toBe(2);
    expect(report.timeOfDayRetention.find((b) => b.bucket === '12-16')!.attempts).toBe(1);
    expect(report.timeOfDayRetention.find((b) => b.bucket === '20-24')!.attempts).toBe(1);
    expect(report.peakStudyBucket).toBe('08-12');

    const domains = report.domainBreakdown;
    expect(domains.find((d) => d.domain === 'Cardiology')!.accuracyPct).toBe(100);
    expect(domains.find((d) => d.domain === 'Electrophysiology')!.accuracyPct).toBe(0);
    expect(domains.find((d) => d.domain === 'Cardiology')!.conceptsCount).toBe(1);

    expect(report.actionableInsights.length).toBeGreaterThanOrEqual(4);
    expect(report.actionableInsights.join(' ')).toMatch(/Peak retention window/i);
    expect(report.actionableInsights.join(' ')).toMatch(/Overconfidence/i);
    expect(report.actionableInsights.join(' ')).toMatch(/Highest-ROI/i);

    // No course filter includes the other course's review
    const allReport = analyzeLearningPatterns(db, { now: new Date('2026-03-11T00:00:00.000Z') });
    expect(allReport.overview.totalReviews).toBe(5);

    const summary = buildLearnerProfileSummary(report, null);
    expect(summary.recommendedChunkSize).toBe(3);
    expect(summary.preferredEntryModality).toBe('mcq');
    expect(summary.calibrationTendency).toBe('overconfident');
    expect(summary.peakStudyWindow).toBe('08-12');
    expect(summary.observedReviewCount).toBe(4);
    expect(summary.weakDomains).toContain('Electrophysiology');
    expect(summary.weakModalities).toContain('elaborated_why_apply');

    const exported = exportLearnerProfileSummary(dataDir, summary);
    expect(exported.path).toBe(path.join(dataDir, 'private', 'learner-profile-summary.json'));
    expect(fs.existsSync(exported.path)).toBe(true);
    expect(JSON.parse(fs.readFileSync(exported.path, 'utf8')).observedReviewCount).toBe(4);
    if (process.platform !== 'win32') {
      expect(fs.statSync(exported.path).mode & 0o777).toBe(0o600);
    }

    db.close();
    await wq.close();
  });
});

describe('Wave 2 — #10 Cognitive Profile & Psychiatric IQ Import', () => {
  it('extracts psychometric indices and subtests from raw WAIS-IV text and detects asymmetries', () => {
    const reportText = `
      WAIS-IV Neuropsychological Evaluation
      Evaluated on 2026-02-14

      Full Scale IQ (FSIQ) = 128
      Verbal Comprehension Index: 124
      FRI: 132
      PRI: 130
      VSI 126
      Working Memory Index (WMI): 108
      Processing Speed Index (PSI): 98

      Subtests:
      Digit Span: 9
      Matrix Reasoning 14
      Similarities = 15
      Coding: 8
      Symbol Search 9
      Block Design: 13
    `;
    const doc = parsePsychiatricIqReport(reportText);
    expect(doc.schemaVersion).toBe(1);
    expect(doc.sourceInstrument).toMatch(/WAIS-IV/);
    expect(doc.evaluatedAt).toContain('2026-02-14');
    expect(doc.indices).toEqual({
      fsiq: 128,
      vci: 124,
      fri: 132,
      pri: 130,
      vsi: 126,
      wmi: 108,
      psi: 98,
    });
    expect(doc.subtests['Digit Span']).toBe(9);
    expect(doc.subtests['Matrix Reasoning']).toBe(14);
    expect(doc.subtests['Similarities']).toBe(15);
    expect(doc.subtests['Coding']).toBe(8);
    expect(doc.subtests['Symbol Search']).toBe(9);
    expect(doc.subtests['Block Design']).toBe(13);
    expect(doc.ignoredVarkWarning).toBe(false);
    expect(doc.asymmetries.length).toBeGreaterThanOrEqual(2);
    expect(doc.asymmetries.join(' ')).toMatch(/WMI/);
    expect(doc.asymmetries.join(' ')).toMatch(/PSI/);
  });

  it('strips and rejects VARK labels from text and structured objects', () => {
    const textDoc = parsePsychiatricIqReport(`
      VARK assessment says this patient is a visual learner and kinesthetic learner.
      WAIS-V FSIQ: 122, WMI: 100, PSI: 95.
      Clinical notes: Visual learner; use auditory learner strategies. FSIQ 122.
    `);
    expect(textDoc.ignoredVarkWarning).toBe(true);
    expect(textDoc.indices.fsiq).toBe(122);
    expect(JSON.stringify(textDoc)).not.toMatch(/visual learner|auditory learner|kinesthetic|"vark"/i);
    expect(textDoc).not.toHaveProperty('vark');
    expect(textDoc).not.toHaveProperty('learningStyle');

    const objectDoc = parsePsychiatricIqReport({
      sourceInstrument: 'WAIS-IV',
      vark: 'visual',
      learningStyle: 'auditory learner',
      clinicalNotes: 'Patient is a visual learner and kinesthetic.',
      indices: { fsiq: 118, vci: 115, wmi: 95, psi: 92 },
    });
    expect(objectDoc.ignoredVarkWarning).toBe(true);
    expect(objectDoc.indices).toEqual({ fsiq: 118, vci: 115, wmi: 95, psi: 92 });
    expect(JSON.stringify(objectDoc)).not.toMatch(/visual learner|auditory learner|kinesthetic|"vark"/i);
  });

  it('validates psychometric range and persists strictly to private/cognitive_profile.json', () => {
    expect(() => parsePsychiatricIqReport({ fsiq: 200 })).toThrow(/INVALID_PSYCHOMETRIC_INDEX/);
    expect(() => parsePsychiatricIqReport({ wmi: 39 })).toThrow(/INVALID_PSYCHOMETRIC_INDEX/);
    expect(() => parsePsychiatricIqReport({ psi: Number.NaN })).toThrow(/INVALID_PSYCHOMETRIC_INDEX/);

    const dataDir = makeTempDir();
    const profile = parsePsychiatricIqReport({
      sourceInstrument: 'WAIS-IV',
      indices: { fsiq: 128, vci: 124, fri: 132, wmi: 108, psi: 98 },
      subtests: { 'Digit Span': 9 },
    });
    const saved = saveCognitiveProfile(dataDir, profile);
    expect(saved.path).toBe(path.join(dataDir, 'private', 'cognitive_profile.json'));
    expect(fs.existsSync(saved.path)).toBe(true);
    if (process.platform !== 'win32') {
      expect(fs.statSync(saved.path).mode & 0o777).toBe(0o600);
    }
    const loaded = loadCognitiveProfile(dataDir);
    expect(loaded).not.toBeNull();
    expect(loaded!.indices.fsiq).toBe(128);
    expect(loaded!.subtests['Digit Span']).toBe(9);
    expect(deleteCognitiveProfile(dataDir)).toEqual({ deleted: true });
    expect(deleteCognitiveProfile(dataDir)).toEqual({ deleted: false });
    expect(loadCognitiveProfile(dataDir)).toBeNull();
  });

  it('computes Day-1 psychometric priors and progressively blends observed behavior', () => {
    const profile = parsePsychiatricIqReport({
      sourceInstrument: 'WAIS-IV',
      indices: { fsiq: 128, vci: 104, fri: 132, wmi: 85, psi: 88 },
    });
    const prior = computeAdaptiveLearningProfile({
      cognitiveProfile: profile,
      patterns: null,
    });
    expect(prior.priorWeight).toBe(1);
    expect(prior.observedWeight).toBe(0);
    expect(prior.observedReviews).toBe(0);
    expect(prior.maxNovelElementsPerChunk).toBe(2);
    expect(prior.workedExampleStepGranularity).toBe('fine');
    expect(prior.hintDelaySeconds).toBe(25);
    expect(prior.suppressSpeedPenalties).toBe(true);
    expect(prior.entryModalityRamp).toBe('concrete_visual_first');
    expect(prior.varkRejected).toBe(true);
    expect(prior.rationale.length).toBeGreaterThan(0);
    expect(prior.rationale.join(' ')).toMatch(/VARK/i);

    const verbalProfile = parsePsychiatricIqReport({
      indices: { vci: 132, fri: 108, wmi: 108, psi: 125 },
    });
    const verbalPrior = computeAdaptiveLearningProfile({
      cognitiveProfile: verbalProfile,
      patterns: null,
    });
    expect(verbalPrior.maxNovelElementsPerChunk).toBe(4);
    expect(verbalPrior.workedExampleStepGranularity).toBe('standard');
    expect(verbalPrior.hintDelaySeconds).toBe(10);
    expect(verbalPrior.suppressSpeedPenalties).toBe(false);
    expect(verbalPrior.entryModalityRamp).toBe('verbal_definition_first');

    const empty = computeAdaptiveLearningProfile({ cognitiveProfile: null, patterns: null });
    expect(empty.priorWeight).toBe(0);
    expect(empty.observedWeight).toBe(0);
    expect(empty.maxNovelElementsPerChunk).toBe(4);

    const highCapacity = parsePsychiatricIqReport({
      indices: { fsiq: 150, vci: 140, fri: 150, wmi: 140, psi: 120 },
    });
    const adapted = computeAdaptiveLearningProfile({
      cognitiveProfile: highCapacity,
      patterns: null,
    });
    expect(adapted.maxNovelElementsPerChunk).toBe(5);
    expect(adapted.workedExampleStepGranularity).toBe('compact');

    // Construct a synthetic observed report with many slow, low-accuracy reviews.
    const patterns = analyzeLearningPatterns
      ? ({
          overview: {
            totalReviews: 120,
            uniqueConceptsReviewed: 10,
            overallAccuracyPct: 45,
            meanResponseMs: 22000,
            medianStabilityDays: 4,
            activeSessionsCount: 8,
            totalStudyMinutes: 200,
          },
          fsrsStabilityDistribution: [],
          errorBreakdown: {
            totalMisses: 66,
            highConfidenceMisses: 12,
            repeatLapseConcepts: [],
            byQuestionKind: [],
          },
          confidenceCalibration: {
            totalSamples: 100,
            meanPredictedPct: 75,
            meanActualPct: 45,
            biasPct: 30,
            buckets: [],
          },
          modalityRoi: [
            {
              modality: 'dynamic_recall',
              attempts: 80,
              accuracyPct: 55,
              avgStabilityGainDays: 3,
              avgResponseMs: 18000,
              roiScore: 15,
            },
            {
              modality: 'mcq',
              attempts: 40,
              accuracyPct: 30,
              avgStabilityGainDays: 1,
              avgResponseMs: 25000,
              roiScore: 3,
            },
          ],
          timeOfDayRetention: [],
          peakStudyBucket: '08-12',
          domainBreakdown: [],
          actionableInsights: [],
        } as unknown as ReturnType<typeof analyzeLearningPatterns>)
      : null;

    const blended = computeAdaptiveLearningProfile({
      cognitiveProfile: highCapacity,
      patterns,
    });
    expect(blended.priorWeight).toBeCloseTo(40 / 160, 4);
    expect(blended.observedWeight).toBeCloseTo(120 / 160, 4);
    expect(blended.observedReviews).toBe(120);
    expect(blended.maxNovelElementsPerChunk).toBeLessThan(5);
    expect(blended.hintDelaySeconds).toBeGreaterThanOrEqual(25);
    expect(blended.workedExampleStepGranularity).toBe('fine');
    expect(blended.suppressSpeedPenalties).toBe(true);
    expect(blended.entryModalityRamp).toBe('verbal_definition_first');
  });
});
