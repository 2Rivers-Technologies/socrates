import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import { normalizeForGrounding } from '../grounding/verifier.js';
import { extractHeadingAnchors, type HeadingAnchor } from '../importers/text-source-importer.js';

export type CourseFileCategory = 'pdf' | 'image' | 'slides' | 'notes' | 'model_3d' | 'other';

export interface CourseFileEntry {
  relativePath: string;
  fileName: string;
  extension: string;
  category: CourseFileCategory;
  sizeBytes: number;
  modifiedAt: string;
  sha256: string;
  indexedSourceId: string | null;
}

export interface AddCourseFileInput {
  courseId: string;
  fileName: string;
  content: Buffer | Uint8Array | string;
  subfolder?: string;
}

export type CourseSourceKind = 'pdf' | 'user_note' | 'course_lesson';

export interface IndexCourseFileResult {
  sourceId: string;
  sha256: string;
  kind: CourseSourceKind;
  title: string;
  uriOrPath: string;
  relativePath: string;
  alreadyIndexed: boolean;
  headings: HeadingAnchor[];
  excerpt: string | null;
  normalizedText?: string;
  metadata: Record<string, unknown>;
}

export class CourseFilesError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CourseFilesError';
    this.code = code;
  }
}

const COURSE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

const CATEGORY_BY_EXTENSION: Record<string, CourseFileCategory> = {
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.svg': 'image',
  '.tif': 'image',
  '.tiff': 'image',
  '.ppt': 'slides',
  '.pptx': 'slides',
  '.key': 'slides',
  '.odp': 'slides',
  '.md': 'notes',
  '.markdown': 'notes',
  '.txt': 'notes',
  '.csv': 'notes',
  '.json': 'notes',
  '.tex': 'notes',
  '.rst': 'notes',
  '.glb': 'model_3d',
  '.gltf': 'model_3d',
  '.step': 'model_3d',
  '.stp': 'model_3d',
  '.obj': 'model_3d',
  '.stl': 'model_3d',
  '.fbx': 'model_3d',
  '.iges': 'model_3d',
  '.igs': 'model_3d',
  '.usdz': 'model_3d',
};

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.csv', '.json', '.tex']);
const USER_NOTE_EXTENSIONS = new Set(['.md', '.txt', '.csv', '.json']);

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function categoryForExtension(extension: string): CourseFileCategory {
  return CATEGORY_BY_EXTENSION[extension] ?? 'other';
}

function assertValidCourseId(courseId: string): void {
  if (typeof courseId !== 'string' || !COURSE_ID_PATTERN.test(courseId)) {
    throw new CourseFilesError(
      'INVALID_COURSE_ID',
      `INVALID_COURSE_ID: course id must match ${COURSE_ID_PATTERN.source}`,
    );
  }
}

function validateRelativePath(relativePath: string, label = 'relativePath'): string {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new CourseFilesError('INVALID_PATH', `INVALID_PATH: ${label} must be a non-empty string`);
  }
  if (relativePath.includes('\0')) {
    throw new CourseFilesError('INVALID_PATH', `PATH_TRAVERSAL: ${label} contains a null byte`);
  }
  if (
    relativePath.startsWith('/') ||
    relativePath.startsWith('\\') ||
    /^[a-zA-Z]:/.test(relativePath)
  ) {
    throw new CourseFilesError('INVALID_PATH', `PATH_TRAVERSAL: ${label} must be relative`);
  }
  if (relativePath.includes('\\')) {
    throw new CourseFilesError('INVALID_PATH', `PATH_TRAVERSAL: ${label} contains a backslash`);
  }

  const rawSegments = relativePath.split('/');
  const segments: string[] = [];
  for (const segment of rawSegments) {
    if (segment.length === 0) {
      throw new CourseFilesError(
        'INVALID_PATH',
        `PATH_TRAVERSAL: ${label} contains an empty path segment`,
      );
    }
    if (segment === '.' || segment === '..') {
      throw new CourseFilesError(
        'INVALID_PATH',
        `PATH_TRAVERSAL: ${label} contains path traversal segment`,
      );
    }
    if (segment.includes('\0')) {
      throw new CourseFilesError('INVALID_PATH', `PATH_TRAVERSAL: ${label} contains a null byte`);
    }
    segments.push(segment);
  }
  return segments.join('/');
}

function assertContainedPath(rootDir: string, targetPath: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new CourseFilesError(
      'PATH_TRAVERSAL',
      'PATH_TRAVERSAL: resolved path escapes the permitted directory',
    );
  }
}

export function resolveCourseFilesDir(dataDir: string, courseId: string): string {
  assertValidCourseId(courseId);
  const baseDir = path.resolve(dataDir, 'private', 'course-files');
  const courseDir = path.resolve(baseDir, courseId);
  assertContainedPath(baseDir, courseDir);
  return courseDir;
}

