import {
  ExtractedMasteryProposalSchema,
  type ExtractedMasteryProposal,
} from '@socrates/contracts';

const MIN_VERBATIM_QUOTE_CHARS = 25;

const POLITE_AGREEMENT_PHRASES = [
  'that makes total sense',
  'that makes sense',
  'makes total sense',
  'makes sense',
  'i got it',
  'got it',
  'i understand',
  'understood',
  'i see',
  'sounds good',
  'thank you',
  'thanks',
  'uh huh',
  'mm hmm',
  'mmhmm',
  'alright',
  'all right',
  'okay',
  'ok',
  'yeah',
  'yep',
  'yes',
  'right',
  'sure',
  'cool',
  'nice',
  'totally',
  'definitely',
  'exactly',
  'true',
];

const TUTOR_LINE_PREFIX = /^(?:tutor|assistant|ai|socrates|teacher)\s*:/i;
const LEARNER_LINE_PREFIX = /^(?:learner|student|user)\s*:/i;

function normalizeForMatching(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns `true` if the utterance consists ONLY of polite agreement / filler
 * (or is empty), and therefore MUST NOT be used to grant mastery.
 */
export function filterPoliteAgreementOnly(utterance: string): boolean {
  let remaining = normalizeForMatching(utterance);
  if (!remaining) return true;

  for (const phrase of POLITE_AGREEMENT_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    remaining = remaining.replace(new RegExp(`\\b${escaped}\\b`, 'g'), ' ');
  }

  remaining = remaining.replace(/\s+/g, ' ').trim();
  if (!remaining) return true;

  const words = remaining.split(' ').filter((w) => w.length >= 2);
  return remaining.length < 10 || words.length < 2;
}

/**
 * Verifies that `quote` exists literally inside `transcript`
 * (case-insensitive trimmed substring check).
 */
export function verifyVerbatimQuote(quote: string, transcript: string): boolean {
  const trimmed = quote.trim();
  if (!trimmed) return false;
  return transcript.toLowerCase().includes(trimmed.toLowerCase());
}

function extractLearnerUtteranceCandidates(transcript: string): string[] {
  const lines = transcript.split(/\r?\n/);
  const learnerSegments: string[] = [];

  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) continue;

    if (TUTOR_LINE_PREFIX.test(trimmedLine)) {
      continue;
    }

    let content = trimmedLine;
    if (LEARNER_LINE_PREFIX.test(trimmedLine)) {
      content = trimmedLine.replace(LEARNER_LINE_PREFIX, '').trim();
    }

    if (content) {
      learnerSegments.push(content);
    }
  }

  const candidates: string[] = [];
  for (const segment of learnerSegments) {
    // Split into sentence-like spans while keeping exact substrings of `transcript`
    const parts = segment
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const part of parts) {
      if (part.endsWith('?')) {
        // Questions asked by the learner are not recall assertions
        continue;
      }
      candidates.push(part);
    }

    if (parts.length > 1 && !segment.endsWith('?')) {
      candidates.push(segment);
    }
  }

  return candidates;
}

function countMatchedKeyTerms(
  utterance: string,
  keyTerms: readonly string[],
): string[] {
  const normUtterance = normalizeForMatching(utterance);
  const utteranceTokens = new Set(
    normUtterance
      .split(/\s+/)
      .flatMap((t) => t.split('-'))
      .filter(Boolean),
  );

  const matched: string[] = [];
  for (const term of keyTerms) {
    const normTerm = normalizeForMatching(term);
    if (!normTerm) continue;

    if (normTerm.includes(' ')) {
      if (normUtterance.includes(normTerm)) {
        matched.push(term);
      }
    } else if (utteranceTokens.has(normTerm)) {
      matched.push(term);
    } else if (normTerm.length >= 4) {
      for (const tok of utteranceTokens) {
        if (
          tok.length >= 4 &&
          (tok.startsWith(normTerm) || normTerm.startsWith(tok)) &&
          Math.abs(tok.length - normTerm.length) <= 4
        ) {
          matched.push(term);
          break;
        }
      }
    }
  }

  return matched;
}

export interface KnownConceptForExtraction {
  conceptId: string;
  conceptTitle: string;
  propositionId?: string | null;
  keyTerms: string[];
}

export interface ExtractMasteryProposalsInput {
  sessionId: string;
  transcript: string;
  knownConcepts: KnownConceptForExtraction[];
  nowIso?: string;
}

export function extractMasteryProposalsFromTranscript(
  input: ExtractMasteryProposalsInput,
): ExtractedMasteryProposal[] {
  const createdAt = input.nowIso ?? new Date().toISOString();
  const candidates = extractLearnerUtteranceCandidates(input.transcript).filter(
    (c) =>
      c.length >= MIN_VERBATIM_QUOTE_CHARS &&
      !filterPoliteAgreementOnly(c) &&
      verifyVerbatimQuote(c, input.transcript),
  );

  if (candidates.length === 0) {
    return [];
  }

  const proposals: ExtractedMasteryProposal[] = [];

  for (const concept of input.knownConcepts) {
    if (concept.keyTerms.length === 0) continue;

    const minRequired = Math.min(2, concept.keyTerms.length);
    let bestQuote: string | null = null;
    let bestMatchedTerms: string[] = [];

    for (const candidate of candidates) {
      const matched = countMatchedKeyTerms(candidate, concept.keyTerms);
      if (matched.length < minRequired) continue;

      if (
        matched.length > bestMatchedTerms.length ||
        (matched.length === bestMatchedTerms.length &&
          bestQuote !== null &&
          candidate.length < bestQuote.length)
      ) {
        bestQuote = candidate;
        bestMatchedTerms = matched;
      }
    }

    if (!bestQuote) continue;

    const coverageRatio = bestMatchedTerms.length / concept.keyTerms.length;
    const proposedMasteryLevel = coverageRatio >= 0.8 ? 3 : 2;

    const proposal = ExtractedMasteryProposalSchema.parse({
      proposalId: `prop-${input.sessionId}-${concept.conceptId}`,
      sessionId: input.sessionId,
      conceptId: concept.conceptId,
      conceptTitle: concept.conceptTitle,
      propositionId: concept.propositionId ?? null,
      proposedMasteryLevel,
      verbatimQuote: bestQuote,
      rationale: `Learner unprompted recall matched key terms: ${bestMatchedTerms.join(', ')}.`,
      status: 'awaiting_user_approval',
      createdAt,
    });

    proposals.push(proposal);
  }

  return proposals;
}
