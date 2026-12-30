import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  PropositionKind,
  ProviderModelRef,
} from '@socrates/contracts';
import type { ProviderRouter } from '@socrates/providers';
import { z } from 'zod';
import {
  containsEllipsisConcatenation,
  normalizeForGrounding,
  verifyExcerptAgainstSource,
} from '../grounding/verifier.js';

// ============================================================================
// #18 — Text-to-Model (TTM) Course Authoring Studio
// ============================================================================

export type TtmSourceKind = 'pdf' | 'course_lesson' | 'user_note' | 'official_key';

export interface TtmAuthoringSourceInput {
  id?: string;
  title: string;
  rawText: string;
  kind?: TtmSourceKind;
  openLicensed?: boolean;
}

export interface TtmLearnerProfileSummary {
  maxNovelElementsPerChunk?: number;
  entryModalityRamp?: string;
  weakModalities?: string[];
}

export interface TtmAuthoringInput {
  courseSlug: string;
  courseTitle: string;
  domain: string;
  defaultQuestionFormat?: 'mcq_primary' | 'mixed';
  sources: TtmAuthoringSourceInput[];
  learnerProfileSummary?: TtmLearnerProfileSummary;
  router?: ProviderRouter;
  primaryModel?: ProviderModelRef;
}

export interface TtmSource {
  id: string;
  title: string;
  kind: TtmSourceKind;
  sha256: string;
  rawText: string;
  openLicensed?: boolean;
}

export interface TtmWorkedExample {
  problem: string;
  steps: string[];
  finalAnswer: string;
  fadedPrompt: string;
}

export interface TtmProposition {
  id: string;
  kind: PropositionKind;
  statement: string;
  correction: string | null;
  sourceId: string;
  locator: string;
  excerpt: string;
  matchScore: number;
  verified: boolean;
}

export interface TtmConcept {
  id: string;
  slug: string;
  title: string;
  targetLevel: number;
  summary: string;
  workedExample: TtmWorkedExample;
  propositions: TtmProposition[];
}

export interface TtmEdge {
  fromConceptId: string;
  toConceptId: string;
  relation: 'requires' | 'related' | 'contrasts_with' | 'part_of';
  weight: number;
}

export type TtmQuestionKind =
  | 'mcq'
  | 'clinical_vignette'
  | 'short_answer'
  | 'anki_cloze'
  | 'anki_basic';

export interface TtmQuestion {
  id: string;
  conceptId: string;
  kind: TtmQuestionKind;
  interactionType: string;
  stem: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
  sourceId: string;
  sourceLocator: string;
  sourceExcerpt: string;
  matchScore: number;
  verified: boolean;
}

export interface TtmLesson {
  lessonUuid: string;
  order: number;
  title: string;
  relativePath: string;
  conceptIds: string[];
  markdown: string;
}

export interface TtmDraftStats {
  totalPropositions: number;
  verifiedPropositions: number;
  totalQuestions: number;
  verifiedQuestions: number;
  rejectedUnverifiedCount: number;
  dagCyclesRemoved: number;
}

export interface TtmCourseDraft {
  draftId: string;
  courseSlug: string;
  courseTitle: string;
  domain: string;
  defaultQuestionFormat: 'mcq_primary' | 'mixed';
  generatedBy: 'llm_ttm' | 'deterministic_ttm';
  sources: TtmSource[];
  concepts: TtmConcept[];
  edges: TtmEdge[];
  questions: TtmQuestion[];
  lessons: TtmLesson[];
  stats: TtmDraftStats;
}

// ----------------------------------------------------------------------------
// Text utilities
// ----------------------------------------------------------------------------

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'concept'
  );
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeForOverlap(text: string): string[] {
  const normalized = normalizeForGrounding(text).toLowerCase();
  const matches = normalized.match(/[\p{L}\p{N}]+/gu);
  return matches ?? [];
}