function resolveFileWithinCourse(
  dataDir: string,
  courseId: string,
  relativePath: string,
): {
  courseDir: string;
  relativePath: string;
  fullPath: string;
} {
  const courseDir = resolveCourseFilesDir(dataDir, courseId);
  const normalized = validateRelativePath(relativePath);
  const fullPath = path.resolve(courseDir, normalized);
  assertContainedPath(courseDir, fullPath);
  return { courseDir, relativePath: normalized, fullPath };
}

function buildEntry(
  relativePath: string,
  sha256: string,
  sizeBytes: number,
  modifiedAt: string,
  indexedSourceId: string | null,
): CourseFileEntry {
  const fileName = path.posix.basename(relativePath);
  const extension = path.posix.extname(relativePath).toLowerCase();
  return {
    relativePath,
    fileName,
    extension,
    category: categoryForExtension(extension),
    sizeBytes,
    modifiedAt,
    sha256,
    indexedSourceId,
  };
}

function readEntryFromDisk(
  relativePath: string,
  fullPath: string,
  indexedSourceId: string | null = null,
): CourseFileEntry {
  const stat = fs.statSync(fullPath);
  const buffer = fs.readFileSync(fullPath);
  return buildEntry(
    relativePath,
    sha256Hex(buffer),
    stat.size,
    stat.mtime.toISOString(),
    indexedSourceId,
  );
}

function sourceUriFor(courseId: string, relativePath: string): string {
  return `private/course-files/${courseId}/${relativePath}`;
}

interface SourceLookupRow {
  id: string;
  content_sha256: string | null;
  uri_or_path: string | null;
}

function findIndexedSourceId(
  sources: SourceLookupRow[],
  courseId: string,
  relativePath: string,
  sha256: string,
): string | null {
  const uri = sourceUriFor(courseId, relativePath);
  const byHash = sources.find((src) => src.content_sha256 === sha256);
  if (byHash) return byHash.id;
  const byUri = sources.find((src) => src.uri_or_path === uri);
  if (byUri) return byUri.id;
  return null;
}

export function listCourseFiles(
  dataDir: string,
  courseId: string,
  db?: Database.Database,
): CourseFileEntry[] {
  const courseDir = resolveCourseFilesDir(dataDir, courseId);
  if (!fs.existsSync(courseDir)) {
    return [];
  }
  if (!fs.statSync(courseDir).isDirectory()) {
    return [];
  }

  let sourceRows: SourceLookupRow[] = [];
  if (db) {
    sourceRows = db
      .prepare('SELECT id, content_sha256, uri_or_path FROM sources WHERE course_id = ?')
      .all(courseId) as SourceLookupRow[];
  }

  const entries: CourseFileEntry[] = [];

  const walk = (currentDir: string): void => {
    const children = fs
      .readdirSync(currentDir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const child of children) {
      if (child.isSymbolicLink()) continue;
      const fullPath = path.join(currentDir, child.name);
      if (child.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!child.isFile()) continue;
      const relativePath = path.relative(courseDir, fullPath).split(path.sep).join('/');
      const stat = fs.statSync(fullPath);
      const buffer = fs.readFileSync(fullPath);
      const sha256 = sha256Hex(buffer);
      const indexedSourceId = db
        ? findIndexedSourceId(sourceRows, courseId, relativePath, sha256)
        : null;
      entries.push(
        buildEntry(
          relativePath,
          sha256,
          stat.size,
          stat.mtime.toISOString(),
          indexedSourceId,
        ),
      );
    }
  };

  walk(courseDir);
  entries.sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0,
  );
  return entries;
}

export function addCourseFile(dataDir: string, input: AddCourseFileInput): CourseFileEntry {
  assertValidCourseId(input.courseId);
  if (typeof input.fileName !== 'string' || input.fileName.length === 0) {
    throw new CourseFilesError('INVALID_PATH', 'INVALID_PATH: fileName must be a non-empty string');
  }
  const combined =
    input.subfolder !== undefined && input.subfolder.length > 0
      ? `${input.subfolder}/${input.fileName}`
      : input.fileName;
  const { courseDir, relativePath, fullPath } = resolveFileWithinCourse(
    dataDir,
    input.courseId,
    combined,
  );

  fs.mkdirSync(courseDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(fullPath), { recursive: true, mode: 0o700 });
  assertContainedPath(courseDir, fullPath);

  const data =
    typeof input.content === 'string'
      ? Buffer.from(input.content, 'utf8')
      : Buffer.from(input.content);
  fs.writeFileSync(fullPath, data);
  return readEntryFromDisk(relativePath, fullPath, null);
}

