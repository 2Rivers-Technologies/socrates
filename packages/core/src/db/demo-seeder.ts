import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import type {
  ConceptSummary,
  CourseCardSummary,
  ExamTargetSummary,
} from '@socrates/contracts';
import { createEmptyCard } from 'ts-fsrs';
import { installCoursePackage } from '../courses/package-loader.js';
import { addCourseFile, listCourseFiles } from '../files/course-files.js';
import { SYLLABUS_CSV_TEMPLATE } from '../importers/syllabus-importer.js';
import type { SingleWriterQueue } from './writer-queue.js';

const STARTER_PACKS_DIR = fileURLToPath(new URL('../../starter-packs', import.meta.url));

export class CourseNotFoundError extends Error {
  readonly code = 'COURSE_NOT_FOUND';

  constructor(courseId: string) {
    super(`Course not found: ${courseId}`);
    this.name = 'CourseNotFoundError';
  }
}

interface StarterConceptSeed {
  slug: string;
  canonicalKey: string;
  title: string;
  targetLevel: number;
  propositions: Array<{
    kind: 'fact' | 'reasoning_chain' | 'misconception' | 'procedure';
    statement: string;
    correction?: string;
    locator: string;
    excerpt: string;
    matchScore: number;
  }>;
  questions: Array<{
    kind: 'mcq' | 'clinical_vignette' | 'short_answer';
    stem: string;
    options: string[];
    correctAnswer: string;
    explanation: string;
    locator: string;
    excerpt: string;
    matchScore: number;
  }>;
}

interface StarterCourseSeed {
  slug: string;
  title: string;
  domain: string;
  contentVersion: string;
  source: {
    kind: 'course_lesson' | 'official_key';
    title: string;
    uriOrPath: string;
  };
  examTarget?: {
    title: string;
    daysOut: number;
    targetRetention: number;
    dailyNewCap: number;
  };
  concepts: StarterConceptSeed[];
}

