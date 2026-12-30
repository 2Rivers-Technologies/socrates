import { describe, expect, it } from 'vitest';
import { generateCspNonce } from '../src/nonce-csp.js';
import {
  INTERACTIVE_SCHEMA_PLUGIN_ID,
  INTERACTIVE_SCHEMA_PRESETS,
  createInteractiveSchemaSrcdoc,
  evaluateMathExpression,
  fitQuadraticFromControlPoints,
  gradeCurveMatch,
  resolveCausalState,
  sampleFunctionCurve,
  type CausalSvgStatesSchemaDefinition,
} from '../src/plugins/interactive-schema.js';

// ============================================================================
// 1. Safe recursive-descent math evaluator (zero eval / new Function)
// ============================================================================

describe('safe math function evaluator', () => {
  it('evaluates parabolas with explicit and implicit multiplication', () => {
    expect(evaluateMathExpression('a * x^2 + k * x + c', { a: 2, k: -3, c: 1, x: 4 })).toBe(21);
    expect(evaluateMathExpression('ax^2 + kx + c', { a: 2, k: -3, c: 1, x: 4 })).toBe(21);
    expect(evaluateMathExpression('2x^2 + 3x - 1', { x: 2 })).toBe(13);
    expect(evaluateMathExpression('2(x + 1)', { x: 3 })).toBe(8);
    expect(evaluateMathExpression('k(x+1)', { k: 3, x: 2 })).toBe(9);
    expect(evaluateMathExpression('a*x^2 + k*x + c', { a: 1, k: -2, c: 1, x: 3 })).toBe(4);
  });

  it('supports constants, functions, unary operators and power precedence', () => {
    expect(evaluateMathExpression('sin(x)', { x: Math.PI / 2 })).toBeCloseTo(1, 12);
    expect(evaluateMathExpression('cos(0)', {})).toBeCloseTo(1, 12);
    expect(evaluateMathExpression('tan(0)', {})).toBeCloseTo(0, 12);
    expect(evaluateMathExpression('exp(0)', {})).toBeCloseTo(1, 12);
    expect(evaluateMathExpression('ln(e)', {})).toBeCloseTo(1, 12);
    expect(evaluateMathExpression('log(100)', {})).toBeCloseTo(2, 12);
    expect(evaluateMathExpression('sqrt(9)', {})).toBe(3);
    expect(evaluateMathExpression('abs(-4)', {})).toBe(4);
    expect(evaluateMathExpression('pi', {})).toBeCloseTo(Math.PI, 12);
    expect(evaluateMathExpression('e', {})).toBeCloseTo(Math.E, 12);
    expect(evaluateMathExpression('-2^2', {})).toBe(-4);
    expect(evaluateMathExpression('2^3^2', {})).toBe(512);
    expect(evaluateMathExpression('2^-2', {})).toBeCloseTo(0.25, 12);
    expect(evaluateMathExpression('-(x^2)', { x: 3 })).toBe(-9);
  });

  it('returns NaN safely on division by zero, malformed input and JS injection', () => {
    const badInputs = [
      '1/0',
      '1/(x-x)',
      '',
      '   ',
      '2 +',
      '(((',
      'process.exit(1)',
      'globalThis.constructor("return 1")()',
      '1; alert(1)',
      'this.alert(1)',
      '(()=>1)()',
      'window.location = "https://evil.example"',
      '<script>alert(1)</script>',
    ];
    for (const expr of badInputs) {
      let result: number | null = null;
      expect(() => {
        result = evaluateMathExpression(expr, { x: 2 });
      }, `should not throw for ${JSON.stringify(expr)}`).not.toThrow();
      expect(Number.isNaN(result), `expected NaN for ${JSON.stringify(expr)}`).toBe(true);
    }
    expect(Number.isNaN(evaluateMathExpression('1/0', {}))).toBe(true);
    expect(Number.isNaN(evaluateMathExpression('unknownVar + 1', { x: 2 }))).toBe(true);
  });

  it('samples function curves deterministically over the closed domain', () => {
    const points = sampleFunctionCurve('a * x^2 + k * x + c', { a: 1, k: -2, c: 1 }, [-4, 4], 33);
    expect(points).toHaveLength(33);
    expect(points[0].x).toBe(-4);
    expect(points[points.length - 1].x).toBe(4);
    for (const p of points) {
      expect(p.y).toBeCloseTo((p.x - 1) ** 2, 10);
    }
  });
});

