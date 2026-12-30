import { describe, expect, it } from 'vitest';
import {
  AlvarSessionMachine,
  PrerequisiteCycleError,
  SLEEP_GATE_HOURS,
  SocraticExamMachine,
  StrictSocraticTurnSchema,
  ThinkWithYouGuard,
  buildInterleavedReviewQueue,
  buildPrunedLearningPlan,
  createParkedProblemSnapshot,
  evaluateCoverUpRecall,
  evaluateEinstellungEscape,
  evaluateKnowledgeCollapse,
  evaluateMasteryProgression,
  gradeSetupOnlyAttempt,
  reanchorMarginThread,
  verifyMcqWithBlindSolver,
  type BlindSolvePrompt,
  type McqCandidate,
  type ReviewStreamCard,
} from '../src/index.js';

describe('@socrates/pedagogy — LHTL Cognitive Heuristics', () => {
  it('removes the 12h sleep gate (#19) while keeping the same-session +1 cap and unprompted-recall gate', () => {
    expect(SLEEP_GATE_HOURS).toBe(0);

    // Same-session jump 1 -> 4 is capped to 2
    const capped = evaluateMasteryProgression({
      currentLevel: 1,
      proposedLevel: 4,
      hoursSinceLastTest: 0.5,
      unpromptedRecall: true,
    });
    expect(capped.nextLevel).toBe(2);
    expect(capped.cappedSameSession).toBe(true);
    expect(capped.sleepGateHeld).toBe(false);

    // Same-day 3 -> 4 with unprompted recall promotes cleanly (no sleep gate)
    const promotedSameDay = evaluateMasteryProgression({
      currentLevel: 3,
      proposedLevel: 4,
      hoursSinceLastTest: 0,
      unpromptedRecall: true,
    });
    expect(promotedSameDay.nextLevel).toBe(4);
    expect(promotedSameDay.sleepGateHeld).toBe(false);

    // Even with no elapsed-hours measurement (null), unprompted recall promotes
    const promotedNullHours = evaluateMasteryProgression({
      currentLevel: 3,
      proposedLevel: 4,
      hoursSinceLastTest: null,
      unpromptedRecall: true,
    });
    expect(promotedNullHours.nextLevel).toBe(4);
    expect(promotedNullHours.sleepGateHeld).toBe(false);

    // Prompted recall still cannot reach level 4+
    const blockedPrompted = evaluateMasteryProgression({
      currentLevel: 3,
      proposedLevel: 4,
      hoursSinceLastTest: 14,
      unpromptedRecall: false,
    });
    expect(blockedPrompted.nextLevel).toBe(3);
    expect(blockedPrompted.sleepGateHeld).toBe(false);
    expect(blockedPrompted.reason).toBe('unprompted_recall_required');

    // Long elapsed time + unprompted recall still promotes 3 -> 4
    const promoted = evaluateMasteryProgression({
      currentLevel: 3,
      proposedLevel: 4,
      hoursSinceLastTest: 12,
      unpromptedRecall: true,
    });
    expect(promoted.nextLevel).toBe(4);
    expect(promoted.sleepGateHeld).toBe(false);
  });

  it('triggers Einstellung Escape at >=2 consecutive misses and creates Park-and-Return snapshot', () => {
    const miss1 = evaluateEinstellungEscape({
      consecutiveMisses: 1,
      currentMethod: 'algebraic',
      availableMethods: ['algebraic', 'visual_diagram'],
    });
    expect(miss1.triggered).toBe(false);
    expect(miss1.haltHintLadder).toBe(false);

    const miss2 = evaluateEinstellungEscape({
      consecutiveMisses: 2,
      currentMethod: 'algebraic',
      availableMethods: ['algebraic', 'visual_diagram'],
    });
    expect(miss2.triggered).toBe(true);
    expect(miss2.haltHintLadder).toBe(true);
    expect(miss2.suggestedAlternativeMethod).toBe('visual_diagram');
    expect(miss2.parkRecommended).toBe(true);

    const parked = createParkedProblemSnapshot({
      sessionId: 'sess-1',
      conceptId: 'c-frank-starling',
      stepId: 'step-2',
      attemptCount: 2,
      lastThinkingText: 'Tried solving with pressure only',
    });
    expect(parked.sessionId).toBe('sess-1');
    expect(parked.conceptId).toBe('c-frank-starling');
    expect(parked.reason).toBe('einstellung_escape');
  });

  it('evaluates Cover-Up Recall (discounts hints, blocks Easy) and grades Setup-Only attempts', () => {
    const hintedCorrect = evaluateCoverUpRecall({
      unaidedPredictionSubmitted: true,
      hinted: true,
      isCorrect: true,
      requestedRating: 4, // Easy
    });
    expect(hintedCorrect.effectiveCredit).toBe(0.5);
    expect(hintedCorrect.maxAllowedRating).toBe(3);
    expect(hintedCorrect.adjustedRating).toBe(3);
    expect(hintedCorrect.recognitionIllusionRisk).toBe(false);

    const unaidedMissing = evaluateCoverUpRecall({
      unaidedPredictionSubmitted: false,
      hinted: false,
      isCorrect: true,
      requestedRating: 4,
    });
    expect(unaidedMissing.effectiveCredit).toBe(1.0);
    expect(unaidedMissing.recognitionIllusionRisk).toBe(true);

    const setupPass = gradeSetupOnlyAttempt({
      expected: {
        knowns: ['m = 2 kg', 'a = 3 m/s^2'],
        unknowns: ['F'],
        governingEquation: 'F = m * a',
      },
      attempt: {
        knowns: ['a = 3 m/s^2', 'm = 2 kg'],
        unknowns: ['f'],
        governingEquation: 'm * a = f',
      },
    });
    expect(setupPass.passed).toBe(true);
    expect(setupPass.knownsMatched).toBe(true);
    expect(setupPass.unknownsMatched).toBe(true);
    expect(setupPass.equationMatched).toBe(true);

    const setupFail = gradeSetupOnlyAttempt({
      expected: {
        knowns: ['V', 'R'],
        unknowns: ['I'],
        governingEquation: 'V = I * R',
      },
      attempt: {
        knowns: ['V'],
        unknowns: ['I'],
        governingEquation: 'V = I + R',
      },
    });
    expect(setupFail.passed).toBe(false);
    expect(setupFail.knownsMatched).toBe(false);
    expect(setupFail.equationMatched).toBe(false);
  });

  it('protects mastered nodes from resetting to 0 under Knowledge-Collapse Protection', () => {
    const protectedRes = evaluateKnowledgeCollapse({
      priorMasteryLevel: 4,
      integratingNewMaterial: true,
      isMiss: true,
      prerequisiteConceptIds: ['c-ohm', 'c-kirchhoff'],
    });
    expect(protectedRes.knowledgeCollapseProtected).toBe(true);
    expect(protectedRes.floorLevel).toBe(3);
    expect(protectedRes.reanchorPrerequisiteIds).toEqual(['c-ohm', 'c-kirchhoff']);

    const unprotected = evaluateKnowledgeCollapse({
      priorMasteryLevel: 1,
      integratingNewMaterial: true,
      isMiss: true,
      prerequisiteConceptIds: ['c-ohm'],
    });
    expect(unprotected.knowledgeCollapseProtected).toBe(false);
    expect(unprotected.floorLevel).toBe(0);
  });
});

