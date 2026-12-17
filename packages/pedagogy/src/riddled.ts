// ============================================================================
// 1. Riddled Margin Fuzzy Re-Anchoring
// ============================================================================

export interface MarginAnchorInput {
  quote: string;
  prefix?: string | null;
  suffix?: string | null;
}

export type MarginAnchorStatus = 'attached' | 'fuzzy_matched' | 'orphaned';

export interface ReanchorResult {
  status: MarginAnchorStatus;
  startOffset: number | null;
  endOffset: number | null;
  score: number;
}

export const FUZZY_REANCHOR_THRESHOLD = 0.72;

function normalizeText(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function trigrams(text: string): Map<string, number> {
  const map = new Map<string, number>();
  const padded = `  ${text}  `;
  for (let i = 0; i <= padded.length - 3; i++) {
    const tri = padded.slice(i, i + 3);
    map.set(tri, (map.get(tri) ?? 0) + 1);
  }
  return map;
}

function trigramDiceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const triA = trigrams(a);
  const triB = trigrams(b);
  let intersection = 0;
  let totalA = 0;
  let totalB = 0;

  for (const count of triA.values()) totalA += count;
  for (const count of triB.values()) totalB += count;
  for (const [tri, countA] of triA.entries()) {
    const countB = triB.get(tri) ?? 0;
    intersection += Math.min(countA, countB);
  }

  return totalA + totalB === 0 ? 0 : (2 * intersection) / (totalA + totalB);
}

interface IndexedToken {
  text: string;
  start: number;
  end: number;
}

