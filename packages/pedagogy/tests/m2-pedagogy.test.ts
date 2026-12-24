import { describe, expect, it } from 'vitest';
import {
  AlvarSessionMachine,
  SocraticExamMachine,
  buildMetaphorBreakdownPromptInstruction,
  enforceMetaphorBreakdown,
  extractMasteryProposalsFromTranscript,
  filterPoliteAgreementOnly,
  startPresentationDefense,
  submitDefenseAnswer,
  submitLearnerPresentation,
  verifyVerbatimQuote,
} from '../src/index.js';

describe('@socrates/pedagogy (M2) — Metaphor Breakdown Check', () => {
  it('flags analogy phrases when MetaphorBreakdown is missing or incomplete', () => {
    const cues = [
      'Voltage is like a water pressure pushing current.',
      'Imagine it as a traffic jam on a highway.',
      'Think of it as a spring storing potential energy.',
      'This metaphor explains how buffers resist pH change.',
      'By analogy, enzymes are locks and keys.',
      'It is similar to a capacitor charging up.',
    ];

    for (const text of cues) {
      const res = enforceMetaphorBreakdown(text);
      expect(res.hasAnalogy).toBe(true);
      expect(res.valid).toBe(false);
      expect(res.breakdown).toBeNull();
      expect(res.warning).toContain('MetaphorBreakdown');
    }

    // Incomplete breakdown (empty breaksDownWhere)
    const incomplete = enforceMetaphorBreakdown(
      'Current is like a river flowing downhill.',
      {
        analogy: 'river flowing downhill',
        mapsTo: 'electric current flowing across potential difference',
        breaksDownWhere: '   ',
      },
    );
    expect(incomplete.hasAnalogy).toBe(true);
    expect(incomplete.valid).toBe(false);
    expect(incomplete.breakdown).toBeNull();
  });

  it('accepts analogy when a valid MetaphorBreakdown is provided and passes non-analogy text', () => {
    const valid = enforceMetaphorBreakdown(
      'Think of it as a pressurized water pipe.',
      {
        analogy: 'pressurized water pipe',
        mapsTo: 'arterial blood pressure driving flow against systemic resistance',
        breaksDownWhere:
          'Unlike rigid pipes, arteries are compliant elastic vessels whose radius changes dynamically.',
      },
    );
    expect(valid.hasAnalogy).toBe(true);
    expect(valid.valid).toBe(true);
    expect(valid.breakdown?.breaksDownWhere).toContain('compliant elastic vessels');
    expect(valid.warning).toBeUndefined();

    const plain = enforceMetaphorBreakdown(
      'Stroke volume equals end-diastolic volume minus end-systolic volume.',
    );
    expect(plain.hasAnalogy).toBe(false);
    expect(plain.valid).toBe(true);
    expect(plain.breakdown).toBeNull();

    const instruction = buildMetaphorBreakdownPromptInstruction();
    expect(instruction).toContain('MetaphorBreakdown');
    expect(instruction).toContain('breaksDownWhere');
  });

  it('integrates metaphor breakdown checks into AlvarSessionMachine and SocraticExamMachine', () => {
    const alvar = new AlvarSessionMachine({
      sessionId: 'alvar-m2',
      conceptId: 'c-ohm',
      stepId: 's-1',
    });
    const alvarCheck = alvar.validateTeachExplanation(
      'Resistance is like a narrow doorway.',
      null,
    );
    expect(alvarCheck.hasAnalogy).toBe(true);
    expect(alvarCheck.valid).toBe(false);

    const exam = new SocraticExamMachine({
      sessionId: 'soc-m2',
      targetConceptId: 'c-ohm',
      targetPropositionId: 'p-ohm',
      targetCardId: 'card-ohm',
    });

    // Trigger 2 misses so explanation is unlocked
    exam.processLearnerTurn({
      verdict: 'miss',
      turn: {
        question: 'What happens to current if resistance doubles at fixed voltage?',
        targetSubskillId: 'sub-1',
        hintGiven: false,
      },
    });
    const miss2 = exam.processLearnerTurn({
      verdict: 'miss',
      turn: {
        question: 'How does Ohm law relate V, I, and R?',
        targetSubskillId: 'sub-1',
        hintGiven: false,
        explanation: 'Imagine it as water flowing through a narrow pipe.',
      },
      metaphorBreakdown: {
        analogy: 'water flowing through a narrow pipe',
        mapsTo: 'electrons encountering ohmic resistance',
        breaksDownWhere:
          'Electrons do not physically collide like water molecules; resistance arises from lattice scattering.',
      },
    });
    expect(miss2.metaphorCheck.hasAnalogy).toBe(true);
    expect(miss2.metaphorCheck.valid).toBe(true);
  });
});