describe('@socrates/pedagogy — Alvar DAG & Session Machine', () => {
  it('topologically sorts and prunes mastered concepts without unmastered dependents', () => {
    const plan = buildPrunedLearningPlan({
      nodes: [
        { id: 'A', title: 'Foundations' },
        { id: 'B', title: 'Intermediate' },
        { id: 'C', title: 'Advanced' },
        { id: 'D', title: 'Mastered Side Branch' },
      ],
      edges: [
        { conceptId: 'B', requiresConceptId: 'A' },
        { conceptId: 'C', requiresConceptId: 'B' },
      ],
      masteryMap: {
        A: 4, // direct prereq of unmastered B -> quick_prereq_check
        B: 1, // unmastered -> teach
        C: 0, // unmastered -> teach
        D: 4, // mastered with no unmastered dependent -> pruned
      },
    });

    expect(plan.orderedConceptIds).toEqual(['A', 'B', 'C']);
    expect(plan.steps[0]?.mode).toBe('quick_prereq_check');
    expect(plan.steps[1]?.mode).toBe('teach');
    expect(plan.steps[2]?.mode).toBe('teach');
    expect(plan.prunedConceptIds).toEqual(['D']);
  });

  it('rejects cyclic prerequisite graphs with PrerequisiteCycleError', () => {
    expect(() =>
      buildPrunedLearningPlan({
        nodes: [{ id: 'A' }, { id: 'B' }, { id: 'C' }],
        edges: [
          { conceptId: 'B', requiresConceptId: 'A' },
          { conceptId: 'C', requiresConceptId: 'B' },
          { conceptId: 'A', requiresConceptId: 'C' },
        ],
        masteryMap: {},
      }),
    ).toThrow(PrerequisiteCycleError);
  });

  it('handles High-Confidence Misconception, honest IDK, Einstellung, and Park & Return', () => {
    const machine = new AlvarSessionMachine({
      sessionId: 'alvar-1',
      conceptId: 'c-preload',
      stepId: 's-1',
      availableMethods: ['hemodynamic', 'water_balloon_analogy'],
      currentMethod: 'hemodynamic',
    });

    machine.beginPredict();
    expect(machine.getState()).toBe('PREDICT');

    // Honest "I don't know" -> TEACH with zero penalty
    const idkOutcome = machine.submitPrediction({
      thinkingFieldText: 'I am not sure how preload affects sarcomere stretch.',
      statedConfidence: 0.1,
      isCorrect: false,
      isIdk: true,
    });
    expect(idkOutcome.state).toBe('TEACH');
    expect(idkOutcome.epistemicHonestyRewarded).toBe(true);
    expect(idkOutcome.confidencePenalty).toBe(0);
    expect(idkOutcome.consecutiveMisses).toBe(0);

    // High-confidence wrong answer (>= 0.75) -> MISCONCEPTION_REPAIR
    machine.beginPredict();
    const misconceptionOutcome = machine.submitPrediction({
      thinkingFieldText: 'Higher afterload always increases stroke volume.',
      statedConfidence: 0.85,
      isCorrect: false,
      isIdk: false,
    });
    expect(misconceptionOutcome.state).toBe('MISCONCEPTION_REPAIR');
    expect(misconceptionOutcome.highConfidenceMisconception).toBe(true);
    expect(misconceptionOutcome.misconceptionRecord).toMatchObject({
      conceptId: 'c-preload',
      stepId: 's-1',
      kind: 'misconception',
    });

    // Second miss triggers Einstellung Escape
    const secondMiss = machine.submitPrediction({
      thinkingFieldText: 'Still unsure',
      statedConfidence: 0.4,
      isCorrect: false,
      isIdk: false,
    });
    expect(secondMiss.consecutiveMisses).toBe(2);
    expect(secondMiss.einstellung.triggered).toBe(true);
    expect(secondMiss.einstellung.suggestedAlternativeMethod).toBe(
      'water_balloon_analogy',
    );

    // Park & Return
    const parked = machine.parkCurrentStep('need_sleep');
    expect(parked.state).toBe('PARKED');
    expect(machine.getState()).toBe('PARKED');
    expect(parked.snapshot.reason).toBe('need_sleep');
  });
});

