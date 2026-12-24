import { describe, expect, it } from 'vitest';
import {
  FILM_STYLE_PRESETS,
  compileLessonStoryboard,
  estimateStoryboardCost,
  evaluatePostVideoGate,
  exportRemotionRenderPlan,
  getFilmStylePreset,
} from '../src/index.js';

describe('@socrates/media-director', () => {
  describe('Visual Style Presets', () => {
    it('defines all 3 required presets with distinct palettes, typography, and motion tokens', () => {
      const vox = getFilmStylePreset('vox_editorial');
      const threeBlue = getFilmStylePreset('3blue1brown');
      const medical = getFilmStylePreset('medical_atlas');

      expect(Object.keys(FILM_STYLE_PRESETS).sort()).toEqual([
        '3blue1brown',
        'medical_atlas',
        'vox_editorial',
      ]);

      expect(vox.palette.background).toBe('#FAF6EE');
      expect(vox.motion.calloutStyle).toBe('vox_map_chart_callout');

      expect(threeBlue.palette.background).toBe('#0E1117');
      expect(threeBlue.palette.primaryAccent).toBe('#58C4DD');
      expect(threeBlue.motion.transitionStyle).toBe('geometric_morph');

      expect(medical.palette.primaryAccent).toBe('#C53030'); // arterial crimson
      expect(medical.palette.secondaryAccent).toBe('#2B6CB0'); // venous cobalt
      expect(medical.palette.highlightAccent).toBe('#D69E2E'); // nerve amber
      expect(medical.motion.calloutStyle).toBe('leader_line_callout');
    });
  });

  describe('Declarative Storyboard Compiler & Cost Preview', () => {
    const cardiologyMarkdown = `
# Cardiac Cycle & Valve Mechanics

## Left Ventricular Systole
During systole, the left ventricle contracts and drives blood through the aortic valve into the systemic circulation.

## Mitral Valve Closure
The mitral valve closes at the onset of isovolumetric contraction to prevent regurgitation into the left atrium.

## Global Heart Disease Incidence
Epidemiological map trends show regional variation in ischemic heart disease incidence across populations.
`;

    it('compiles a $0 code-only storyboard by default with no cinematic-hook', () => {
      const sb = compileLessonStoryboard({
        courseId: 'mir-cardiology',
        lessonUuid: 'lesson-cardiac-1',
        title: 'Cardiac Cycle & Valve Mechanics',
        markdown: cardiologyMarkdown,
        stylePreset: 'medical_atlas',
        citations: [
          {
            sourceId: 'src-harrison-21',
            locator: 'Ch. 234, p. 1782',
            excerpt: 'Left ventricular contraction ejects blood across the aortic valve during systole.',
          },
        ],
      });

      expect(sb.stylePreset).toBe('medical_atlas');
      expect(sb.estimatedCloudCostUsd).toBe(0);
      expect(sb.requiresCostConfirmation).toBe(false);
      expect(sb.beats.some((b) => b.layerKind === 'cinematic-hook')).toBe(false);
      expect(sb.verificationGate.length).toBeGreaterThanOrEqual(3);

      const cost = estimateStoryboardCost(sb);
      expect(cost.totalCloudUsd).toBe(0);
      expect(cost.paidBeats).toBe(0);
      expect(cost.codeOnlyBeats).toBe(sb.beats.length);
      expect(cost.requiresConfirmation).toBe(false);
    });

    it('adds a paid cinematic-hook beat and requires cost confirmation only when opted in', () => {
      const sb = compileLessonStoryboard({
        courseId: 'mir-cardiology',
        title: 'Cardiac Cycle & Valve Mechanics',
        markdown: cardiologyMarkdown,
        stylePreset: 'medical_atlas',
        includeCinematicHook: true,
      });

      expect(sb.beats[0].layerKind).toBe('cinematic-hook');
      expect(sb.beats[0].estimatedCostUsd).toBeGreaterThan(0);
      expect(sb.estimatedCloudCostUsd).toBeGreaterThan(0);
      expect(sb.requiresCostConfirmation).toBe(true);

      const cost = estimateStoryboardCost(sb);
      expect(cost.totalCloudUsd).toBe(sb.estimatedCloudCostUsd);
      expect(cost.paidBeats).toBe(1);
      expect(cost.codeOnlyBeats).toBe(sb.beats.length - 1);
      expect(cost.requiresConfirmation).toBe(true);
    });

    it('selects domain-aware deterministic layers (Cardiology/3D -> threejs-flythrough, CS336/math -> manim-math)', () => {
      const cardioSb = compileLessonStoryboard({
        courseId: 'mir-cardiology',
        title: 'Cardiac Anatomy',
        markdown: cardiologyMarkdown,
      });

      expect(cardioSb.beats[0].layerKind).toBe('threejs-flythrough');
      expect(cardioSb.beats[1].layerKind).toBe('threejs-flythrough');
      expect(cardioSb.beats[2].layerKind).toBe('vox-map');

      const cs336Markdown = `
## Scaled Dot-Product Attention
The attention matrix computes softmax(QK^T / sqrt(d_k))V using matrix multiplication and gradient scaling.

## RMSNorm Derivation
Root mean square layer normalization stabilizes transformer activations without subtracting the mean vector.
`;

      const cs336Sb = compileLessonStoryboard({
        courseId: 'stanford-cs336',
        title: 'Transformer Attention Math',
        markdown: cs336Markdown,
        stylePreset: '3blue1brown',
      });

      expect(cs336Sb.stylePreset).toBe('3blue1brown');
      expect(cs336Sb.beats[0].layerKind).toBe('manim-math');
      expect(cs336Sb.beats[1].layerKind).toBe('manim-math');
    });

    it('synthesizes at least 3 verification gate questions even for short single-section lessons', () => {
      const shortSb = compileLessonStoryboard({
        courseId: 'short-course',
        title: 'Quick Concept',
        markdown: 'A single concise paragraph explaining osmotic pressure across a membrane.',
        citations: [
          {
            sourceId: 'src-phys-1',
            locator: 'p. 42',
            excerpt: 'Osmotic pressure depends on solute particle concentration.',
          },
        ],
      });

      expect(shortSb.verificationGate.length).toBeGreaterThanOrEqual(3);
    });
  });

  describe('Remotion Render Plan Export', () => {
    it('computes contiguous 30fps 1920x1080 frame ranges and narration segments', () => {
      const sb = compileLessonStoryboard({
        courseId: 'stanford-cs336',
        title: 'Softmax & Cross-Entropy',
        markdown: `
## Softmax Normalization
Softmax maps a vector of logits into a valid probability distribution summing to one.

## Cross-Entropy Loss
Cross-entropy loss measures the negative log probability assigned to the true target token.
`,
        stylePreset: '3blue1brown',
      });

      const plan = exportRemotionRenderPlan(sb);

      expect(plan.fps).toBe(30);
      expect(plan.resolution).toBe('1920x1080');
      expect(plan.width).toBe(1920);
      expect(plan.height).toBe(1080);
      expect(plan.styleTokens.id).toBe('3blue1brown');
      expect(plan.beats).toHaveLength(sb.beats.length);

      let expectedStart = 0;
      for (let i = 0; i < plan.beats.length; i++) {
        const beat = plan.beats[i];
        expect(beat.startFrame).toBe(expectedStart);
        expect(beat.durationFrames).toBe(Math.round(sb.beats[i].durationSec * 30));
        expect(beat.endFrame).toBe(beat.startFrame + beat.durationFrames);
        expectedStart = beat.endFrame;
      }

      expect(plan.totalFrames).toBe(expectedStart);
      expect(plan.audioNarrationScript.segments).toHaveLength(sb.beats.length);
      expect(plan.layerDirectives).toHaveLength(sb.beats.length);
    });
  });

  describe('Mandatory 3-Question Anti-Illusion Post-Video Gate', () => {
    const sb = compileLessonStoryboard({
      courseId: 'mir-cardiology',
      title: 'Frank-Starling Mechanism',
      markdown: `
## Preload and Sarcomere Stretch
Increasing ventricular end-diastolic volume stretches myocardial sarcomeres toward optimal overlap.

## Stroke Volume Response
Greater sarcomere stretch increases calcium sensitivity and stroke volume on the next beat.

## Heart Failure Curve Shift
In systolic heart failure, the Frank-Starling curve shifts downward and flattens at higher filling pressures.
`,
    });

    it('unlocks mastery when >= 2/3 answers are correct', () => {
      const correctAnswers = sb.verificationGate.map((q) => q.correctIndex);
      // 2 out of 3 correct (flip the first answer to a wrong index)
      const twoOfThree = [
        (correctAnswers[0] + 1) % sb.verificationGate[0].options.length,
        correctAnswers[1],
        correctAnswers[2],
      ];

      const result = evaluatePostVideoGate(sb, twoOfThree);
      expect(result.totalQuestions).toBe(3);
      expect(result.correctCount).toBe(2);
      expect(result.passed).toBe(true);
      expect(result.masteryUnlocked).toBe(true);
      expect(result.feedback.map((f) => f.correct)).toEqual([false, true, true]);
    });

    it('blocks mastery when < 2/3 answers are correct', () => {
      const correctAnswers = sb.verificationGate.map((q) => q.correctIndex);
      const oneOfThree = [
        correctAnswers[0],
        (correctAnswers[1] + 1) % sb.verificationGate[1].options.length,
        (correctAnswers[2] + 1) % sb.verificationGate[2].options.length,
      ];

      const result = evaluatePostVideoGate(sb, oneOfThree);
      expect(result.totalQuestions).toBe(3);
      expect(result.correctCount).toBe(1);
      expect(result.passed).toBe(false);
      expect(result.masteryUnlocked).toBe(false);
      expect(result.feedback.map((f) => f.correct)).toEqual([true, false, false]);
    });
  });
});