describe('@socrates/pedagogy (M2) — Presentation / Feynman Defense State Machine', () => {
  const rubric = [
    'Venous return increases end-diastolic volume',
    'Sarcomere stretch increases myocardial contractility',
    'Aortic valve prevents backflow during diastole',
  ];

  it('strips visualizer labels on start, detects missing rubric points, probes via Socratic Q&A, and completes', () => {
    const started = startPresentationDefense({
      sessionId: 'pd-1',
      courseId: 'cardio-101',
      lessonUuid: 'lesson-uuid-1',
      visualizerId: 'heart-3d',
      rubricPoints: rubric,
    });

    expect(started.labelsStripped).toBe(true);
    expect(started.phase).toBe('presenting');
    expect(started.missingPoints).toEqual(rubric);
    expect(started.coveredPoints).toEqual([]);

    // Learner covers point 1 only, misses points 2 and 3
    const afterPresent = submitLearnerPresentation(
      started,
      'When venous return rises, end-diastolic volume in the ventricle increases.',
    );
    expect(afterPresent.labelsStripped).toBe(true);
    expect(afterPresent.phase).toBe('socratic_qa');
    expect(afterPresent.coveredPoints).toEqual([rubric[0]]);
    expect(afterPresent.missingPoints).toEqual([rubric[1], rubric[2]]);
    expect(afterPresent.currentQuestion).toBeTruthy();

    // Turn 1: Learner closes missing point 2
    const afterQ1 = submitDefenseAnswer(
      afterPresent,
      'Greater sarcomere stretch increases myocardial contractility and stroke volume.',
    );
    expect(afterQ1.qaTurns).toHaveLength(1);
    expect(afterQ1.qaTurns[0]?.verdict).toBe('pass');
    expect(afterQ1.coveredPoints).toContain(rubric[1]);
    expect(afterQ1.missingPoints).toEqual([rubric[2]]);
    expect(afterQ1.phase).toBe('socratic_qa');
    expect(afterQ1.currentQuestion).toBeTruthy();

    // Turn 2: Learner misses missing point 3
    const afterQ2 = submitDefenseAnswer(afterQ1, 'I am not sure.');
    expect(afterQ2.qaTurns).toHaveLength(2);
    expect(afterQ2.qaTurns[1]?.verdict).toBe('miss');
    expect(afterQ2.phase).toBe('socratic_qa');

    // Turn 3 (max 3 Q&A turns): Learner closes missing point 3 -> completed with 100%
    const afterQ3 = submitDefenseAnswer(
      afterQ2,
      'The aortic valve closes to prevent backflow into the ventricle during diastole.',
    );
    expect(afterQ3.qaTurns).toHaveLength(3);
    expect(afterQ3.qaTurns[2]?.verdict).toBe('pass');
    expect(afterQ3.phase).toBe('completed');
    expect(afterQ3.currentQuestion).toBeNull();
    expect(afterQ3.scorePercent).toBe(100);
  });

  it('asks a devil’s-advocate edge-case question when 100% of rubric points are covered', () => {
    const started = startPresentationDefense({
      sessionId: 'pd-2',
      courseId: 'cardio-101',
      rubricPoints: rubric,
    });

    const fullPresentation =
      'Venous return increases end-diastolic volume, which causes sarcomere stretch that increases myocardial contractility, and the aortic valve prevents backflow during diastole.';

    const afterPresent = submitLearnerPresentation(started, fullPresentation);
    expect(afterPresent.phase).toBe('socratic_qa');
    expect(afterPresent.coveredPoints).toEqual(rubric);
    expect(afterPresent.missingPoints).toEqual([]);
    expect(afterPresent.currentQuestion?.toLowerCase()).toContain('devil');

    const completed = submitDefenseAnswer(
      afterPresent,
      'In acute aortic regurgitation, backward leak drops effective forward stroke volume and raises LV end-diastolic pressure.',
    );
    expect(completed.phase).toBe('completed');
    expect(completed.qaTurns[0]?.verdict).toBe('pass');
    expect(completed.scorePercent).toBe(100);
  });
});

