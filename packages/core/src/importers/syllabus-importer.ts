import { createHash, randomUUID } from 'node:crypto';
import type { SingleWriterQueue } from '../db/writer-queue.js';

// ============================================================================
// #20b — Standardized Syllabus CSV Importer + 1-Click Web-AI Prompt
// ============================================================================

export const SYLLABUS_CSV_HEADERS = [
  'week',
  'date',
  'topic',
  'subtopics',
  'exam_weight',
  'hours_estimate',
  'reading_ref',
  'notes',
] as const;

export const SYLLABUS_CSV_TEMPLATE = [
  SYLLABUS_CSV_HEADERS.join(','),
  '1,2026-09-14,"Cell Membrane Transport","Diffusion; Osmosis; Active Transport",5,3.5,"Textbook ch. 1","Read before lab"',
  '2,2026-09-21,"Action Potentials","Resting potential|Ion channels|Threshold",8,4.0,"Textbook ch. 2","Focus on Hodgkin-Huxley steps"',
].join('\n');

export interface SyllabusConversionPromptOptions {
  courseTitle?: string;
  examDate?: string;
  extraContext?: string;
}

/**
 * Returns a crisp, self-contained prompt the user can copy-paste into any
 * external web AI to convert a syllabus/schedule/calendar into the exact
 * standardized CSV format.
 */
export function buildSyllabusConversionPrompt(
  options: SyllabusConversionPromptOptions = {},
): string {
  const lines: string[] = [
    'You are converting a course syllabus, schedule, or calendar into Socrates’s standardized syllabus CSV.',
    '',
    `Output ONLY raw CSV with this exact header row (no markdown fences, no explanations, no commentary):`,
    SYLLABUS_CSV_HEADERS.join(','),
    '',
    'Rules:',
    '- Use one row per week/session/module.',
    '- `week`: week number or label (for example 1, 2, 3).',
    '- `date`: ISO date YYYY-MM-DD for the session; leave empty if unknown.',
    '- `topic`: concise main topic or exam title.',
    '- `subtopics`: sub-items separated by semicolons (`;`) or pipes (`|`).',
    '- `exam_weight`: numeric percentage 0-100; use 0 if not applicable.',
    '- `hours_estimate`: positive numeric study hours estimate (> 0).',
    '- `reading_ref`: chapters, pages, or references; leave empty if unknown.',
    '- `notes`: any extra scheduling details.',
    '- Quote any field that contains a comma, quote, or newline; escape embedded quotes by doubling them ("").',
    '- Include a final exam row (with a real YYYY-MM-DD date) if the syllabus mentions a final exam date.',
  ];

  if (options.courseTitle) {
    lines.push('', `Course: ${options.courseTitle}`);
  }
  if (options.examDate) {
    lines.push(`Known exam date: ${options.examDate} (must be YYYY-MM-DD).`);
  }
  if (options.extraContext) {
    lines.push(`Additional context: ${options.extraContext}`);
  }
  lines.push('', 'Now convert the syllabus/schedule below into the exact CSV format. Output nothing except the CSV.');
  return lines.join('\n');
}

export interface SyllabusEntry {
  week: number | string;
  date: string | null;
  topic: string;
  subtopics: string[];
  examWeight: number;
  hoursEstimate: number;
  readingRef: string;
  notes: string;
  line: number;
}

export interface SyllabusParseError {
  line: number;
  message: string;
}

export interface ParseStandardSyllabusCsvResult {
  entries: SyllabusEntry[];
  errors: SyllabusParseError[];
  totalHours: number;
  totalExamWeight: number;
  detectedExamDate: string | null;
}

interface CsvRecord {
  fields: string[];
  line: number;
}

/**
 * RFC-4180 compliant parser: quoted fields, escaped `""`, CRLF/LF/CR,
 * BOM stripped. Preserves starting physical line numbers for error messages.
 */
function parseCsvRecords(input: string): CsvRecord[] {
  const text = input.replace(/^\uFEFF/, '');
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let recordHasContent = false;

  const finishField = (): void => {
    fields.push(field);
    field = '';
  };
  const finishRecord = (): void => {
    finishField();
    const hasAny = fields.some((f) => f.trim().length > 0);
    if (hasAny) {
      records.push({ fields, line: recordLine });
    }
    fields = [];
    recordHasContent = false;
    recordLine = line;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          recordHasContent = true;
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line += 1;
        else if (ch === '\r') {
          if (text[i + 1] === '\n') {
            field += '\n';
            i += 1;
          }
          line += 1;
        } else {
          field += ch;
        }
        recordHasContent = true;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      recordHasContent = true;
      continue;
    }
    if (ch === ',') {
      finishField();
      recordHasContent = true;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      finishRecord();
      line += 1;
      recordLine = line;
      continue;
    }
    field += ch;
    if (!/\s/.test(ch)) recordHasContent = true;
  }

  if (inQuotes) {
    // Unterminated quote: treat remaining content as final field so caller can
    // report a structured validation error rather than silently dropping it.
    finishRecord();
  } else if (field.length > 0 || fields.length > 0 || recordHasContent) {
    finishRecord();
  }

  return records;
}

