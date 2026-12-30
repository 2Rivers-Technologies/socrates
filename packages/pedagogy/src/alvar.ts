import type { MasteryLevel, MetaphorBreakdown } from '@socrates/contracts';
import {
  createParkedProblemSnapshot,
  enforceMetaphorBreakdown,
  evaluateEinstellungEscape,
  type EinstellungEscapeResult,
  type MetaphorBreakdownCheckResult,
  type ParkedProblemSnapshot,
} from './heuristics.js';

// ============================================================================
// 1. Prerequisite DAG Planner (Kahn's Topological Sort + Cycle Detection)
// ============================================================================

export interface DagConceptNode {
  id: string;
  title?: string;
  targetLevel?: MasteryLevel;
}

export interface PrerequisiteEdge {
  /** Concept that depends on `requiresConceptId`. */
  conceptId: string;
  /** Prerequisite concept that must be learned first. */
  requiresConceptId: string;
}

export class PrerequisiteCycleError extends Error {
  public readonly cyclePath: string[];

  constructor(cyclePath: string[]) {
    super(`Prerequisite cycle detected: ${cyclePath.join(' -> ')}`);
    this.name = 'PrerequisiteCycleError';
    this.cyclePath = cyclePath;
  }
}

export interface PlannedConceptStep {
  conceptId: string;
  title: string;
  masteryLevel: MasteryLevel;
  targetLevel: MasteryLevel;
  mode: 'teach' | 'quick_prereq_check';
}

export interface LearningPlanResult {
  orderedConceptIds: string[];
  steps: PlannedConceptStep[];
  prunedConceptIds: string[];
}

export function buildPrunedLearningPlan(input: {
  nodes: readonly DagConceptNode[];
  edges: readonly PrerequisiteEdge[];
  masteryMap: ReadonlyMap<string, MasteryLevel> | Record<string, MasteryLevel>;
  defaultTargetLevel?: MasteryLevel;
}): LearningPlanResult {
  const defaultTargetLevel: MasteryLevel = input.defaultTargetLevel ?? 3;
  const nodeMap = new Map<string, DagConceptNode>();
  for (const node of input.nodes) {
    nodeMap.set(node.id, node);
  }

  const getMastery = (id: string): MasteryLevel => {
    if (input.masteryMap instanceof Map) {
      return input.masteryMap.get(id) ?? 0;
    }
    return (input.masteryMap as Record<string, MasteryLevel>)[id] ?? 0;
  };

  // Adjacency: prerequisite -> dependents
  const dependents = new Map<string, string[]>();
  const prerequisites = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const node of input.nodes) {
    dependents.set(node.id, []);
    prerequisites.set(node.id, []);
    inDegree.set(node.id, 0);
  }

  for (const edge of input.edges) {
    if (!nodeMap.has(edge.conceptId) || !nodeMap.has(edge.requiresConceptId)) {
      continue;
    }
    dependents.get(edge.requiresConceptId)!.push(edge.conceptId);
    prerequisites.get(edge.conceptId)!.push(edge.requiresConceptId);
    inDegree.set(edge.conceptId, (inDegree.get(edge.conceptId) ?? 0) + 1);
  }

  // Kahn's topological sort
  const queue: string[] = [];
  for (const node of input.nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topoOrder.push(current);
    for (const dep of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(dep) ?? 0) - 1;
      inDegree.set(dep, nextDeg);
      if (nextDeg === 0) {
        queue.push(dep);
      }
    }
  }

  if (topoOrder.length < input.nodes.length) {
    const cyclePath = findCyclePath(input.nodes, dependents, inDegree);
    throw new PrerequisiteCycleError(cyclePath);
  }

  // Determine which nodes are unmastered
  const isUnmastered = new Set<string>();
  for (const id of topoOrder) {
    const node = nodeMap.get(id)!;
    const target = node.targetLevel ?? defaultTargetLevel;
    if (getMastery(id) < target) {
      isUnmastered.add(id);
    }
  }

  // Keep unmastered concepts, plus mastered concepts that have a direct unmastered dependent
  const steps: PlannedConceptStep[] = [];
  const orderedConceptIds: string[] = [];
  const prunedConceptIds: string[] = [];

  for (const id of topoOrder) {
    const node = nodeMap.get(id)!;
    const masteryLevel = getMastery(id);
    const targetLevel = node.targetLevel ?? defaultTargetLevel;

    if (isUnmastered.has(id)) {
      orderedConceptIds.push(id);
      steps.push({
        conceptId: id,
        title: node.title ?? id,
        masteryLevel,
        targetLevel,
        mode: 'teach',
      });
      continue;
    }

    const hasDirectUnmasteredDependent = (dependents.get(id) ?? []).some((depId) =>
      isUnmastered.has(depId),
    );
    if (hasDirectUnmasteredDependent) {
      orderedConceptIds.push(id);
      steps.push({
        conceptId: id,
        title: node.title ?? id,
        masteryLevel,
        targetLevel,
        mode: 'quick_prereq_check',
      });
    } else {
      prunedConceptIds.push(id);
    }
  }

  return {
    orderedConceptIds,
    steps,
    prunedConceptIds,
  };
}