function lineNumberAt(rawText: string, index: number): number {
  if (index <= 0) return 1;
  let line = 1;
  for (let i = 0; i < index && i < rawText.length; i += 1) {
    if (rawText.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

interface SentenceSpan {
  text: string;
  start: number;
  end: number;
}

/**
 * Splits text into contiguous sentence/line spans with character offsets.
 * Ellipses are treated as boundaries so no excerpt ever contains forbidden
 * "..." concatenation (Carbon #7).
 */
function splitSentenceSpans(text: string): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  const boundaryPattern = /(?:\.\.\.|…|[.!?])(?=\s|$)|\r?\n+/g;

  const pushSlice = (sliceStart: number, sliceEnd: number): void => {
    let start = sliceStart;
    let end = sliceEnd;
    while (start < end && /\s/.test(text[start]!)) start += 1;
    while (end > start && /\s/.test(text[end - 1]!)) end -= 1;
    // Strip leading markdown list / quote markers while preserving contiguity.
    const leadMarker = text.slice(start, end).match(/^(?:[-*+>]\s+)/);
    if (leadMarker) {
      start += leadMarker[0].length;
    }
    if (end - start < 2) return;
    const slice = text.slice(start, end);
    if (!/\p{L}|\p{N}/u.test(slice)) return;
    spans.push({ text: slice, start, end });
  };

  let cursor = 0;
  for (const match of text.matchAll(boundaryPattern)) {
    if (match.index === undefined) continue;
    const boundaryEnd = match.index + match[0].length;
    pushSlice(cursor, boundaryEnd);
    cursor = boundaryEnd;
  }
  if (cursor < text.length) {
    pushSlice(cursor, text.length);
  }
  return spans;
}

interface SectionSpan {
  heading: string | null;
  body: string;
  bodyOffset: number;
}

function splitIntoSections(rawText: string): SectionSpan[] {
  const sections: SectionSpan[] = [];
  let currentHeading: string | null = null;
  let currentBodyStart = 0;
  let currentBody = '';
  let cursor = 0;

  const flush = (): void => {
    if (currentBody.trim().length > 0) {
      sections.push({
        heading: currentHeading,
        body: currentBody,
        bodyOffset: currentBodyStart,
      });
    }
    currentBody = '';
  };

  const lines = rawText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const lineStart = cursor;
    cursor += line.length;
    const newlineLen =
      rawText.slice(cursor, cursor + 2) === '\r\n'
        ? 2
        : rawText[cursor] === '\n' || rawText[cursor] === '\r'
          ? 1
          : 0;
    cursor += newlineLen;

    const headingMatch = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    if (headingMatch) {
      flush();
      currentHeading = stripInlineMarkdown(headingMatch[1]!);
      currentBodyStart = cursor;
      currentBody = '';
      continue;
    }
    currentBody += line + (newlineLen > 0 ? '\n' : '');
    if (lineStart < currentBodyStart) {
      currentBodyStart = lineStart;
    }
  }
  flush();

  // Content before the first heading may have been merged into the first
  // heading section; that is acceptable for grounding. If no sections at all
  // and the raw text has content, make one fallback section.
  if (sections.length === 0 && rawText.trim().length > 0) {
    sections.push({ heading: null, body: rawText, bodyOffset: 0 });
  }

  // When there are no headings at all, split into paragraph-level concepts.
  const hasAnyHeading = sections.some((s) => s.heading !== null);
  if (!hasAnyHeading && sections.length === 1) {
    const only = sections[0]!;
    const paragraphs: SectionSpan[] = [];
    const paraRegex = /[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g;
    for (const m of only.body.matchAll(paraRegex)) {
      if (m.index === undefined) continue;
      const raw = m[0];
      const trimmedStart = raw.length - raw.trimStart().length;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      paragraphs.push({
        heading: null,
        body: raw,
        bodyOffset: only.bodyOffset + m.index + trimmedStart,
      });
    }
    if (paragraphs.length > 1) {
      return paragraphs;
    }
  }

  return sections;
}

// ----------------------------------------------------------------------------
// Grounding enforcement & deterministic sentence alignment
// ----------------------------------------------------------------------------

interface GroundedSpan {
  sourceId: string;
  excerpt: string;
  locator: string;
  matchScore: number;
  verified: boolean;
}

function multisetContainment(excerptTokens: string[], sentenceTokens: string[]): number {
  if (excerptTokens.length === 0 || sentenceTokens.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const tok of sentenceTokens) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  let matched = 0;
  for (const tok of excerptTokens) {
    const n = counts.get(tok) ?? 0;
    if (n > 0) {
      matched += 1;
      counts.set(tok, n - 1);
    }
  }
  return matched / excerptTokens.length;
}

interface AlignedSentenceCandidate {
  sentence: string;
  overlap: number;
}

function findBestAlignedSentence(
  excerpt: string,
  sourceText: string,
  minOverlap = 0.34,
): AlignedSentenceCandidate | null {
  const excerptTokens = tokenizeForOverlap(excerpt);
  if (excerptTokens.length === 0) return null;

  let best: AlignedSentenceCandidate | null = null;
  for (const span of splitSentenceSpans(sourceText)) {
    if (containsEllipsisConcatenation(span.text)) continue;
    const sentenceTokens = tokenizeForOverlap(span.text);
    if (sentenceTokens.length === 0) continue;
    const overlap = multisetContainment(excerptTokens, sentenceTokens);
    if (!best || overlap > best.overlap) {
      best = { sentence: span.text, overlap };
    }
  }
  if (!best || best.overlap < minOverlap) return null;
  return best;
}

function locateExcerptInSource(sourceText: string, excerpt: string): string {
  const directIdx = sourceText.toLowerCase().indexOf(excerpt.toLowerCase());
  if (directIdx !== -1) {
    return `line ${lineNumberAt(sourceText, directIdx)}`;
  }
  const firstToken = tokenizeForOverlap(excerpt)[0];
  if (firstToken) {
    const tokenIdx = sourceText.toLowerCase().indexOf(firstToken);
    if (tokenIdx !== -1) {
      return `line ${lineNumberAt(sourceText, tokenIdx)}`;
    }
  }
  return 'line 1';
}

/**
 * Verifies an excerpt against a source; if it fails direct verification,
 * attempts deterministic best-sentence alignment against the source text.
 * NEVER fabricates `verified: true` when the final score is below 0.85.
 */
function groundExcerptAgainstSources(params: {
  excerpt: string;
  preferredSourceId?: string;
  preferredLocator?: string;
  sources: readonly TtmSource[];
}): GroundedSpan {
  const rawExcerpt = (params.excerpt ?? '').trim();
  const sourcesById = new Map(params.sources.map((s) => [s.id, s]));
  const preferred = params.preferredSourceId
    ? sourcesById.get(params.preferredSourceId)
    : undefined;
  const ordered: TtmSource[] = preferred
    ? [preferred, ...params.sources.filter((s) => s.id !== preferred.id)]
    : [...params.sources];

  if (ordered.length === 0) {
    return {
      sourceId: params.preferredSourceId ?? '',
      excerpt: rawExcerpt,
      locator: params.preferredLocator?.trim() || 'line 1',
      matchScore: 0,
      verified: false,
    };
  }

  let bestFailed: GroundedSpan = {
    sourceId: ordered[0]!.id,
    excerpt: rawExcerpt,
    locator: params.preferredLocator?.trim() || 'line 1',
    matchScore: 0,
    verified: false,
  };

  // 1. Direct verification against each candidate source.
  for (const source of ordered) {
    const result = verifyExcerptAgainstSource(rawExcerpt, source.rawText, 0.85);
    const grounded: GroundedSpan = {
      sourceId: source.id,
      excerpt: rawExcerpt,
      locator:
        params.preferredLocator?.trim() || locateExcerptInSource(source.rawText, rawExcerpt),
      matchScore: result.matchScore,
      verified: result.verified && result.matchScore >= 0.85,
    };
    if (grounded.verified) {
      return grounded;
    }
    if (grounded.matchScore > bestFailed.matchScore || source.id === ordered[0]!.id) {
      if (grounded.matchScore >= bestFailed.matchScore) {
        bestFailed = grounded;
      }
    }
  }

  // 2. Deterministic best-sentence alignment against source text.
  for (const source of ordered) {
    const aligned = findBestAlignedSentence(rawExcerpt, source.rawText);
    if (!aligned) continue;
    const verify = verifyExcerptAgainstSource(aligned.sentence, source.rawText, 0.85);
    if (verify.verified && verify.matchScore >= 0.85) {
      return {
        sourceId: source.id,
        excerpt: aligned.sentence,
        locator: locateExcerptInSource(source.rawText, aligned.sentence),
        matchScore: verify.matchScore,
        verified: true,
      };
    }
  }

  return bestFailed;
}

// ----------------------------------------------------------------------------
// DAG cycle validation
// ----------------------------------------------------------------------------

export type ValidatedDagEdges = TtmEdge[] & {
  edges: TtmEdge[];
  removedCount: number;
  cyclesRemoved: number;
};

function hasPath(
  adjacency: Map<string, Set<string>>,
  start: string,
  target: string,
): boolean {
  if (start === target) return true;
  const visited = new Set<string>();
  const stack: string[] = [start];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (visited.has(node)) continue;
    visited.add(node);
    const next = adjacency.get(node);
    if (!next) continue;
    for (const n of next) {
      if (n === target) return true;
      if (!visited.has(n)) stack.push(n);
    }
  }
  return false;
}

/**
 * Guarantees an acyclic `requires` DAG. Non-`requires` relations are preserved.
 * Returns the cleaned edges array (also exposes `edges`, `removedCount`,
 * `cyclesRemoved` properties for convenience).
 */
export function validateAndBreakDagCycles(
  edges: readonly TtmEdge[],
): ValidatedDagEdges {
  const accepted: TtmEdge[] = [];
  const adjacency = new Map<string, Set<string>>();
  let removedCount = 0;
  const seenRequires = new Set<string>();

  const addAdjacency = (from: string, to: string): void => {
    let set = adjacency.get(from);
    if (!set) {
      set = new Set();
      adjacency.set(from, set);
    }
    set.add(to);
  };

  for (const edge of edges) {
    if (edge.relation !== 'requires') {
      accepted.push({ ...edge });
      continue;
    }
    const key = `${edge.fromConceptId}\u0000${edge.toConceptId}`;
    if (edge.fromConceptId === edge.toConceptId) {
      removedCount += 1;
      continue;
    }
    if (seenRequires.has(key)) {
      // Duplicate identical prerequisite edge — keep one deterministic copy.
      removedCount += 1;
      continue;
    }
    // If `to` can already reach `from`, adding from -> to creates a cycle.
    if (hasPath(adjacency, edge.toConceptId, edge.fromConceptId)) {
      removedCount += 1;
      continue;
    }
    seenRequires.add(key);
    addAdjacency(edge.fromConceptId, edge.toConceptId);
    accepted.push({ ...edge });
  }

  const result = accepted as ValidatedDagEdges;
  Object.defineProperties(result, {
    edges: { value: result, enumerable: false },
    removedCount: { value: removedCount, enumerable: false },
    cyclesRemoved: { value: removedCount, enumerable: false },
  });
  return result;
}

// ----------------------------------------------------------------------------
// Deterministic TTM extraction
// ----------------------------------------------------------------------------

function classifyPropositionKind(statement: string): PropositionKind {
  const lower = statement.toLowerCase();
  if (/\b(step|first|then|next|finally|procedure|approach|method|perform|measure)\b/.test(lower)) {
    return 'procedure';
  }
  if (/\b(because|therefore|thus|hence|leads to|results in|causes|consequently)\b/.test(lower)) {
    return 'reasoning_chain';
  }
  if (/\b(never|not|incorrect|false|misconception|myth|wrong)\b/.test(lower)) {
    return 'misconception';
  }
  return 'fact';
}

function cleanStatementText(excerpt: string): string {
  return stripInlineMarkdown(excerpt.replace(/^[-*+>\s]+/, '')).trim();
}

function buildWorkedExample(title: string, propositions: TtmProposition[]): TtmWorkedExample {
  const statements = propositions.map((p) => p.statement);
  const steps =
    statements.length > 0
      ? statements.slice(0, 3).map((s, idx) => `Step ${idx + 1}: ${s}`)
      : [`Identify the core principle behind ${title}.`];
  const finalAnswer =
    statements.length > 0 ? statements[statements.length - 1]! : `Master ${title}.`;
  return {
    problem: `Apply ${title} to a fresh scenario and justify each step.`,
    steps,
    finalAnswer,
    fadedPrompt: `State ${title} from memory, then complete the missing step: [blank].`,
  };
}

function summarizePropositions(propositions: TtmProposition[], fallbackTitle: string): string {
  if (propositions.length === 0) return `Core ideas for ${fallbackTitle}.`;
  const joined = propositions
    .slice(0, 2)
    .map((p) => p.statement)
    .join(' ');
  return joined.length > 280 ? `${joined.slice(0, 277)}...` : joined;
}

function extractDeterministicConcepts(sources: TtmSource[]): TtmConcept[] {
  const concepts: TtmConcept[] = [];
  const usedSlugs = new Set<string>();
  let conceptCounter = 0;

  for (const source of sources) {
    const sections = splitIntoSections(source.rawText);
    for (const section of sections) {
      const spans = splitSentenceSpans(section.body);
      const propositions: TtmProposition[] = [];
      const seenStatements = new Set<string>();

      for (const span of spans) {
        if (containsEllipsisConcatenation(span.text)) continue;
        const statement = cleanStatementText(span.text);
        if (!statement || statement.split(/\s+/).length < 3) continue;

        const excerpt = span.text.trim();
        if (!excerpt || containsEllipsisConcatenation(excerpt)) continue;

        const verify = verifyExcerptAgainstSource(excerpt, source.rawText, 0.85);
        if (!verify.verified || verify.matchScore < 0.85) continue;

        const dedupeKey = statement.toLowerCase();
        if (seenStatements.has(dedupeKey)) continue;
        seenStatements.add(dedupeKey);

        const globalStart = section.bodyOffset + span.start;
        const locator = `line ${lineNumberAt(source.rawText, globalStart)}`;
        propositions.push({
          id: `prop-${conceptCounter + 1}-${propositions.length + 1}`,
          kind: classifyPropositionKind(statement),
          statement,
          correction: null,
          sourceId: source.id,
          locator,
          excerpt,
          matchScore: verify.matchScore,
          verified: true,
        });
        if (propositions.length >= 6) break;
      }

      // Fallback for very short/unpunctuated source sections: use a contiguous
      // substring of the section body as one verified proposition.
      if (propositions.length === 0) {
        const bodyTrim = section.body.trim();
        if (bodyTrim.length > 0 && !containsEllipsisConcatenation(bodyTrim)) {
          const candidate =
            bodyTrim.length > 600 ? bodyTrim.slice(0, 600).replace(/\s+\S*$/, '').trim() : bodyTrim;
          if (candidate.length > 0) {
            const verify = verifyExcerptAgainstSource(candidate, source.rawText, 0.85);
            if (verify.verified && verify.matchScore >= 0.85) {
              const statement = cleanStatementText(candidate);
              propositions.push({
                id: `prop-${conceptCounter + 1}-1`,
                kind: classifyPropositionKind(statement),
                statement,
                correction: null,
                sourceId: source.id,
                locator: `line ${lineNumberAt(source.rawText, section.bodyOffset)}`,
                excerpt: candidate,
                matchScore: verify.matchScore,
                verified: true,
              });
            }
          }
        }
      }

      const extractedPropositions = propositions;
      if (extractedPropositions.length === 0) continue;

      const firstStatement = extractedPropositions[0]!.statement;
      let title = section.heading?.trim();
      if (!title) {
        const words = firstStatement.split(/\s+/).slice(0, 7).join(' ');
        title = words.replace(/[.,;:!?]+$/, '');
        if (title.length > 0) {
          title = title.charAt(0).toUpperCase() + title.slice(1);
        }
      }
      if (!title) title = source.title;

      conceptCounter += 1;
      let baseSlug = slugify(title);
      let slug = baseSlug;
      let suffix = 2;
      while (usedSlugs.has(slug)) {
        slug = `${baseSlug}-${suffix}`;
        suffix += 1;
      }
      usedSlugs.add(slug);

      concepts.push({
        id: `concept-${conceptCounter}`,
        slug,
        title,
        targetLevel: 4,
        summary: summarizePropositions(extractedPropositions, title),
        workedExample: buildWorkedExample(title, extractedPropositions),
        propositions: extractedPropositions,
      });
    }
  }

  // Ultimate fallback: derive one concept from the concatenated source text.
  if (concepts.length === 0 && sources.length > 0) {
    const firstSource = sources[0]!;
    const trimmed = firstSource.rawText.trim().replace(/\s+/g, ' ');
    const candidate = trimmed.slice(0, 500);
    if (candidate.length > 0 && !containsEllipsisConcatenation(candidate)) {
      const verify = verifyExcerptAgainstSource(candidate, firstSource.rawText, 0.85);
      const statement = cleanStatementText(candidate);
      const title = `Overview of ${firstSource.title}`;
      const prop: TtmProposition = {
        id: 'prop-1-1',
        kind: 'fact',
        statement,
        correction: null,
        sourceId: firstSource.id,
        locator: 'line 1',
        excerpt: candidate,
        matchScore: verify.matchScore,
        verified: verify.verified && verify.matchScore >= 0.85,
      };
      concepts.push({
        id: 'concept-1',
        slug: slugify(title),
        title,
        targetLevel: 4,
        summary: summarizePropositions([prop], title),
        workedExample: buildWorkedExample(title, [prop]),
        propositions: [prop],
      });
    }
  }

  return concepts;
}

// ----------------------------------------------------------------------------
// Question generation (deterministic, grounded)
// ----------------------------------------------------------------------------

function deterministicDistractors(
  correct: string,
  concept: TtmConcept,
  pool: string[],
): string[] {
  const normalizedCorrect = normalizeForGrounding(correct).toLowerCase();
  const distractors: string[] = [];
  const seen = new Set<string>([normalizedCorrect]);

  for (const candidate of pool) {
    const norm = normalizeForGrounding(candidate).toLowerCase();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    distractors.push(candidate);
    if (distractors.length >= 3) break;
  }

  const fallbackPool = [
    `${concept.title} has no prerequisites, constraints, or exceptions.`,
    `The exact opposite of the source claim about ${concept.title} is always true.`,
    `${concept.title} can be ignored because it never affects the outcome.`,
  ];
  for (const candidate of fallbackPool) {
    if (distractors.length >= 3) break;
    const norm = normalizeForGrounding(candidate).toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    distractors.push(candidate);
  }
  return distractors;
}

function buildQuestionsForConcepts(
  concepts: TtmConcept[],
  defaultQuestionFormat: 'mcq_primary' | 'mixed',
  idPrefix = 'q',
): TtmQuestion[] {
  const questions: TtmQuestion[] = [];
  const globalStatementPool: string[] = [];
  for (const concept of concepts) {
    for (const prop of concept.propositions) {
      globalStatementPool.push(prop.statement);
    }
  }

  let counter = 0;
  for (let cIdx = 0; cIdx < concepts.length; cIdx += 1) {
    const concept = concepts[cIdx]!;
    for (let pIdx = 0; pIdx < concept.propositions.length; pIdx += 1) {
      const prop = concept.propositions[pIdx]!;
      counter += 1;
      const useShortAnswer = defaultQuestionFormat === 'mixed' && counter % 2 === 0;
      const id = `${idPrefix}-${cIdx + 1}-${pIdx + 1}`;

      if (useShortAnswer) {
        questions.push({
          id,
          conceptId: concept.id,
          kind: 'short_answer',
          interactionType: 'short_answer_text',
          stem: `In your own words, state the key point about ${concept.title}.`,
          options: [],
          correctAnswer: prop.statement,
          explanation: prop.statement,
          sourceId: prop.sourceId,
          sourceLocator: prop.locator,
          sourceExcerpt: prop.excerpt,
          matchScore: prop.matchScore,
          verified: prop.verified,
        });
        continue;
      }

      const distractors = deterministicDistractors(
        prop.statement,
        concept,
        globalStatementPool.filter((s) => s !== prop.statement),
      );
      const options = [prop.statement, ...distractors.slice(0, 3)];
      // Deterministic rotation so the correct answer is not always first.
      const rotation = (concept.id.length + pIdx + cIdx) % options.length;
      const rotated = [
        ...options.slice(rotation),
        ...options.slice(0, rotation),
      ];

      questions.push({
        id,
        conceptId: concept.id,
        kind: 'mcq',
        interactionType: 'mcq_select_one',
        stem: `Which statement is best supported by the source on ${concept.title}?`,
        options: rotated,
        correctAnswer: prop.statement,
        explanation: `The verified source states: ${prop.statement}`,
        sourceId: prop.sourceId,
        sourceLocator: prop.locator,
        sourceExcerpt: prop.excerpt,
        matchScore: prop.matchScore,
        verified: prop.verified,
      });
    }
  }
  return questions;
}

// ----------------------------------------------------------------------------
// Lesson rendering
// ----------------------------------------------------------------------------

function sanitizeYamlScalar(value: string): string {
  return (
    value
      .replace(/[\r\n]+/g, ' ')
      .replace(/["']/g, '')
      .replace(/\s+/g, ' ')
      .trim() || 'Untitled Lesson'
  );
}

function renderLessonMarkdown(
  meta: { lessonUuid: string; order: number; title: string },
  conceptIds: string[],
  conceptsById: Map<string, TtmConcept>,
  learnerProfileSummary?: TtmLearnerProfileSummary,
): string {
  const concepts = conceptIds
    .map((id) => conceptsById.get(id))
    .filter((c): c is TtmConcept => Boolean(c));

  const bodyParts: string[] = [];
  let wordCount = 0;

  const profileNotes: string[] = [];
  if (learnerProfileSummary?.entryModalityRamp) {
    profileNotes.push(`Entry ramp: ${learnerProfileSummary.entryModalityRamp}`);
  }
  if (
    learnerProfileSummary?.weakModalities &&
    learnerProfileSummary.weakModalities.length > 0
  ) {
    profileNotes.push(
      `Extra scaffolding for: ${learnerProfileSummary.weakModalities.join(', ')}`,
    );
  }
  if (
    typeof learnerProfileSummary?.maxNovelElementsPerChunk === 'number' &&
    learnerProfileSummary.maxNovelElementsPerChunk > 0
  ) {
    profileNotes.push(
      `Chunk size tuned to ${learnerProfileSummary.maxNovelElementsPerChunk} novel elements.`,
    );
  }
  if (profileNotes.length > 0) {
    bodyParts.push(`> **Learner Profile Note:** ${profileNotes.join(' · ')}`);
  }

  for (const concept of concepts) {
    const section: string[] = [];
    section.push(`## ${concept.title}`);
    section.push(concept.summary);

    section.push('### Worked Example');
    section.push(`**Problem:** ${concept.workedExample.problem}`);
    if (concept.workedExample.steps.length > 0) {
      concept.workedExample.steps.forEach((step, idx) => {
        const cleaned = step.replace(/^Step\s+\d+:\s*/i, '');
        section.push(`${idx + 1}. ${cleaned}`);
      });
    }
    section.push(`**Final Answer:** ${concept.workedExample.finalAnswer}`);
    section.push(`**Faded Practice:** ${concept.workedExample.fadedPrompt}`);

    section.push('### Verified Source Propositions');
    for (const prop of concept.propositions) {
      const suffix = prop.verified
        ? ` _(source: ${prop.sourceId}, ${prop.locator})_`
        : ' _(unverified draft — requires human verification)_';
      section.push(`- ${prop.statement}${suffix}`);
    }

    const rendered = section.join('\n\n');
    wordCount += rendered.split(/\s+/).length;
    bodyParts.push(rendered);
  }

  const readingMinutes = Math.max(2, Math.ceil(wordCount / 180));
  const frontmatter = [
    '---',
    `lesson_uuid: ${meta.lessonUuid}`,
    `title: ${sanitizeYamlScalar(meta.title)}`,
    `order: ${meta.order}`,
    'concept_ids:',
    ...conceptIds.map((id) => `  - ${id}`),
    `reading_minutes: ${readingMinutes}`,
    '---',
    '',
  ].join('\n');

  return `${frontmatter}\n${bodyParts.join('\n\n')}\n`;
}

function buildLessons(
  concepts: TtmConcept[],
  learnerProfileSummary?: TtmLearnerProfileSummary,
  existingLessons?: TtmLesson[],
): TtmLesson[] {
  if (concepts.length === 0) return [];
  const conceptsById = new Map(concepts.map((c) => [c.id, c]));
  const maxPerChunkRaw = learnerProfileSummary?.maxNovelElementsPerChunk ?? 4;
  const maxPerChunk = Number.isFinite(maxPerChunkRaw)
    ? Math.min(10, Math.max(1, Math.floor(maxPerChunkRaw)))
    : 4;

  const lessons: TtmLesson[] = [];
  const assigned = new Set<string>();

  // Preserve existing lesson groupings & immutable lesson_uuid when editing.
  if (existingLessons && existingLessons.length > 0) {
    for (const existing of existingLessons) {
      const ids = existing.conceptIds.filter(
        (id) => conceptsById.has(id) && !assigned.has(id),
      );
      if (ids.length === 0) continue;
      ids.forEach((id) => assigned.add(id));
      const order = lessons.length;
      const title = existing.title;
      const relativePath = existing.relativePath || `lessons/${String(order + 1).padStart(2, '0')}-${slugify(title)}.md`;
      lessons.push({
        lessonUuid: existing.lessonUuid,
        order,
        title,
        relativePath,
        conceptIds: ids,
        markdown: renderLessonMarkdown(
          { lessonUuid: existing.lessonUuid, order, title },
          ids,
          conceptsById,
          learnerProfileSummary,
        ),
      });
    }
  }

  const remaining = concepts.filter((c) => !assigned.has(c.id));
  for (let i = 0; i < remaining.length; i += maxPerChunk) {
    const chunk = remaining.slice(i, i + maxPerChunk);
    const order = lessons.length;
    const title =
      chunk.length === 1
        ? chunk[0]!.title
        : `Part ${order + 1}: ${chunk[0]!.title} & More`;
    const lessonUuid = randomUUID();
    const relativePath = `lessons/${String(order + 1).padStart(2, '0')}-${slugify(title)}.md`;
    lessons.push({
      lessonUuid,
      order,
      title,
      relativePath,
      conceptIds: chunk.map((c) => c.id),
      markdown: renderLessonMarkdown(
        { lessonUuid, order, title },
        chunk.map((c) => c.id),
        conceptsById,
        learnerProfileSummary,
      ),
    });
  }

  return lessons;
}

// ----------------------------------------------------------------------------
// LLM TTM compilation (with deterministic fallback)
// ----------------------------------------------------------------------------

const DEFAULT_TTM_PRIMARY_MODEL: ProviderModelRef = {
  providerId: 'opencode_go',
  modelId: 'deepseek-v4.1-flash',
  displayName: 'DeepSeek V4.1 Flash (OpenCode Go)',
  burnTier: 'green',
  estimatedInputUsdPer1M: 0.14,
  estimatedOutputUsdPer1M: 0.28,
};

const LlmWorkedExampleSchema = z.object({
  problem: z.string().optional(),
  steps: z.array(z.string()).optional(),
  finalAnswer: z.string().optional(),
  fadedPrompt: z.string().optional(),
});

const LlmPropositionSchema = z.object({
  kind: z
    .enum(['fact', 'reasoning_chain', 'misconception', 'procedure'])
    .optional(),
  statement: z.string().min(1),
  correction: z.string().nullable().optional(),
  sourceId: z.string().optional(),
  locator: z.string().optional(),
  sourceLocator: z.string().optional(),
  excerpt: z.string().optional(),
  sourceExcerpt: z.string().optional(),
});

const LlmConceptSchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  name: z.string().optional(),
  slug: z.string().optional(),
  summary: z.string().optional(),
  targetLevel: z.number().int().min(1).max(5).optional(),
  workedExample: LlmWorkedExampleSchema.optional(),
  propositions: z.array(LlmPropositionSchema).default([]),
});

const LlmEdgeSchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  fromConceptId: z.string().optional(),
  toConceptId: z.string().optional(),
  relation: z
    .enum(['requires', 'related', 'contrasts_with', 'part_of'])
    .default('requires'),
  weight: z.number().positive().optional(),
});

