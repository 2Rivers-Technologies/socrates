import type {
  MasteryLevel,
  MetaphorBreakdown,
  SocraticTutorTurn,
} from '@socrates/contracts';
import { z } from 'zod';
import {
  enforceMetaphorBreakdown,
  evaluateEinstellungEscape,
  evaluateMasteryProgression,
  type EinstellungEscapeResult,
  type MetaphorBreakdownCheckResult,
} from './heuristics.js';

function isSingleSharpQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  const questionMarks = (trimmed.match(/\?/g) ?? []).length;
  if (questionMarks !== 1) {
    return false;
  }

  // Guard against multi-paragraph / multi-sentence lectures disguised as one question.
  const sentences = trimmed
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length > 3) {
    return false;
  }

  return true;
}

export const StrictSocraticTurnSchema = z.object({
  question: z
    .string()
    .min(1)
    .refine(isSingleSharpQuestion, {
      message:
        'Strict Socratic turn must contain exactly one sharp question (no multi-question lectures)',
    }),
  targetSubskillId: z.string().min(1),
  verdictOnPrior: z.enum(['pass', 'partial', 'miss']).optional(),
  hintGiven: z.literal(false),
  explanation: z.string().optional(),
  devilsAdvocateChallenge: z.boolean().optional(),
});

export type StrictSocraticTurn = z.infer<typeof StrictSocraticTurnSchema>;

export interface SocraticNoviceGateInput {
  masteryLevel: MasteryLevel;
  recentAccuracy?: number | null;
}

export interface SocraticNoviceGateResult {
  gated: boolean;
  reason: 'novice_baseline_recommended' | 'ready';
  warningTitle: string;
  warningMessage: string;
  primaryActionLabel: string;
  secondaryActionLabel: string;
  allowContinueAnyway: true;
}

/**
 * Warns novices before entering Strict Socratic mode, where the learner is
 * expected to already have a baseline on the fundamentals.
 */
export function evaluateSocraticNoviceGate(
  input: SocraticNoviceGateInput,
): SocraticNoviceGateResult {
  const { masteryLevel, recentAccuracy } = input;
  const lowMastery = masteryLevel < 2;
  const lowRecentAccuracy =
    recentAccuracy !== undefined &&
    recentAccuracy !== null &&
    recentAccuracy < 0.7;
  const gated = lowMastery || lowRecentAccuracy;

  const primaryActionLabel = 'Continue Either Way';
  const secondaryActionLabel = 'Learn the Basics / Back';

  if (!gated) {
    return {
      gated: false,
      reason: 'ready',
      warningTitle: 'Ready for Strict Socratic',
      warningMessage:
        'You have a solid baseline on the fundamentals, so Strict Socratic questioning can deepen your understanding.',
      primaryActionLabel,
      secondaryActionLabel,
      allowContinueAnyway: true,
    };
  }

  const messageParts = [
    'Strict Socratic works best after you have a baseline on the fundamentals.',
  ];
  if (lowMastery) {
    messageParts.push('Your mastery on this concept is still below level 2.');
  }
  if (lowRecentAccuracy) {
    messageParts.push(
      `Your recent accuracy is ${Math.round((recentAccuracy as number) * 100)}%, below the 70% baseline threshold.`,
    );
  }
  messageParts.push(
    `You can choose "${primaryActionLabel}" if you are an experienced learner jumping in, or "${secondaryActionLabel}" to build your baseline first.`,
  );

  return {
    gated: true,
    reason: 'novice_baseline_recommended',
    warningTitle: 'Build a baseline first?',
    warningMessage: messageParts.join(' '),
    primaryActionLabel,
    secondaryActionLabel,
    allowContinueAnyway: true,
  };
}

export interface SocraticSyntheticAgainEvent {
  type: 'socratic_synthetic_again';
  cardId: string;
  propositionId: string;
  sessionId: string;
}

export interface SocraticExamConfig {
  sessionId: string;
  targetConceptId: string;
  targetPropositionId: string;
  targetCardId: string;
  priorMasteryLevel?: MasteryLevel;
  hoursSinceLastTest?: number | null;
  availableMethods?: string[];
}

export interface SocraticTurnInput {
  verdict: 'pass' | 'partial' | 'miss';
  turn: SocraticTutorTurn;
  rngValue?: number;
  metaphorBreakdown?: MetaphorBreakdown | null;
}

