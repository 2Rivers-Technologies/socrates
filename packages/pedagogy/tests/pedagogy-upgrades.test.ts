import { describe, expect, it } from 'vitest';
import {
  AlvarSessionMachine,
  BLIND_SOLVER_MIN_CONFIDENCE,
  HIGH_CONFIDENCE_BYPASS_THRESHOLD,
  McqCandidateSchema,
  QuestionOriginSchema,
  SocraticExamMachine,
  evaluateSocraticNoviceGate,
  resolveInitialAlvarState,
  verifyMcqWithBlindSolver,
  type McqCandidate,
  type WorkedExampleStep,
} from '../src/index.js';

describe('@socrates/pedagogy — #1 Worked → Faded Examples (Alvar)', () => {
  it('resolves initial Alvar state from mastery level', () => {
    expect(resolveInitialAlvarState(0)).toBe('WORKED_EXAMPLE');
    expect(resolveInitialAlvarState(1)).toBe('WORKED_EXAMPLE');
    expect(resolveInitialAlvarState(2)).toBe('PROBE');
    expect(resolveInitialAlvarState(3)).toBe('PROBE');
    expect(resolveInitialAlvarState(5)).toBe('PROBE');
  });

  it('starts novices in WORKED_EXAMPLE while preserving backward compatibility', () => {
    const noviceByMastery = new AlvarSessionMachine({
      sessionId: 'a-novice',
      conceptId: 'c-1',
      stepId: 's-1',
      masteryLevel: 1,
    });
    expect(noviceByMastery.getState()).toBe('WORKED_EXAMPLE');

    const expertByMastery = new AlvarSessionMachine({
      sessionId: 'a-expert',
      conceptId: 'c-1',
      stepId: 's-1',
      masteryLevel: 3,
    });
    expect(expertByMastery.getState()).toBe('PROBE');

    // Legacy behavior: no masteryLevel and no initialState -> PROBE
    const legacy = new AlvarSessionMachine({
      sessionId: 'a-legacy',
      conceptId: 'c-1',
      stepId: 's-1',
    });
    expect(legacy.getState()).toBe('PROBE');

    // Explicit initialState always wins, even for novices
    const explicit = new AlvarSessionMachine({
      sessionId: 'a-explicit',
      conceptId: 'c-1',
      stepId: 's-1',
      masteryLevel: 0,
      initialState: 'CHECK',
    });
    expect(explicit.getState()).toBe('CHECK');

    // Novice helper also works for legacy construction
    expect(legacy.startPhaseOneForNovice()).toBe('WORKED_EXAMPLE');
    expect(legacy.getState()).toBe('WORKED_EXAMPLE');

    // Experts using the helper stay in PROBE
    expect(expertByMastery.startPhaseOneForNovice()).toBe('PROBE');
  });

  it('walks WORKED_EXAMPLE -> FADED_EXAMPLE -> PREDICT and resets on an incorrect faded step', () => {
    const machine = new AlvarSessionMachine({
      sessionId: 'a-flow',
      conceptId: 'c-1',
      stepId: 's-1',
      masteryLevel: 0,
    });

    expect(machine.getState()).toBe('WORKED_EXAMPLE');
    expect(machine.beginWorkedExample()).toBe('WORKED_EXAMPLE');
    expect(machine.advanceToFadedExample()).toBe('FADED_EXAMPLE');
    expect(machine.getState()).toBe('FADED_EXAMPLE');

    // Incorrect faded attempt falls back to WORKED_EXAMPLE
    const missed = machine.completeFadedStep(false);
    expect(missed.state).toBe('WORKED_EXAMPLE');
    expect(missed.readyForPredict).toBe(false);
    expect(missed.feedback.length).toBeGreaterThan(0);
    expect(machine.getState()).toBe('WORKED_EXAMPLE');

    // Move forward again, then succeed
    machine.advanceToFadedExample();
    const passed = machine.completeFadedStep(true);
    expect(passed.state).toBe('PREDICT');
    expect(passed.readyForPredict).toBe(true);
    expect(passed.feedback.length).toBeGreaterThan(0);
    expect(machine.getState()).toBe('PREDICT');
  });

  it('exports the WorkedExampleStep shape', () => {
    const step: WorkedExampleStep = {
      title: 'Frank-Starling worked example',
      problemStatement: 'Given EDV and ESV, find stroke volume.',
      workedSolutionSteps: ['SV = EDV - ESV', 'SV = 120 - 50', 'SV = 70 mL'],
      fadedPrompt: 'Now compute SV when EDV = 140 and ESV = 60.',
      expectedFadedStep: 'SV = 140 - 60 = 80 mL',
      sourceCitation: 'OpenStax Anatomy & Physiology, Ch. 19',
    };
    expect(step.workedSolutionSteps).toHaveLength(3);
    expect(step.expectedFadedStep).toContain('80');
  });
});

