import { createHash, randomUUID } from 'node:crypto';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import { normalizeForGrounding } from '../grounding/verifier.js';

export interface IngestTextSourceInput {
  courseId?: string;
  kind: 'pdf' | 'official_key' | 'anki_deck' | 'web_url' | 'course_lesson' | 'user_note';
  title: string;
  uriOrPath?: string;
  rawText: string;
}

export interface HeadingAnchor {
  level: number;
  title: string;
}

export interface IngestTextSourceResult {
  sourceId: string;
  sha256: string;
  normalizedText: string;
  headings: HeadingAnchor[];
}

export function extractHeadingAnchors(rawText: string): HeadingAnchor[] {
  const headings: HeadingAnchor[] = [];
  for (const match of rawText.matchAll(/^(#{1,6})\s+(.+)$/gm)) {
    headings.push({
      level: match[1]!.length,
      title: match[2]!.trim(),
    });
  }
  return headings;
}

export async function ingestTextSource(
  writerQueue: SingleWriterQueue,
  input: IngestTextSourceInput,
): Promise<IngestTextSourceResult> {
  const normalizedText = normalizeForGrounding(input.rawText);
  const sha256 = createHash('sha256').update(normalizedText, 'utf8').digest('hex');
  const headings = extractHeadingAnchors(input.rawText);
  const sourceId = randomUUID();
  const nowIso = new Date().toISOString();

  await writerQueue.writeTransaction((db) => {
    db.prepare(
      `INSERT INTO sources (id, course_id, kind, title, uri_or_path, content_sha256, page_offset, retrieved_at, metadata_json)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      sourceId,
      input.courseId ?? null,
      input.kind,
      input.title,
      input.uriOrPath ?? null,
      sha256,
      nowIso,
      JSON.stringify({ headingsCount: headings.length }),
    );
  });

  return {
    sourceId,
    sha256,
    normalizedText,
    headings,
  };
}