function tokenizeWithOffsets(text: string): IndexedToken[] {
  const tokens: IndexedToken[] = [];
  const regex = /[\p{L}\p{N}_-]+|[^\s\p{L}\p{N}_-]+/gu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    tokens.push({
      text: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

export function reanchorMarginThread(
  anchor: MarginAnchorInput,
  documentMarkdown: string,
): ReanchorResult {
  const { quote, prefix, suffix } = anchor;
  if (!quote || !documentMarkdown) {
    return { status: 'orphaned', startOffset: null, endOffset: null, score: 0 };
  }

  // Step 1a: Exact match with surrounding context if provided
  if (prefix || suffix) {
    const composite = `${prefix ?? ''}${quote}${suffix ?? ''}`;
    const compositeIdx = documentMarkdown.indexOf(composite);
    if (compositeIdx !== -1) {
      const startOffset = compositeIdx + (prefix?.length ?? 0);
      return {
        status: 'attached',
        startOffset,
        endOffset: startOffset + quote.length,
        score: 1.0,
      };
    }
  }

  // Step 1b: Unique exact quote match
  const firstIdx = documentMarkdown.indexOf(quote);
  if (firstIdx !== -1) {
    const secondIdx = documentMarkdown.indexOf(quote, firstIdx + 1);
    if (secondIdx === -1 || (!prefix && !suffix)) {
      return {
        status: 'attached',
        startOffset: firstIdx,
        endOffset: firstIdx + quote.length,
        score: 1.0,
      };
    }
  }

  // Step 2: Whitespace/NFKC normalized fuzzy match + prefix/suffix context similarity
  const normQuote = normalizeText(quote);
  const quoteTokens = tokenizeWithOffsets(quote);
  const docTokens = tokenizeWithOffsets(documentMarkdown);

  if (quoteTokens.length === 0 || docTokens.length === 0) {
    return { status: 'orphaned', startOffset: null, endOffset: null, score: 0 };
  }

  const minWindow = Math.max(1, quoteTokens.length - 3);
  const maxWindow = Math.min(docTokens.length, quoteTokens.length + 3);
  const normPrefix = prefix ? normalizeText(prefix) : '';
  const normSuffix = suffix ? normalizeText(suffix) : '';
  const hasContext = normPrefix.length > 0 || normSuffix.length > 0;

  let bestScore = 0;
  let bestStart: number | null = null;
  let bestEnd: number | null = null;

  for (let i = 0; i < docTokens.length; i++) {
    for (let w = minWindow; w <= maxWindow && i + w <= docTokens.length; w++) {
      const start = docTokens[i]!.start;
      const end = docTokens[i + w - 1]!.end;
      const candidateRaw = documentMarkdown.slice(start, end);
      const normCandidate = normalizeText(candidateRaw);

      const quoteSim = trigramDiceSimilarity(normQuote, normCandidate);
      let combinedScore = quoteSim;

      if (hasContext) {
        let contextSim = 0;
        let contextParts = 0;
        if (normPrefix) {
          const beforeRaw = documentMarkdown.slice(
            Math.max(0, start - prefix!.length),
            start,
          );
          contextSim += trigramDiceSimilarity(normPrefix, normalizeText(beforeRaw));
          contextParts += 1;
        }
        if (normSuffix) {
          const afterRaw = documentMarkdown.slice(
            end,
            Math.min(documentMarkdown.length, end + suffix!.length),
          );
          contextSim += trigramDiceSimilarity(normSuffix, normalizeText(afterRaw));
          contextParts += 1;
        }
        const avgContextSim = contextParts > 0 ? contextSim / contextParts : 0;
        combinedScore = 0.85 * quoteSim + 0.15 * avgContextSim;
      }

      if (combinedScore > bestScore) {
        bestScore = combinedScore;
        bestStart = start;
        bestEnd = end;
      }
    }
  }

  const roundedScore = Math.round(bestScore * 1000) / 1000;
  if (bestScore >= FUZZY_REANCHOR_THRESHOLD && bestStart !== null && bestEnd !== null) {
    return {
      status: 'fuzzy_matched',
      startOffset: bestStart,
      endOffset: bestEnd,
      score: roundedScore,
    };
  }

  // Step 3: Orphaned (never delete user notes or mutate prose)
  return {
    status: 'orphaned',
    startOffset: null,
    endOffset: null,
    score: roundedScore,
  };
}

// ============================================================================
// 2. Think With You Ambient Guard
// ============================================================================

export interface ThinkWithYouGuardConfig {
  minNetNewChars?: number;
  cooldownMs?: number;
  maxHourlyTokens?: number;
}

export type ThinkWithYouDenyReason =
  | 'insufficient_chars'
  | 'cooldown_active'
  | 'hourly_cap_reached';

export interface ThinkWithYouCheckResult {
  allowed: boolean;
  reason?: ThinkWithYouDenyReason;
  retryAfterMs?: number;
}

interface TokenUsageEvent {
  timestampMs: number;
  tokens: number;
}

const ONE_HOUR_MS = 3_600_000;

export class ThinkWithYouGuard {
  public readonly minNetNewChars: number;
  public readonly cooldownMs: number;
  public readonly maxHourlyTokens: number;

  private lastTriggeredAtMs: number | null = null;
  private lastCharCount = 0;
  private tokenEvents: TokenUsageEvent[] = [];

  constructor(config?: ThinkWithYouGuardConfig) {
    this.minNetNewChars = config?.minNetNewChars ?? 120;
    this.cooldownMs = config?.cooldownMs ?? 60_000;
    this.maxHourlyTokens = config?.maxHourlyTokens ?? 12_000;
  }

  private pruneOldTokens(nowMs: number): void {
    const cutoff = nowMs - ONE_HOUR_MS;
    this.tokenEvents = this.tokenEvents.filter((e) => e.timestampMs > cutoff);
  }

  public getHourlyTokensUsed(nowMs: number = Date.now()): number {
    this.pruneOldTokens(nowMs);
    return this.tokenEvents.reduce((sum, e) => sum + e.tokens, 0);
  }

  public canTrigger(input: {
    currentTotalChars: number;
    nowMs?: number;
  }): ThinkWithYouCheckResult {
    const nowMs = input.nowMs ?? Date.now();
    const netNewChars = input.currentTotalChars - this.lastCharCount;

    if (netNewChars < this.minNetNewChars) {
      return {
        allowed: false,
        reason: 'insufficient_chars',
      };
    }

    if (this.lastTriggeredAtMs !== null) {
      const elapsed = nowMs - this.lastTriggeredAtMs;
      if (elapsed < this.cooldownMs) {
        return {
          allowed: false,
          reason: 'cooldown_active',
          retryAfterMs: this.cooldownMs - elapsed,
        };
      }
    }

    const hourlyTokensUsed = this.getHourlyTokensUsed(nowMs);
    if (hourlyTokensUsed >= this.maxHourlyTokens) {
      return {
        allowed: false,
        reason: 'hourly_cap_reached',
      };
    }

    return { allowed: true };
  }

  public recordTrigger(input: {
    currentTotalChars: number;
    tokensUsed: number;
    nowMs?: number;
  }): void {
    const nowMs = input.nowMs ?? Date.now();
    this.pruneOldTokens(nowMs);
    this.lastTriggeredAtMs = nowMs;
    this.lastCharCount = input.currentTotalChars;
    this.tokenEvents.push({
      timestampMs: nowMs,
      tokens: Math.max(0, input.tokensUsed),
    });
  }
}