function normalizeHeader(header: string): string {
  return header.trim().toLowerCase();
}

function parseIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map((p) => Number.parseInt(p, 10));
  if (!y || !m || !d) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

function parseWeek(value: string): number | string {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  return trimmed;
}

/**
 * Parses a standardized syllabus CSV into structured entries with validation.
 * Never throws for malformed data; returns structured errors instead.
 */
export function parseStandardSyllabusCsv(
  csvText: string,
): ParseStandardSyllabusCsvResult {
  const errors: SyllabusParseError[] = [];
  const entries: SyllabusEntry[] = [];
  const records = parseCsvRecords(csvText ?? '');

  if (records.length === 0) {
    return {
      entries: [],
      errors: [{ line: 1, message: 'CSV is empty; expected a header row.' }],
      totalHours: 0,
      totalExamWeight: 0,
      detectedExamDate: null,
    };
  }

  const headerRecord = records[0]!;
  const headerFields = headerRecord.fields.map(normalizeHeader);
  const indexByHeader = new Map<string, number>();
  headerFields.forEach((h, idx) => {
    if (h && !indexByHeader.has(h)) {
      indexByHeader.set(h, idx);
    }
  });

  const requiredHeaders = ['week', 'topic'] as const;
  for (const required of requiredHeaders) {
    if (!indexByHeader.has(required)) {
      errors.push({
        line: headerRecord.line,
        message: `Missing required header "${required}". Expected headers: ${SYLLABUS_CSV_HEADERS.join(',')}`,
      });
    }
  }
  if (errors.length > 0) {
    return {
      entries: [],
      errors,
      totalHours: 0,
      totalExamWeight: 0,
      detectedExamDate: null,
    };
  }

  const getIndex = (name: string): number => indexByHeader.get(name) ?? -1;
  const idxWeek = getIndex('week');
  const idxDate = getIndex('date');
  const idxTopic = getIndex('topic');
  const idxSubtopics = getIndex('subtopics');
  const idxExamWeight = getIndex('exam_weight');
  const idxHours = getIndex('hours_estimate');
  const idxReadingRef = getIndex('reading_ref');
  const idxNotes = getIndex('notes');

  let totalHours = 0;
  let totalExamWeight = 0;
  let detectedExamDate: string | null = null;

  for (let rIdx = 1; rIdx < records.length; rIdx += 1) {
    const record = records[rIdx]!;
    const line = record.line;
    const fields = record.fields.map((f) => f.trim());
    if (fields.length > headerFields.length) {
      errors.push({
        line,
        message: `Row has ${fields.length} columns but header defines ${headerFields.length}.`,
      });
      continue;
    }
    const cell = (idx: number): string =>
      idx >= 0 && idx < fields.length ? fields[idx]! : '';

    const weekRaw = cell(idxWeek);
    const topic = cell(idxTopic);
    const dateRaw = cell(idxDate);
    const subtopicsRaw = cell(idxSubtopics);
    const examWeightRaw = cell(idxExamWeight);
    const hoursRaw = cell(idxHours);
    const readingRef = cell(idxReadingRef);
    const notes = cell(idxNotes);

    let rowValid = true;
    if (!weekRaw) {
      errors.push({ line, message: 'Missing required "week" value.' });
      rowValid = false;
    }
    if (!topic) {
      errors.push({ line, message: 'Missing required "topic" value.' });
      rowValid = false;
    }

    let date: string | null = null;
    if (dateRaw) {
      if (!parseIsoDate(dateRaw)) {
        errors.push({
          line,
          message: `Invalid date "${dateRaw}"; expected ISO YYYY-MM-DD.`,
        });
        rowValid = false;
      } else {
        date = dateRaw;
      }
    }

    let examWeight = 0;
    if (examWeightRaw !== '') {
      const parsed = Number(examWeightRaw.replace(/%$/, '').trim());
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
        errors.push({
          line,
          message: `Invalid exam_weight "${examWeightRaw}"; expected a number between 0 and 100.`,
        });
        rowValid = false;
      } else {
        examWeight = parsed;
      }
    }

    let hoursEstimate = 0;
    if (hoursRaw === '') {
      errors.push({
        line,
        message: 'Missing "hours_estimate"; expected a positive number.',
      });
      rowValid = false;
    } else {
      const parsed = Number(hoursRaw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        errors.push({
          line,
          message: `Invalid hours_estimate "${hoursRaw}"; expected a positive number.`,
        });
        rowValid = false;
      } else {
        hoursEstimate = parsed;
      }
    }

    if (!rowValid) continue;

    const subtopics = subtopicsRaw
      .split(/[;|]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const entry: SyllabusEntry = {
      week: parseWeek(weekRaw),
      date,
      topic,
      subtopics,
      examWeight,
      hoursEstimate,
      readingRef,
      notes,
      line,
    };
    entries.push(entry);
    totalHours += hoursEstimate;
    totalExamWeight += examWeight;

    if (
      date &&
      /\b(final(?:\s+exam)?|exam|midterm)\b/i.test(`${topic} ${notes} ${readingRef}`)
    ) {
      // Keep the latest relevant exam date deterministically.
      if (!detectedExamDate || date > detectedExamDate) {
        detectedExamDate = date;
      }
    }
  }

  return {
    entries,
    errors,
    totalHours: Number(totalHours.toFixed(4)),
    totalExamWeight: Number(totalExamWeight.toFixed(4)),
    detectedExamDate,
  };
}

