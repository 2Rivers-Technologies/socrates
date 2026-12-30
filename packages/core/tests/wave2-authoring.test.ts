import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderModelRef } from '@socrates/contracts';
import { ensureDataDirectories, runMigrations } from '../src/db/migrator.js';
import { SingleWriterQueue } from '../src/db/writer-queue.js';
import { ProviderRouter, SpendBudgetGate, type LlmAdapter, type LlmRequest } from '@socrates/providers';
import {
  applyTtmDraftEdits,
  compileTtmCourseDraft,
  publishTtmCourseDraftToDirectory,
  validateAndBreakDagCycles,
  type TtmEdge,
} from '../src/authoring/ttm-builder.js';
import {
  assertShareableCoursePrivacy,
  installCoursePackage,
} from '../src/courses/package-loader.js';
import {
  SYLLABUS_CSV_HEADERS,
  SYLLABUS_CSV_TEMPLATE,
  buildSyllabusConversionPrompt,
  importSyllabusIntoCourse,
  parseStandardSyllabusCsv,
} from '../src/importers/syllabus-importer.js';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'socrates-wave2-authoring-'): string {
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

async function setupDb(): Promise<{ wq: SingleWriterQueue; dataDir: string }> {
  const dataDir = makeTempDir();
  const { dbPath } = ensureDataDirectories(dataDir);
  runMigrations({ dataDir });
  const wq = new SingleWriterQueue(dbPath);
  return { wq, dataDir };
}

async function seedCourse(wq: SingleWriterQueue, courseId: string, slug = 'syllabus-course'): Promise<void> {
  const now = new Date().toISOString();
  await wq.writeTransaction((db) => {
    db.prepare(
      `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
       VALUES (?, ?, 'Syllabus Course', 'Medicine', '1.0.0', '/tmp/syllabus', ?, ?)`,
    ).run(courseId, slug, now, now);
  });
}

const SOURCE_ONE = `# Preload and Stroke Volume

Preload is the end-diastolic ventricular stretch before contraction. According to the Frank-Starling mechanism, increased preload increases stroke volume because actin and myosin overlap is optimized.

## Afterload

Afterload is the resistance the ventricle must overcome to eject blood. Increased afterload decreases stroke volume and raises myocardial oxygen demand.`;

const SOURCE_TWO = `# Glomerular Filtration

Glomerular filtration rate is proportional to net filtration pressure. The glomerulus filters plasma while restricting large proteins.`;

const ttmInput = {
  courseSlug: 'ttm-physiology',
  courseTitle: 'TTM Physiology Test Course',
  domain: 'Medicine',
  sources: [
    { id: 'src-cardio', title: 'Cardiac Physiology', kind: 'course_lesson' as const, rawText: SOURCE_ONE },
    { id: 'src-renal', title: 'Renal Notes', kind: 'user_note' as const, rawText: SOURCE_TWO },
  ],
};

describe('#18 TTM Course Authoring Studio — deterministic offline path', () => {
  it('compiles a complete, fully grounded draft offline with worked examples, DAG, questions and lessons', async () => {
    const draft = await compileTtmCourseDraft(ttmInput);

    expect(draft.generatedBy).toBe('deterministic_ttm');
    expect(draft.courseSlug).toBe('ttm-physiology');
    expect(draft.sources).toHaveLength(2);
    expect(draft.sources[0]!.sha256).toHaveLength(64);
    expect(draft.concepts.length).toBeGreaterThanOrEqual(3);

    const titles = draft.concepts.map((c) => c.title);
    expect(titles).toContain('Preload and Stroke Volume');
    expect(titles).toContain('Afterload');
    expect(titles).toContain('Glomerular Filtration');

    for (const concept of draft.concepts) {
      expect(concept.propositions.length).toBeGreaterThan(0);
      expect(concept.workedExample.problem.length).toBeGreaterThan(0);
      expect(concept.workedExample.steps.length).toBeGreaterThan(0);
      expect(concept.workedExample.finalAnswer.length).toBeGreaterThan(0);
      expect(concept.workedExample.fadedPrompt.length).toBeGreaterThan(0);
      for (const prop of concept.propositions) {
        expect(prop.verified).toBe(true);
        expect(prop.matchScore).toBeGreaterThanOrEqual(0.85);
        expect(prop.excerpt.length).toBeGreaterThan(0);
        expect(prop.locator).toMatch(/^line \d+$/);
        expect(prop.excerpt).not.toContain('...');
      }
    }

    expect(draft.edges.length).toBe(draft.concepts.length - 1);
    expect(draft.edges.every((e) => e.relation === 'requires')).toBe(true);
    expect(draft.stats.dagCyclesRemoved).toBe(0);

    expect(draft.questions.length).toBe(draft.stats.totalPropositions);
    for (const q of draft.questions) {
      expect(q.verified).toBe(true);
      expect(q.matchScore).toBeGreaterThanOrEqual(0.85);
      expect(q.options).toContain(q.correctAnswer);
      expect(q.options.length).toBeGreaterThanOrEqual(2);
      expect(new Set(q.options).size).toBe(q.options.length);
    }

    expect(draft.stats.verifiedPropositions).toBe(draft.stats.totalPropositions);
    expect(draft.stats.verifiedQuestions).toBe(draft.stats.totalQuestions);
    expect(draft.stats.rejectedUnverifiedCount).toBe(0);

    expect(draft.lessons.length).toBeGreaterThanOrEqual(1);
    for (const lesson of draft.lessons) {
      expect(lesson.markdown).toContain('---');
      expect(lesson.markdown).toContain(`lesson_uuid: ${lesson.lessonUuid}`);
      expect(lesson.markdown).toContain('concept_ids:');
      expect(lesson.markdown).toContain('### Worked Example');
      expect(lesson.markdown).toContain('**Faded Practice:**');
    }
  });

  it('honors mixed question format and learner-profile chunk sizing', async () => {
    const draft = await compileTtmCourseDraft({
      ...ttmInput,
      defaultQuestionFormat: 'mixed',
      learnerProfileSummary: {
        maxNovelElementsPerChunk: 1,
        entryModalityRamp: 'concrete visual first',
        weakModalities: ['symbolic notation'],
      },
    });
    expect(draft.defaultQuestionFormat).toBe('mixed');
    expect(draft.questions.some((q) => q.kind === 'short_answer')).toBe(true);
    expect(draft.questions.some((q) => q.kind === 'mcq')).toBe(true);
    expect(draft.lessons.length).toBe(draft.concepts.length);
    expect(draft.lessons[0]!.markdown).toContain('Learner Profile Note');
    expect(draft.lessons[0]!.markdown).toContain('concrete visual first');
  });

  it('publishes a course directory that passes privacy checks and installs cleanly', async () => {
    const draft = await compileTtmCourseDraft({
      ...ttmInput,
      sources: ttmInput.sources.map((s) => ({ ...s, openLicensed: true })),
    });
    const pkgDir = path.join(makeTempDir('socrates-ttm-pkg-'), 'ttm-physiology');
    const publishResult = publishTtmCourseDraftToDirectory(draft, pkgDir);

    expect(publishResult.manifestPath).toBe(path.join(path.resolve(pkgDir), 'course.json'));
    expect(() => assertShareableCoursePrivacy(pkgDir)).not.toThrow();
    expect(fs.existsSync(path.join(pkgDir, 'course.json'))).toBe(true);
    expect(fs.existsSync(path.join(pkgDir, 'graph.json'))).toBe(true);
    expect(fs.existsSync(path.join(pkgDir, 'sources', 'index.json'))).toBe(true);
    expect(fs.existsSync(path.join(pkgDir, 'questions', 'bank.jsonl'))).toBe(true);
    expect(fs.readdirSync(path.join(pkgDir, 'lessons')).length).toBe(draft.lessons.length);

    const { wq, dataDir } = await setupDb();
    try {
      const installed = await installCoursePackage(wq, dataDir, pkgDir);
      expect(installed.slug).toBe('ttm-physiology');
      expect(installed.importedConcepts).toBe(draft.concepts.length);
      expect(installed.importedQuestions).toBe(draft.questions.length);
      expect(installed.importedLessons).toBe(draft.lessons.length);

      const counts = wq.read((db) => {
        const verifiedProps = db
          .prepare(
            `SELECT COUNT(*) AS n FROM propositions WHERE verification_status = 'verified_source' AND deprecated_at IS NULL`,
          )
          .get() as { n: number };
        const verifiedQuestions = db
          .prepare(
            `SELECT COUNT(*) AS n FROM question_bank WHERE verification_status = 'verified_source' AND deprecated_at IS NULL`,
          )
          .get() as { n: number };
        const cards = db
          .prepare(`SELECT COUNT(*) AS n FROM fsrs_cards WHERE suspended = 0`)
          .get() as { n: number };
        return { verifiedProps: verifiedProps.n, verifiedQuestions: verifiedQuestions.n, cards: cards.n };
      });
      expect(counts.verifiedProps).toBe(draft.stats.totalPropositions);
      expect(counts.verifiedQuestions).toBe(draft.stats.totalQuestions);
      expect(counts.cards).toBeGreaterThan(0);
    } finally {
      await wq.close();
    }
  });
});

describe('#18 TTM Course Authoring Studio — LLM path & grounding enforcement', () => {
  it('uses ProviderRouter LLM output, enforces grounding, aligns/retries spans, and breaks cycles', async () => {
    const captured: LlmRequest[] = [];
    const mockAdapter: LlmAdapter = {
      providerId: 'opencode_go',
      async complete(req) {
        captured.push(req);
        return {
          providerId: 'opencode_go',
          modelId: req.modelId,
          text: JSON.stringify({
            concepts: [
              {
                title: 'Preload',
                slug: 'preload',
                summary: 'Preload determines ventricular stretch.',
                targetLevel: 4,
                workedExample: {
                  problem: 'Predict stroke volume when preload rises.',
                  steps: ['Identify end-diastolic stretch.', 'Apply Frank-Starling.'],
                  finalAnswer: 'Stroke volume increases.',
                  fadedPrompt: 'Fill in the Frank-Starling link: [blank].',
                },
                propositions: [
                  {
                    kind: 'fact',
                    statement: 'Increased preload increases stroke volume.',
                    sourceId: 'src-cardio',
                    locator: 'p. 4',
                    excerpt: 'increased preload increases stroke volume because actin and myosin overlap is optimized',
                  },
                  {
                    kind: 'fact',
                    statement: 'Unicorns regulate preload in zero gravity.',
                    sourceId: 'src-cardio',
                    excerpt: 'Zyzzyva quokka xylophone flibbertigibbet.',
                  },
                ],
              },
              {
                title: 'Afterload',
                slug: 'afterload',
                propositions: [
                  {
                    kind: 'fact',
                    statement: 'Increased afterload decreases stroke volume.',
                    sourceId: 'src-cardio',
                    excerpt: 'Increased afterload decreases stroke volume',
                  },
                ],
              },
            ],
            edges: [
              { fromConceptId: 'concept-2', toConceptId: 'concept-1', relation: 'requires', weight: 1 },
              { fromConceptId: 'concept-1', toConceptId: 'concept-2', relation: 'requires', weight: 1 },
              { fromConceptId: 'concept-1', toConceptId: 'concept-2', relation: 'related', weight: 0.5 },
            ],
            questions: [
              {
                conceptId: 'concept-1',
                kind: 'mcq',
                stem: 'What happens to stroke volume when preload increases?',
                options: ['It increases', 'It decreases', 'It stays identical'],
                correctAnswer: 'It increases',
                explanation: 'Frank-Starling mechanism.',
                sourceId: 'src-cardio',
                sourceExcerpt: 'increased preload increases stroke volume',
              },
              {
                conceptId: 'concept-2',
                kind: 'mcq',
                stem: 'What happens to stroke volume when afterload increases?',
                options: ['It increases', 'It decreases', 'It stays identical'],
                correctAnswer: 'It decreases',
                explanation: 'Higher resistance reduces ejection.',
                sourceId: 'src-cardio',
                sourceExcerpt: 'Completely fabricated excerpt not found anywhere.',
              },
            ],
          }),
        };
      },
    };

    const router = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 5 }),
      getApiKey: () => 'test-key',
      adapters: { opencode_go: mockAdapter },
    });
    const primaryModel: ProviderModelRef = {
      providerId: 'opencode_go',
      modelId: 'deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash (OpenCode Go)',
      burnTier: 'green',
    };

    const draft = await compileTtmCourseDraft({
      ...ttmInput,
      primaryModel,
      router,
    });

    expect(captured).toHaveLength(1);
    expect(draft.generatedBy).toBe('llm_ttm');
    expect(draft.concepts).toHaveLength(2);
    expect(draft.concepts[0]!.title).toBe('Preload');
    expect(draft.concepts[0]!.workedExample.fadedPrompt).toContain('[blank]');

    // First excerpt is a contiguous span (normalized) -> verified.
    const preloadProp = draft.concepts[0]!.propositions[0]!;
    expect(preloadProp.verified).toBe(true);
    expect(preloadProp.matchScore).toBeGreaterThanOrEqual(0.85);

    // Fabricated excerpt cannot be verified -> never fabricated as true.
    const fabricatedProp = draft.concepts[0]!.propositions[1]!;
    expect(fabricatedProp.verified).toBe(false);
    expect(fabricatedProp.matchScore).toBeLessThan(0.85);

    // Cycle broken deterministically; non-requires relation preserved.
    expect(draft.stats.dagCyclesRemoved).toBe(1);
    const requiresEdges = draft.edges.filter((e) => e.relation === 'requires');
    expect(requiresEdges).toHaveLength(1);
    expect(draft.edges.some((e) => e.relation === 'related')).toBe(true);

    // Question with fabricated excerpt is marked unverified; valid one verified.
    expect(draft.questions.find((q) => q.stem.includes('preload increases'))?.verified).toBe(
      true,
    );
    const badQuestion = draft.questions.find((q) => q.stem.includes('afterload increases'));
    expect(badQuestion?.verified).toBe(false);
    expect(draft.questions.find((q) => q.stem.includes('afterload increases'))?.sourceExcerpt).toBe(
      'Completely fabricated excerpt not found anywhere.',
    );

    expect(draft.stats.rejectedUnverifiedCount).toBe(2);
  });

  it('falls back to deterministic_ttm when router is offline and never calls adapters', async () => {
    let called = 0;
    const adapter: LlmAdapter = {
      providerId: 'opencode_go',
      async complete() {
        called += 1;
        throw new Error('should not be called in offline mode');
      },
    };
    const router = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 5 }),
      getApiKey: () => 'test-key',
      adapters: { opencode_go: adapter },
      offlineMode: true,
    });
    const draft = await compileTtmCourseDraft({ ...ttmInput, router });
    expect(called).toBe(0);
    expect(draft.generatedBy).toBe('deterministic_ttm');
    expect(draft.stats.verifiedPropositions).toBeGreaterThan(0);
  });

  it('falls back to deterministic_ttm if LLM returns invalid/empty data', async () => {
    const adapter: LlmAdapter = {
      providerId: 'opencode_go',
      async complete() {
        return {
          providerId: 'opencode_go',
          modelId: 'deepseek-v4.1-flash',
          text: JSON.stringify({ concepts: [] }),
        };
      },
    };
    const router = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 5 }),
      getApiKey: () => 'test-key',
      adapters: { opencode_go: adapter },
    });
    const draft = await compileTtmCourseDraft({ ...ttmInput, router });
    expect(draft.generatedBy).toBe('deterministic_ttm');
    expect(draft.concepts.length).toBeGreaterThan(0);
  });
});