const LlmQuestionSchema = z.object({
  concept: z.string().optional(),
  conceptSlug: z.string().optional(),
  conceptId: z.string().optional(),
  kind: z.string().optional(),
  interactionType: z.string().optional(),
  stem: z.string().min(1),
  options: z.array(z.string()).nullable().optional(),
  correctAnswer: z.string().min(1),
  explanation: z.string().optional(),
  sourceId: z.string().optional(),
  sourceLocator: z.string().optional(),
  sourceExcerpt: z.string().optional(),
});

const LlmTtmOutputSchema = z.object({
  concepts: z.array(LlmConceptSchema).min(1),
  edges: z.array(LlmEdgeSchema).default([]),
  questions: z.array(LlmQuestionSchema).default([]),
});

type LlmTtmOutput = z.infer<typeof LlmTtmOutputSchema>;

const TTM_COMPILER_SYSTEM_PROMPT = [
  'You are a strict curriculum compiler for Socrates.',
  'Convert the provided source texts into a structured course model.',
  'Every proposition and question MUST be grounded in a contiguous excerpt that appears verbatim in the source text (never use "..." ellipsis concatenation, never fabricate).',
  'Prefer atomic, unambiguous propositions with prerequisite DAG edges (requires/related/contrasts_with/part_of), concrete worked examples with faded steps, and unambiguous MCQ or short-answer questions.',
  'Return ONLY JSON with keys: concepts (title, slug, summary, targetLevel, workedExample{problem,steps,finalAnswer,fadedPrompt}, propositions[{kind,statement,correction,sourceId,locator,excerpt}]), edges[{fromConceptId,toConceptId,relation,weight}], questions[{conceptId,kind,interactionType,stem,options,correctAnswer,explanation,sourceId,sourceLocator,sourceExcerpt}].',
  'Use the exact sourceId values provided in the prompt.',
].join(' ');