describe('@socrates/pedagogy — #2 Socratic Novice Gate', () => {
  it('gates learners below mastery level 2 with both explicit choices', () => {
    const gate = evaluateSocraticNoviceGate({ masteryLevel: 0 });
    expect(gate.gated).toBe(true);
    expect(gate.reason).toBe('novice_baseline_recommended');
    expect(gate.allowContinueAnyway).toBe(true);
    expect(gate.primaryActionLabel).toBe('Continue Either Way');
    expect(gate.secondaryActionLabel).toBe('Learn the Basics / Back');
    expect(gate.warningTitle.length).toBeGreaterThan(0);
    expect(gate.warningMessage).toContain('baseline on the fundamentals');
    expect(gate.warningMessage).toContain('Continue Either Way');
    expect(gate.warningMessage).toContain('Learn the Basics / Back');
  });

  it('gates mastery-1 learners even with high accuracy', () => {
    const gate = evaluateSocraticNoviceGate({
      masteryLevel: 1,
      recentAccuracy: 0.95,
    });
    expect(gate.gated).toBe(true);
    expect(gate.reason).toBe('novice_baseline_recommended');
  });

  it('gates high-mastery learners whose recent accuracy is below 70%', () => {
    const gate = evaluateSocraticNoviceGate({
      masteryLevel: 4,
      recentAccuracy: 0.69,
    });
    expect(gate.gated).toBe(true);
    expect(gate.reason).toBe('novice_baseline_recommended');
    expect(gate.warningMessage).toContain('69%');
  });

  it('marks ready learners as ready when mastery >= 2 and accuracy >= 70% (or absent)', () => {
    const precise = evaluateSocraticNoviceGate({
      masteryLevel: 2,
      recentAccuracy: 0.7,
    });
    expect(precise.gated).toBe(false);
    expect(precise.reason).toBe('ready');
    expect(precise.allowContinueAnyway).toBe(true);
    expect(precise.primaryActionLabel).toBe('Continue Either Way');
    expect(precise.secondaryActionLabel).toBe('Learn the Basics / Back');

    expect(
      evaluateSocraticNoviceGate({ masteryLevel: 3, recentAccuracy: null }).gated,
    ).toBe(false);
    expect(
      evaluateSocraticNoviceGate({ masteryLevel: 5, recentAccuracy: undefined }).gated,
    ).toBe(false);
  });

  it('keeps SocraticExamMachine backward-compatible without gating state', () => {
    const exam = new SocraticExamMachine({
      sessionId: 'soc-legacy',
      targetConceptId: 'c-1',
      targetPropositionId: 'p-1',
      targetCardId: 'card-1',
      priorMasteryLevel: 0,
    });
    const outcome = exam.processLearnerTurn({
      verdict: 'pass',
      turn: {
        question: 'Why does preload increase stroke volume?',
        targetSubskillId: 'sub-1',
        hintGiven: false,
      },
    });
    expect(outcome.independentChecks).toBe(1);
    expect(outcome.turn.hintGiven).toBe(false);
  });
});