const STARTER_COURSES: Record<string, StarterCourseSeed> = {
  'mir-cardiology': {
    slug: 'mir-cardiology',
    title: 'MIR Cardiology & Hemodynamics',
    domain: 'Medicine · MIR',
    contentVersion: '1.0.0',
    source: {
      kind: 'official_key',
      title: 'ESC Guidelines & MIR Cardiology Reference Core',
      uriOrPath: 'sources/refs/mir-cardiology-core.md',
    },
    examTarget: {
      title: 'MIR 2027',
      daysOut: 180,
      targetRetention: 0.93,
      dailyNewCap: 25,
    },
    concepts: [
      {
        slug: 'frank-starling-preload',
        canonicalKey: 'cardiology.frank_starling_preload',
        title: 'Frank-Starling Law & Preload',
        targetLevel: 4,
        propositions: [
          {
            kind: 'fact',
            statement:
              'Increased ventricular end-diastolic volume stretches myocardial sarcomeres, increasing stroke volume up to the physiological plateau.',
            locator: 'Ch.1 Cardiac Cycle · §1.2',
            excerpt:
              'Increased ventricular end-diastolic volume stretches myocardial sarcomeres, increasing stroke volume up to the physiological plateau.',
            matchScore: 0.98,
          },
          {
            kind: 'reasoning_chain',
            statement:
              'Venodilators such as nitroglycerin reduce venous return and left ventricular end-diastolic pressure, relieving pulmonary edema without directly increasing contractility.',
            locator: 'Ch.2 Heart Failure · §2.4',
            excerpt:
              'Venodilators such as nitroglycerin reduce venous return and left ventricular end-diastolic pressure, relieving pulmonary edema without directly increasing contractility.',
            matchScore: 0.97,
          },
        ],
        questions: [
          {
            kind: 'clinical_vignette',
            stem: 'A 68-year-old patient with acute cardiogenic pulmonary edema receives intravenous nitroglycerin. Which hemodynamic change primarily explains the rapid relief of dyspnea?',
            options: [
              'Increased venous capacitance reducing left ventricular preload',
              'Direct beta-1 adrenergic stimulation increasing contractility',
              'Selective renal afferent arteriolar vasoconstriction',
              'Increased systemic vascular resistance raising afterload',
            ],
            correctAnswer: 'Increased venous capacitance reducing left ventricular preload',
            explanation:
              'Nitroglycerin predominantly dilates venous capacitance vessels, decreasing venous return, LVEDP, and pulmonary capillary hydrostatic pressure.',
            locator: 'Ch.2 Heart Failure · §2.4',
            excerpt:
              'Venodilators such as nitroglycerin reduce venous return and left ventricular end-diastolic pressure, relieving pulmonary edema without directly increasing contractility.',
            matchScore: 0.97,
          },
        ],
      },
      {
        slug: 'stemi-reperfusion-window',
        canonicalKey: 'cardiology.stemi_reperfusion_window',
        title: 'STEMI Primary PCI Reperfusion Timing',
        targetLevel: 5,
        propositions: [
          {
            kind: 'procedure',
            statement:
              'Primary percutaneous coronary intervention is the preferred reperfusion strategy in STEMI when achievable within 120 minutes of first medical contact.',
            locator: 'Ch.4 Acute Coronary Syndromes · §4.1',
            excerpt:
              'Primary percutaneous coronary intervention is the preferred reperfusion strategy in STEMI when achievable within 120 minutes of first medical contact.',
            matchScore: 0.99,
          },
        ],
        questions: [
          {
            kind: 'mcq',
            stem: 'In a patient presenting 90 minutes after chest pain onset with anterior ST-segment elevation, what is the maximum acceptable delay from first medical contact to wire crossing for primary PCI before fibrinolysis is preferred?',
            options: ['60 minutes', '90 minutes', '120 minutes', '240 minutes'],
            correctAnswer: '120 minutes',
            explanation:
              'ESC STEMI guidelines specify primary PCI is preferred over fibrinolysis if anticipated time from STEMI diagnosis/FMC to wire crossing is 120 minutes or less.',
            locator: 'Ch.4 Acute Coronary Syndromes · §4.1',
            excerpt:
              'Primary percutaneous coronary intervention is the preferred reperfusion strategy in STEMI when achievable within 120 minutes of first medical contact.',
            matchScore: 0.99,
          },
        ],
      },
    ],
  },
  'stanford-cs336': {
    slug: 'stanford-cs336',
    title: 'Stanford CS336: Language Modeling From Scratch',
    domain: 'CS · Deep Learning Systems',
    contentVersion: '1.0.0',
    source: {
      kind: 'course_lesson',
      title: 'CS336 Lecture Notes: Tokenization, Attention & Scaling Laws',
      uriOrPath: 'lessons/01-transformers-and-scaling.md',
    },
    concepts: [
      {
        slug: 'bpe-tokenization',
        canonicalKey: 'cs336.bpe_tokenization',
        title: 'Byte-Pair Encoding (BPE) Subword Merging',
        targetLevel: 4,
        propositions: [
          {
            kind: 'procedure',
            statement:
              'Byte-level BPE initializes a 256-byte vocabulary and iteratively merges the most frequent adjacent byte or token pair across the training corpus.',
            locator: 'Lecture 1 · §1.3 Byte-Level BPE',
            excerpt:
              'Byte-level BPE initializes a 256-byte vocabulary and iteratively merges the most frequent adjacent byte or token pair across the training corpus.',
            matchScore: 0.98,
          },
        ],
        questions: [
          {
            kind: 'mcq',
            stem: 'Why does byte-level BPE guarantee zero out-of-vocabulary (<unk>) tokens on arbitrary UTF-8 input?',
            options: [
              'Every UTF-8 string decomposes into bytes 0 through 255 in the base vocabulary',
              'It hashes unknown words into a fixed 32k embedding table',
              'It drops non-ASCII codepoints during pre-tokenization',
              'It falls back to character-level ASCII normalization',
            ],
            correctAnswer:
              'Every UTF-8 string decomposes into bytes 0 through 255 in the base vocabulary',
            explanation:
              'Because all Unicode text encodes to sequences of bytes 0..255, including all 256 single-byte tokens ensures lossless encoding without unknown tokens.',
            locator: 'Lecture 1 · §1.3 Byte-Level BPE',
            excerpt:
              'Byte-level BPE initializes a 256-byte vocabulary and iteratively merges the most frequent adjacent byte or token pair across the training corpus.',
            matchScore: 0.98,
          },
        ],
      },
      {
        slug: 'kv-cache-memory-arithmetic',
        canonicalKey: 'cs336.kv_cache_memory_arithmetic',
        title: 'Transformer KV-Cache Memory Arithmetic',
        targetLevel: 4,
        propositions: [
          {
            kind: 'fact',
            statement:
              'During autoregressive decoding, KV-cache memory scales linearly with batch size, sequence length, number of layers, key-value head count, and head dimension.',
            locator: 'Lecture 3 · §3.2 Inference Bottlenecks',
            excerpt:
              'During autoregressive decoding, KV-cache memory scales linearly with batch size, sequence length, number of layers, key-value head count, and head dimension.',
            matchScore: 0.97,
          },
        ],
        questions: [
          {
            kind: 'short_answer',
            stem: 'How does Grouped-Query Attention (GQA) reduce KV-cache memory footprint compared to standard Multi-Head Attention (MHA)?',
            options: [
              'Multiple query heads share a smaller number of key and value heads',
              'It removes positional encodings from key projections',
              'It quantizes attention weights to 1-bit integers during prefill',
              'It recomputes keys and values from scratch at every decoding step',
            ],
            correctAnswer: 'Multiple query heads share a smaller number of key and value heads',
            explanation:
              'GQA groups multiple query heads to share each K/V head, shrinking the stored KV-cache by the ratio of query heads to KV heads.',
            locator: 'Lecture 3 · §3.2 Inference Bottlenecks',
            excerpt:
              'During autoregressive decoding, KV-cache memory scales linearly with batch size, sequence length, number of layers, key-value head count, and head dimension.',
            matchScore: 0.97,
          },
        ],
      },
    ],
  },
};