export interface ImportSyllabusIntoCourseInput {
  courseId: string;
  csvText: string;
  examTitle?: string;
  /** Optional explicit exam date (YYYY-MM-DD); overrides detected date. */
  examDate?: string;
}

export interface ImportSyllabusIntoCourseResult {
  sourceId: string;
  sourceTitle: string;
  entries: SyllabusEntry[];
  totalHours: number;
  totalExamWeight: number;
  detectedExamDate: string | null;
  examDate: string | null;
  examTargetId: string | null;
}

/**
 * Parses a standardized syllabus CSV, rejects invalid/empty input, optionally
 * upserts an exam target, and persists the structured schedule as a searchable
 * `user_note` source (metadata_json) ready for TTM authoring & scheduling.
 */
export async function importSyllabusIntoCourse(
  writerQueue: SingleWriterQueue,
  input: ImportSyllabusIntoCourseInput,
): Promise<ImportSyllabusIntoCourseResult> {
  const parsed = parseStandardSyllabusCsv(input.csvText);
  if (parsed.errors.length > 0) {
    const detail = parsed.errors
      .map((e) => `line ${e.line}: ${e.message}`)
      .join('; ');
    throw new Error(`SYLLABUS_CSV_INVALID: ${detail}`);
  }
  if (parsed.entries.length === 0) {
    throw new Error('SYLLABUS_CSV_EMPTY: no syllabus entries found in CSV');
  }

  const explicitExamDate = input.examDate?.trim() || null;
  if (explicitExamDate && !parseIsoDate(explicitExamDate)) {
    throw new Error(
      `SYLLABUS_INVALID_EXAM_DATE: "${explicitExamDate}" must be ISO YYYY-MM-DD`,
    );
  }
  const resolvedExamDate = explicitExamDate ?? parsed.detectedExamDate;
  const sourceId = randomUUID();
  const nowIso = new Date().toISOString();
  const sourceTitle = `Syllabus Schedule (${parsed.entries.length} ${
    parsed.entries.length === 1 ? 'entry' : 'entries'
  })`;
  const csvNormalized = (input.csvText ?? '').replace(/^\uFEFF/, '').trim();
  const sha256 = createHash('sha256').update(csvNormalized, 'utf8').digest('hex');

  const metadata = {
    type: 'syllabus_schedule',
    schemaVersion: 1,
    entries: parsed.entries,
    syllabusEntries: parsed.entries,
    totalHours: parsed.totalHours,
    totalExamWeight: parsed.totalExamWeight,
    detectedExamDate: parsed.detectedExamDate,
    examDate: resolvedExamDate,
    examTitle: input.examTitle ?? null,
  };

  let examTargetId: string | null = null;

  await writerQueue.writeTransaction((db) => {
    db.prepare(
      `INSERT INTO sources (id, course_id, kind, title, uri_or_path, content_sha256, page_offset, retrieved_at, metadata_json)
       VALUES (?, ?, 'user_note', ?, NULL, ?, 0, ?, ?)`,
    ).run(
      sourceId,
      input.courseId,
      sourceTitle,
      sha256,
      nowIso,
      JSON.stringify(metadata),
    );

    if (resolvedExamDate) {
      const title = input.examTitle?.trim() || 'Final Exam';
      const existing = db
        .prepare(
          `SELECT id FROM exam_targets
           WHERE course_id = ? AND (title = ? OR exam_date = ?)
           ORDER BY rowid LIMIT 1`,
        )
        .get(input.courseId, title, resolvedExamDate) as
        | { id: string }
        | undefined;
      if (existing) {
        examTargetId = existing.id;
        db.prepare(
          `UPDATE exam_targets SET title = ?, exam_date = ? WHERE id = ?`,
        ).run(title, resolvedExamDate, existing.id);
      } else {
        examTargetId = randomUUID();
        db.prepare(
          `INSERT INTO exam_targets (id, course_id, title, exam_date, target_retention, daily_new_cap)
           VALUES (?, ?, ?, ?, 0.93, 25)`,
        ).run(examTargetId, input.courseId, title, resolvedExamDate);
      }
    }
  });

  return {
    sourceId,
    sourceTitle,
    entries: parsed.entries,
    totalHours: parsed.totalHours,
    totalExamWeight: parsed.totalExamWeight,
    detectedExamDate: parsed.detectedExamDate,
    examDate: resolvedExamDate,
    examTargetId,
  };
}