function normalizeQuestionKind(
  rawKind: string | undefined,
  hasOptions: boolean,
): TtmQuestionKind {
  const lower = (rawKind ?? '').toLowerCase();
  if (lower.includes('clinical')) return 'clinical_vignette';
  if (lower.includes('cloze')) return 'anki_cloze';
  if (lower.includes('anki')) return 'anki_basic';
  if (lower.includes('short') || lower.includes('recall') || lower.includes('free')) {
    return 'short_answer';
  }
  if (lower.includes('mcq') || hasOptions) return 'mcq';
  return 'short_answer';
}

function resolveConceptRef(
  ref: string | undefined,
  concepts: TtmConcept[],
): TtmConcept | undefined {
  if (!ref) return undefined;
  const lower = ref.trim().toLowerCase();
  return concepts.find(
    (c) =>
      c.id.toLowerCase() === lower ||
      c.slug.toLowerCase() === lower ||
      c.title.toLowerCase() === lower,
  );
}

async function tryCompileWithLlm(
  input: TtmAuthoringInput,
  sources: TtmSource[],
): Promise<{ concepts: TtmConcept[]; edges: TtmEdge[]; questions: TtmQuestion[] } | null> {
  if (!input.router) return null;
  const primaryModel = input.primaryModel ?? DEFAULT_TTM_PRIMARY_MODEL;

  const sourceBlocks = sources
    .map((s, idx) => {
      const text =
        s.rawText.length > 8000
          ? s.rawText.slice(0, 8000)
          : s.rawText;
      return `--- SOURCE ${idx + 1} ---\nid: ${s.id}\ntitle: ${s.title}\nkind: ${s.kind}\n<<<TEXT\n${text}\nTEXT>>>`;
    })
    .join('\n\n');

  const profileBlock = input.learnerProfileSummary
    ? `\nLearner profile hints: ${JSON.stringify(input.learnerProfileSummary)}\n`
    : '';

  const userPrompt = [
    `Course title: ${input.courseTitle}`,
    `Course slug: ${input.courseSlug}`,
    `Domain: ${input.domain}`,
    `Default question format: ${input.defaultQuestionFormat ?? 'mcq_primary'}`,
    profileBlock,
    'Author the complete TTM draft JSON from these sources:',
    sourceBlocks,
  ].join('\n');

  let llmOutput: LlmTtmOutput | null = null;
  try {
    const routerLike = input.router as unknown as {
      completeStructured?: (options: unknown) => Promise<{
        offlineFallback?: boolean;
        data?: LlmTtmOutput | null;
      }>;
      generateStructured?: (options: unknown) => Promise<{
        offlineFallback?: boolean;
        data?: LlmTtmOutput | null;
      }>;
    };
    const structuredCall =
      routerLike.completeStructured?.bind(input.router) ??
      routerLike.generateStructured?.bind(input.router);
    if (!structuredCall) return null;
    const result = await structuredCall({
      slot: 'course_builder',
      primaryModel,
      systemPrompt: TTM_COMPILER_SYSTEM_PROMPT,
      temperature: 0.2,
      maxTokens: 4000,
      maxRepairRetries: 2,
      schema: LlmTtmOutputSchema,
      messages: [{ role: 'user', content: userPrompt }],
    });
    if (result.offlineFallback || !result.data) {
      return null;
    }
    llmOutput = result.data;
  } catch {
    return null;
  }

  const usedSlugs = new Set<string>();
  const usedIds = new Set<string>();
  const concepts: TtmConcept[] = [];
  let conceptIndex = 0;

  for (const llmConcept of llmOutput.concepts) {
    const rawTitle = (llmConcept.title ?? llmConcept.name ?? '').trim();
    if (!rawTitle) continue;
    conceptIndex += 1;
    const requestedId = llmConcept.id?.trim();
    let conceptId =
      requestedId && !usedIds.has(requestedId)
        ? requestedId
        : `concept-${conceptIndex}`;
    while (usedIds.has(conceptId)) {
      conceptIndex += 1;
      conceptId = `concept-${conceptIndex}`;
    }
    usedIds.add(conceptId);
    const baseSlug = slugify(llmConcept.slug ?? rawTitle);
    let slug = baseSlug;
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(slug);

    const propositions: TtmProposition[] = [];
    let propIndex = 0;
    for (const llmProp of llmConcept.propositions) {
      propIndex += 1;
      const statement = llmProp.statement.trim();
      const excerptInput = (
        llmProp.excerpt ??
        llmProp.sourceExcerpt ??
        statement
      ).trim();
      const ground = groundExcerptAgainstSources({
        excerpt: excerptInput,
        preferredSourceId: llmProp.sourceId,
        preferredLocator: llmProp.locator ?? llmProp.sourceLocator,
        sources,
      });
      propositions.push({
        id: `prop-${conceptIndex}-${propIndex}`,
        kind: llmProp.kind ?? classifyPropositionKind(statement),
        statement,
        correction: llmProp.correction ?? null,
        sourceId: ground.sourceId,
        locator: ground.locator,
        excerpt: ground.excerpt,
        matchScore: ground.matchScore,
        verified: ground.verified,
      });
    }

    if (propositions.length === 0) continue;

    const worked = llmConcept.workedExample;
    const workedExample: TtmWorkedExample = {
      problem: worked?.problem?.trim() || `Apply ${rawTitle} to a new scenario.`,
      steps:
        worked?.steps && worked.steps.length > 0
          ? worked.steps
          : propositions.slice(0, 3).map((p, idx) => `Step ${idx + 1}: ${p.statement}`),
      finalAnswer:
        worked?.finalAnswer?.trim() ||
        propositions[propositions.length - 1]!.statement,
      fadedPrompt:
        worked?.fadedPrompt?.trim() ||
        `Complete the missing step for ${rawTitle}: [blank].`,
    };

    concepts.push({
      id: conceptId,
      slug,
      title: rawTitle,
      targetLevel: llmConcept.targetLevel ?? 4,
      summary:
        llmConcept.summary?.trim() ||
        summarizePropositions(propositions, rawTitle),
      workedExample,
      propositions,
    });
  }

  if (concepts.length === 0) return null;

  const conceptIdSet = new Set(concepts.map((c) => c.id));
  const conceptByTitleOrSlug = new Map<string, TtmConcept>();
  for (const c of concepts) {
    conceptByTitleOrSlug.set(c.id.toLowerCase(), c);
    conceptByTitleOrSlug.set(c.slug.toLowerCase(), c);
    conceptByTitleOrSlug.set(c.title.toLowerCase(), c);
  }

  const edges: TtmEdge[] = [];
  for (const llmEdge of llmOutput.edges) {
    const fromRef = llmEdge.from ?? llmEdge.fromConceptId;
    const toRef = llmEdge.to ?? llmEdge.toConceptId;
    const fromConcept = resolveConceptRef(fromRef, concepts);
    const toConcept = resolveConceptRef(toRef, concepts);
    if (!fromConcept || !toConcept) continue;
    if (!conceptIdSet.has(fromConcept.id) || !conceptIdSet.has(toConcept.id)) continue;
    edges.push({
      fromConceptId: fromConcept.id,
      toConceptId: toConcept.id,
      relation: llmEdge.relation,
      weight: llmEdge.weight ?? 1.0,
    });
  }

  const questions: TtmQuestion[] = [];
  let questionIndex = 0;
  for (const llmQuestion of llmOutput.questions) {
    questionIndex += 1;
    const concept =
      resolveConceptRef(
        llmQuestion.conceptId ?? llmQuestion.concept ?? llmQuestion.conceptSlug,
        concepts,
      ) ??
      concepts.find((c) =>
        c.title.toLowerCase() === (llmQuestion.concept ?? '').trim().toLowerCase(),
      ) ??
      concepts[0];
    if (!concept) continue;
    const rawOptions = (llmQuestion.options ?? [])
      .map((o) => o.trim())
      .filter(Boolean);
    const kind = normalizeQuestionKind(llmQuestion.kind, rawOptions.length > 0);
    let options =
      kind === 'mcq' || kind === 'clinical_vignette'
        ? [...rawOptions]
        : [];
    if (kind === 'mcq' && options.length === 0) {
      const prop = concept.propositions[0];
      const statement = prop?.statement ?? llmQuestion.correctAnswer;
      const distractors = deterministicDistractors(
        llmQuestion.correctAnswer,
        concept,
        concept.propositions.map((p) => p.statement).filter((s) => s !== statement),
      );
      options = [llmQuestion.correctAnswer, ...distractors.slice(0, 3)];
    } else if (
      (kind === 'mcq' || kind === 'clinical_vignette') &&
      !options.includes(llmQuestion.correctAnswer)
    ) {
      options = [llmQuestion.correctAnswer, ...options];
    }

    const fallbackProp = concept.propositions[0];
    const excerptInput = (
      llmQuestion.sourceExcerpt ??
      fallbackProp?.excerpt ??
      llmQuestion.correctAnswer
    ).trim();
    const ground = groundExcerptAgainstSources({
      excerpt: excerptInput,
      preferredSourceId: llmQuestion.sourceId ?? fallbackProp?.sourceId,
      preferredLocator: llmQuestion.sourceLocator ?? fallbackProp?.locator,
      sources,
    });

    questions.push({
      id: `q-llm-${questionIndex}`,
      conceptId: concept.id,
      kind,
      interactionType:
        llmQuestion.interactionType?.trim() ||
        (kind === 'mcq'
          ? 'mcq_select_one'
          : kind === 'clinical_vignette'
            ? 'clinical_vignette_mcq'
            : 'short_answer_text'),
      stem: llmQuestion.stem.trim(),
      options,
      correctAnswer: llmQuestion.correctAnswer.trim(),
      explanation:
        llmQuestion.explanation?.trim() || fallbackProp?.statement || '',
      sourceId: ground.sourceId,
      sourceLocator: ground.locator,
      sourceExcerpt: ground.excerpt,
      matchScore: ground.matchScore,
      verified: ground.verified,
    });
  }

  const finalQuestions =
    questions.length > 0
      ? questions
      : buildQuestionsForConcepts(
          concepts,
          input.defaultQuestionFormat ?? 'mcq_primary',
          'q',
        );

  return { concepts, edges, questions: finalQuestions };
}