// ============================================================================
// 2. Exact 3-point quadratic fit
// ============================================================================

describe('fitQuadraticFromControlPoints', () => {
  it('recovers exact (a, b, c) from 3 points', () => {
    const first = fitQuadraticFromControlPoints([
      { x: 0, y: 1 },
      { x: 1, y: 2 },
      { x: 2, y: 5 },
    ]);
    expect(first).not.toBeNull();
    expect(first!.a).toBeCloseTo(1, 12);
    expect(first!.b).toBeCloseTo(0, 12);
    expect(first!.c).toBeCloseTo(1, 12);

    const second = fitQuadraticFromControlPoints([
      { x: 2, y: 7 },
      { x: 0, y: 5 },
      { x: -1, y: 10 },
    ]);
    expect(second).not.toBeNull();
    expect(second!.a).toBeCloseTo(2, 12);
    expect(second!.b).toBeCloseTo(-3, 12);
    expect(second!.c).toBeCloseTo(5, 12);
  });

  it('returns null for fewer than 3 points or a degenerate x-set', () => {
    expect(fitQuadraticFromControlPoints([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBeNull();
    expect(
      fitQuadraticFromControlPoints([
        { x: 0, y: 0 },
        { x: 0, y: 1 },
        { x: 0, y: 2 },
      ]),
    ).toBeNull();
  });
});

// ============================================================================
// 3. Deterministic curve-matching grader
// ============================================================================

describe('gradeCurveMatch', () => {
  it('passes an accurate curve with zero/near-zero RMSE and full matched fraction', () => {
    const target = 'x^2 - 2x + 1';
    const userPoints = sampleFunctionCurve(target, {}, [-4, 4], 101);
    const result = gradeCurveMatch({
      userPoints,
      targetExpression: target,
      targetParams: {},
      domain: [-4, 4],
      toleranceRmse: 0.15,
    });
    expect(result.passed).toBe(true);
    expect(result.rmse).toBeLessThan(1e-9);
    expect(result.maxError).toBeLessThan(1e-9);
    expect(result.matchedFraction).toBe(1);
    expect(result.feedback).toContain('matches');
  });

  it('rejects a shifted curve with exact RMSE and max error', () => {
    const target = 'x^2 - 2x + 1';
    const shifted = 'x^2 - 2x + 3';
    const userPoints = sampleFunctionCurve(shifted, {}, [-4, 4], 101);
    const result = gradeCurveMatch({
      userPoints,
      targetExpression: target,
      targetParams: {},
      domain: [-4, 4],
      toleranceRmse: 0.15,
    });
    expect(result.passed).toBe(false);
    expect(result.rmse).toBeCloseTo(2, 10);
    expect(result.maxError).toBeCloseTo(2, 10);
    expect(result.matchedFraction).toBe(0);
    expect(result.feedback).toContain('RMSE');
    expect(result.feedback).toContain('2.000');
  });

  it('reports partial matched fraction for a partially wrong curve', () => {
    const target = 'x^2';
    const userPoints = sampleFunctionCurve('x^2', {}, [-2, 2], 41).map((p) =>
      p.x > 0 ? { x: p.x, y: p.y + 2 } : p,
    );
    const result = gradeCurveMatch({
      userPoints,
      targetExpression: target,
      targetParams: {},
      domain: [-2, 2],
      toleranceRmse: 0.2,
    });
    expect(result.passed).toBe(false);
    expect(result.rmse).toBeGreaterThan(0);
    expect(result.matchedFraction).toBeGreaterThan(0);
    expect(result.matchedFraction).toBeLessThan(1);
  });

  it('supports target expressions parameterized by targetParams', () => {
    const targetParams = { a: 1, k: -2, c: 1 };
    const userPoints = sampleFunctionCurve('a * x^2 + k * x + c', targetParams, [-3, 3], 61);
    const result = gradeCurveMatch({
      userPoints,
      targetExpression: 'a * x^2 + k * x + c',
      targetParams,
      domain: [-3, 3],
    });
    expect(result.passed).toBe(true);
    expect(result.rmse).toBeLessThan(1e-9);
  });

  it('fails safely when no usable points are supplied', () => {
    const result = gradeCurveMatch({
      userPoints: [],
      targetExpression: 'x^2',
      targetParams: {},
      domain: [-1, 1],
    });
    expect(result.passed).toBe(false);
    expect(result.matchedFraction).toBe(0);
    expect(Number.isNaN(result.rmse)).toBe(false);
  });
});

// ============================================================================
// 4. Causal layered-SVG state engine + built-in presets
// ============================================================================

describe('resolveCausalState and built-in presets', () => {
  const vsd = INTERACTIVE_SCHEMA_PRESETS.congenital_heart_vsd;

  it('ships both presets with the expected contract fields', () => {
    expect(INTERACTIVE_SCHEMA_PLUGIN_ID).toBe('interactive-schema');

    const parabola = INTERACTIVE_SCHEMA_PRESETS.parabola_shift;
    expect(parabola.mode).toBe('function_curve');
    expect(parabola.expression).toContain('x^2');
    expect(parabola.parameters.map((p) => p.name)).toEqual(['a', 'k', 'c']);
    expect(parabola.parameters.find((p) => p.name === 'a')?.defaultValue).toBe(1);
    expect(parabola.parameters.find((p) => p.name === 'k')?.defaultValue).toBe(1);
    expect(parabola.parameters.find((p) => p.name === 'c')?.defaultValue).toBe(3);
    expect(parabola.allowFreehandDraw).toBe(true);
    expect(parabola.allowControlPointDrag).toBe(true);
    expect(parabola.showGhostPrior).toBe(true);
    expect(parabola.targetExercise?.targetParams).toEqual({ a: 1, k: -2, c: 1 });
    expect(parabola.targetExercise?.prompt).toContain('x^2 - 2x + 1');

    expect(vsd.mode).toBe('causal_svg_states');
    expect(vsd.states).toHaveLength(4);
    expect(vsd.slider.min).toBe(0);
    expect(vsd.slider.max).toBe(15);
    expect(vsd.states.map((s) => s.severityBadge)).toEqual([
      'normal',
      'mild',
      'moderate',
      'severe',
    ]);
    for (const state of vsd.states) {
      expect(state.causalChain.length).toBeGreaterThanOrEqual(3);
      expect(state.svgMarkup).toContain('<svg');
      expect(state.svgMarkup).not.toMatch(/<script/i);
      expect(state.svgMarkup).not.toMatch(/\son\w+\s*=/i);
      expect(state.svgMarkup).not.toMatch(/https?:\/\//i);
      expect(state.clinicalOrSystemNotes.length).toBeGreaterThan(20);
    }
  });

  it('maps VSD severity 0 → 15 mm cleanly across all 4 physiological stages', () => {
    const expected: Array<{ value: number; badge: string; id: string }> = [
      { value: 0, badge: 'normal', id: 'normal' },
      { value: 1.9, badge: 'normal', id: 'normal' },
      { value: 3, badge: 'mild', id: 'small_restrictive' },
      { value: 5.9, badge: 'mild', id: 'small_restrictive' },
      { value: 8, badge: 'moderate', id: 'moderate_shunt' },
      { value: 11.5, badge: 'moderate', id: 'moderate_shunt' },
      { value: 12, badge: 'severe', id: 'large_eisenmenger' },
      { value: 15, badge: 'severe', id: 'large_eisenmenger' },
    ];
    for (const item of expected) {
      const resolved = resolveCausalState(vsd, item.value);
      expect(resolved).not.toBeNull();
      expect(resolved!.state.severityBadge).toBe(item.badge);
      expect(resolved!.state.id).toBe(item.id);
      expect(resolved!.progress).toBeGreaterThanOrEqual(0);
      expect(resolved!.progress).toBeLessThanOrEqual(1);
      expect(resolved!.overallProgress).toBeGreaterThanOrEqual(0);
      expect(resolved!.overallProgress).toBeLessThanOrEqual(1);
    }

    expect(resolveCausalState(vsd, 0)!.progress).toBeCloseTo(0, 12);
    expect(resolveCausalState(vsd, 3)!.progress).toBeCloseTo(0.25, 12);
    expect(resolveCausalState(vsd, 8)!.progress).toBeCloseTo(1 / 3, 12);
    expect(resolveCausalState(vsd, 15)!.progress).toBeCloseTo(1, 12);
    expect(resolveCausalState(vsd, 0)!.overallProgress).toBe(0);
    expect(resolveCausalState(vsd, 15)!.overallProgress).toBe(1);

    // Clamps out-of-range values deterministically.
    expect(resolveCausalState(vsd, -5)!.state.id).toBe('normal');
    expect(resolveCausalState(vsd, 99)!.state.id).toBe('large_eisenmenger');
  });

  it('returns null for a schema with no states', () => {
    const empty: CausalSvgStatesSchemaDefinition = {
      mode: 'causal_svg_states',
      title: 'Empty',
      slider: { name: 'v', label: 'v', min: 0, max: 1, step: 0.1, defaultValue: 0 },
      states: [],
    };
    expect(resolveCausalState(empty, 0.5)).toBeNull();
  });
});

// ============================================================================
// 5. Carbon #3 nonce-CSP sandboxed srcdoc builder
// ============================================================================

describe('createInteractiveSchemaSrcdoc', () => {
  it('passes nonce-CSP validation with zero inline handlers and zero external URLs', () => {
    const nonce = generateCspNonce();
    const srcdoc = createInteractiveSchemaSrcdoc(nonce, 'light');

    expect(srcdoc).toContain('Content-Security-Policy');
    expect(srcdoc).toContain("default-src 'none'");
    expect(srcdoc).toContain(`script-src 'nonce-${nonce}' 'wasm-unsafe-eval'`);
    expect(srcdoc).toContain("connect-src 'none'");
    expect(srcdoc).not.toContain("'self'");
    expect(srcdoc).toContain(`<script nonce="${nonce}">`);
    expect(srcdoc).toContain('interactive-schema');

    expect(srcdoc).not.toMatch(/<script[^>]+src=/i);
    expect(srcdoc).not.toMatch(/\son(?:click|load|change|input|mouseover)\s*=/i);
    expect(srcdoc).not.toMatch(/https?:\/\//i);
    expect(srcdoc).not.toMatch(/(?:src|href)\s*=\s*["']\/\//i);

    expect(srcdoc).toContain('viz.load');
    expect(srcdoc).toContain('viz.ready');
    expect(srcdoc).toContain('viz.stateChanged');
    expect(srcdoc).toContain('viz.setParameter');
    expect(srcdoc).toContain('viz.setSliderValue');
  });

  it('supports dark theme and rejects invalid nonces', () => {
    const nonce = generateCspNonce();
    const dark = createInteractiveSchemaSrcdoc(nonce, 'dark');
    expect(dark).toContain('--schema-bg: #1c1c1e');
    expect(dark).toContain(`<script nonce="${nonce}">`);
    expect(() => createInteractiveSchemaSrcdoc("bad'; alert(1)", 'light')).toThrow();
  });
});