export function deleteCourseFile(
  dataDir: string,
  courseId: string,
  relativePath: string,
): { deleted: boolean } {
  const { fullPath } = resolveFileWithinCourse(dataDir, courseId, relativePath);
  if (!fs.existsSync(fullPath)) {
    return { deleted: false };
  }
  const stat = fs.lstatSync(fullPath);
  if (stat.isDirectory()) {
    throw new CourseFilesError('INVALID_PATH', 'INVALID_PATH: cannot delete a directory');
  }
  fs.unlinkSync(fullPath);
  return { deleted: true };
}

export function readCourseFile(
  dataDir: string,
  courseId: string,
  relativePath: string,
): { buffer: Buffer; entry: CourseFileEntry } {
  const { relativePath: normalized, fullPath } = resolveFileWithinCourse(
    dataDir,
    courseId,
    relativePath,
  );
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    throw new CourseFilesError('FILE_NOT_FOUND', `FILE_NOT_FOUND: ${normalized}`);
  }
  const buffer = fs.readFileSync(fullPath);
  const stat = fs.statSync(fullPath);
  const entry = buildEntry(
    normalized,
    sha256Hex(buffer),
    stat.size,
    stat.mtime.toISOString(),
    null,
  );
  return { buffer, entry };
}

export async function indexCourseFileIntoSources(
  writerQueue: SingleWriterQueue,
  dataDir: string,
  input: { courseId: string; relativePath: string; extractedTextOverride?: string },
): Promise<IndexCourseFileResult> {
  const { buffer, entry } = readCourseFile(dataDir, input.courseId, input.relativePath);
  const rawSha256 = entry.sha256;
  const extension = entry.extension;
  const uriOrPath = sourceUriFor(input.courseId, entry.relativePath);

  const kind: CourseSourceKind =
    extension === '.pdf'
      ? 'pdf'
      : USER_NOTE_EXTENSIONS.has(extension)
        ? 'user_note'
        : 'course_lesson';

  const hasText = input.extractedTextOverride !== undefined || TEXT_EXTENSIONS.has(extension);
  let headings: HeadingAnchor[] = [];
  let normalizedText: string | undefined;
  let excerpt: string | null = null;

  if (hasText) {
    const rawText =
      input.extractedTextOverride !== undefined
        ? input.extractedTextOverride
        : buffer.toString('utf8');
    normalizedText = normalizeForGrounding(rawText);
    headings = extractHeadingAnchors(rawText);
    excerpt = normalizedText.length > 240 ? `${normalizedText.slice(0, 240)}…` : normalizedText;
  }

  const privateRelativePath = uriOrPath;
  const metadata: Record<string, unknown> = {
    sizeBytes: entry.sizeBytes,
    extension,
    category: entry.category,
    privateRelativePath,
    ...(hasText
      ? {
          headings,
          headingsCount: headings.length,
          excerpt,
          normalizedTextLength: normalizedText?.length ?? 0,
          normalizedTextSha256:
            normalizedText !== undefined ? sha256Hex(normalizedText) : undefined,
          textFormat: true,
          extractedFromOverride: input.extractedTextOverride !== undefined,
        }
      : {
          binaryAsset: true,
          hasExtractedText: false,
        }),
  };

  const title = entry.fileName;
  const nowIso = new Date().toISOString();

  const result = await writerQueue.writeTransaction((db) => {
    const existing = db
      .prepare(
        `SELECT id FROM sources
         WHERE course_id = ? AND content_sha256 = ?
         ORDER BY retrieved_at DESC LIMIT 1`,
      )
      .get(input.courseId, rawSha256) as { id: string } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE sources
         SET title = ?, uri_or_path = ?, metadata_json = ?, kind = ?
         WHERE id = ?`,
      ).run(title, uriOrPath, JSON.stringify(metadata), kind, existing.id);
      return {
        sourceId: existing.id,
        alreadyIndexed: true,
      };
    }

    const sourceId = randomUUID();
    db.prepare(
      `INSERT INTO sources (id, course_id, kind, title, uri_or_path, content_sha256, page_offset, retrieved_at, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      sourceId,
      input.courseId,
      kind,
      title,
      uriOrPath,
      rawSha256,
      nowIso,
      JSON.stringify(metadata),
    );
    return { sourceId, alreadyIndexed: false };
  });

  return {
    sourceId: result.sourceId,
    sha256: rawSha256,
    kind,
    title,
    uriOrPath,
    relativePath: entry.relativePath,
    alreadyIndexed: result.alreadyIndexed,
    headings,
    excerpt,
    ...(normalizedText !== undefined ? { normalizedText } : {}),
    metadata,
  };
}
