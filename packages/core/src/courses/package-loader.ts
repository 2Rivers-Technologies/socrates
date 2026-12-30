import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  CourseLessonFrontmatterSchema,
  type CourseLessonFrontmatter,
  type CourseLessonView,
} from '@socrates/contracts';
import { createEmptyCard } from 'ts-fsrs';
import { z } from 'zod';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import {
  normalizeForGrounding,
  verifyExcerptAgainstSource,
} from '../grounding/verifier.js';

export const FORBIDDEN_PRIVATE_PATTERNS: readonly RegExp[] = [
  /(^|\/)knowledge\.db(-wal|-shm)?$/i,
  /-wal$/i,
  /-shm$/i,
  /(^|\/)secrets\.vault\.enc$/i,
  /(^|\/)secrets\.keychain\.enc$/i,
  /(^|\/)private(\/|$)/i,
  /(^|\/)margins(\/|$)/i,
  /(^|\/)recordings(\/|$)/i,
  /(^|\/)copyrighted-sources(\/|$)/i,
  /(^|\/)\.env(\..+)?$/i,
];

export class PrivacyBoundaryViolationError extends Error {
  readonly code = 'PRIVACY_BOUNDARY_VIOLATION';
  readonly offendingPath: string;

  constructor(offendingPath: string) {
    super(
      `Hard privacy boundary violation: forbidden private path "${offendingPath}" cannot be inside a shareable course package`,
    );
    this.name = 'PrivacyBoundaryViolationError';
    this.offendingPath = offendingPath;
  }
}

export class CoursePackageValidationError extends Error {
  readonly code = 'COURSE_PACKAGE_VALIDATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'CoursePackageValidationError';
  }
}

export const CourseManifestLessonSchema = z.object({
  lessonUuid: z.string().min(1),
  order: z.number().int().nonnegative(),
  title: z.string().min(1),
  relativePath: z.string().min(1),
  conceptIds: z.array(z.string()).default([]),
});

export const CourseManifestSchema = z.object({
  schemaVersion: z.union([z.string().min(1), z.number().int().positive()]),
  courseUuid: z.string().min(1),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/, 'Course slug must be lowercase alphanumeric with hyphens'),
  title: z.string().min(1),
  domain: z.string().min(1),
  contentVersion: z.string().min(1),
  licence: z.string().min(1),
  authors: z.array(z.string()).default([]),
  defaultQuestionFormat: z.enum(['mcq_primary', 'mixed']).optional(),
  lessons: z.array(CourseManifestLessonSchema).min(1),
});
export type CourseManifest = z.infer<typeof CourseManifestSchema>;

const GraphSourceSpanSchema = z.object({
  sourceId: z.string().min(1),
  locator: z.string().min(1),
  excerpt: z.string().min(1),
});

const GraphPropositionSchema = z.object({
  id: z.string().min(1).optional(),
  kind: z.enum(['fact', 'reasoning_chain', 'misconception', 'procedure']).default('fact'),
  statement: z.string().min(1),
  correction: z.string().nullable().optional(),
  sources: z.array(GraphSourceSpanSchema).default([]),
});

const GraphConceptSchema = z.object({
  id: z.string().min(1).optional(),
  canonicalKey: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
  title: z.string().min(1),
  domain: z.string().min(1).optional(),
  targetLevel: z.number().int().min(1).max(5).default(4),
  propositions: z.array(GraphPropositionSchema).default([]),
});

const GraphEdgeSchema = z.object({
  fromConceptId: z.string().min(1),
  toConceptId: z.string().min(1),
  relation: z.enum(['requires', 'related', 'contrasts_with', 'part_of']),
  weight: z.number().positive().default(1.0),
});

const GraphFileSchema = z.object({
  concepts: z.array(GraphConceptSchema).default([]),
  edges: z.array(GraphEdgeSchema).default([]),
});

const SourcesIndexSchema = z.object({
  sources: z
    .array(
      z.object({
        id: z.string().min(1),
        kind: z
          .enum(['pdf', 'official_key', 'anki_deck', 'web_url', 'course_lesson', 'user_note'])
          .default('course_lesson'),
        title: z.string().min(1),
        uriOrPath: z.string().optional(),
      }),
    )
    .default([]),
});

const QuestionJsonlLineSchema = z.object({
  id: z.string().min(1).optional(),
  conceptId: z.string().min(1).optional(),
  kind: z
    .enum(['mcq', 'clinical_vignette', 'short_answer', 'anki_cloze', 'anki_basic'])
    .default('mcq'),
  stem: z.string().min(1),
  options: z.array(z.string()).nullable().optional(),
  correctAnswer: z.string().min(1),
  explanation: z.string().default(''),
  sourceId: z.string().min(1).optional(),
  sourceLocator: z.string().optional(),
  sourceExcerpt: z.string().optional(),
  humanConfirmed: z.boolean().default(false),
  tags: z.array(z.string()).default([]),
});