// ----------------------------------------------------------------------------
// Stats & lesson assembly
// ----------------------------------------------------------------------------

export function computeTtmDraftStats(
  concepts: TtmConcept[],
  questions: TtmQuestion[],
  dagCyclesRemoved: number,
): TtmDraftStats {
  let totalPropositions = 0;
  let verifiedPropositions = 0;
  for (const concept of concepts) {
    for (const prop of concept.propositions) {
      totalPropositions += 1;
      if (prop.verified) verifiedPropositions += 1;
    }
  }
  const totalQuestions = questions.length;
  const verifiedQuestions = questions.filter((q) => q.verified).length;
  return {
    totalPropositions,
    verifiedPropositions,
    totalQuestions,
    verifiedQuestions,
    rejectedUnverifiedCount:
      totalPropositions - verifiedPropositions + (totalQuestions - verifiedQuestions),
    dagCyclesRemoved,
  };
}

// ----------------------------------------------------------------------------
// Public compile API
// ----------------------------------------------------------------------------

function normalizeSources(
  rawSources: readonly TtmAuthoringSourceInput[],
): TtmSource[] {
  const usedIds = new Set<string>();
  const sources: TtmSource[] = [];
  rawSources.forEach((src, index) => {
    const baseId = (src.id ?? `src-${index + 1}`).trim() || `src-${index + 1}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    const rawText = src.rawText ?? '';
    sources.push({
      id,
      title: (src.title ?? '').trim() || `Source ${index + 1}`,
      kind: src.kind ?? 'user_note',
      sha256: sha256Hex(normalizeForGrounding(rawText)),
      rawText,
      ...(src.openLicensed === true ? { openLicensed: true } : {}),
    });
  });
  return sources;
}

export async function compileTtmCourseDraft(
  input: TtmAuthoringInput,
): Promise<TtmCourseDraft> {
  if (!input.courseSlug || !input.courseSlug.trim()) {
    throw new Error('TTM_AUTHORING_ERROR: courseSlug is required');
  }
  if (!input.courseTitle || !input.courseTitle.trim()) {
    throw new Error('TTM_AUTHORING_ERROR: courseTitle is required');
  }
  if (!input.domain || !input.domain.trim()) {
    throw new Error('TTM_AUTHORING_ERROR: domain is required');
  }
  if (!Array.isArray(input.sources) || input.sources.length === 0) {
    throw new Error('TTM_AUTHORING_ERROR: at least one source is required');
  }
  const usableSources = input.sources.filter((s) => (s.rawText ?? '').trim().length > 0);
  if (usableSources.length === 0) {
    throw new Error('TTM_AUTHORING_ERROR: sources must contain non-empty rawText');
  }

  const sources = normalizeSources(usableSources);
  const defaultQuestionFormat = input.defaultQuestionFormat ?? 'mcq_primary';

  let concepts: TtmConcept[];
  let edges: TtmEdge[];
  let questions: TtmQuestion[];
  let generatedBy: 'llm_ttm' | 'deterministic_ttm';

  const llmResult = await tryCompileWithLlm(input, sources);
  if (llmResult) {
    concepts = llmResult.concepts;
    edges = llmResult.edges;
    questions = llmResult.questions;
    generatedBy = 'llm_ttm';
  } else {
    concepts = extractDeterministicConcepts(sources);
    if (concepts.length === 0) {
      throw new Error(
        'TTM_AUTHORING_ERROR: could not extract any grounded concept from the provided sources',
      );
    }
    // Deterministic prerequisite chain in source order (concept i requires
    // concept i-1) so the DAG is useful out of the box and always acyclic.
    const chainEdges: TtmEdge[] = [];
    for (let i = 1; i < concepts.length; i += 1) {
      chainEdges.push({
        fromConceptId: concepts[i]!.id,
        toConceptId: concepts[i - 1]!.id,
        relation: 'requires',
        weight: 1.0,
      });
    }
    edges = chainEdges;
    questions = buildQuestionsForConcepts(concepts, defaultQuestionFormat, 'q');
    generatedBy = 'deterministic_ttm';
  }

  const validatedEdges = validateAndBreakDagCycles(edges);
  const dagCyclesRemoved = validatedEdges.removedCount;
  const lessons = buildLessons(concepts, input.learnerProfileSummary);
  const stats = computeTtmDraftStats(
    concepts,
    questions,
    dagCyclesRemoved,
  );

  return {
    draftId: randomUUID(),
    courseSlug: input.courseSlug.trim(),
    courseTitle: input.courseTitle.trim(),
    domain: input.domain.trim(),
    defaultQuestionFormat,
    generatedBy,
    sources,
    concepts,
    edges: Array.from(validatedEdges),
    questions,
    lessons,
    stats,
  };
}

// ----------------------------------------------------------------------------
// Human review / edit / re-verification
// ----------------------------------------------------------------------------

export interface TtmConceptEdit {
  id: string;
  title?: string;
  slug?: string;
  summary?: string;
  targetLevel?: number;
  workedExample?: TtmWorkedExample;
  propositions?: TtmProposition[];
}

export interface TtmDraftEdits {
  courseTitle?: string;
  domain?: string;
  defaultQuestionFormat?: 'mcq_primary' | 'mixed';
  concepts?:
    | TtmConceptEdit[]
    | Record<string, Omit<Partial<TtmConceptEdit>, 'id'>>;
  conceptTitles?: Record<string, string>;
  conceptTitleEdits?: Record<string, string>;
  propositions?:
    | Array<Partial<TtmProposition> & { id: string; conceptId?: string }>
    | Record<string, Partial<TtmProposition>>;
  questions?:
    | Array<Partial<TtmQuestion> & { id: string }>
    | Record<string, Partial<TtmQuestion>>;
  edges?: TtmEdge[] | { edges: TtmEdge[] };
  addConcepts?: TtmConcept[];
  removeConceptIds?: string[];
  removeQuestionIds?: string[];
}

function reverifyProposition(
  prop: TtmProposition,
  sourcesById: Map<string, TtmSource>,
): TtmProposition {
  const source = sourcesById.get(prop.sourceId);
  if (!source) {
    return { ...prop, matchScore: 0, verified: false };
  }
  const result = verifyExcerptAgainstSource(prop.excerpt, source.rawText, 0.85);
  return {
    ...prop,
    matchScore: result.matchScore,
    verified: result.verified && result.matchScore >= 0.85,
  };
}

function reverifyQuestion(
  question: TtmQuestion,
  sourcesById: Map<string, TtmSource>,
): TtmQuestion {
  const source = sourcesById.get(question.sourceId);
  if (!source) {
    return { ...question, matchScore: 0, verified: false };
  }
  const result = verifyExcerptAgainstSource(
    question.sourceExcerpt,
    source.rawText,
    0.85,
  );
  return {
    ...question,
    matchScore: result.matchScore,
    verified: result.verified && result.matchScore >= 0.85,
  };
}

export function applyTtmDraftEdits(
  draft: TtmCourseDraft,
  edits: TtmDraftEdits,
): TtmCourseDraft {
  const sourceSnapshot = draft.sources.map((s) => ({ ...s }));
  const sourcesById = new Map(sourceSnapshot.map((s) => [s.id, s]));

  const courseTitle = edits.courseTitle?.trim() || draft.courseTitle;
  const domain = edits.domain?.trim() || draft.domain;
  const defaultQuestionFormat =
    edits.defaultQuestionFormat ?? draft.defaultQuestionFormat;

  let concepts: TtmConcept[] = draft.concepts.map((c) => ({
    ...c,
    workedExample: {
      ...c.workedExample,
      steps: [...c.workedExample.steps],
    },
    propositions: c.propositions.map((p) => ({ ...p })),
  }));

  let questions: TtmQuestion[] = draft.questions.map((q) => ({
    ...q,
    options: [...q.options],
  }));

  // Concept edits (accept array or id-keyed record)
  const conceptEditList: TtmConceptEdit[] = Array.isArray(edits.concepts)
    ? edits.concepts
    : edits.concepts && typeof edits.concepts === 'object'
      ? Object.entries(edits.concepts).map(([id, patch]) => ({
          id,
          ...(patch as Omit<TtmConceptEdit, 'id'>),
        }))
      : [];
  for (const conceptEdit of conceptEditList) {
    const target = concepts.find(
      (c) => c.id === conceptEdit.id || c.slug === conceptEdit.id,
    );
    if (!target) continue;
    if (conceptEdit.title !== undefined && conceptEdit.title.trim()) {
      target.title = conceptEdit.title.trim();
    }
    if (conceptEdit.slug !== undefined && conceptEdit.slug.trim()) {
      target.slug = slugify(conceptEdit.slug);
    }
    if (conceptEdit.summary !== undefined) {
      target.summary = conceptEdit.summary;
    }
    if (conceptEdit.targetLevel !== undefined) {
      target.targetLevel = Math.min(5, Math.max(1, Math.round(conceptEdit.targetLevel)));
    }
    if (conceptEdit.workedExample) {
      target.workedExample = {
        ...target.workedExample,
        ...conceptEdit.workedExample,
        steps: conceptEdit.workedExample.steps
          ? [...conceptEdit.workedExample.steps]
          : target.workedExample.steps,
      };
    }
    if (conceptEdit.propositions) {
      target.propositions = conceptEdit.propositions.map((p) => ({ ...p }));
    }
  }

  const titleEditMap = {
    ...(edits.conceptTitleEdits ?? {}),
    ...(edits.conceptTitles ?? {}),
  };
  for (const [conceptId, title] of Object.entries(titleEditMap)) {
    const target = concepts.find((c) => c.id === conceptId || c.slug === conceptId);
    if (target && typeof title === 'string' && title.trim()) {
      target.title = title.trim();
    }
  }

  if (edits.addConcepts) {
    for (const added of edits.addConcepts) {
      concepts.push({
        ...added,
        workedExample: {
          ...added.workedExample,
          steps: [...added.workedExample.steps],
        },
        propositions: added.propositions.map((p) => ({ ...p })),
      });
    }
  }

  // Proposition edits (by id, optionally moving conceptId)
  const propositionEditList: Array<Partial<TtmProposition> & { id: string; conceptId?: string }> =
    Array.isArray(edits.propositions)
      ? edits.propositions
      : edits.propositions && typeof edits.propositions === 'object'
        ? Object.entries(edits.propositions).map(([id, patch]) => ({
            id,
            ...(patch as Partial<TtmProposition>),
          }))
        : [];
  if (propositionEditList.length > 0) {
    for (const propEdit of propositionEditList) {
      let found: TtmProposition | undefined;
      let hostConcept: TtmConcept | undefined;
      for (const concept of concepts) {
        const match = concept.propositions.find((p) => p.id === propEdit.id);
        if (match) {
          found = match;
          hostConcept = concept;
          break;
        }
      }
      if (found && hostConcept) {
        Object.assign(found, propEdit, {
          correction:
            propEdit.correction !== undefined
              ? propEdit.correction
              : found.correction,
        });
        if (propEdit.conceptId && propEdit.conceptId !== hostConcept.id) {
          const destination = concepts.find((c) => c.id === propEdit.conceptId);
          if (destination) {
            hostConcept.propositions = hostConcept.propositions.filter(
              (p) => p.id !== found!.id,
            );
            destination.propositions.push(found);
          }
        }
      } else if (propEdit.conceptId) {
        const destination = concepts.find((c) => c.id === propEdit.conceptId);
        if (destination) {
          destination.propositions.push({
            id: propEdit.id,
            kind: propEdit.kind ?? 'fact',
            statement: propEdit.statement ?? '',
            correction: propEdit.correction ?? null,
            sourceId: propEdit.sourceId ?? '',
            locator: propEdit.locator ?? 'line 1',
            excerpt: propEdit.excerpt ?? propEdit.statement ?? '',
            matchScore: propEdit.matchScore ?? 0,
            verified: propEdit.verified ?? false,
          });
        }
      }
    }
  }

  if (edits.removeConceptIds && edits.removeConceptIds.length > 0) {
    const removeSet = new Set(edits.removeConceptIds);
    concepts = concepts.filter((c) => !removeSet.has(c.id));
    questions = questions.filter((q) => !removeSet.has(q.conceptId));
  }

  const validConceptIds = new Set(concepts.map((c) => c.id));

  // Question edits (merge by id; append new ones)
  const questionEditList: Array<Partial<TtmQuestion> & { id: string }> = Array.isArray(
    edits.questions,
  )
    ? edits.questions
    : edits.questions && typeof edits.questions === 'object'
      ? Object.entries(edits.questions).map(([id, patch]) => ({
          id,
          ...(patch as Partial<TtmQuestion>),
        }))
      : [];
  if (questionEditList.length > 0) {
    for (const questionEdit of questionEditList) {
      const existing = questions.find((q) => q.id === questionEdit.id);
      if (existing) {
        Object.assign(existing, questionEdit);
        if (
          questionEdit.options !== undefined &&
          Array.isArray(questionEdit.options)
        ) {
          existing.options = [...questionEdit.options];
        }
      } else {
        const conceptId =
          questionEdit.conceptId && validConceptIds.has(questionEdit.conceptId)
            ? questionEdit.conceptId
            : concepts[0]?.id ?? '';
        questions.push({
          id: questionEdit.id,
          conceptId,
          kind: questionEdit.kind ?? 'mcq',
          interactionType: questionEdit.interactionType ?? 'mcq_select_one',
          stem: questionEdit.stem ?? '',
          options: questionEdit.options ? [...questionEdit.options] : [],
          correctAnswer: questionEdit.correctAnswer ?? '',
          explanation: questionEdit.explanation ?? '',
          sourceId: questionEdit.sourceId ?? '',
          sourceLocator: questionEdit.sourceLocator ?? '',
          sourceExcerpt: questionEdit.sourceExcerpt ?? '',
          matchScore: questionEdit.matchScore ?? 0,
          verified: questionEdit.verified ?? false,
        });
      }
    }
  }

  if (edits.removeQuestionIds && edits.removeQuestionIds.length > 0) {
    const removeSet = new Set(edits.removeQuestionIds);
    questions = questions.filter((q) => !removeSet.has(q.id));
  }

  // Keep questions attached to surviving concepts.
  questions = questions.filter((q) => !q.conceptId || validConceptIds.has(q.conceptId));

  // Re-verify all proposition and question spans against sources.
  concepts = concepts.map((c) => ({
    ...c,
    propositions: c.propositions.map((p) =>
      reverifyProposition(p, sourcesById),
    ),
  }));
  questions = questions.map((q) => reverifyQuestion(q, sourcesById));

  // Edges: explicit replacement or filter to surviving concepts, then DAG check.
  let rawEdges: TtmEdge[];
  if (edits.edges) {
    const edgeList = Array.isArray(edits.edges)
      ? edits.edges
      : edits.edges && typeof edits.edges === 'object' && Array.isArray(edits.edges.edges)
        ? edits.edges.edges
        : [];
    rawEdges = edgeList.map((e) => ({ ...e }));
  } else {
    rawEdges = draft.edges.map((e) => ({ ...e }));
  }
  rawEdges = rawEdges.filter(
    (e) =>
      validConceptIds.has(e.fromConceptId) &&
      validConceptIds.has(e.toConceptId),
  );
  const validatedEdges = validateAndBreakDagCycles(rawEdges);
  const dagCyclesRemoved = validatedEdges.removedCount;

  // Rebuild lessons preserving existing lessonUuids/grouping.
  const lessons = buildLessons(concepts, undefined, draft.lessons);

  const stats = computeTtmDraftStats(concepts, questions, dagCyclesRemoved);

  return {
    ...draft,
    courseTitle,
    domain,
    defaultQuestionFormat,
    concepts,
    edges: Array.from(validatedEdges),
    questions,
    lessons,
    stats,
  };
}

// ----------------------------------------------------------------------------
// Publish to a shareable course package directory
// ----------------------------------------------------------------------------

function safeSourceFileName(sourceId: string, index: number): string {
  const trimmed = sourceId.trim();
  if (trimmed && /^[A-Za-z0-9._-]+$/.test(trimmed) && !trimmed.startsWith('.')) {
    return `${trimmed}.txt`;
  }
  const base = slugify(trimmed) || `source-${index + 1}`;
  return `${base}.txt`;
}

export interface PublishTtmCourseResult {
  courseDir: string;
  manifestPath: string;
}

const TTM_COURSE_SLUG_REGEX = /^[a-z0-9][a-z0-9-_]{0,80}$/;

function assertContainedRelativePath(
  resolvedRoot: string,
  relativePath: string,
): string {
  if (typeof relativePath !== 'string' || relativePath.trim().length === 0) {
    throw new Error(`Path traversal rejected: ${String(relativePath)}`);
  }
  if (
    relativePath.includes('\0') ||
    /^[A-Za-z]:/.test(relativePath) ||
    /^[/\\]/.test(relativePath)
  ) {
    throw new Error(`Path traversal rejected: ${relativePath}`);
  }
  const segments = relativePath.split(/[/\\]/);
  if (segments.some((seg) => seg === '..')) {
    throw new Error(`Path traversal rejected: ${relativePath}`);
  }
  const normalizedRoot = path.resolve(resolvedRoot);
  const fullPath = path.resolve(normalizedRoot, relativePath);
  if (fullPath !== normalizedRoot && !fullPath.startsWith(normalizedRoot + path.sep)) {
    throw new Error(`Path traversal rejected: ${relativePath}`);
  }
  return fullPath;
}

function validateTtmDraftForPublish(draft: TtmCourseDraft): void {
  if (!draft || typeof draft !== 'object') {
    throw new Error('Invalid TTM draft: draft object is required');
  }
  if (
    typeof draft.courseSlug !== 'string' ||
    !TTM_COURSE_SLUG_REGEX.test(draft.courseSlug)
  ) {
    throw new Error(
      `Invalid TTM draft: courseSlug "${String(draft.courseSlug)}" must match /^[a-z0-9][a-z0-9-_]{0,80}$/`,
    );
  }
  if (typeof draft.courseTitle !== 'string' || draft.courseTitle.trim().length === 0) {
    throw new Error('Invalid TTM draft: courseTitle is required');
  }
  if (typeof draft.domain !== 'string' || draft.domain.trim().length === 0) {
    throw new Error('Invalid TTM draft: domain is required');
  }
  if (typeof draft.draftId !== 'string' || draft.draftId.trim().length === 0) {
    throw new Error('Invalid TTM draft: draftId is required');
  }
  if (!Array.isArray(draft.sources)) {
    throw new Error('Invalid TTM draft: sources must be an array');
  }
  if (!Array.isArray(draft.concepts)) {
    throw new Error('Invalid TTM draft: concepts must be an array');
  }
  if (!Array.isArray(draft.edges)) {
    throw new Error('Invalid TTM draft: edges must be an array');
  }
  if (!Array.isArray(draft.questions)) {
    throw new Error('Invalid TTM draft: questions must be an array');
  }
  if (!Array.isArray(draft.lessons)) {
    throw new Error('Invalid TTM draft: lessons must be an array');
  }
  for (const source of draft.sources) {
    if (
      !source ||
      typeof source !== 'object' ||
      typeof source.id !== 'string' ||
      source.id.trim().length === 0 ||
      typeof source.title !== 'string'
    ) {
      throw new Error('Invalid TTM draft: malformed source entry');
    }
  }
  for (const lesson of draft.lessons) {
    if (
      !lesson ||
      typeof lesson !== 'object' ||
      typeof lesson.lessonUuid !== 'string' ||
      lesson.lessonUuid.trim().length === 0 ||
      typeof lesson.title !== 'string' ||
      !Array.isArray(lesson.conceptIds)
    ) {
      throw new Error('Invalid TTM draft: malformed lesson entry');
    }
  }
}

export function publishTtmCourseDraftToDirectory(
  draft: TtmCourseDraft,
  targetCourseDir: string,
): PublishTtmCourseResult {
  validateTtmDraftForPublish(draft);

  const resolvedRoot = path.resolve(targetCourseDir);
  const parentDir = path.dirname(resolvedRoot);
  fs.mkdirSync(parentDir, { recursive: true });

  const stagingDir = path.join(parentDir, `.staging-${randomUUID()}`);

  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    const sourcesDir = assertContainedRelativePath(stagingDir, 'sources');
    const lessonsDir = assertContainedRelativePath(stagingDir, 'lessons');
    const questionsDir = assertContainedRelativePath(stagingDir, 'questions');
    fs.mkdirSync(sourcesDir, { recursive: true });
    fs.mkdirSync(lessonsDir, { recursive: true });
    fs.mkdirSync(questionsDir, { recursive: true });

    // 1. Sources: omit rawText for private/copyrighted pdf & user_note unless openLicensed === true
    const sourceEntries: Array<{
      id: string;
      kind: TtmSourceKind;
      title: string;
      uriOrPath?: string;
      sha256?: string;
      openLicensed?: boolean;
      rawTextOmitted?: boolean;
    }> = [];

    draft.sources.forEach((source, index) => {
      const isPrivateSource =
        (source.kind === 'pdf' || source.kind === 'user_note') &&
        source.openLicensed !== true;

      if (isPrivateSource) {
        // Privacy boundary (HIGH-04): store only citation metadata in shareable courses/<slug>/sources/
        sourceEntries.push({
          id: source.id,
          kind: source.kind,
          title: source.title,
          sha256: source.sha256,
          openLicensed: false,
          rawTextOmitted: true,
        });
        return;
      }

      const fileName = safeSourceFileName(source.id, index);
      const relativePath = `sources/${fileName}`;
      assertContainedRelativePath(resolvedRoot, relativePath);
      const stagedSourcePath = assertContainedRelativePath(stagingDir, relativePath);
      fs.mkdirSync(path.dirname(stagedSourcePath), { recursive: true });
      fs.writeFileSync(stagedSourcePath, source.rawText ?? '', 'utf8');
      sourceEntries.push({
        id: source.id,
        kind: source.kind,
        title: source.title,
        uriOrPath: relativePath,
        ...(source.openLicensed === true ? { openLicensed: true } : {}),
      });
    });

    const stagedSourcesIndexPath = assertContainedRelativePath(
      stagingDir,
      'sources/index.json',
    );
    fs.writeFileSync(
      stagedSourcesIndexPath,
      JSON.stringify({ sources: sourceEntries }, null, 2),
      'utf8',
    );

    // 2. graph.json — only attach verified spans (grounding gate never bypassed)
    const graph = {
      concepts: draft.concepts.map((concept) => ({
        id: concept.id,
        slug: concept.slug,
        canonicalKey: `ttm.${draft.courseSlug}.${concept.slug}`,
        title: concept.title,
        domain: draft.domain,
        targetLevel: concept.targetLevel,
        propositions: concept.propositions.map((prop) => ({
          id: prop.id,
          kind: prop.kind,
          statement: prop.statement,
          correction: prop.correction,
          sources: prop.verified
            ? [
                {
                  sourceId: prop.sourceId,
                  locator: prop.locator,
                  excerpt: prop.excerpt,
                },
              ]
            : [],
        })),
      })),
      edges: draft.edges.map((edge) => ({
        fromConceptId: edge.fromConceptId,
        toConceptId: edge.toConceptId,
        relation: edge.relation,
        weight: edge.weight,
      })),
    };
    const stagedGraphPath = assertContainedRelativePath(stagingDir, 'graph.json');
    fs.writeFileSync(stagedGraphPath, JSON.stringify(graph, null, 2), 'utf8');

    // 3. Lessons
    const lessons =
      draft.lessons.length > 0
        ? draft.lessons
        : buildLessons(draft.concepts, undefined);

    const manifestLessons = lessons.map((lesson, idx) => {
      const order = Number.isFinite(lesson.order) ? lesson.order : idx;
      const rawRelativePath =
        lesson.relativePath && lesson.relativePath.trim()
          ? lesson.relativePath
          : `lessons/${String(order + 1).padStart(2, '0')}-${slugify(lesson.title)}.md`;
      // Validate raw path BEFORE any separator normalization so leading '\' or Windows drives are rejected
      assertContainedRelativePath(resolvedRoot, rawRelativePath);
      const relativePath = rawRelativePath.replace(/\\/g, '/');
      const fullPath = assertContainedRelativePath(stagingDir, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const markdown =
        lesson.markdown && lesson.markdown.trim().length > 0
          ? lesson.markdown
          : renderLessonMarkdown(
              { lessonUuid: lesson.lessonUuid, order, title: lesson.title },
              lesson.conceptIds,
              new Map(draft.concepts.map((c) => [c.id, c])),
            );
      fs.writeFileSync(fullPath, markdown, 'utf8');
      return {
        lessonUuid: lesson.lessonUuid,
        order,
        title: lesson.title,
        relativePath,
        conceptIds: lesson.conceptIds,
      };
    });

    // 4. course.json manifest
    const manifest = {
      schemaVersion: '1.0.0',
      courseUuid: draft.draftId,
      slug: draft.courseSlug,
      title: draft.courseTitle,
      domain: draft.domain,
      contentVersion: '1.0.0',
      licence: 'MIT',
      authors: ['Socrates TTM Authoring Studio'],
      lessons: manifestLessons,
    };
    const stagedManifestPath = assertContainedRelativePath(stagingDir, 'course.json');
    fs.writeFileSync(stagedManifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // 5. questions/bank.jsonl
    const questionLines = draft.questions.map((q) => {
      const optionsForFile =
        q.options && q.options.length > 0 ? q.options : null;
      const record: Record<string, unknown> = {
        id: q.id,
        conceptId: q.conceptId,
        kind: q.kind,
        stem: q.stem,
        options: optionsForFile,
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
        sourceId: q.sourceId || undefined,
        sourceLocator: q.sourceLocator || undefined,
        sourceExcerpt: q.sourceExcerpt || undefined,
        humanConfirmed: false,
        tags: [draft.courseSlug, q.interactionType].filter(Boolean),
      };
      return JSON.stringify(record);
    });
    const stagedQuestionsPath = assertContainedRelativePath(
      stagingDir,
      'questions/bank.jsonl',
    );
    fs.writeFileSync(
      stagedQuestionsPath,
      questionLines.length > 0 ? `${questionLines.join('\n')}\n` : '',
      'utf8',
    );

    // 6. Atomic commit from stagingDir -> resolvedRoot
    const backupDir = path.join(parentDir, `.backup-${randomUUID()}`);
    let movedExisting = false;
    try {
      if (fs.existsSync(resolvedRoot)) {
        fs.renameSync(resolvedRoot, backupDir);
        movedExisting = true;
      }
      fs.renameSync(stagingDir, resolvedRoot);
    } catch (renameErr) {
      if (movedExisting && !fs.existsSync(resolvedRoot) && fs.existsSync(backupDir)) {
        fs.renameSync(backupDir, resolvedRoot);
      }
      throw renameErr;
    }

    if (movedExisting && fs.existsSync(backupDir)) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }

    return {
      courseDir: resolvedRoot,
      manifestPath: path.join(resolvedRoot, 'course.json'),
    };
  } catch (err) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    throw err;
  }
}