describe('@socrates/pedagogy — Blind Solver-Verifier Gate', () => {
  const validCandidate: McqCandidate = {
    stem: 'Which valve prevents backflow from the aorta into the left ventricle?',
    options: [
      'Mitral valve',
      'Aortic semilunar valve',
      'Tricuspid valve',
      "I don't know",
    ],
    correctIndex: 1,
    explanation: 'The aortic valve closes during ventricular diastole.',
    includesIdkOption: true,
  };

  it('accepts an unambiguous MCQ without leaking correctIndex or explanation to blind solver', async () => {
    let receivedPrompt: BlindSolvePrompt | null = null;
    const result = await verifyMcqWithBlindSolver(validCandidate, (prompt) => {
      receivedPrompt = prompt;
      expect('correctIndex' in prompt).toBe(false);
      expect('explanation' in prompt).toBe(false);
      return {
        chosenIndex: 1,
        confidence: 0.94,
        ambiguousOptions: [],
        reasoning: 'Aortic valve guards the left ventricular outflow tract.',
      };
    });

    expect(receivedPrompt).not.toBeNull();
    expect(result.solverVerified).toBe(true);
  });

  it('rejects ambiguous or wrong-key MCQs', async () => {
    const ambiguous = await verifyMcqWithBlindSolver(validCandidate, () => ({
      chosenIndex: 1,
      confidence: 0.85,
      ambiguousOptions: [0, 1],
      reasoning: 'Two options could be defensible.',
    }));
    expect(ambiguous.solverVerified).toBe(false);

    const wrongKey = await verifyMcqWithBlindSolver(validCandidate, () => ({
      chosenIndex: 0,
      confidence: 0.9,
      ambiguousOptions: [],
      reasoning: 'Solver disagreed with author key.',
    }));
    expect(wrongKey.solverVerified).toBe(false);
  });
});