describe('#18 TTM human edits & DAG validation', () => {
  it('breaks requires cycles deterministically while preserving other relations', () => {
    const edges: TtmEdge[] = [
      { fromConceptId: 'a', toConceptId: 'b', relation: 'requires', weight: 1 },
      { fromConceptId: 'b', toConceptId: 'c', relation: 'requires', weight: 1 },
      { fromConceptId: 'c', toConceptId: 'a', relation: 'requires', weight: 1 },
      { fromConceptId: 'a', toConceptId: 'a', relation: 'requires', weight: 1 },
      { fromConceptId: 'a', toConceptId: 'c', relation: 'related', weight: 1 },
    ];
    const cleaned = validateAndBreakDagCycles(edges);
    expect(cleaned).toHaveLength(3);
    expect(cleaned.removedCount).toBe(2);
    expect(cleaned.cyclesRemoved).toBe(2);
    expect(cleaned.edges).toBe(cleaned);
    expect(cleaned.filter((e) => e.relation === 'requires')).toHaveLength(2);
    expect(cleaned.some((e) => e.relation === 'related')).toBe(true);
  });

  it('applies concept/proposition/question/edge edits and re-verifies spans + acyclicity', async () => {
    const draft = await compileTtmCourseDraft(ttmInput);
    const concept = draft.concepts[0]!;
    const prop = concept.propositions[0]!;
    const question = draft.questions[0]!;
    const otherConcept = draft.concepts[1]!;

    const edited = applyTtmDraftEdits(draft, {
      courseTitle: 'Edited TTM Course',
      concepts: [{ id: concept.id, title: 'Preload Mechanics' }],
      propositions: [
        { id: prop.id, excerpt: 'Zyzzyva quokka xylophone flibbertigibbet.' },
      ],
      questions: [{ id: question.id, stem: 'Human-edited stem about preload?' }],
      edges: [
        {
          fromConceptId: concept.id,
          toConceptId: otherConcept.id,
          relation: 'requires',
          weight: 1,
        },
        {
          fromConceptId: otherConcept.id,
          toConceptId: concept.id,
          relation: 'requires',
          weight: 1,
        },
      ],
    });

    expect(edited.courseTitle).toBe('Edited TTM Course');
    expect(edited.concepts[0]!.title).toBe('Preload Mechanics');
    expect(edited.concepts[0]!.propositions[0]!.verified).toBe(false);
    expect(edited.concepts[0]!.propositions[0]!.matchScore).toBeLessThan(0.85);
    expect(edited.questions[0]!.stem).toBe('Human-edited stem about preload?');
    expect(edited.edges.filter((e) => e.relation === 'requires')).toHaveLength(1);
    expect(edited.stats.dagCyclesRemoved).toBe(1);
    expect(edited.stats.rejectedUnverifiedCount).toBeGreaterThanOrEqual(1);
    expect(edited.stats.verifiedPropositions).toBeLessThan(edited.stats.totalPropositions);
    expect(edited.lessons.some((l) => l.markdown.includes('Preload Mechanics'))).toBe(true);

    // Original draft is not mutated by edits.
    expect(draft.courseTitle).toBe('TTM Physiology Test Course');
    expect(draft.concepts[0]!.title).toBe(concept.title);
    expect(draft.concepts[0]!.propositions[0]!.verified).toBe(true);
  });
});