describe('@socrates/pedagogy — #13 Origin & Confidence-Gated Blind Solver', () => {
  const candidate: McqCandidate = {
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

  it('validates origin enum and optional fields on candidates', () => {
    expect(QuestionOriginSchema.options).toEqual([
      'official_key',
      'textbook_source',
      'ai_generated',
      'unknown',
    ]);

    const parsedDefault = McqCandidateSchema.parse(candidate);
    expect(parsedDefault.origin).toBe('unknown');
    expect(parsedDefault.upstreamConfidence).toBeUndefined();

    const parsedWithMeta = McqCandidateSchema.parse({
      ...candidate,
      origin: 'textbook_source',
      upstreamConfidence: 0.9,
    });
    expect(parsedWithMeta.origin).toBe('textbook_source');
    expect(parsedWithMeta.upstreamConfidence).toBe(0.9);

    expect(() =>
      McqCandidateSchema.parse({ ...candidate, upstreamConfidence: 1.5 }),
    ).toThrow();
    expect(() =>
      McqCandidateSchema.parse({ ...candidate, origin: 'blog_post' }),
    ).toThrow();
  });

  it('bypasses blind solver for official_key and textbook_source origins without calling it', async () => {
    let called = false;
    const blindSolveFn = () => {
      called = true;
      return {
        chosenIndex: 1,
        confidence: 0.99,
        ambiguousOptions: [],
        reasoning: 'should not run',
      };
    };

    for (const origin of ['official_key', 'textbook_source'] as const) {
      called = false;
      const viaCandidate = await verifyMcqWithBlindSolver(
        { ...candidate, origin },
        blindSolveFn,
      );
      expect(viaCandidate).toMatchObject({
        solverVerified: true,
        bypassed: true,
        reason: 'bypassed_trusted_origin',
        blindSolveResult: null,
      });
      expect(called).toBe(false);

      called = false;
      const viaOptions = await verifyMcqWithBlindSolver(candidate, blindSolveFn, {
        origin,
      });
      expect(viaOptions).toMatchObject({
        solverVerified: true,
        bypassed: true,
        reason: 'bypassed_trusted_origin',
        blindSolveResult: null,
      });
      expect(called).toBe(false);
    }
  });

  it('bypasses non-AI high-confidence items at >= 0.85 from candidate fields or options', async () => {
    expect(HIGH_CONFIDENCE_BYPASS_THRESHOLD).toBe(0.85);
    let called = false;
    const blindSolveFn = () => {
      called = true;
      return {
        chosenIndex: 1,
        confidence: 0.99,
        ambiguousOptions: [],
        reasoning: 'should not run',
      };
    };

    const viaCandidate = await verifyMcqWithBlindSolver(
      { ...candidate, origin: 'unknown', upstreamConfidence: 0.85 },
      blindSolveFn,
    );
    expect(viaCandidate).toMatchObject({
      solverVerified: true,
      bypassed: true,
      reason: 'bypassed_high_confidence',
      blindSolveResult: null,
    });
    expect(called).toBe(false);

    called = false;
    const viaOptions = await verifyMcqWithBlindSolver(candidate, blindSolveFn, {
      origin: 'textbook_source',
      upstreamConfidence: 0.99,
    });
    expect(viaOptions.solverVerified).toBe(true);
    expect(viaOptions.bypassed).toBe(true);
    // Trusted origin check fires first
    expect(viaOptions.reason).toBe('bypassed_trusted_origin');
    expect(called).toBe(false);

    called = false;
    const unknownHighConfidence = await verifyMcqWithBlindSolver(
      candidate,
      blindSolveFn,
      { origin: 'unknown', upstreamConfidence: 0.86 },
    );
    expect(unknownHighConfidence.reason).toBe('bypassed_high_confidence');
    expect(called).toBe(false);
  });

  it('runs blind solver for AI-generated items, low-confidence items, and unknown without high confidence', async () => {
    const blindSolveFn = () => ({
      chosenIndex: 1,
      confidence: 0.95,
      ambiguousOptions: [],
      reasoning: 'Confident aortic valve identification.',
    });

    const aiGeneratedHighAccuracy = await verifyMcqWithBlindSolver(
      { ...candidate, origin: 'ai_generated', upstreamConfidence: 0.99 },
      blindSolveFn,
    );
    expect(aiGeneratedHighAccuracy).toMatchObject({
      solverVerified: true,
      bypassed: false,
      reason: 'verified_unambiguous',
    });
    expect(aiGeneratedHighAccuracy.blindSolveResult?.chosenIndex).toBe(1);

    const lowConfidenceMetadata = await verifyMcqWithBlindSolver(
      { ...candidate, origin: 'unknown', upstreamConfidence: 0.69 },
      blindSolveFn,
    );
    expect(lowConfidenceMetadata.bypassed).toBe(false);
    expect(lowConfidenceMetadata.reason).toBe('verified_unambiguous');

    const defaultUnknown = await verifyMcqWithBlindSolver(candidate, blindSolveFn);
    expect(defaultUnknown.bypassed).toBe(false);
    expect(defaultUnknown.solverVerified).toBe(true);

    // Options override candidate metadata
    const overriddenToAi = await verifyMcqWithBlindSolver(
      { ...candidate, origin: 'official_key' },
      blindSolveFn,
      { origin: 'ai_generated', upstreamConfidence: 0.5 },
    );
    expect(overriddenToAi.bypassed).toBe(false);
    expect(overriddenToAi.reason).toBe('verified_unambiguous');
    expect(BLIND_SOLVER_MIN_CONFIDENCE).toBe(0.7);
  });

  it('still rejects ambiguous and wrong-key MCQs when blind solver runs', async () => {
    const ambiguous = await verifyMcqWithBlindSolver(
      { ...candidate, origin: 'ai_generated' },
      () => ({
        chosenIndex: 1,
        confidence: 0.9,
        ambiguousOptions: [0, 1],
        reasoning: 'Ambiguous between two options.',
      }),
    );
    expect(ambiguous.solverVerified).toBe(false);
    expect(ambiguous.bypassed).toBe(false);
    expect(ambiguous.reason).toContain('ambiguous_options');

    const wrongKey = await verifyMcqWithBlindSolver(candidate, () => ({
      chosenIndex: 0,
      confidence: 0.9,
      ambiguousOptions: [],
      reasoning: 'Wrong key.',
    }));
    expect(wrongKey.solverVerified).toBe(false);
    expect(wrongKey.reason).toContain('key_mismatch');
  });
});