describe('@socrates/pedagogy — Jane Street Strict Socratic Exam (Carbon #12)', () => {
  it('rejects hintGiven: true and multi-question lectures', () => {
    expect(() =>
      StrictSocraticTurnSchema.parse({
        question: 'Why does preload raise stroke volume?',
        targetSubskillId: 'sub-1',
        hintGiven: true,
      }),
    ).toThrow();

    expect(() =>
      StrictSocraticTurnSchema.parse({
        question: 'What is preload? And how does afterload differ?',
        targetSubskillId: 'sub-1',
        hintGiven: false,
      }),
    ).toThrow();
  });

  it('blocks explanation on miss #1, unlocks on miss #2, debounces synthetic_again (Carbon #12), triggers Devil Advocate, and requires >=2 checks', () => {
    const exam = new SocraticExamMachine({
      sessionId: 'soc-sess-1',
      targetConceptId: 'c-1',
      targetPropositionId: 'prop-1',
      targetCardId: 'card-1',
      priorMasteryLevel: 2,
      hoursSinceLastTest: 1,
    });

    // Miss #1: explanation stripped, synthetic_again emitted once
    const miss1 = exam.processLearnerTurn({
      verdict: 'miss',
      turn: {
        question: 'What happens to sarcomere length when end-diastolic volume rises?',
        targetSubskillId: 'sub-1',
        hintGiven: false,
        explanation: 'Premature explanation that must be stripped!',
      },
    });
    expect(miss1.explanationAllowed).toBe(false);
    expect(miss1.turn.explanation).toBeUndefined();
    expect(miss1.syntheticAgainEvent).toEqual({
      type: 'socratic_synthetic_again',
      cardId: 'card-1',
      propositionId: 'prop-1',
      sessionId: 'soc-sess-1',
    });
    expect(miss1.einstellung.triggered).toBe(false);

    // Miss #2: explanation unlocked, Einstellung triggered, synthetic_again NOT emitted a second time
    const miss2 = exam.processLearnerTurn({
      verdict: 'miss',
      turn: {
        question: 'Which curve relates end-diastolic volume to stroke volume?',
        targetSubskillId: 'sub-1',
        hintGiven: false,
        explanation: 'Now unlocked after 2 consecutive misses.',
      },
    });
    expect(miss2.explanationAllowed).toBe(true);
    expect(miss2.turn.explanation).toBe('Now unlocked after 2 consecutive misses.');
    expect(miss2.syntheticAgainEvent).toBeNull();
    expect(miss2.einstellung.triggered).toBe(true);

    // Pass #1 with low rngValue triggers Devil's Advocate
    const pass1 = exam.processLearnerTurn({
      verdict: 'pass',
      rngValue: 0.1,
      turn: {
        question: 'Would that still hold in severe systolic heart failure?',
        targetSubskillId: 'sub-1',
        hintGiven: false,
      },
    });
    expect(pass1.consecutiveMisses).toBe(0);
    expect(pass1.independentChecks).toBe(1);
    expect(pass1.devilsAdvocateChallenge).toBe(true);
    expect(pass1.readyToLevelUp).toBe(false);

    // Pass #2 reaches >=2 independent checks -> readyToLevelUp
    const pass2 = exam.processLearnerTurn({
      verdict: 'pass',
      rngValue: 0.9,
      turn: {
        question: 'How does venous return shift the operating point?',
        targetSubskillId: 'sub-2',
        hintGiven: false,
      },
    });
    expect(pass2.independentChecks).toBe(2);
    expect(pass2.readyToLevelUp).toBe(true);
  });
});

