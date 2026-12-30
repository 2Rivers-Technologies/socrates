import {
  MetaphorBreakdownSchema,
  type FsrsRating,
  type MasteryLevel,
  type MetaphorBreakdown,
} from '@socrates/contracts';

// ============================================================================
// 1. Same-Session Mastery Cap & Unprompted-Recall Gate
// ============================================================================

// UDR #19 removed the artificial 12-hour sleep gate: learners can complete a
// topic in one sitting. Long-term consolidation is tracked via FSRS, delayed
// testing, and the 3-session consolidation criterion rather than blocking
// mastery promotion on elapsed hours.
export const SLEEP_GATE_HOURS = 0;

export interface MasteryProgressionInput {
  currentLevel: MasteryLevel;
  proposedLevel: MasteryLevel;
  hoursSinceLastTest: number | null;
  unpromptedRecall: boolean;
}

export interface MasteryProgressionResult {
  nextLevel: MasteryLevel;
  sleepGateHeld: boolean;
  cappedSameSession: boolean;
  reason: string;
}

export function evaluateMasteryProgression(
  input: MasteryProgressionInput,
): MasteryProgressionResult {
  const { currentLevel, proposedLevel, unpromptedRecall } = input;

  if (proposedLevel <= currentLevel) {
    return {
      nextLevel: proposedLevel,
      sleepGateHeld: false,
      cappedSameSession: false,
      reason: 'no_promotion',
    };
  }

  const maxSameSessionLevel = Math.min(5, currentLevel + 1) as MasteryLevel;
  const cappedSameSession = proposedLevel > maxSameSessionLevel;
  const candidateLevel = cappedSameSession ? maxSameSessionLevel : proposedLevel;

  if (candidateLevel >= 4 && !unpromptedRecall) {
    const heldLevel = (currentLevel >= 4 ? currentLevel : 3) as MasteryLevel;
    return {
      nextLevel: heldLevel,
      sleepGateHeld: false,
      cappedSameSession,
      reason: 'unprompted_recall_required',
    };
  }

  return {
    nextLevel: candidateLevel,
    sleepGateHeld: false,
    cappedSameSession,
    reason: cappedSameSession ? 'capped_same_session_jump' : 'promoted',
  };
}

// ============================================================================
// 2. Einstellung Escape & Park-and-Return
// ============================================================================

export interface EinstellungEscapeInput {
  consecutiveMisses: number;
  currentMethod?: string;
  availableMethods?: string[];
}

export interface EinstellungEscapeResult {
  triggered: boolean;
  haltHintLadder: boolean;
  recommendedAction: 'continue' | 'switch_metaphor_or_park';
  suggestedAlternativeMethod: string | null;
  parkRecommended: boolean;
  reason: string;
}

export function evaluateEinstellungEscape(
  input: EinstellungEscapeInput,
): EinstellungEscapeResult {
  if (input.consecutiveMisses < 2) {
    return {
      triggered: false,
      haltHintLadder: false,
      recommendedAction: 'continue',
      suggestedAlternativeMethod: null,
      parkRecommended: false,
      reason: 'below_einstellung_threshold',
    };
  }

  const alternatives = (input.availableMethods ?? []).filter(
    (m) => m !== input.currentMethod,
  );
  const suggestedAlternativeMethod =
    alternatives[0] ?? 'contrasting_metaphor_or_visual';

  return {
    triggered: true,
    haltHintLadder: true,
    recommendedAction: 'switch_metaphor_or_park',
    suggestedAlternativeMethod,
    parkRecommended: true,
    reason: 'einstellung_escape_after_consecutive_misses',
  };
}

export interface ParkedProblemSnapshot {
  sessionId: string;
  conceptId: string;
  stepId: string;
  attemptCount: number;
  lastThinkingText: string | null;
  reason: string;
  parkedAt: string;
}