export const AVAILABLE_STARTER_SLUGS = Object.keys(STARTER_COURSES);

export function seedStarterCourses(
  db: Database.Database,
  slugs?: string[],
  dataDir?: string,
): number {
  const targetSlugs =
    slugs === undefined ? AVAILABLE_STARTER_SLUGS : slugs.filter((s) => s in STARTER_COURSES);

  if (targetSlugs.length === 0) {
    return 0;
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const emptyCard = createEmptyCard(now);

  const checkExistingCourse = db.prepare('SELECT id FROM courses WHERE slug = ?');
  const findConceptByKey = db.prepare('SELECT id FROM concepts WHERE canonical_key = ?');

  const insertCourse = db.prepare(`
    INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertSource = db.prepare(`
    INSERT INTO sources (id, course_id, kind, title, uri_or_path, content_sha256, page_offset, retrieved_at, metadata_json)
    VALUES (?, ?, ?, ?, ?, NULL, 0, ?, '{}')
  `);
  const insertConcept = db.prepare(`
    INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, 0, 0.0, ?, ?)
  `);
  const insertCourseConceptMap = db.prepare(`
    INSERT INTO course_concept_map (course_id, course_version, course_slug, concept_id, target_level)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertProposition = db.prepare(`
    INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'verified_source', ?, ?)
  `);
  const insertPropSource = db.prepare(`
    INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertQuestion = db.prepare(`
    INSERT INTO question_bank (
      id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation,
      source_id, source_locator, source_excerpt, match_score, verification_status, solver_verified, tags_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified_source', 1, '[]')
  `);
  const insertFsrsCard = db.prepare(`
    INSERT INTO fsrs_cards (
      id, course_id, concept_id, proposition_id, question_id, card_type,
      state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0)
  `);
  const insertExamTarget = db.prepare(`
    INSERT INTO exam_targets (id, course_id, title, exam_date, target_retention, daily_new_cap)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  let seededCount = 0;

  for (const slug of targetSlugs) {
    const seed = STARTER_COURSES[slug];
    if (!seed) continue;

    const existing = checkExistingCourse.get(seed.slug) as { id: string } | undefined;
    if (existing) {
      continue;
    }

    const courseId = randomUUID();
    const courseRootPath = dataDir
      ? path.join(dataDir, 'courses', seed.slug)
      : path.join('courses', seed.slug);

    insertCourse.run(
      courseId,
      seed.slug,
      seed.title,
      seed.domain,
      seed.contentVersion,
      courseRootPath,
      nowIso,
      nowIso,
    );

    const sourceId = randomUUID();
    insertSource.run(
      sourceId,
      courseId,
      seed.source.kind,
      seed.source.title,
      seed.source.uriOrPath,
      nowIso,
    );

    if (seed.examTarget) {
      const examDate = new Date(
        now.getTime() + seed.examTarget.daysOut * 86_400_000,
      ).toISOString();
      insertExamTarget.run(
        randomUUID(),
        courseId,
        seed.examTarget.title,
        examDate,
        seed.examTarget.targetRetention,
        seed.examTarget.dailyNewCap,
      );
    }

    for (const conceptSeed of seed.concepts) {
      const existingConcept = findConceptByKey.get(conceptSeed.canonicalKey) as
        | { id: string }
        | undefined;
      const conceptId = existingConcept ? existingConcept.id : randomUUID();

      if (!existingConcept) {
        insertConcept.run(
          conceptId,
          conceptSeed.canonicalKey,
          conceptSeed.title,
          seed.domain,
          nowIso,
          nowIso,
        );
      }

      insertCourseConceptMap.run(
        courseId,
        seed.contentVersion,
        conceptSeed.slug,
        conceptId,
        conceptSeed.targetLevel,
      );

      for (const propSeed of conceptSeed.propositions) {
        const propId = randomUUID();
        insertProposition.run(
          propId,
          conceptId,
          propSeed.kind,
          propSeed.statement,
          propSeed.correction ?? null,
          nowIso,
          nowIso,
        );
        insertPropSource.run(
          propId,
          sourceId,
          propSeed.locator,
          propSeed.excerpt,
          propSeed.matchScore,
        );
        insertFsrsCard.run(
          randomUUID(),
          courseId,
          conceptId,
          propId,
          null,
          'dynamic_recall',
          emptyCard.state,
          nowIso,
          emptyCard.stability,
          emptyCard.difficulty,
          emptyCard.scheduled_days,
          emptyCard.reps,
          emptyCard.lapses,
        );
      }

      for (const qSeed of conceptSeed.questions) {
        const questionId = randomUUID();
        insertQuestion.run(
          questionId,
          courseId,
          conceptId,
          qSeed.kind,
          qSeed.stem,
          JSON.stringify(qSeed.options),
          qSeed.correctAnswer,
          qSeed.explanation,
          sourceId,
          qSeed.locator,
          qSeed.excerpt,
          qSeed.matchScore,
        );
        insertFsrsCard.run(
          randomUUID(),
          courseId,
          conceptId,
          null,
          questionId,
          'mcq',
          emptyCard.state,
          nowIso,
          emptyCard.stability,
          emptyCard.difficulty,
          emptyCard.scheduled_days,
          emptyCard.reps,
          emptyCard.lapses,
        );
      }
    }

    seededCount += 1;
  }

  return seededCount;
}

function isKnownStarterSlug(slug: string): boolean {
  if (slug in STARTER_COURSES) {
    return true;
  }
  return fs.existsSync(path.join(STARTER_PACKS_DIR, slug, 'course.json'));
}

/**
 * Installs real MIT-licensed starter packs from packages/core/starter-packs/<slug>/
 * using installCoursePackage (Carbon #7/#9/#11), and ensures exam_targets are seeded.
 */
export async function seedStarterCoursesFromPacks(
  writerQueue: SingleWriterQueue,
  slugs?: string[],
  dataDir?: string,
): Promise<number> {
  const defaultSlugs = [
    ...AVAILABLE_STARTER_SLUGS,
    ...(fs.existsSync(path.join(STARTER_PACKS_DIR, 'socrates-feature-showcase', 'course.json'))
      ? ['socrates-feature-showcase']
      : []),
  ];
  const targetSlugs =
    slugs === undefined ? defaultSlugs : slugs.filter((s) => isKnownStarterSlug(s));

  if (targetSlugs.length === 0) {
    return 0;
  }

  if (!dataDir) {
    return writerQueue.writeTransaction((db) => seedStarterCourses(db, targetSlugs));
  }

  let seededCount = 0;

  for (const slug of targetSlugs) {
    const packDir = path.join(STARTER_PACKS_DIR, slug);
    const manifestPath = path.join(packDir, 'course.json');
    let packVersion: string | null = null;
    if (fs.existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
          contentVersion?: string;
        };
        if (typeof parsed.contentVersion === 'string') {
          packVersion = parsed.contentVersion;
        }
      } catch {
        packVersion = null;
      }
    }

    const existing = writerQueue.read(
      (db) =>
        db
          .prepare('SELECT id, content_version FROM courses WHERE slug = ?')
          .get(slug) as { id: string; content_version: string } | undefined,
    );
    if (existing && (!packVersion || existing.content_version === packVersion)) {
      continue;
    }

    if (!fs.existsSync(manifestPath)) {
      // Fallback to in-memory seed if starter-pack directory is missing
      seededCount += await writerQueue.writeTransaction((db) =>
        seedStarterCourses(db, [slug], dataDir),
      );
      continue;
    }

    const installed = await installCoursePackage(writerQueue, dataDir, packDir);
    const seedMeta = STARTER_COURSES[slug];
    if (seedMeta?.examTarget) {
      await writerQueue.writeTransaction((db) => {
        const hasExam = db
          .prepare('SELECT id FROM exam_targets WHERE course_id = ? LIMIT 1')
          .get(installed.courseId);
        if (!hasExam) {
          const examDate = new Date(
            Date.now() + seedMeta.examTarget!.daysOut * 86_400_000,
          ).toISOString();
          db.prepare(
            `INSERT INTO exam_targets (id, course_id, title, exam_date, target_retention, daily_new_cap)
             VALUES (?, ?, ?, ?, ?, ?)`,
          ).run(
            randomUUID(),
            installed.courseId,
            seedMeta.examTarget!.title,
            examDate,
            seedMeta.examTarget!.targetRetention,
            seedMeta.examTarget!.dailyNewCap,
          );
        }
      });
    }

    seededCount += 1;
  }

  // Seed idempotent Wave 2 demo fixtures strictly in private/ & SQLite so every
  // Wave 2 tab (Course Files, Visual Overlays, Weekly Milestones, Elaborated Retrieval,
  // Learning Patterns, and Per-Vertical DKT) has live examples out of the box.
  if (dataDir) {
    await seedWave2DemoFixtures(writerQueue, dataDir);
  }

  return seededCount;
}

async function seedWave2DemoFixtures(
  writerQueue: SingleWriterQueue,
  dataDir: string,
): Promise<void> {
  const courses = writerQueue.read(
    (db) =>
      db
        .prepare('SELECT id, slug FROM courses')
        .all() as Array<{ id: string; slug: string }>,
  );
  const showcase = courses.find((c) => c.slug === 'socrates-feature-showcase');
  const mir = courses.find((c) => c.slug === 'mir-cardiology');

  // 1. Private Course Files (New #5) — strictly under <dataDir>/private/course-files/<courseId>/
  if (showcase) {
    try {
      const existing = listCourseFiles(dataDir, showcase.id);
      if (existing.length === 0) {
        addCourseFile(dataDir, {
          courseId: showcase.id,
          fileName: 'my-study-notes.md',
          content: [
            '# Personal Study Notes — Socrates Feature Showcase',
            '',
            '- **Left Telemetry**: Check ECG R-wave alignment with LV isovolumetric contraction (S1).',
            '- **Drone Pitch Stability**: Forward CG relative to neutral point gives negative pitch stiffness derivative.',
            '- **Next Step**: Click **Index into Course Sources** to ground propositions & TTM authoring on this private note.',
          ].join('\n'),
        });
        addCourseFile(dataDir, {
          courseId: showcase.id,
          fileName: 'sample-syllabus.csv',
          content: SYLLABUS_CSV_TEMPLATE,
        });
      }
    } catch {
      // Never block demo seeding on optional fixture files
    }
  }

  if (mir) {
    try {
      const existing = listCourseFiles(dataDir, mir.id);
      if (existing.length === 0) {
        addCourseFile(dataDir, {
          courseId: mir.id,
          fileName: 'mir-high-yield-checklist.md',
          content: [
            '# MIR Cardiology High-Yield Exam Checklist',
            '',
            '- STEMI primary PCI window: <= 120 min from first medical contact.',
            '- HFrEF four-pillar GDMT: ARNI/ACEi + Beta-blocker + MRA + SGLT2i.',
            '- Anterior STEMI (V1-V4) maps to the Left Anterior Descending (LAD) coronary artery.',
          ].join('\n'),
        });
      }
    } catch {
      // Non-fatal
    }
  }

  await writerQueue.writeTransaction((db) => {
    const now = new Date();
    const nowIso = now.toISOString();

    // 2. Active Weekly Milestone Contract (#5)
    const milestoneCount = (
      db.prepare('SELECT COUNT(*) AS cnt FROM weekly_milestones').get() as { cnt: number }
    ).cnt;
    if (milestoneCount === 0) {
      const utcDay = now.getUTCDay();
      const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;
      const monday = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diffToMonday),
      );
      const weekStartIso = monday.toISOString().slice(0, 10);
      db.prepare(
        `INSERT OR IGNORE INTO weekly_milestones
           (id, course_id, week_start_iso, target_reviews, target_sessions, target_concepts, notes, created_at, updated_at)
         VALUES (?, NULL, ?, 50, 5, 4, ?, ?, ?)`,
      ).run(
        randomUUID(),
        weekStartIso,
        'Wave 2 Demo Weekly Contract — build steady retrieval momentum without artificial sleep gates.',
        nowIso,
        nowIso,
      );
    }

    // 3. Confirmed Non-Destructive Lesson Visual Overlay (New #8) on Showcase Lesson 1
    if (showcase) {
      const lesson1Id = '33333333-3333-4333-8333-333333333401';
      const existingOverlay = db
        .prepare(
          `SELECT id FROM lesson_visual_overlays
           WHERE course_id = ? AND lesson_id = ? AND deleted_at IS NULL
           LIMIT 1`,
        )
        .get(showcase.id, lesson1Id);
      if (!existingOverlay) {
        db.prepare(
          `INSERT INTO lesson_visual_overlays
             (id, course_id, lesson_id, anchor_paragraph_hash, anchor_quote, visual_kind, title, payload_json, layout_align, user_confirmed, estimated_usd, created_at)
           VALUES (?, ?, ?, ?, ?, 'interactive_schema', ?, ?, 'right_sticky', 1, 0.0, ?)`,
        ).run(
          randomUUID(),
          showcase.id,
          lesson1Id,
          'demo-s1-valves-anchor',
          'mitral and tricuspid atrioventricular valves snap shut to generate the S1 heart sound',
          'VSD Shunt & Valve Cascade (Confirmed Ask-AI Overlay)',
          JSON.stringify({ preset: 'congenital_heart_vsd' }),
          nowIso,
        );
      }
    }

    // 4. Sample historical review logs + reps=2 card (#14 Elaborated Retrieval, New #9 Patterns, #17 DKT)
    const existingLogs = (
      db.prepare('SELECT COUNT(*) AS cnt FROM review_logs').get() as { cnt: number }
    ).cnt;
    if (existingLogs === 0) {
      const targetCourseId = showcase?.id ?? mir?.id ?? courses[0]?.id;
      if (targetCourseId) {
        const cards = db
          .prepare(
            `SELECT id, concept_id, stability, difficulty
             FROM fsrs_cards
             WHERE course_id = ? AND suspended = 0
             ORDER BY id ASC
             LIMIT 4`,
          )
          .all(targetCourseId) as Array<{
          id: string;
          concept_id: string;
          stability: number;
          difficulty: number;
        }>;

        if (cards.length > 0) {
          const demoSessionId = randomUUID();
          const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000).toISOString();
          db.prepare(
            `INSERT INTO study_sessions (id, course_id, mode, pinned_provider, started_at, ended_at, summary_json, graph_synced)
             VALUES (?, ?, 'review_strengthen', NULL, ?, ?, '{}', 1)`,
          ).run(demoSessionId, targetCourseId, twoDaysAgo, twoDaysAgo);

          const samples: Array<{
            cardIdx: number;
            hoursAgo: number;
            rating: number;
            wasCorrect: number;
            confidence: number;
            responseMs: number;
            stabilityBefore: number;
            scheduledDays: number;
            mode: string;
          }> = [
            { cardIdx: 0, hoursAgo: 52, rating: 3, wasCorrect: 1, confidence: 0.70, responseMs: 6200, stabilityBefore: 1.0, scheduledDays: 3, mode: 'standard' },
            { cardIdx: 0, hoursAgo: 26, rating: 3, wasCorrect: 1, confidence: 0.80, responseMs: 5100, stabilityBefore: 3.0, scheduledDays: 7, mode: 'elaborated_why_apply' },
            { cardIdx: 1 % cards.length, hoursAgo: 44, rating: 1, wasCorrect: 0, confidence: 0.85, responseMs: 9400, stabilityBefore: 1.0, scheduledDays: 1, mode: 'standard' },
            { cardIdx: 1 % cards.length, hoursAgo: 20, rating: 3, wasCorrect: 1, confidence: 0.75, responseMs: 5800, stabilityBefore: 1.2, scheduledDays: 4, mode: 'standard' },
            { cardIdx: 2 % cards.length, hoursAgo: 32, rating: 4, wasCorrect: 1, confidence: 0.90, responseMs: 4100, stabilityBefore: 2.5, scheduledDays: 12, mode: 'point_identify_3d' },
            { cardIdx: 3 % cards.length, hoursAgo: 18, rating: 3, wasCorrect: 1, confidence: 0.65, responseMs: 7300, stabilityBefore: 1.5, scheduledDays: 5, mode: 'curve_match' },
          ];

          const insertLog = db.prepare(
            `INSERT INTO review_logs
               (id, card_id, session_id, rating, source_event, stated_confidence, was_correct, response_ms,
                thinking_field_text, state_before, stability_before, difficulty_before, scheduled_days_after,
                reviewed_at, retrieval_mode, elapsed_since_last_days, unassisted)
             VALUES (?, ?, ?, ?, 'fsrs_review', ?, ?, ?, NULL, 2, ?, 5.0, ?, ?, ?, 1.0, 1)`,
          );

          for (const s of samples) {
            const c = cards[s.cardIdx]!;
            const ts = new Date(now.getTime() - s.hoursAgo * 3_600_000).toISOString();
            insertLog.run(
              randomUUID(),
              c.id,
              demoSessionId,
              s.rating,
              s.confidence,
              s.wasCorrect,
              s.responseMs,
              s.stabilityBefore,
              s.scheduledDays,
              ts,
              s.mode,
            );
          }

          // Mark first card as reps=2 (keeping it DUE NOW) so #14 Elaborated Retrieval
          // ("Why / Apply") triggers right away on the first Review / Strengthen click!
          const firstCard = cards[0]!;
          db.prepare(
            `UPDATE fsrs_cards
             SET reps = 2, state = 2, stability = 5.5, difficulty = 4.8,
                 last_review_at = ?, due_at = ?
             WHERE id = ?`,
          ).run(
            new Date(now.getTime() - 26 * 3_600_000).toISOString(),
            nowIso,
            firstCard.id,
          );
          db.prepare(
            `UPDATE concepts
             SET mastery_level = 2, consolidated_sessions = 2, confidence_bias = 0.05,
                 calibration_samples = 2, last_tested_at = ?, updated_at = ?
             WHERE id = ?`,
          ).run(nowIso, nowIso, firstCard.concept_id);
        }
      }
    }
  });
}