function findCyclePath(
  nodes: readonly DagConceptNode[],
  dependents: Map<string, string[]>,
  inDegree: Map<string, number>,
): string[] {
  const remaining = new Set(
    nodes.filter((n) => (inDegree.get(n.id) ?? 0) > 0).map((n) => n.id),
  );
  const visited = new Set<string>();
  const stack: string[] = [];
  const onStack = new Set<string>();

  const dfs = (id: string): string[] | null => {
    visited.add(id);
    stack.push(id);
    onStack.add(id);

    for (const next of dependents.get(id) ?? []) {
      if (!remaining.has(next)) continue;
      if (onStack.has(next)) {
        const idx = stack.indexOf(next);
        return [...stack.slice(idx), next];
      }
      if (!visited.has(next)) {
        const found = dfs(next);
        if (found) return found;
      }
    }

    stack.pop();
    onStack.delete(id);
    return null;
  };

  for (const id of remaining) {
    if (!visited.has(id)) {
      const cycle = dfs(id);
      if (cycle) return cycle;
    }
  }

  return [...remaining];
}

// ============================================================================
// 2. Alvar Deep-Understanding State Machine
// ============================================================================

export type AlvarState =
  | 'PROBE'
  | 'PLAN'
  | 'WORKED_EXAMPLE'
  | 'FADED_EXAMPLE'
  | 'PREDICT'
  | 'TEACH'
  | 'CHECK'
  | 'MISCONCEPTION_REPAIR'
  | 'PARKED'
  | 'COMPLETE';

export interface AlvarSessionConfig {
  sessionId: string;
  conceptId: string;
  stepId: string;
  initialState?: AlvarState;
  masteryLevel?: MasteryLevel;
  currentMethod?: string;
  availableMethods?: string[];
}

export interface WorkedExampleStep {
  title: string;
  problemStatement: string;
  workedSolutionSteps: string[];
  fadedPrompt: string;
  expectedFadedStep: string;
  sourceCitation?: string;
}

export interface FadedStepOutcome {
  state: AlvarState;
  readyForPredict: boolean;
  feedback: string;
}

/**
 * Phase-1 entry state for novices: learners below mastery level 2 start with a
 * fully worked example before fading scaffolds toward prediction.
 */
export function resolveInitialAlvarState(masteryLevel: MasteryLevel): AlvarState {
  return masteryLevel < 2 ? 'WORKED_EXAMPLE' : 'PROBE';
}

export interface PredictionSubmission {
  thinkingFieldText: string;
  statedConfidence: number; // 0.0 to 1.0
  isCorrect: boolean;
  isIdk: boolean;
}

export interface MisconceptionRecordPayload {
  conceptId: string;
  stepId: string;
  thinkingFieldText: string;
  statedConfidence: number;
  kind: 'misconception';
}

export interface PredictionOutcome {
  state: AlvarState;
  epistemicHonestyRewarded: boolean;
  confidencePenalty: number;
  highConfidenceMisconception: boolean;
  misconceptionRecord: MisconceptionRecordPayload | null;
  consecutiveMisses: number;
  einstellung: EinstellungEscapeResult;
}

export class AlvarSessionMachine {
  public readonly sessionId: string;
  public readonly conceptId: string;
  public readonly stepId: string;
  private state: AlvarState;
  private consecutiveMisses = 0;
  private attemptCount = 0;
  private lastThinkingText: string | undefined;
  private readonly masteryLevel?: MasteryLevel;
  private readonly currentMethod?: string;
  private readonly availableMethods?: string[];

  constructor(config: AlvarSessionConfig) {
    this.sessionId = config.sessionId;
    this.conceptId = config.conceptId;
    this.stepId = config.stepId;
    this.masteryLevel = config.masteryLevel;
    this.state =
      config.initialState ??
      (config.masteryLevel !== undefined && config.masteryLevel < 2
        ? 'WORKED_EXAMPLE'
        : 'PROBE');
    this.currentMethod = config.currentMethod;
    this.availableMethods = config.availableMethods;
  }

  public getState(): AlvarState {
    return this.state;
  }

  public getConsecutiveMisses(): number {
    return this.consecutiveMisses;
  }

  public startPhaseOneForNovice(): AlvarState {
    this.state = resolveInitialAlvarState(this.masteryLevel ?? 0);
    return this.state;
  }