describe('@socrates/pedagogy (M2) — Post-Session Graph Extractor', () => {
  const knownConcepts = [
    {
      conceptId: 'c-frank-starling',
      conceptTitle: 'Frank-Starling Mechanism',
      propositionId: 'prop-fs-1',
      keyTerms: ['preload', 'sarcomere', 'stroke volume'],
    },
    {
      conceptId: 'c-afterload',
      conceptTitle: 'Afterload & Ejection',
      propositionId: 'prop-al-1',
      keyTerms: ['afterload', 'aortic pressure', 'resistance'],
    },
  ];

  it('filters out polite agreement phrases and prevents mastery inflation', () => {
    const politePhrases = [
      'makes sense',
      'got it',
      'okay',
      'yeah',
      'i see',
      'understood',
      'right',
      'Yeah, okay, makes sense, got it, right, understood!',
    ];

    for (const phrase of politePhrases) {
      expect(filterPoliteAgreementOnly(phrase)).toBe(true);
    }

    expect(
      filterPoliteAgreementOnly(
        'Yeah, makes sense, because preload stretches the ventricular sarcomeres to raise stroke volume.',
      ),
    ).toBe(false);

    // Transcript where ONLY the tutor explains and learner only says polite agreement
    const inflatedTranscript = [
      'Tutor: Preload stretches the sarcomere and increases stroke volume.',
      'Learner: Makes sense, got it!',
      'Tutor: And higher afterload means higher aortic pressure resistance.',
      'Learner: Okay, yeah, I see, understood, right.',
    ].join('\n');

    const proposals = extractMasteryProposalsFromTranscript({
      sessionId: 'voice-1',
      transcript: inflatedTranscript,
      knownConcepts,
      nowIso: '2026-01-15T12:00:00.000Z',
    });
    expect(proposals).toEqual([]);
  });

  it('emits awaiting_user_approval proposals ONLY with verified verbatim learner quotes >= 25 chars', () => {
    const transcript = [
      'Tutor: Walk me through how preload changes cardiac output.',
      'Learner: Makes sense. When preload rises, ventricular sarcomere stretch increases stroke volume during systole.',
      'Learner: Wait, does that also change heart rate?',
    ].join('\n');

    const proposals = extractMasteryProposalsFromTranscript({
      sessionId: 'voice-2',
      transcript,
      knownConcepts,
      nowIso: '2026-01-15T12:30:00.000Z',
    });

    expect(proposals).toHaveLength(1);
    const p = proposals[0]!;
    expect(p.conceptId).toBe('c-frank-starling');
    expect(p.status).toBe('awaiting_user_approval');
    expect(p.verbatimQuote.length).toBeGreaterThanOrEqual(25);
    expect(verifyVerbatimQuote(p.verbatimQuote, transcript)).toBe(true);
    expect(p.proposedMasteryLevel).toBeGreaterThanOrEqual(2);
    expect(p.proposedMasteryLevel).toBeLessThanOrEqual(3);
  });
});