export function listCoursesWithStats(db: Database.Database): {
  courses: CourseCardSummary[];
  totalDueCards: number;
} {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const courseRows = db
    .prepare(
      `SELECT id, slug, title, domain, content_version, updated_at, completed_at, default_question_format
       FROM courses
       ORDER BY installed_at ASC, title ASC`,
    )
    .all() as Array<{
    id: string;
    slug: string;
    title: string;
    domain: string;
    content_version: string;
    updated_at: string;
    completed_at: string | null;
    default_question_format: 'mcq_primary' | 'mixed' | null;
  }>;

  const conceptStatsStmt = db.prepare(`
    SELECT
      COUNT(DISTINCT c.id) AS concept_count,
      COUNT(DISTINCT CASE WHEN c.mastery_level >= 4 THEN c.id END) AS mastered_count
    FROM course_concept_map ccm
    JOIN concepts c ON c.id = ccm.concept_id
    WHERE ccm.course_id = ? AND c.deprecated_at IS NULL
  `);

  const cardStatsStmt = db.prepare(`
    SELECT
      COUNT(*) AS total_cards,
      SUM(CASE WHEN due_at <= ? THEN 1 ELSE 0 END) AS due_cards
    FROM fsrs_cards
    WHERE course_id = ? AND suspended = 0
  `);

  const examTargetStmt = db.prepare(`
    SELECT title, exam_date
    FROM exam_targets
    WHERE course_id = ?
    ORDER BY exam_date ASC
    LIMIT 1
  `);

  const courses: CourseCardSummary[] = courseRows.map((row) => {
    const cStats = conceptStatsStmt.get(row.id) as {
      concept_count: number;
      mastered_count: number;
    };
    const fStats = cardStatsStmt.get(nowIso, row.id) as {
      total_cards: number;
      due_cards: number | null;
    };
    const examRow = examTargetStmt.get(row.id) as
      | { title: string; exam_date: string }
      | undefined;

    let examTarget: ExamTargetSummary | null = null;
    if (examRow) {
      const daysRemaining = Math.ceil((Date.parse(examRow.exam_date) - nowMs) / 86_400_000);
      examTarget = {
        title: examRow.title,
        examDate: examRow.exam_date,
        daysRemaining,
      };
    }

    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      domain: row.domain,
      contentVersion: row.content_version,
      conceptCount: cStats.concept_count,
      masteredConceptCount: cStats.mastered_count,
      dueCardCount: fStats.due_cards ?? 0,
      totalCardCount: fStats.total_cards,
      examTarget,
      completedAt: row.completed_at ?? null,
      defaultQuestionFormat:
        row.default_question_format ??
        (row.slug.includes('mir') || row.domain.toLowerCase().includes('mir')
          ? 'mcq_primary'
          : 'mixed'),
      updatedAt: row.updated_at,
    };
  });

  const totalDueRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM fsrs_cards
       WHERE suspended = 0 AND due_at <= ?`,
    )
    .get(nowIso) as { cnt: number };

  return {
    courses,
    totalDueCards: totalDueRow.cnt,
  };
}

export function getCourseOverview(
  db: Database.Database,
  courseId: string,
): {
  course: CourseCardSummary;
  concepts: ConceptSummary[];
  verifiedPropositionsCount: number;
  verifiedQuestionsCount: number;
} {
  const { courses } = listCoursesWithStats(db);
  const course = courses.find((c) => c.id === courseId);
  if (!course) {
    throw new CourseNotFoundError(courseId);
  }

  const nowIso = new Date().toISOString();

  const conceptRows = db
    .prepare(
      `SELECT
         c.id,
         c.title,
         c.domain,
         c.mastery_level,
         (
           SELECT COUNT(*)
           FROM fsrs_cards f
           WHERE f.course_id = ccm.course_id
             AND f.concept_id = c.id
             AND f.suspended = 0
             AND f.due_at <= ?
         ) AS due_card_count
       FROM course_concept_map ccm
       JOIN concepts c ON c.id = ccm.concept_id
       WHERE ccm.course_id = ? AND c.deprecated_at IS NULL
       GROUP BY c.id
       ORDER BY c.created_at ASC, c.title ASC`,
    )
    .all(nowIso, courseId) as Array<{
    id: string;
    title: string;
    domain: string;
    mastery_level: number;
    due_card_count: number;
  }>;

  const concepts: ConceptSummary[] = conceptRows.map((r) => ({
    id: r.id,
    title: r.title,
    domain: r.domain,
    masteryLevel: r.mastery_level,
    dueCardCount: r.due_card_count,
  }));

  const propCountRow = db
    .prepare(
      `SELECT COUNT(DISTINCT p.id) AS cnt
       FROM propositions p
       JOIN course_concept_map ccm ON ccm.concept_id = p.concept_id
       WHERE ccm.course_id = ?
         AND p.deprecated_at IS NULL
         AND p.verification_status = 'verified_source'`,
    )
    .get(courseId) as { cnt: number };

  const qCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM question_bank
       WHERE course_id = ?
         AND deprecated_at IS NULL
         AND verification_status = 'verified_source'`,
    )
    .get(courseId) as { cnt: number };

  return {
    course,
    concepts,
    verifiedPropositionsCount: propCountRow.cnt,
    verifiedQuestionsCount: qCountRow.cnt,
  };
}