export function createParkedProblemSnapshot(input: {
  sessionId: string;
  conceptId: string;
  stepId: string;
  attemptCount: number;
  lastThinkingText?: string;
  reason?: string;
  parkedAt?: string;
}): ParkedProblemSnapshot {
  return {
    sessionId: input.sessionId,
    conceptId: input.conceptId,
    stepId: input.stepId,
    attemptCount: input.attemptCount,
    lastThinkingText: input.lastThinkingText ?? null,
    reason: input.reason ?? 'einstellung_escape',
    parkedAt: input.parkedAt ?? new Date().toISOString(),
  };
}

// ============================================================================
// 3. Cover-Up Recall & Setup-Only Quantitative Grader
// ============================================================================

export interface CoverUpRecallInput {
  unaidedPredictionSubmitted: boolean;
  hinted: boolean;
  isCorrect: boolean;
  requestedRating?: FsrsRating;
}

export interface CoverUpRecallResult {
  effectiveCredit: number;
  hinted: boolean;
  unaidedPredictionSubmitted: boolean;
  recognitionIllusionRisk: boolean;
  maxAllowedRating: FsrsRating;
  adjustedRating: FsrsRating;
}

export function evaluateCoverUpRecall(input: CoverUpRecallInput): CoverUpRecallResult {
  const effectiveCredit = !input.isCorrect ? 0 : input.hinted ? 0.5 : 1.0;
  const maxAllowedRating: FsrsRating = input.hinted ? 3 : 4;
  const baseRating: FsrsRating = input.requestedRating ?? (input.isCorrect ? 3 : 1);
  const adjustedRating: FsrsRating =
    baseRating > maxAllowedRating ? maxAllowedRating : baseRating;

  return {
    effectiveCredit,
    hinted: input.hinted,
    unaidedPredictionSubmitted: input.unaidedPredictionSubmitted,
    recognitionIllusionRisk: !input.unaidedPredictionSubmitted,
    maxAllowedRating,
    adjustedRating,
  };
}

export interface SetupOnlyExpected {
  knowns: string[];
  unknowns: string[];
  governingEquation: string;
}

export interface SetupOnlyAttempt {
  knowns: string[];
  unknowns: string[];
  governingEquation: string;
}

export interface SetupOnlyGradeResult {
  knownsMatched: boolean;
  unknownsMatched: boolean;
  equationMatched: boolean;
  missingKnowns: string[];
  missingUnknowns: string[];
  passed: boolean;
}

function normalizeSymbolToken(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

function normalizeEquation(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[·×]/g, '*');
}