describe('@socrates/pedagogy — Endless Review Interleaving & Riddled', () => {
  it('interleaves review cards so no >2 consecutive cards share a conceptId when alternatives exist', () => {
    const cards: ReviewStreamCard[] = [
      { cardId: '1', conceptId: 'A', priorityScore: 100, cardType: 'mcq', options: ['x', 'y', 'z'] },
      { cardId: '2', conceptId: 'A', priorityScore: 95, cardType: 'dynamic_recall' },
      { cardId: '3', conceptId: 'A', priorityScore: 90, cardType: 'socratic_prompt' },
      { cardId: '4', conceptId: 'B', priorityScore: 50, cardType: 'mcq', options: ['a', 'b', 'c'] },
      { cardId: '5', conceptId: 'A', priorityScore: 85, cardType: 'dynamic_recall' },
    ];

    const queue = buildInterleavedReviewQueue(cards, { maxConsecutiveSameConcept: 2 });
    expect(queue.map((q) => q.card.cardId)).toEqual(['1', '2', '4', '3', '5']);
    expect(queue[0]?.presentationMode).toBe('cover_up_mcq');
    expect(queue[1]?.presentationMode).toBe('thinking_field');
    expect(queue[3]?.presentationMode).toBe('socratic_prompt');
    expect(queue.every((q) => q.offlineReady)).toBe(true);
  });

  it('re-anchors Riddled margin threads across exact, fuzzy wording edits, and orphaned removals', () => {
    const docOriginal =
      'Intro paragraph. The Frank-Starling mechanism states that stroke volume increases with preload. Outro.';
    const attached = reanchorMarginThread(
      {
        quote: 'stroke volume increases with preload',
        prefix: 'states that ',
        suffix: '. Outro.',
      },
      docOriginal,
    );
    expect(attached.status).toBe('attached');
    expect(attached.score).toBe(1.0);
    expect(docOriginal.slice(attached.startOffset!, attached.endOffset!)).toBe(
      'stroke volume increases with preload',
    );

    const docEdited =
      'Intro paragraph. The Frank-Starling mechanism states that stroke volume rises with higher preload. Outro.';
    const fuzzy = reanchorMarginThread(
      {
        quote: 'stroke volume increases with preload',
        prefix: 'states that ',
        suffix: '. Outro.',
      },
      docEdited,
    );
    expect(fuzzy.status).toBe('fuzzy_matched');
    expect(fuzzy.score).toBeGreaterThanOrEqual(0.72);
    expect(fuzzy.startOffset).not.toBeNull();

    const docRemoved = 'Completely unrelated lesson about binary search trees and heaps.';
    const orphaned = reanchorMarginThread(
      {
        quote: 'stroke volume increases with preload',
      },
      docRemoved,
    );
    expect(orphaned.status).toBe('orphaned');
    expect(orphaned.startOffset).toBeNull();
    expect(orphaned.endOffset).toBeNull();
  });

  it('enforces all 3 ThinkWithYouGuard gates (chars >= 120, 60s cooldown, hourly token cap)', () => {
    const guard = new ThinkWithYouGuard({
      minNetNewChars: 120,
      cooldownMs: 60_000,
      maxHourlyTokens: 1_000,
    });

    // Gate 1: insufficient chars
    expect(guard.canTrigger({ currentTotalChars: 80, nowMs: 100_000 })).toEqual({
      allowed: false,
      reason: 'insufficient_chars',
    });

    // Allowed once >= 120 chars
    expect(guard.canTrigger({ currentTotalChars: 150, nowMs: 100_000 })).toEqual({
      allowed: true,
    });
    guard.recordTrigger({ currentTotalChars: 150, tokensUsed: 600, nowMs: 100_000 });

    // Gate 2: cooldown active even with >=120 new chars
    const cooldownDeny = guard.canTrigger({ currentTotalChars: 300, nowMs: 120_000 });
    expect(cooldownDeny.allowed).toBe(false);
    expect(cooldownDeny.reason).toBe('cooldown_active');
    expect(cooldownDeny.retryAfterMs).toBe(40_000);

    // Allowed after cooldown
    expect(guard.canTrigger({ currentTotalChars: 300, nowMs: 165_000 })).toEqual({
      allowed: true,
    });
    guard.recordTrigger({ currentTotalChars: 300, tokensUsed: 450, nowMs: 165_000 });

    // Gate 3: hourly cap reached (600 + 450 = 1050 >= 1000)
    expect(guard.canTrigger({ currentTotalChars: 500, nowMs: 250_000 })).toEqual({
      allowed: false,
      reason: 'hourly_cap_reached',
    });

    // Allowed again after 1 hour passes
    expect(
      guard.canTrigger({ currentTotalChars: 500, nowMs: 165_000 + 3_600_001 }),
    ).toEqual({ allowed: true });
  });
});