  public beginWorkedExample(): AlvarState {
    this.state = 'WORKED_EXAMPLE';
    return this.state;
  }

  public advanceToFadedExample(): AlvarState {
    this.state = 'FADED_EXAMPLE';
    return this.state;
  }

  public completeFadedStep(correct: boolean): FadedStepOutcome {
    if (correct) {
      this.state = 'PREDICT';
      return {
        state: this.state,
        readyForPredict: true,
        feedback: 'Faded step correct — you are ready to make a prediction.',
      };
    }

    this.state = 'WORKED_EXAMPLE';
    return {
      state: this.state,
      readyForPredict: false,
      feedback:
        'Not quite yet — review the worked example again to build your baseline.',
    };
  }

  public startPlan(): AlvarState {
    this.state = 'PLAN';
    return this.state;
  }

  public beginPredict(): AlvarState {
    this.state = 'PREDICT';
    return this.state;
  }

  public advanceToCheck(): AlvarState {
    this.state = 'CHECK';
    return this.state;
  }

  public complete(): AlvarState {
    this.state = 'COMPLETE';
    return this.state;
  }

  public submitPrediction(submission: PredictionSubmission): PredictionOutcome {
    const { thinkingFieldText, statedConfidence, isCorrect, isIdk } = submission;
    if (statedConfidence < 0 || statedConfidence > 1 || Number.isNaN(statedConfidence)) {
      throw new RangeError('statedConfidence must be between 0 and 1');
    }

    this.attemptCount += 1;
    this.lastThinkingText = thinkingFieldText;

    if (isIdk) {
      this.state = 'TEACH';
      const einstellung = evaluateEinstellungEscape({
        consecutiveMisses: this.consecutiveMisses,
        currentMethod: this.currentMethod,
        availableMethods: this.availableMethods,
      });
      return {
        state: this.state,
        epistemicHonestyRewarded: true,
        confidencePenalty: 0,
        highConfidenceMisconception: false,
        misconceptionRecord: null,
        consecutiveMisses: this.consecutiveMisses,
        einstellung,
      };
    }

    if (!isCorrect && statedConfidence >= 0.75) {
      this.consecutiveMisses += 1;
      this.state = 'MISCONCEPTION_REPAIR';
      const einstellung = evaluateEinstellungEscape({
        consecutiveMisses: this.consecutiveMisses,
        currentMethod: this.currentMethod,
        availableMethods: this.availableMethods,
      });
      return {
        state: this.state,
        epistemicHonestyRewarded: false,
        confidencePenalty: statedConfidence,
        highConfidenceMisconception: true,
        misconceptionRecord: {
          conceptId: this.conceptId,
          stepId: this.stepId,
          thinkingFieldText,
          statedConfidence,
          kind: 'misconception',
        },
        consecutiveMisses: this.consecutiveMisses,
        einstellung,
      };
    }

    if (!isCorrect) {
      this.consecutiveMisses += 1;
      this.state = 'TEACH';
      const einstellung = evaluateEinstellungEscape({
        consecutiveMisses: this.consecutiveMisses,
        currentMethod: this.currentMethod,
        availableMethods: this.availableMethods,
      });
      return {
        state: this.state,
        epistemicHonestyRewarded: false,
        confidencePenalty: 0,
        highConfidenceMisconception: false,
        misconceptionRecord: null,
        consecutiveMisses: this.consecutiveMisses,
        einstellung,
      };
    }

    // Correct prediction
    this.consecutiveMisses = 0;
    this.state = this.state === 'CHECK' ? 'COMPLETE' : 'CHECK';
    return {
      state: this.state,
      epistemicHonestyRewarded: false,
      confidencePenalty: 0,
      highConfidenceMisconception: false,
      misconceptionRecord: null,
      consecutiveMisses: 0,
      einstellung: evaluateEinstellungEscape({
        consecutiveMisses: 0,
        currentMethod: this.currentMethod,
        availableMethods: this.availableMethods,
      }),
    };
  }

  public validateTeachExplanation(
    explanationText: string,
    breakdown?: MetaphorBreakdown | null,
  ): MetaphorBreakdownCheckResult {
    return enforceMetaphorBreakdown(explanationText, breakdown);
  }

  public parkCurrentStep(reason?: string): {
    state: 'PARKED';
    snapshot: ParkedProblemSnapshot;
  } {
    this.state = 'PARKED';
    return {
      state: 'PARKED',
      snapshot: createParkedProblemSnapshot({
        sessionId: this.sessionId,
        conceptId: this.conceptId,
        stepId: this.stepId,
        attemptCount: this.attemptCount,
        lastThinkingText: this.lastThinkingText,
        reason,
      }),
    };
  }
}