function equationsEquivalent(a: string, b: string): boolean {
  const normA = normalizeEquation(a);
  const normB = normalizeEquation(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const partsA = normA.split('=');
  const partsB = normB.split('=');
  if (partsA.length === 2 && partsB.length === 2) {
    return partsA[0] === partsB[1] && partsA[1] === partsB[0];
  }
  return false;
}

export function gradeSetupOnlyAttempt(input: {
  expected: SetupOnlyExpected;
  attempt: SetupOnlyAttempt;
}): SetupOnlyGradeResult {
  const attemptKnowns = new Set(input.attempt.knowns.map(normalizeSymbolToken));
  const attemptUnknowns = new Set(input.attempt.unknowns.map(normalizeSymbolToken));

  const missingKnowns = input.expected.knowns.filter(
    (k) => !attemptKnowns.has(normalizeSymbolToken(k)),
  );
  const missingUnknowns = input.expected.unknowns.filter(
    (u) => !attemptUnknowns.has(normalizeSymbolToken(u)),
  );

  const knownsMatched = missingKnowns.length === 0;
  const unknownsMatched = missingUnknowns.length === 0;
  const equationMatched = equationsEquivalent(
    input.expected.governingEquation,
    input.attempt.governingEquation,
  );

  return {
    knownsMatched,
    unknownsMatched,
    equationMatched,
    missingKnowns,
    missingUnknowns,
    passed: knownsMatched && unknownsMatched && equationMatched,
  };
}

// ============================================================================
// 4. Knowledge-Collapse Protection
// ============================================================================

export interface KnowledgeCollapseInput {
  priorMasteryLevel: MasteryLevel;
  integratingNewMaterial: boolean;
  isMiss: boolean;
  prerequisiteConceptIds: string[];
}

export interface KnowledgeCollapseResult {
  knowledgeCollapseProtected: boolean;
  floorLevel: MasteryLevel;
  reanchorPrerequisiteIds: string[];
  reason: string;
}

export function evaluateKnowledgeCollapse(
  input: KnowledgeCollapseInput,
): KnowledgeCollapseResult {
  if (input.isMiss && input.priorMasteryLevel >= 3 && input.integratingNewMaterial) {
    return {
      knowledgeCollapseProtected: true,
      floorLevel: Math.max(2, input.priorMasteryLevel - 1) as MasteryLevel,
      reanchorPrerequisiteIds: [...input.prerequisiteConceptIds],
      reason: 'new_material_integration_dip',
    };
  }

  return {
    knowledgeCollapseProtected: false,
    floorLevel: 0,
    reanchorPrerequisiteIds: [],
    reason: 'standard_mastery_update',
  };
}

// ============================================================================
// 5. Metaphor Breakdown Check (M2 Cognitive Heuristic)
// ============================================================================

const ANALOGY_CUE_REGEX =
  /\b(like an?|imagine it as|think of it as|metaphor|analogy|similar to)\b/i;

export interface MetaphorBreakdownCheckResult {
  hasAnalogy: boolean;
  valid: boolean;
  breakdown: MetaphorBreakdown | null;
  warning?: string;
}

export function detectAnalogyInText(text: string): boolean {
  const normalized = text.normalize('NFKC').trim();
  if (!normalized) return false;
  return ANALOGY_CUE_REGEX.test(normalized);
}

export function enforceMetaphorBreakdown(
  text: string,
  breakdown?: MetaphorBreakdown | null,
): MetaphorBreakdownCheckResult {
  const hasAnalogy = detectAnalogyInText(text);

  if (breakdown !== undefined && breakdown !== null) {
    const trimmedCandidate = {
      analogy: breakdown.analogy?.trim() ?? '',
      mapsTo: breakdown.mapsTo?.trim() ?? '',
      breaksDownWhere: breakdown.breaksDownWhere?.trim() ?? '',
    };
    const parsed = MetaphorBreakdownSchema.safeParse(trimmedCandidate);
    if (!parsed.success) {
      return {
        hasAnalogy,
        valid: false,
        breakdown: null,
        warning:
          'MetaphorBreakdown is incomplete: analogy, mapsTo, and breaksDownWhere must all be non-empty.',
      };
    }

    if (
      parsed.data.breaksDownWhere.toLowerCase() === parsed.data.mapsTo.toLowerCase()
    ) {
      return {
        hasAnalogy,
        valid: false,
        breakdown: null,
        warning:
          'MetaphorBreakdown breaksDownWhere must explain where the analogy fails compared to the true mechanism, not repeat mapsTo.',
      };
    }

    return {
      hasAnalogy,
      valid: true,
      breakdown: parsed.data,
    };
  }

  if (hasAnalogy) {
    return {
      hasAnalogy: true,
      valid: false,
      breakdown: null,
      warning:
        'Analogy detected without a MetaphorBreakdown. Explicitly state { analogy, mapsTo, breaksDownWhere } showing where the metaphor breaks down against the true mechanism.',
    };
  }

  return {
    hasAnalogy: false,
    valid: true,
    breakdown: null,
  };
}

export function buildMetaphorBreakdownPromptInstruction(): string {
  return [
    'METAPHOR BREAKDOWN RULE: Whenever you use an analogy or metaphor ("like a", "imagine it as", "think of it as", "similar to"),',
    'you MUST include a structured MetaphorBreakdown ({ analogy, mapsTo, breaksDownWhere })',
    'that explicitly states where the metaphor breaks down against the true underlying mechanism.',
  ].join(' ');
}
