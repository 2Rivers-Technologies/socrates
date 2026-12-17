import type { ExcerptVerifyResult } from '@socrates/contracts';

const ELLIPSIS_PATTERN = /(\.\.\.|…|\[\.\.\.\]|\(\.\.\.\))/;
const TOKEN_REGEX = /[\p{L}\p{N}]+|[=<>±%≤≥α-ωΑ-Ω]+/gu;

export interface SpanVerificationInput {
  sourceId: string;
  locator: string;
  excerpt: string;
}

export interface SpanVerificationItem extends SpanVerificationInput {
  verification: ExcerptVerifyResult;
}

export interface MultiSpanVerifyResult {
  results: SpanVerificationItem[];
  allVerified: boolean;
  hasAtLeastOneVerified: boolean;
}

/**
 * Normalizes text for deterministic source-grounding comparison:
 *  1. Unicode NFKC normalization (folds compatibility ligatures & fullwidth chars)
 *  2. Linebreak de-hyphenation (joins wrapped hyphenated words in PDFs/textbooks)
 *  3. Collapses all whitespace runs to single spaces and trims
 */
export function normalizeForGrounding(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/(\p{L})-\s*\r?\n\s*(\p{L})/gu, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Carbon #7: Multi-span "..." ellipsis concatenation in a single proposition_sources
 * row is forbidden; each span must be stored as its own contiguous row.
 */
export function containsEllipsisConcatenation(excerpt: string): boolean {
  return ELLIPSIS_PATTERN.test(excerpt);
}

interface PositionedToken {
  token: string;
  start: number;
  end: number;
}

function tokenizeWithPositions(normalizedText: string): PositionedToken[] {
  const tokens: PositionedToken[] = [];
  for (const match of normalizedText.matchAll(TOKEN_REGEX)) {
    if (match.index === undefined) continue;
    tokens.push({
      token: match[0].toLowerCase(),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

function computeWindowContainmentScore(
  excerptTokens: string[],
  windowTokens: PositionedToken[],
): number {
  if (excerptTokens.length === 0 || windowTokens.length === 0) {
    return 0;
  }

  // 1. Multiset unigram containment (0.0 - 1.0)
  const windowCounts = new Map<string, number>();
  for (const wt of windowTokens) {
    windowCounts.set(wt.token, (windowCounts.get(wt.token) ?? 0) + 1);
  }

  let matchedUnigrams = 0;
  const remaining = new Map(windowCounts);
  for (const et of excerptTokens) {
    const count = remaining.get(et) ?? 0;
    if (count > 0) {
      matchedUnigrams += 1;
      remaining.set(et, count - 1);
    }
  }
  const unigramScore = matchedUnigrams / excerptTokens.length;

  if (excerptTokens.length === 1) {
    return unigramScore;
  }

  // 2. Ordered bigram containment (allows small symbol/unit gaps up to 2 tokens)
  const positionsByToken = new Map<string, number[]>();
  for (let i = 0; i < windowTokens.length; i += 1) {
    const tok = windowTokens[i]!.token;
    const list = positionsByToken.get(tok);
    if (list) {
      list.push(i);
    } else {
      positionsByToken.set(tok, [i]);
    }
  }

  let matchedBigrams = 0;
  const totalBigrams = excerptTokens.length - 1;
  for (let k = 0; k < totalBigrams; k += 1) {
    const first = excerptTokens[k]!;
    const second = excerptTokens[k + 1]!;
    const firstPositions = positionsByToken.get(first);
    const secondPositions = positionsByToken.get(second);
    if (!firstPositions || !secondPositions) continue;

    let found = false;
    for (const p1 of firstPositions) {
      for (const p2 of secondPositions) {
        if (p2 > p1 && p2 - p1 <= 3) {
          found = true;
          break;
        }
      }
      if (found) break;
    }
    if (found) {
      matchedBigrams += 1;
    }
  }

  const bigramScore = matchedBigrams / totalBigrams;
  return 0.6 * unigramScore + 0.4 * bigramScore;
}

/**
 * Verifies a single contiguous excerpt against a source text (Carbon #7).
 */
export function verifyExcerptAgainstSource(
  excerpt: string,
  sourceText: string,
  minScore = 0.85,
): ExcerptVerifyResult {
  if (containsEllipsisConcatenation(excerpt)) {
    return {
      verified: false,
      matchScore: 0,
      strategy: 'rejected_ellipsis',
      matchedRange: null,
      reason:
        'Ellipsis concatenation forbidden (Carbon #7); store one contiguous span per proposition_sources row.',
    };
  }

  const normExcerpt = normalizeForGrounding(excerpt);
  const normSource = normalizeForGrounding(sourceText);

  if (!normExcerpt || !normSource) {
    return {
      verified: false,
      matchScore: 0,
      strategy: 'no_match',
      matchedRange: null,
    };
  }

  // Step 1: Exact normalized containment (case-insensitive)
  const normExcerptLower = normExcerpt.toLowerCase();
  const normSourceLower = normSource.toLowerCase();
  const exactIdx = normSourceLower.indexOf(normExcerptLower);
  if (exactIdx !== -1) {
    return {
      verified: true,
      matchScore: 1.0,
      strategy: 'exact_normalized',
      matchedRange: {
        start: exactIdx,
        end: exactIdx + normExcerptLower.length,
      },
    };
  }

  // Step 2: Whitespace/punctuation-tolerant token n-gram sliding-window containment
  const excerptTokens = tokenizeWithPositions(normExcerpt).map((t) => t.token);
  const sourceTokens = tokenizeWithPositions(normSource);

  if (excerptTokens.length === 0 || sourceTokens.length === 0) {
    return {
      verified: false,
      matchScore: 0,
      strategy: 'no_match',
      matchedRange: null,
    };
  }

  const minWindow = Math.min(excerptTokens.length, sourceTokens.length);
  const maxWindow = Math.min(
    sourceTokens.length,
    Math.max(minWindow, Math.ceil(excerptTokens.length * 1.4)),
  );

  let bestScore = 0;
  let bestRange: { start: number; end: number } | null = null;

  for (let windowSize = minWindow; windowSize <= maxWindow; windowSize += 1) {
    for (let startIdx = 0; startIdx + windowSize <= sourceTokens.length; startIdx += 1) {
      const windowSlice = sourceTokens.slice(startIdx, startIdx + windowSize);
      const score = computeWindowContainmentScore(excerptTokens, windowSlice);
      if (score > bestScore) {
        bestScore = score;
        bestRange = {
          start: windowSlice[0]!.start,
          end: windowSlice[windowSlice.length - 1]!.end,
        };
        if (bestScore >= 1.0) {
          break;
        }
      }
    }
    if (bestScore >= 1.0) {
      break;
    }
  }

  const roundedScore = Number(bestScore.toFixed(4));
  const verified = roundedScore >= minScore;

  return {
    verified,
    matchScore: roundedScore,
    strategy: verified ? 'token_ngram' : 'no_match',
    matchedRange: roundedScore > 0 ? bestRange : null,
  };
}

/**
 * Verifies multiple independent contiguous spans against their respective source texts.
 */
export function verifyMultipleSpans(
  spans: SpanVerificationInput[],
  sourceTextsById: Record<string, string>,
  minScore = 0.85,
): MultiSpanVerifyResult {
  const results: SpanVerificationItem[] = spans.map((span) => {
    const sourceText = sourceTextsById[span.sourceId] ?? '';
    return {
      ...span,
      verification: verifyExcerptAgainstSource(span.excerpt, sourceText, minScore),
    };
  });

  const allVerified = results.length > 0 && results.every((r) => r.verification.verified);
  const hasAtLeastOneVerified = results.some((r) => r.verification.verified);

  return {
    results,
    allVerified,
    hasAtLeastOneVerified,
  };
}