describe('#20b standardized syllabus CSV importer + copyable web-AI prompt', () => {
  it('exposes exact standardized headers and a parseable template', () => {
    expect(SYLLABUS_CSV_HEADERS).toEqual([
      'week',
      'date',
      'topic',
      'subtopics',
      'exam_weight',
      'hours_estimate',
      'reading_ref',
      'notes',
    ]);
    const parsed = parseStandardSyllabusCsv(SYLLABUS_CSV_TEMPLATE);
    expect(parsed.errors).toEqual([]);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]!.week).toBe(1);
    expect(parsed.entries[0]!.topic).toBe('Cell Membrane Transport');
    expect(parsed.entries[0]!.subtopics).toEqual([
      'Diffusion',
      'Osmosis',
      'Active Transport',
    ]);
    expect(parsed.entries[0]!.readingRef).toBe('Textbook ch. 1');
    expect(parsed.totalHours).toBe(7.5);
    expect(parsed.totalExamWeight).toBe(13);
    expect(parsed.detectedExamDate).toBeNull();
  });

  it('builds a crisp 1-click copyable conversion prompt including options', () => {
    const prompt = buildSyllabusConversionPrompt({
      courseTitle: 'MIR Cardiology',
      examDate: '2026-06-15',
      extraContext: 'Include weekly ECG labs.',
    });
    expect(prompt).toContain(SYLLABUS_CSV_HEADERS.join(','));
    expect(prompt).toContain('YYYY-MM-DD');
    expect(prompt).toContain('""');
    expect(prompt).toContain('MIR Cardiology');
    expect(prompt).toContain('2026-06-15');
    expect(prompt).toContain('Include weekly ECG labs.');
    expect(prompt).toContain('ONLY raw CSV');
    expect(prompt.toLowerCase()).toContain('semicolon');
  });

  it('parses RFC-4180 CSV with BOM, CRLF, quoted commas, escaped quotes, and detects exam date', () => {
    const csv =
      '\uFEFFweek,date,topic,subtopics,exam_weight,hours_estimate,reading_ref,notes\r\n' +
      '1,2026-01-05,"Topic, with comma","A; B|C",10,2.5,"Read ""Ch 1""","note, here"\r\n' +
      '15,2026-01-20,Final Exam,,40,5,,Final comprehensive\r\n';
    const parsed = parseStandardSyllabusCsv(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.entries).toHaveLength(2);
    const first = parsed.entries[0]!;
    expect(first.topic).toBe('Topic, with comma');
    expect(first.subtopics).toEqual(['A', 'B', 'C']);
    expect(first.examWeight).toBe(10);
    expect(first.hoursEstimate).toBe(2.5);
    expect(first.readingRef).toBe('Read "Ch 1"');
    expect(first.notes).toBe('note, here');
    expect(first.date).toBe('2026-01-05');
    expect(parsed.entries[1]!.week).toBe(15);
    expect(parsed.entries[1]!.date).toBe('2026-01-20');
    expect(parsed.totalHours).toBe(7.5);
    expect(parsed.totalExamWeight).toBe(50);
    expect(parsed.detectedExamDate).toBe('2026-01-20');
  });

  it('reports structured errors for missing headers and invalid row values', () => {
    const missing = parseStandardSyllabusCsv('date,hours_estimate\n2026-01-01,3');
    expect(missing.entries).toEqual([]);
    expect(missing.errors.length).toBeGreaterThan(0);
    expect(missing.errors[0]!.line).toBe(1);
    expect(missing.errors.some((e) => e.message.includes('week'))).toBe(true);
    expect(missing.errors.some((e) => e.message.includes('topic'))).toBe(true);

    const csv =
      'week,date,topic,subtopics,exam_weight,hours_estimate,reading_ref,notes\n' +
      '1,2026-02-30,Good Row,A;B,10,2,,\n' +
      '2,2026-03-01,Bad Weight,A,150,2,,\n' +
      '3,2026-03-08,Bad Hours,A,10,0,,\n' +
      '4,not-a-date,Bad Date,A,10,2,,\n' +
      '5,2026-03-22,,,,,,\n';
    const parsed = parseStandardSyllabusCsv(csv);
    expect(parsed.entries).toHaveLength(0);
    expect(parsed.errors.some((e) => e.message.includes('Invalid date'))).toBe(true);
    expect(parsed.errors.some((e) => e.message.includes('exam_weight'))).toBe(true);
    expect(parsed.errors.some((e) => e.message.includes('hours_estimate'))).toBe(true);
    expect(parsed.errors.some((e) => e.line === 2)).toBe(true);
  });

  it('imports syllabus into a course: persists searchable user_note source & upserts exam_targets', async () => {
    const { wq } = await setupDb();
    try {
      const courseId = 'course-syllabus-1';
      await seedCourse(wq, courseId);
      const csv =
        'week,date,topic,subtopics,exam_weight,hours_estimate,reading_ref,notes\n' +
        '1,2026-09-14,Cell Membrane Transport,Diffusion; Osmosis,5,3.5,Textbook ch. 1,Read before lab\n' +
        '2,2026-09-21,Action Potentials,Resting potential|Ion channels,8,4.0,Textbook ch. 2,\n' +
        '15,2026-12-15,Final Exam,Comprehensive,40,6.0,,Cumulative\n';

      const result = await importSyllabusIntoCourse(wq, {
        courseId,
        csvText: csv,
        examTitle: 'MIR Final Exam',
      });
      expect(result.entries).toHaveLength(3);
      expect(result.totalHours).toBe(13.5);
      expect(result.totalExamWeight).toBe(53);
      expect(result.detectedExamDate).toBe('2026-12-15');
      expect(result.examTargetId).toBeTruthy();

      const stored = wq.read((db) => {
        const source = db
          .prepare('SELECT id, course_id, kind, title, metadata_json FROM sources WHERE id = ?')
          .get(result.sourceId) as
          | { id: string; course_id: string; kind: string; title: string; metadata_json: string }
          | undefined;
        const targets = db
          .prepare('SELECT id, title, exam_date, target_retention, daily_new_cap FROM exam_targets WHERE course_id = ?')
          .all(courseId) as Array<{
          id: string;
          title: string;
          exam_date: string;
          target_retention: number;
          daily_new_cap: number;
        }>;
        return { source, targets };
      });

      expect(stored.source).toBeDefined();
      expect(stored.source!.course_id).toBe(courseId);
      expect(stored.source!.kind).toBe('user_note');
      const meta = JSON.parse(stored.source!.metadata_json);
      expect(meta.type).toBe('syllabus_schedule');
      expect(meta.entries).toHaveLength(3);
      expect(meta.entries[0].subtopics).toEqual(['Diffusion', 'Osmosis']);
      expect(meta.totalHours).toBe(13.5);
      expect(meta.examDate).toBe('2026-12-15');

      expect(stored.targets).toHaveLength(1);
      expect(stored.targets[0]!.title).toBe('MIR Final Exam');
      expect(stored.targets[0]!.exam_date).toBe('2026-12-15');
      expect(stored.targets[0]!.target_retention).toBeCloseTo(0.93, 5);
      expect(stored.targets[0]!.daily_new_cap).toBe(25);

      // Re-importing upserts instead of duplicating exam targets.
      const second = await importSyllabusIntoCourse(wq, {
        courseId,
        csvText: csv,
        examTitle: 'MIR Final Exam',
      });
      const targetCount = wq.read((db) => {
        const row = db
          .prepare('SELECT COUNT(*) AS n FROM exam_targets WHERE course_id = ?')
          .get(courseId) as { n: number };
        return row.n;
      });
      expect(targetCount).toBe(1);
      expect(second.examTargetId).toBe(result.examTargetId);

      // Explicit examDate works even when CSV has no exam row.
      const third = await importSyllabusIntoCourse(wq, {
        courseId,
        csvText:
          'week,date,topic,subtopics,exam_weight,hours_estimate,reading_ref,notes\n' +
          '1,2026-09-14,Intro,Basics,0,2,,\n',
        examDate: '2026-10-01',
        examTitle: 'Midterm',
      });
      expect(third.detectedExamDate).toBeNull();
      expect(third.examDate).toBe('2026-10-01');
      expect(third.examTargetId).toBeTruthy();
    } finally {
      await wq.close();
    }
  });

  it('throws when CSV is invalid or has no entries', async () => {
    const { wq } = await setupDb();
    try {
      const courseId = 'course-syllabus-2';
      await seedCourse(wq, courseId, 'syllabus-course-2');
      await expect(
        importSyllabusIntoCourse(wq, {
          courseId,
          csvText: 'not,the,right,headers\n1,2,3,4',
        }),
      ).rejects.toThrow(/SYLLABUS_CSV_INVALID/);

      await expect(
        importSyllabusIntoCourse(wq, {
          courseId,
          csvText: SYLLABUS_CSV_HEADERS.join(','),
        }),
      ).rejects.toThrow(/SYLLABUS_CSV_EMPTY/);

      await expect(
        importSyllabusIntoCourse(wq, {
          courseId,
          csvText:
            'week,date,topic,subtopics,exam_weight,hours_estimate,reading_ref,notes\n' +
            '1,2026-09-14,Intro,Basics,0,2,,\n',
          examDate: 'not-a-date',
        }),
      ).rejects.toThrow(/SYLLABUS_INVALID_EXAM_DATE/);
    } finally {
      await wq.close();
    }
  });
});