function toPosixRelative(rootDir: string, fullPath: string): string {
  return path.relative(rootDir, fullPath).split(path.sep).join('/');
}

/**
 * Recursively walks dirPath and throws PrivacyBoundaryViolationError if any
 * forbidden private file or folder is present.
 */
export function assertShareableCoursePrivacy(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    throw new CoursePackageValidationError(`Course directory does not exist: ${dirPath}`);
  }

  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = toPosixRelative(dirPath, fullPath);
      for (const pattern of FORBIDDEN_PRIVATE_PATTERNS) {
        if (pattern.test(relPosix) || pattern.test(entry.name)) {
          throw new PrivacyBoundaryViolationError(relPosix);
        }
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      }
    }
  };

  walk(dirPath);
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseLessonMarkdown(rawMarkdown: string): {
  frontmatter: CourseLessonFrontmatter;
  body: string;
} {
  const match = rawMarkdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    throw new CoursePackageValidationError(
      'Lesson markdown is missing required YAML frontmatter (--- ... ---) with lesson_uuid',
    );
  }

  const yamlBlock = match[1]!;
  const body = match[2] ?? '';
  const record: Record<string, unknown> = {};

  const lines = yamlBlock.split(/\r?\n/);
  let currentListKey: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed.startsWith('- ') && currentListKey) {
      const list = (record[currentListKey] as string[]) ?? [];
      list.push(unquoteYamlScalar(trimmed.slice(2)));
      record[currentListKey] = list;
      continue;
    }

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    const rawVal = trimmed.slice(colonIdx + 1).trim();

    if (rawVal === '') {
      currentListKey = key;
      record[key] = [];
      continue;
    }

    currentListKey = null;

    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const inner = rawVal.slice(1, -1).trim();
      record[key] = inner
        ? inner.split(',').map((item) => unquoteYamlScalar(item))
        : [];
    } else if (/^\d+$/.test(rawVal)) {
      record[key] = Number.parseInt(rawVal, 10);
    } else {
      record[key] = unquoteYamlScalar(rawVal);
    }
  }

  const parsed = CourseLessonFrontmatterSchema.safeParse(record);
  if (!parsed.success) {
    throw new CoursePackageValidationError(
      `Invalid lesson frontmatter: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }

  return {
    frontmatter: parsed.data,
    body,
  };
}

function copyDirectoryRecursive(srcDir: string, destDir: string): number {
  fs.mkdirSync(destDir, { recursive: true });
  let count = 0;
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      count += copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

export interface InstallCourseResult {
  courseId: string;
  slug: string;
  contentVersion: string;
  importedLessons: number;
  importedConcepts: number;
  importedQuestions: number;
  deprecatedCount: number;
}

interface ValidatedPackageData {
  manifest: CourseManifest;
  lessons: Array<{
    lessonUuid: string;
    order: number;
    title: string;
    relativePath: string;
    conceptIds: string[];
    frontmatter: CourseLessonFrontmatter;
    body: string;
  }>;
  sources: Array<{
    id: string;
    kind: 'pdf' | 'official_key' | 'anki_deck' | 'web_url' | 'course_lesson' | 'user_note';
    title: string;
    uriOrPath: string | null;
  }>;
  sourceTextsById: Record<string, string>;
  graph: z.infer<typeof GraphFileSchema>;
  questions: Array<z.infer<typeof QuestionJsonlLineSchema>>;
}

function resolveInsidePackage(packageDir: string, relPath: string): string {
  const resolved = path.resolve(packageDir, relPath);
  const rootWithSep = packageDir.endsWith(path.sep) ? packageDir : packageDir + path.sep;
  if (resolved !== packageDir && !resolved.startsWith(rootWithSep)) {
    throw new CoursePackageValidationError(`Path traversal detected: ${relPath}`);
  }
  return resolved;
}

function validateCoursePackageDir(packageDir: string): ValidatedPackageData {
  assertShareableCoursePrivacy(packageDir);

  const manifestPath = path.join(packageDir, 'course.json');
  if (!fs.existsSync(manifestPath)) {
    throw new CoursePackageValidationError('Missing required course.json manifest');
  }

  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new CoursePackageValidationError(
      `Invalid JSON in course.json: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const manifestParsed = CourseManifestSchema.safeParse(manifestJson);
  if (!manifestParsed.success) {
    throw new CoursePackageValidationError(
      `Invalid course.json: ${manifestParsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  const manifest = manifestParsed.data;

  // Validate lessons & mandate immutable lesson_uuid in frontmatter matching course.json
  const seenLessonUuids = new Set<string>();
  const lessons: ValidatedPackageData['lessons'] = [];

  for (const lesson of manifest.lessons) {
    if (seenLessonUuids.has(lesson.lessonUuid)) {
      throw new CoursePackageValidationError(`Duplicate lessonUuid in course.json: ${lesson.lessonUuid}`);
    }
    seenLessonUuids.add(lesson.lessonUuid);

    const lessonFile = resolveInsidePackage(packageDir, lesson.relativePath);
    if (!fs.existsSync(lessonFile)) {
      throw new CoursePackageValidationError(`Lesson file not found: ${lesson.relativePath}`);
    }
    const rawMd = fs.readFileSync(lessonFile, 'utf8');
    const { frontmatter, body } = parseLessonMarkdown(rawMd);

    if (frontmatter.lesson_uuid !== lesson.lessonUuid) {
      throw new CoursePackageValidationError(
        `Lesson UUID mismatch in ${lesson.relativePath}: frontmatter has "${frontmatter.lesson_uuid}", course.json expects "${lesson.lessonUuid}"`,
      );
    }

    lessons.push({
      lessonUuid: lesson.lessonUuid,
      order: lesson.order,
      title: lesson.title,
      relativePath: lesson.relativePath,
      conceptIds: lesson.conceptIds.length > 0 ? lesson.conceptIds : frontmatter.concept_ids,
      frontmatter,
      body,
    });
  }

  // Optional sources/index.json
  const sources: ValidatedPackageData['sources'] = [];
  const sourceTextsById: Record<string, string> = {};
  const sourcesIndexPath = path.join(packageDir, 'sources', 'index.json');
  if (fs.existsSync(sourcesIndexPath)) {
    const parsedSources = SourcesIndexSchema.parse(
      JSON.parse(fs.readFileSync(sourcesIndexPath, 'utf8')),
    );
    for (const src of parsedSources.sources) {
      sources.push({
        id: src.id,
        kind: src.kind,
        title: src.title,
        uriOrPath: src.uriOrPath ?? null,
      });
      if (src.uriOrPath) {
        const refPath = resolveInsidePackage(packageDir, src.uriOrPath);
        if (fs.existsSync(refPath) && fs.statSync(refPath).isFile()) {
          sourceTextsById[src.id] = fs.readFileSync(refPath, 'utf8');
        }
      }
    }
  }

  // Optional graph.json
  let graph: z.infer<typeof GraphFileSchema> = { concepts: [], edges: [] };
  const graphPath = path.join(packageDir, 'graph.json');
  if (fs.existsSync(graphPath)) {
    graph = GraphFileSchema.parse(JSON.parse(fs.readFileSync(graphPath, 'utf8')));
  }

  // Optional questions/*.jsonl
  const questions: Array<z.infer<typeof QuestionJsonlLineSchema>> = [];
  const questionsDir = path.join(packageDir, 'questions');
  if (fs.existsSync(questionsDir) && fs.statSync(questionsDir).isDirectory()) {
    const qFiles = fs
      .readdirSync(questionsDir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort();
    for (const qFile of qFiles) {
      const content = fs.readFileSync(path.join(questionsDir, qFile), 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        questions.push(QuestionJsonlLineSchema.parse(JSON.parse(trimmed)));
      }
    }
  }

  return {
    manifest,
    lessons,
    sources,
    sourceTextsById,
    graph,
    questions,
  };
}

/**
 * Installs or upgrades a course package atomically via .staging-<jobId>/ (Carbon #9, #11).
 */
export async function installCoursePackage(
  writerQueue: SingleWriterQueue,
  dataDir: string,
  sourceDir: string,
): Promise<InstallCourseResult> {
  // 1. Hard Privacy Boundary check on source before touching dataDir
  assertShareableCoursePrivacy(sourceDir);

  const coursesDir = path.join(dataDir, 'courses');
  fs.mkdirSync(coursesDir, { recursive: true });

  const jobId = randomUUID();
  const stagingDir = path.join(coursesDir, `.staging-${jobId}`);

  let validated: ValidatedPackageData;
  try {
    copyDirectoryRecursive(sourceDir, stagingDir);
    validated = validateCoursePackageDir(stagingDir);
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }

  const liveDir = path.join(coursesDir, validated.manifest.slug);
  const backupPrevDir = path.join(coursesDir, `.${validated.manifest.slug}.prev-${Date.now()}`);
  let swappedExisting = false;

  try {
    if (fs.existsSync(liveDir)) {
      fs.renameSync(liveDir, backupPrevDir);
      swappedExisting = true;
    }
    fs.renameSync(stagingDir, liveDir);
  } catch (err) {
    if (swappedExisting && !fs.existsSync(liveDir) && fs.existsSync(backupPrevDir)) {
      fs.renameSync(backupPrevDir, liveDir);
    }
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }

  if (swappedExisting && fs.existsSync(backupPrevDir)) {
    fs.rmSync(backupPrevDir, { recursive: true, force: true });
  }

  // 2. Commit graph, sources, grounding gate & deprecation inside SingleWriterQueue
  return writerQueue.writeTransaction((db) => {
    const now = new Date();
    const nowIso = now.toISOString();
    const emptyCard = createEmptyCard(now);
    const { manifest, lessons, sources, sourceTextsById, graph, questions } = validated;

    const existingCourse = db
      .prepare('SELECT id FROM courses WHERE id = ? OR slug = ?')
      .get(manifest.courseUuid, manifest.slug) as { id: string } | undefined;

    const resolvedQuestionFormat =
      manifest.defaultQuestionFormat ??
      (manifest.slug.includes('mir') || manifest.domain.toLowerCase().includes('mir')
        ? 'mcq_primary'
        : 'mixed');

    if (existingCourse) {
      db.prepare(
        `UPDATE courses
         SET slug = ?, title = ?, domain = ?, content_version = ?, root_path = ?, default_question_format = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        manifest.slug,
        manifest.title,
        manifest.domain,
        manifest.contentVersion,
        liveDir,
        resolvedQuestionFormat,
        nowIso,
        existingCourse.id,
      );
    } else {
      db.prepare(
        `INSERT INTO courses (id, slug, title, domain, content_version, root_path, default_question_format, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        manifest.courseUuid,
        manifest.slug,
        manifest.title,
        manifest.domain,
        manifest.contentVersion,
        liveDir,
        resolvedQuestionFormat,
        nowIso,
        nowIso,
      );
    }

    const courseId = existingCourse?.id ?? manifest.courseUuid;

    // Collect previously mapped concepts for v1 -> v2 deprecation detection
    const prevConceptRows = db
      .prepare('SELECT DISTINCT concept_id FROM course_concept_map WHERE course_id = ?')
      .all(courseId) as Array<{ concept_id: string }>;
    const previousConceptIds = new Set(prevConceptRows.map((r) => r.concept_id));

    // Upsert sources
    const upsertSource = db.prepare(`
      INSERT INTO sources (id, course_id, kind, title, uri_or_path, content_sha256, page_offset, retrieved_at, metadata_json)
      VALUES (?, ?, ?, ?, ?, NULL, 0, ?, '{}')
      ON CONFLICT(id) DO UPDATE SET
        course_id = excluded.course_id,
        kind = excluded.kind,
        title = excluded.title,
        uri_or_path = excluded.uri_or_path,
        retrieved_at = excluded.retrieved_at
    `);
    for (const src of sources) {
      upsertSource.run(src.id, courseId, src.kind, src.title, src.uriOrPath, nowIso);
    }

    const newConceptIds = new Set<string>();
    const newPropositionIds = new Set<string>();
    const conceptIdRemap = new Map<string, string>();

    const findConceptById = db.prepare('SELECT id FROM concepts WHERE id = ?');
    const findConceptByKey = db.prepare('SELECT id FROM concepts WHERE canonical_key = ?');

    const insertConcept = db.prepare(`
      INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, 0, 0.0, ?, ?)
    `);
    const updateConceptPreserveMastery = db.prepare(`
      UPDATE concepts
      SET title = ?, domain = ?, canonical_key = COALESCE(?, canonical_key), deprecated_at = NULL, updated_at = ?
      WHERE id = ?
    `);
    const upsertCourseConceptMap = db.prepare(`
      INSERT INTO course_concept_map (course_id, course_version, course_slug, concept_id, target_level)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(course_id, course_version, course_slug) DO UPDATE SET
        concept_id = excluded.concept_id,
        target_level = excluded.target_level
    `);

    const insertProp = db.prepare(`
      INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        concept_id = excluded.concept_id,
        kind = excluded.kind,
        statement = excluded.statement,
        correction = excluded.correction,
        verification_status = excluded.verification_status,
        deprecated_at = NULL,
        updated_at = excluded.updated_at
    `);
    const deletePropSources = db.prepare('DELETE FROM proposition_sources WHERE proposition_id = ?');
    const upsertPropSource = db.prepare(`
      INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(proposition_id, source_id, locator) DO UPDATE SET
        excerpt = excluded.excerpt,
        match_score = excluded.match_score
    `);

    const checkActivePropCard = db.prepare(
      `SELECT id FROM fsrs_cards WHERE proposition_id = ? AND card_type = 'dynamic_recall' AND suspended = 0`,
    );
    const insertFsrsCard = db.prepare(`
      INSERT INTO fsrs_cards (
        id, course_id, concept_id, proposition_id, question_id, card_type,
        state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0)
    `);

    let importedConcepts = 0;

    for (let idx = 0; idx < graph.concepts.length; idx += 1) {
      const c = graph.concepts[idx]!;
      const requestedId = c.id ?? randomUUID();
      const existingById = findConceptById.get(requestedId) as { id: string } | undefined;
      const existingByKey =
        !existingById && c.canonicalKey
          ? (findConceptByKey.get(c.canonicalKey) as { id: string } | undefined)
          : undefined;

      const resolvedConceptId = existingById?.id ?? existingByKey?.id ?? requestedId;
      conceptIdRemap.set(requestedId, resolvedConceptId);
      if (c.slug) {
        conceptIdRemap.set(c.slug, resolvedConceptId);
      }
      newConceptIds.add(resolvedConceptId);

      if (existingById || existingByKey) {
        updateConceptPreserveMastery.run(
          c.title,
          c.domain ?? manifest.domain,
          c.canonicalKey ?? null,
          nowIso,
          resolvedConceptId,
        );
      } else {
        insertConcept.run(
          resolvedConceptId,
          c.canonicalKey ?? null,
          c.title,
          c.domain ?? manifest.domain,
          nowIso,
          nowIso,
        );
      }

      const conceptSlug = c.slug ?? c.canonicalKey ?? `concept-${idx + 1}-${resolvedConceptId.slice(0, 8)}`;
      upsertCourseConceptMap.run(
        courseId,
        manifest.contentVersion,
        conceptSlug,
        resolvedConceptId,
        c.targetLevel,
      );
      importedConcepts += 1;

      for (const prop of c.propositions) {
        const propId = prop.id ?? randomUUID();
        newPropositionIds.add(propId);

        const verifiedSpans: Array<{
          sourceId: string;
          locator: string;
          excerpt: string;
          matchScore: number;
        }> = [];

        for (const span of prop.sources) {
          const sourceText = sourceTextsById[span.sourceId];
          if (!sourceText) continue;
          const verify = verifyExcerptAgainstSource(span.excerpt, sourceText, 0.85);
          if (verify.verified && verify.matchScore >= 0.85) {
            verifiedSpans.push({
              sourceId: span.sourceId,
              locator: span.locator,
              excerpt: span.excerpt,
              matchScore: verify.matchScore,
            });
          }
        }

        const verificationStatus = verifiedSpans.length > 0 ? 'verified_source' : 'unverified';
        insertProp.run(
          propId,
          resolvedConceptId,
          prop.kind,
          prop.statement,
          prop.correction ?? null,
          verificationStatus,
          nowIso,
          nowIso,
        );

        if (verifiedSpans.length === 0) {
          deletePropSources.run(propId);
        } else {
          for (const vs of verifiedSpans) {
            upsertPropSource.run(propId, vs.sourceId, vs.locator, vs.excerpt, vs.matchScore);
          }
          const existingSpans = db
            .prepare('SELECT source_id, locator FROM proposition_sources WHERE proposition_id = ?')
            .all(propId) as Array<{ source_id: string; locator: string }>;
          const keepKeys = new Set(verifiedSpans.map((vs) => `${vs.sourceId}\0${vs.locator}`));
          const deleteOneSpan = db.prepare(
            'DELETE FROM proposition_sources WHERE proposition_id = ? AND source_id = ? AND locator = ?',
          );
          for (const es of existingSpans) {
            if (!keepKeys.has(`${es.source_id}\0${es.locator}`)) {
              deleteOneSpan.run(propId, es.source_id, es.locator);
            }
          }
        }

        if (verificationStatus === 'verified_source') {
          const existingCard = checkActivePropCard.get(propId) as { id: string } | undefined;
          if (!existingCard) {
            insertFsrsCard.run(
              randomUUID(),
              courseId,
              resolvedConceptId,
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
        }
      }
    }

    // Concept edges
    const insertEdge = db.prepare(`
      INSERT INTO concept_edges (from_concept_id, to_concept_id, relation, weight)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(from_concept_id, to_concept_id, relation) DO UPDATE SET weight = excluded.weight
    `);
    for (const edge of graph.edges) {
      const fromId = conceptIdRemap.get(edge.fromConceptId) ?? edge.fromConceptId;
      const toId = conceptIdRemap.get(edge.toConceptId) ?? edge.toConceptId;
      if (fromId !== toId && newConceptIds.has(fromId) && newConceptIds.has(toId)) {
        insertEdge.run(fromId, toId, edge.relation, edge.weight);
      }
    }

    // Questions
    const upsertQuestion = db.prepare(`
      INSERT INTO question_bank (
        id, course_id, concept_id, kind, stem, options_json, correct_answer, explanation,
        source_id, source_locator, source_excerpt, match_score, verification_status, solver_verified, deprecated_at, tags_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(id) DO UPDATE SET
        course_id = excluded.course_id,
        concept_id = excluded.concept_id,
        kind = excluded.kind,
        stem = excluded.stem,
        options_json = excluded.options_json,
        correct_answer = excluded.correct_answer,
        explanation = excluded.explanation,
        source_id = excluded.source_id,
        source_locator = excluded.source_locator,
        source_excerpt = excluded.source_excerpt,
        match_score = excluded.match_score,
        verification_status = excluded.verification_status,
        deprecated_at = NULL,
        tags_json = excluded.tags_json
    `);
    const checkActiveQuestionCard = db.prepare(
      `SELECT id FROM fsrs_cards WHERE question_id = ? AND card_type = 'mcq' AND suspended = 0`,
    );

    const newQuestionIds = new Set<string>();
    let importedQuestions = 0;

    for (const q of questions) {
      const qId = q.id ?? randomUUID();
      newQuestionIds.add(qId);

      const resolvedConceptId = q.conceptId
        ? (conceptIdRemap.get(q.conceptId) ?? q.conceptId)
        : (Array.from(newConceptIds)[0] ?? null);

      let verificationStatus: 'verified_source' | 'human_confirmed' | 'unverified' = 'unverified';
      let matchScore: number | null = null;
      let verifiedSourceId: string | null = null;

      if (q.sourceId && q.sourceExcerpt && sourceTextsById[q.sourceId]) {
        const verify = verifyExcerptAgainstSource(
          q.sourceExcerpt,
          sourceTextsById[q.sourceId]!,
          0.85,
        );
        matchScore = verify.matchScore;
        if (verify.verified && verify.matchScore >= 0.85) {
          verificationStatus = 'verified_source';
          verifiedSourceId = q.sourceId;
        }
      }

      if (verificationStatus === 'unverified' && q.humanConfirmed) {
        verificationStatus = 'human_confirmed';
      }

      upsertQuestion.run(
        qId,
        courseId,
        resolvedConceptId,
        q.kind,
        q.stem,
        q.options ? JSON.stringify(q.options) : null,
        q.correctAnswer,
        q.explanation,
        verifiedSourceId ?? q.sourceId ?? null,
        q.sourceLocator ?? null,
        q.sourceExcerpt ?? null,
        matchScore,
        verificationStatus,
        verificationStatus === 'verified_source' ? 1 : 0,
        JSON.stringify(q.tags),
      );
      importedQuestions += 1;

      if (
        (verificationStatus === 'verified_source' || verificationStatus === 'human_confirmed') &&
        resolvedConceptId
      ) {
        const existingCard = checkActiveQuestionCard.get(qId) as { id: string } | undefined;
        if (!existingCard) {
          insertFsrsCard.run(
            randomUUID(),
            courseId,
            resolvedConceptId,
            null,
            qId,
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
    }

    // Carbon #11: v1 -> v2 Deprecation for concepts/propositions/questions removed in new version
    let deprecatedCount = 0;
    const deprecateConcept = db.prepare(
      `UPDATE concepts SET deprecated_at = ?, updated_at = ? WHERE id = ? AND deprecated_at IS NULL`,
    );
    for (const prevId of previousConceptIds) {
      if (!newConceptIds.has(prevId)) {
        const res = deprecateConcept.run(nowIso, nowIso, prevId);
        deprecatedCount += res.changes;
      }
    }

    // Deprecate removed propositions on surviving concepts of this course
    if (graph.concepts.length > 0) {
      const deprecateProp = db.prepare(
        `UPDATE propositions SET deprecated_at = ?, updated_at = ? WHERE id = ? AND deprecated_at IS NULL`,
      );
      for (const cId of newConceptIds) {
        const existingProps = db
          .prepare('SELECT id FROM propositions WHERE concept_id = ? AND deprecated_at IS NULL')
          .all(cId) as Array<{ id: string }>;
        for (const ep of existingProps) {
          if (!newPropositionIds.has(ep.id)) {
            const res = deprecateProp.run(nowIso, nowIso, ep.id);
            deprecatedCount += res.changes;
          }
        }
      }
    }

    // Deprecate removed questions belonging to this course
    const existingQuestions = db
      .prepare('SELECT id FROM question_bank WHERE course_id = ? AND deprecated_at IS NULL')
      .all(courseId) as Array<{ id: string }>;
    const deprecateQuestion = db.prepare(
      `UPDATE question_bank SET deprecated_at = ? WHERE id = ? AND deprecated_at IS NULL`,
    );
    for (const eq of existingQuestions) {
      if (!newQuestionIds.has(eq.id)) {
        const res = deprecateQuestion.run(nowIso, eq.id);
        deprecatedCount += res.changes;
      }
    }

    // Re-anchor existing margin_threads targeting lessons of this course
    const lessonBodyByUuid = new Map(lessons.map((l) => [l.lessonUuid, l.body]));
    if (lessonBodyByUuid.size > 0) {
      const placeholders = Array.from(lessonBodyByUuid.keys())
        .map(() => '?')
        .join(', ');
      const threads = db
        .prepare(
          `SELECT id, target_id, anchor_quote
           FROM margin_threads
           WHERE target_type = 'course_lesson' AND target_id IN (${placeholders})`,
        )
        .all(...lessonBodyByUuid.keys()) as Array<{
        id: string;
        target_id: string;
        anchor_quote: string;
      }>;

      const updateThreadAnchor = db.prepare(
        `UPDATE margin_threads SET anchor_status = ?, content_version = ? WHERE id = ?`,
      );
      for (const thread of threads) {
        const body = lessonBodyByUuid.get(thread.target_id) ?? '';
        let status: 'attached' | 'fuzzy_matched' | 'orphaned' = 'orphaned';
        if (body.includes(thread.anchor_quote)) {
          status = 'attached';
        } else {
          const normBody = normalizeForGrounding(body).toLowerCase();
          const normQuote = normalizeForGrounding(thread.anchor_quote).toLowerCase();
          if (normQuote.length > 0 && normBody.includes(normQuote)) {
            status = 'fuzzy_matched';
          }
        }
        updateThreadAnchor.run(status, manifest.contentVersion, thread.id);
      }
    }

    return {
      courseId,
      slug: manifest.slug,
      contentVersion: manifest.contentVersion,
      importedLessons: lessons.length,
      importedConcepts,
      importedQuestions,
      deprecatedCount,
    };
  });
}

function getCoursePackageRoot(db: Database.Database, dataDir: string, courseId: string): {
  courseId: string;
  slug: string;
  courseDir: string;
  manifest: CourseManifest;
} {
  const row = db
    .prepare('SELECT id, slug, root_path FROM courses WHERE id = ?')
    .get(courseId) as { id: string; slug: string; root_path: string } | undefined;

  if (!row) {
    throw new CoursePackageValidationError(`Course not found: ${courseId}`);
  }

  const candidateDir = fs.existsSync(path.join(row.root_path, 'course.json'))
    ? row.root_path
    : path.join(dataDir, 'courses', row.slug);

  const manifestPath = path.join(candidateDir, 'course.json');
  if (!fs.existsSync(manifestPath)) {
    throw new CoursePackageValidationError(`course.json not found for course ${row.slug}`);
  }

  const manifest = CourseManifestSchema.parse(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
  return {
    courseId: row.id,
    slug: row.slug,
    courseDir: candidateDir,
    manifest,
  };
}

export function listCourseLessons(
  db: Database.Database,
  dataDir: string,
  courseId: string,
): {
  courseId: string;
  lessons: Array<{
    lessonUuid: string;
    order: number;
    title: string;
    relativePath: string;
    readingMinutes: number;
    conceptIds: string[];
    completed: boolean;
  }>;
} {
  const { courseDir, manifest } = getCoursePackageRoot(db, dataDir, courseId);

  const masteryStmt = db.prepare('SELECT mastery_level FROM concepts WHERE id = ?');

  const lessons = manifest.lessons
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((lesson) => {
      const lessonPath = resolveInsidePackage(courseDir, lesson.relativePath);
      let readingMinutes = 6;
      let conceptIds = lesson.conceptIds;
      if (fs.existsSync(lessonPath)) {
        const { frontmatter } = parseLessonMarkdown(fs.readFileSync(lessonPath, 'utf8'));
        readingMinutes = frontmatter.reading_minutes;
        if (conceptIds.length === 0) {
          conceptIds = frontmatter.concept_ids;
        }
      }

      const completed =
        conceptIds.length > 0 &&
        conceptIds.every((cid) => {
          const row = masteryStmt.get(cid) as { mastery_level: number } | undefined;
          return row !== undefined && row.mastery_level >= 3;
        });

      return {
        lessonUuid: lesson.lessonUuid,
        order: lesson.order,
        title: lesson.title,
        relativePath: lesson.relativePath,
        readingMinutes,
        conceptIds,
        completed,
      };
    });

  return { courseId, lessons };
}

export function readCourseLesson(
  db: Database.Database,
  dataDir: string,
  courseId: string,
  lessonUuid: string,
): CourseLessonView {
  const { courseDir, manifest } = getCoursePackageRoot(db, dataDir, courseId);
  const lessonMeta = manifest.lessons.find((l) => l.lessonUuid === lessonUuid);
  if (!lessonMeta) {
    throw new CoursePackageValidationError(
      `Lesson ${lessonUuid} not found in course ${manifest.slug}`,
    );
  }

  const lessonPath = resolveInsidePackage(courseDir, lessonMeta.relativePath);
  if (!fs.existsSync(lessonPath)) {
    throw new CoursePackageValidationError(`Lesson file missing: ${lessonMeta.relativePath}`);
  }

  const { frontmatter, body } = parseLessonMarkdown(fs.readFileSync(lessonPath, 'utf8'));
  if (frontmatter.lesson_uuid !== lessonMeta.lessonUuid) {
    throw new CoursePackageValidationError(
      `Lesson UUID mismatch in ${lessonMeta.relativePath}: expected ${lessonMeta.lessonUuid}, got ${frontmatter.lesson_uuid}`,
    );
  }

  const conceptIds =
    lessonMeta.conceptIds.length > 0 ? lessonMeta.conceptIds : frontmatter.concept_ids;

  // Resolve referenced visuals (e.g., visuals/foo.svg, visuals/bar.schema.json, or visuals/step.json)
  const visuals: CourseLessonView['visuals'] = [];
  const visualRefs = new Set<string>();
  for (const match of body.matchAll(
    /(?:visuals\/[A-Za-z0-9_.-]+\.(?:svg|3d\.json|lab\.json|schema\.json|json|glb|gltf|stl|step))/g,
  )) {
    visualRefs.add(match[0]);
  }
  for (const relVisual of visualRefs) {
    const visualPath = resolveInsidePackage(courseDir, relVisual);
    if (!fs.existsSync(visualPath) || !fs.statSync(visualPath).isFile()) continue;
    const lowerVisual = relVisual.toLowerCase();
    let kind: CourseLessonView['visuals'][number]['kind'] = 'step-diagram';
    let mimeType = 'application/json';

    if (lowerVisual.endsWith('.svg')) {
      kind = 'layered-svg';
      mimeType = 'image/svg+xml';
    } else if (lowerVisual.endsWith('.3d.json')) {
      kind = 'three-cad';
      mimeType = 'application/json';
    } else if (lowerVisual.endsWith('.glb')) {
      kind = 'three-cad';
      mimeType = 'model/gltf-binary';
    } else if (lowerVisual.endsWith('.gltf')) {
      kind = 'three-cad';
      mimeType = 'model/gltf+json';
    } else if (lowerVisual.endsWith('.stl')) {
      kind = 'three-cad';
      mimeType = 'model/stl';
    } else if (lowerVisual.endsWith('.step')) {
      kind = 'three-cad';
      mimeType = 'application/step';
    } else if (lowerVisual.endsWith('.lab.json')) {
      kind = 'code-lab';
      mimeType = 'application/json';
    } else if (lowerVisual.endsWith('.schema.json')) {
      kind = 'interactive-schema';
      mimeType = 'application/json';
    }

    const payloadBase64 = fs.readFileSync(visualPath).toString('base64');
    visuals.push({
      id: path.basename(relVisual, path.extname(relVisual)),
      kind,
      title: path.basename(relVisual),
      mimeType,
      payloadBase64,
    });
  }

  // Resolve verified citations for lesson concepts
  const citations: CourseLessonView['citations'] = [];
  if (conceptIds.length > 0) {
    const placeholders = conceptIds.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT ps.source_id, ps.locator, s.title, ps.excerpt, ps.match_score
         FROM propositions p
         JOIN proposition_sources ps ON ps.proposition_id = p.id
         JOIN sources s ON s.id = ps.source_id
         WHERE p.concept_id IN (${placeholders})
           AND p.verification_status = 'verified_source'
           AND p.deprecated_at IS NULL
           AND ps.match_score >= 0.85
         ORDER BY ps.match_score DESC`,
      )
      .all(...conceptIds) as Array<{
      source_id: string;
      locator: string;
      title: string;
      excerpt: string;
      match_score: number;
    }>;

    for (const r of rows) {
      citations.push({
        sourceId: r.source_id,
        locator: r.locator,
        title: r.title,
        excerpt: r.excerpt,
        matchScore: r.match_score,
      });
    }
  }

  const masteryStmt = db.prepare('SELECT mastery_level FROM concepts WHERE id = ?');
  const completed =
    conceptIds.length > 0 &&
    conceptIds.every((cid) => {
      const row = masteryStmt.get(cid) as { mastery_level: number } | undefined;
      return row !== undefined && row.mastery_level >= 3;
    });

  return {
    lessonUuid: lessonMeta.lessonUuid,
    order: lessonMeta.order,
    title: lessonMeta.title,
    relativePath: lessonMeta.relativePath,
    readingMinutes: frontmatter.reading_minutes,
    conceptIds,
    completed,
    markdown: body.trim(),
    visuals,
    citations,
  };
}