export interface SocraticTurnOutcome {
  turn: StrictSocraticTurn;
  consecutiveMisses: number;
  independentChecks: number;
  explanationAllowed: boolean;
  devilsAdvocateChallenge: boolean;
  syntheticAgainEvent: SocraticSyntheticAgainEvent | null;
  einstellung: EinstellungEscapeResult;
  metaphorCheck: MetaphorBreakdownCheckResult;
  readyToLevelUp: boolean;
  sleepGateHeld: boolean;
}

export const DEVILS_ADVOCATE_PROBABILITY = 0.35;

export class SocraticExamMachine {
  public readonly sessionId: string;
  public readonly targetConceptId: string;
  public readonly targetPropositionId: string;
  public readonly targetCardId: string;
  public consecutiveMisses = 0;
  public independentChecks = 0;
  public readonly emittedSyntheticAgainCardIds = new Set<string>();

  private readonly priorMasteryLevel: MasteryLevel;
  private readonly hoursSinceLastTest: number | null;
  private readonly availableMethods?: string[];
  private devilsAdvocateUsedOnCurrentStep = false;

  constructor(config: SocraticExamConfig) {
    this.sessionId = config.sessionId;
    this.targetConceptId = config.targetConceptId;
    this.targetPropositionId = config.targetPropositionId;
    this.targetCardId = config.targetCardId;
    this.priorMasteryLevel = config.priorMasteryLevel ?? 0;
    this.hoursSinceLastTest = config.hoursSinceLastTest ?? null;
    this.availableMethods = config.availableMethods;
  }

  public processLearnerTurn(input: SocraticTurnInput): SocraticTurnOutcome {
    const parsedTurn = StrictSocraticTurnSchema.parse(input.turn);
    const rngValue = input.rngValue ?? 0.5;

    let syntheticAgainEvent: SocraticSyntheticAgainEvent | null = null;
    let devilsAdvocateChallenge = false;

    if (input.verdict === 'miss') {
      this.consecutiveMisses += 1;
      this.devilsAdvocateUsedOnCurrentStep = false;

      // Carbon #12: Scoped socratic_synthetic_again — max 1 per (cardId, sessionId).
      if (!this.emittedSyntheticAgainCardIds.has(this.targetCardId)) {
        this.emittedSyntheticAgainCardIds.add(this.targetCardId);
        syntheticAgainEvent = {
          type: 'socratic_synthetic_again',
          cardId: this.targetCardId,
          propositionId: this.targetPropositionId,
          sessionId: this.sessionId,
        };
      }
    } else if (input.verdict === 'pass') {
      this.consecutiveMisses = 0;
      this.independentChecks += 1;

      if (
        rngValue < DEVILS_ADVOCATE_PROBABILITY &&
        !this.devilsAdvocateUsedOnCurrentStep
      ) {
        devilsAdvocateChallenge = true;
        this.devilsAdvocateUsedOnCurrentStep = true;
      }
    }

    const explanationAllowed = this.consecutiveMisses >= 2;
    const sanitizedTurn: StrictSocraticTurn = {
      ...parsedTurn,
      explanation: explanationAllowed ? parsedTurn.explanation : undefined,
      devilsAdvocateChallenge:
        devilsAdvocateChallenge || parsedTurn.devilsAdvocateChallenge || false,
    };

    const einstellung = evaluateEinstellungEscape({
      consecutiveMisses: this.consecutiveMisses,
      availableMethods: this.availableMethods,
    });

    const metaphorText = [sanitizedTurn.question, sanitizedTurn.explanation]
      .filter(Boolean)
      .join(' ');
    const metaphorCheck = enforceMetaphorBreakdown(
      metaphorText,
      input.metaphorBreakdown,
    );

    let readyToLevelUp = false;
    let sleepGateHeld = false;

    if (this.independentChecks >= 2) {
      const proposed = Math.min(5, this.priorMasteryLevel + 1) as MasteryLevel;
      const progression = evaluateMasteryProgression({
        currentLevel: this.priorMasteryLevel,
        proposedLevel: proposed,
        hoursSinceLastTest: this.hoursSinceLastTest,
        unpromptedRecall: true,
      });
      sleepGateHeld = progression.sleepGateHeld;
      readyToLevelUp = !progression.sleepGateHeld;
    }

    return {
      turn: sanitizedTurn,
      consecutiveMisses: this.consecutiveMisses,
      independentChecks: this.independentChecks,
      explanationAllowed,
      devilsAdvocateChallenge,
      syntheticAgainEvent,
      einstellung,
      metaphorCheck,
      readyToLevelUp,
      sleepGateHeld,
    };
  }
}
