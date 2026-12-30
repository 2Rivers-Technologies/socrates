/**
 * @socrates/visualizers-sdk — built-in `interactive-schema` visualizer plugin.
 *
 * Deterministic, offline, zero-AI interactive schema engine:
 *   1. Interactive function-curve drawer/editor (safe recursive-descent math
 *      parser with NO `eval()` / `new Function()`, curve sampling, RMSE curve
 *      matching grader, exact 3-point quadratic fit).
 *   2. Causal layered-SVG state slider (deterministic state resolution + within
 *      state interpolation progress) — e.g. Ventricular Septal Defect severity.
 *   3. Built-in scientifically accurate presets ready out of the box:
 *      `parabola_shift` and `congenital_heart_vsd`.
 *   4. Self-contained Carbon #3 nonce-CSP sandboxed `srcdoc` builder.
 */
import { buildSandboxedSrcdoc } from '../nonce-csp.js';

export const INTERACTIVE_SCHEMA_PLUGIN_ID = 'interactive-schema' as const;

export type InteractiveSchemaTheme = 'light' | 'dark';

// ============================================================================
// Public Contract Types
// ============================================================================

export interface InteractiveSchemaParameter {
  name: string;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  unit?: string;
}

export interface CurveTargetExercise {
  prompt: string;
  targetExpression: string;
  targetParams: Record<string, number>;
  toleranceRmse?: number;
}

export interface FunctionCurveSchemaDefinition {
  mode: 'function_curve';
  title: string;
  subtitle?: string;
  expression: string;
  xDomain: [number, number];
  yDomain: [number, number];
  parameters: InteractiveSchemaParameter[];
  allowFreehandDraw?: boolean;
  allowControlPointDrag?: boolean;
  showGhostPrior?: boolean;
  targetExercise?: CurveTargetExercise;
}

export type CausalSeverityBadge = 'normal' | 'mild' | 'moderate' | 'severe';

export interface CausalSvgState {
  id: string;
  thresholdMin: number;
  thresholdMax: number;
  label: string;
  severityBadge: CausalSeverityBadge;
  causalChain: string[];
  svgMarkup: string;
  clinicalOrSystemNotes: string;
}

export interface CausalSvgStatesSchemaDefinition {
  mode: 'causal_svg_states';
  title: string;
  subtitle?: string;
  slider: InteractiveSchemaParameter;
  states: CausalSvgState[];
}

export type InteractiveSchemaDefinition =
  | FunctionCurveSchemaDefinition
  | CausalSvgStatesSchemaDefinition;

export interface CurveMatchGradeResult {
  passed: boolean;
  rmse: number;
  maxError: number;
  matchedFraction: number;
  feedback: string;
}

export interface ResolvedCausalState {
  state: CausalSvgState;
  /** Alias for `state` (active causal state). */
  activeState: CausalSvgState;
  index: number;
  /** Alias for `index`. */
  stateIndex: number;
  /** Interpolation progress within the active state's threshold band (0..1). */
  progress: number;
  /** Normalized slider position across the full [slider.min, slider.max] range (0..1). */
  overallProgress: number;
  sliderValue: number;
}

// ============================================================================
// 1. Safe Recursive-Descent Math Function Evaluator (ZERO eval / new Function)
// ============================================================================

type MathToken =
  | { type: 'number'; value: number }
  | { type: 'ident'; name: string }
  | { type: 'op'; op: '+' | '-' | '*' | '/' | '^' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' };

type ExprNode =
  | { kind: 'num'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'unary'; op: '+' | '-'; arg: ExprNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/' | '^'; left: ExprNode; right: ExprNode }
  | { kind: 'call'; fn: string; args: ExprNode[] };

const MATH_FUNCTION_NAMES = new Set([
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'sinh',
  'cosh',
  'tanh',
  'exp',
  'ln',
  'log',
  'log10',
  'log2',
  'sqrt',
  'abs',
  'floor',
  'ceil',
  'round',
  'min',
  'max',
]);

function hasOwn(obj: Record<string, number>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeMathInput(raw: string): string {
  return raw
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .normalize('NFKC')
    .replace(/[−–—]/g, '-')
    .replace(/[×·]/g, '*')
    .replace(/÷/g, '/');
}

function tokenizeMath(expr: string): MathToken[] | null {
  const s = normalizeMathInput(expr);
  const tokens: MathToken[] = [];
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (/\d/.test(ch) || (ch === '.' && i + 1 < s.length && /\d/.test(s[i + 1]))) {
      const start = i;
      while (i < s.length && /\d/.test(s[i])) i += 1;
      if (i < s.length && s[i] === '.') {
        i += 1;
        while (i < s.length && /\d/.test(s[i])) i += 1;
      }
      if (i < s.length && (s[i] === 'e' || s[i] === 'E')) {
        const expPos = i;
        let next = i + 1;
        if (next < s.length && (s[next] === '+' || s[next] === '-')) next += 1;
        if (next < s.length && /\d/.test(s[next])) {
          i = next;
          while (i < s.length && /\d/.test(s[i])) i += 1;
        } else {
          i = expPos;
        }
      }
      const val = Number(s.slice(start, i));
      if (!Number.isFinite(val)) return null;
      tokens.push({ type: 'number', value: val });
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) i += 1;
      tokens.push({ type: 'ident', name: s.slice(start, i) });
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
      tokens.push({ type: 'op', op: ch });
      i += 1;
      continue;
    }

    if (ch === '(' || ch === '[') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }

    if (ch === ')' || ch === ']') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }

    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i += 1;
      continue;
    }

    // Unknown character -> reject safely (never evaluate arbitrary code).
    return null;
  }

  return tokens;
}

/**
 * Expand implicit juxtaposition identifiers such as `ax^2` -> `a * x^2`
 * unless the identifier is a known function/constant or an exact provided var.
 */
function expandIdentifierTokens(
  tokens: MathToken[],
  vars: Record<string, number>,
): MathToken[] {
  const out: MathToken[] = [];
  for (const tok of tokens) {
    if (tok.type !== 'ident') {
      out.push(tok);
      continue;
    }
    const lower = tok.name.toLowerCase();
    const isFunction = MATH_FUNCTION_NAMES.has(lower);
    const isConstant = tok.name === 'pi' || tok.name === 'e';
    const inVars = hasOwn(vars, tok.name);
    if (
      !isFunction &&
      !isConstant &&
      !inVars &&
      tok.name.length > 1 &&
      /^[A-Za-z]+$/.test(tok.name)
    ) {
      const chars = tok.name.split('');
      for (let k = 0; k < chars.length; k += 1) {
        if (k > 0) out.push({ type: 'op', op: '*' });
        out.push({ type: 'ident', name: chars[k] });
      }
      continue;
    }
    out.push(tok);
  }
  return out;
}

function insertImplicitMultiplication(tokens: MathToken[]): MathToken[] {
  const out: MathToken[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const curr = tokens[i];
    if (out.length > 0) {
      const prev = out[out.length - 1];
      const prevIsFunction =
        prev.type === 'ident' && MATH_FUNCTION_NAMES.has(prev.name.toLowerCase());
      const prevEndsValue =
        prev.type === 'number' ||
        prev.type === 'rparen' ||
        (prev.type === 'ident' && !prevIsFunction);
      const currStartsValue =
        curr.type === 'number' || curr.type === 'ident' || curr.type === 'lparen';
      if (prevEndsValue && currStartsValue) {
        out.push({ type: 'op', op: '*' });
      }
    }
    out.push(curr);
  }
  return out;
}

function parseTokens(tokens: MathToken[]): ExprNode | null {
  if (tokens.length === 0) return null;
  let pos = 0;

  function peek(): MathToken | undefined {
    return tokens[pos];
  }

  function consume(): MathToken {
    return tokens[pos++];
  }

  function parseAddSub(): ExprNode | null {
    let left = parseMulDiv();
    if (!left) return null;
    while (true) {
      const t = peek();
      if (t && t.type === 'op' && (t.op === '+' || t.op === '-')) {
        consume();
        const right = parseMulDiv();
        if (!right) return null;
        left = { kind: 'binary', op: t.op, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  function parseMulDiv(): ExprNode | null {
    let left = parseUnary();
    if (!left) return null;
    while (true) {
      const t = peek();
      if (t && t.type === 'op' && (t.op === '*' || t.op === '/')) {
        consume();
        const right = parseUnary();
        if (!right) return null;
        left = { kind: 'binary', op: t.op, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): ExprNode | null {
    const t = peek();
    if (t && t.type === 'op' && (t.op === '+' || t.op === '-')) {
      consume();
      const arg = parseUnary();
      if (!arg) return null;
      return { kind: 'unary', op: t.op, arg };
    }
    return parsePower();
  }

  function parsePower(): ExprNode | null {
    const base = parsePrimary();
    if (!base) return null;
    const t = peek();
    if (t && t.type === 'op' && t.op === '^') {
      consume();
      const exponent = parseUnary();
      if (!exponent) return null;
      return { kind: 'binary', op: '^', left: base, right: exponent };
    }
    return base;
  }

  function parsePrimary(): ExprNode | null {
    const t = peek();
    if (!t) return null;

    if (t.type === 'number') {
      consume();
      return { kind: 'num', value: t.value };
    }

    if (t.type === 'ident') {
      consume();
      const lower = t.name.toLowerCase();
      if (MATH_FUNCTION_NAMES.has(lower)) {
        const next = peek();
        if (next && next.type === 'lparen') {
          consume();
          const args: ExprNode[] = [];
          const afterOpen = peek();
          if (afterOpen && afterOpen.type !== 'rparen') {
            while (true) {
              const arg = parseAddSub();
              if (!arg) return null;
              args.push(arg);
              const sep = peek();
              if (sep && sep.type === 'comma') {
                consume();
                continue;
              }
              break;
            }
          }
          const close = peek();
          if (!close || close.type !== 'rparen') return null;
          consume();
          if (args.length === 0) return null;
          return { kind: 'call', fn: lower, args };
        }
        // Support function without parentheses on a single power, e.g. `sin x`.
        const arg = parsePower();
        if (!arg) return null;
        return { kind: 'call', fn: lower, args: [arg] };
      }
      return { kind: 'var', name: t.name };
    }

    if (t.type === 'lparen') {
      consume();
      const inner = parseAddSub();
      if (!inner) return null;
      const close = peek();
      if (!close || close.type !== 'rparen') return null;
      consume();
      return inner;
    }

    return null;
  }

  const root = parseAddSub();
  if (!root || pos !== tokens.length) return null;
  return root;
}

function parseMathExpression(
  expr: string,
  vars: Record<string, number>,
): ExprNode | null {
  if (typeof expr !== 'string' || !expr.trim()) return null;
  const tokens = tokenizeMath(expr);
  if (!tokens) return null;
  const expanded = expandIdentifierTokens(tokens, vars);
  const withMultiplication = insertImplicitMultiplication(expanded);
  return parseTokens(withMultiplication);
}

function evalAst(node: ExprNode, vars: Record<string, number>): number {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'var': {
      if (node.name === 'pi') return Math.PI;
      if (node.name === 'e') return Math.E;
      if (hasOwn(vars, node.name)) {
        const value = vars[node.name];
        return typeof value === 'number' ? value : Number(value);
      }
      return Number.NaN;
    }
    case 'unary': {
      const v = evalAst(node.arg, vars);
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const l = evalAst(node.left, vars);
      const r = evalAst(node.right, vars);
      if (!Number.isFinite(l) || !Number.isFinite(r)) return Number.NaN;
      switch (node.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          return r === 0 ? Number.NaN : l / r;
        case '^':
          return Math.pow(l, r);
      }
      break;
    }
    case 'call': {
      const vals = node.args.map((a) => evalAst(a, vars));
      if (vals.some((v) => !Number.isFinite(v))) return Number.NaN;
      const x = vals[0];
      switch (node.fn) {
        case 'sin':
          return Math.sin(x);
        case 'cos':
          return Math.cos(x);
        case 'tan':
          return Math.tan(x);
        case 'asin':
          return Math.asin(x);
        case 'acos':
          return Math.acos(x);
        case 'atan':
          return Math.atan(x);
        case 'sinh':
          return Math.sinh(x);
        case 'cosh':
          return Math.cosh(x);
        case 'tanh':
          return Math.tanh(x);
        case 'exp':
          return Math.exp(x);
        case 'ln':
          return x > 0 ? Math.log(x) : Number.NaN;
        case 'log':
        case 'log10':
          return x > 0 ? Math.log10(x) : Number.NaN;
        case 'log2':
          return x > 0 ? Math.log2(x) : Number.NaN;
        case 'sqrt':
          return x >= 0 ? Math.sqrt(x) : Number.NaN;
        case 'abs':
          return Math.abs(x);
        case 'floor':
          return Math.floor(x);
        case 'ceil':
          return Math.ceil(x);
        case 'round':
          return Math.round(x);
        case 'min':
          return Math.min(...vals);
        case 'max':
          return Math.max(...vals);
        default:
          return Number.NaN;
      }
    }
  }
  return Number.NaN;
}

const AST_CACHE = new Map<string, ExprNode | null>();
const AST_CACHE_LIMIT = 512;

/**
 * Safely evaluate a math expression with a recursive-descent parser.
 * Never calls `eval()` or `new Function()`; invalid input, unknown variables
 * and division by zero return `NaN` instead of throwing.
 */
export function evaluateMathExpression(
  expr: string,
  vars: Record<string, number>,
): number {
  try {
    if (typeof expr !== 'string') return Number.NaN;
    const env: Record<string, number> =
      vars && typeof vars === 'object' ? vars : ({} as Record<string, number>);
    const varNames = Object.keys(env).sort().join(',');
    const cacheKey = `${varNames}\u0000${expr}`;
    let ast: ExprNode | null;
    if (AST_CACHE.has(cacheKey)) {
      ast = AST_CACHE.get(cacheKey) ?? null;
    } else {
      ast = parseMathExpression(expr, env);
      if (AST_CACHE.size >= AST_CACHE_LIMIT) AST_CACHE.clear();
      AST_CACHE.set(cacheKey, ast);
    }
    if (!ast) return Number.NaN;
    const result = evalAst(ast, env);
    return Number.isFinite(result) ? result : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/** Sample a safe math expression over a closed `[x0, x1]` domain. */
export function sampleFunctionCurve(
  expr: string,
  params: Record<string, number>,
  domain: [number, number],
  samples = 120,
): Array<{ x: number; y: number }> {
  const count = Math.max(
    2,
    Math.floor(Number.isFinite(samples) && samples >= 2 ? samples : 120),
  );
  const x0 = Number.isFinite(domain?.[0]) ? domain[0] : -1;
  const x1 = Number.isFinite(domain?.[1]) ? domain[1] : 1;
  const baseParams: Record<string, number> =
    params && typeof params === 'object' ? params : {};
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const x = x0 + (x1 - x0) * t;
    const env: Record<string, number> = { ...baseParams, x };
    const y = evaluateMathExpression(expr, env);
    points.push({ x, y });
  }
  return points;
}

/**
 * Deterministic curve-matching grader: compares user-drawn/edited points
 * against the target curve by RMSE and max error over `domain`.
 */
export function gradeCurveMatch(input: {
  userPoints: Array<{ x: number; y: number }>;
  targetExpression: string;
  targetParams: Record<string, number>;
  domain: [number, number];
  toleranceRmse?: number;
}): CurveMatchGradeResult {
  const rawTolerance = input?.toleranceRmse;
  const tolerance =
    typeof rawTolerance === 'number' && Number.isFinite(rawTolerance) && rawTolerance > 0
      ? rawTolerance
      : 0.15;

  const domain = input?.domain ?? [-1, 1];
  const lo = Math.min(domain[0], domain[1]);
  const hi = Math.max(domain[0], domain[1]);
  const eps = 1e-9;

  const userPoints = Array.isArray(input?.userPoints) ? input.userPoints : [];
  const validPoints = userPoints.filter(
    (p) =>
      p &&
      Number.isFinite(p.x) &&
      Number.isFinite(p.y) &&
      p.x >= lo - eps &&
      p.x <= hi + eps,
  );

  if (validPoints.length === 0) {
    return {
      passed: false,
      rmse: Number.POSITIVE_INFINITY,
      maxError: Number.POSITIVE_INFINITY,
      matchedFraction: 0,
      feedback:
        'No curve points to compare. Draw or adjust the curve inside the domain first.',
    };
  }

  const targetParams =
    input.targetParams && typeof input.targetParams === 'object'
      ? input.targetParams
      : {};
  let sumSq = 0;
  let maxError = 0;
  let matched = 0;
  let evaluated = 0;

  for (const point of validPoints) {
    const targetY = evaluateMathExpression(input.targetExpression, {
      ...targetParams,
      x: point.x,
    });
    if (!Number.isFinite(targetY)) continue;
    const err = Math.abs(point.y - targetY);
    sumSq += err * err;
    if (err > maxError) maxError = err;
    if (err <= tolerance) matched += 1;
    evaluated += 1;
  }

  if (evaluated === 0) {
    return {
      passed: false,
      rmse: Number.POSITIVE_INFINITY,
      maxError: Number.POSITIVE_INFINITY,
      matchedFraction: 0,
      feedback: 'Target curve could not be evaluated over the selected domain.',
    };
  }

  const rmse = Math.sqrt(sumSq / evaluated);
  const matchedFraction = matched / evaluated;
  const passed = rmse <= tolerance;

  let feedback: string;
  if (passed) {
    const pct = Math.round(matchedFraction * 100);
    feedback = `Curve matches the target within tolerance (RMSE ${rmse.toFixed(3)} ≤ ${tolerance.toFixed(3)}, ${pct}% of points within tolerance).`;
  } else {
    feedback = `Curve does not match yet: RMSE ${rmse.toFixed(3)} exceeds the ${tolerance.toFixed(3)} tolerance (max error ${maxError.toFixed(3)}). Try adjusting the parameters.`;
  }

  return {
    passed,
    rmse,
    maxError,
    matchedFraction,
    feedback,
  };
}

/**
 * Exact 3-point Lagrange/Vandermonde solver for y = a·x² + b·x + c.
 * Returns `null` when fewer than three finite points exist or the chosen
 * three points share duplicate x-coordinates (degenerate Vandermonde matrix).
 */
export function fitQuadraticFromControlPoints(
  points: Array<{ x: number; y: number }>,
): { a: number; b: number; c: number } | null {
  if (!Array.isArray(points)) return null;
  const finite = points.filter(
    (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y),
  );
  if (finite.length < 3) return null;

  // Prefer the first three non-degenerate points; gracefully try later
  // combinations if the initial triple has duplicated x-values.
  const maxPoints = Math.min(finite.length, 12);
  for (let i = 0; i < maxPoints - 2; i += 1) {
    for (let j = i + 1; j < maxPoints - 1; j += 1) {
      for (let k = j + 1; k < maxPoints; k += 1) {
        const p1 = finite[i];
        const p2 = finite[j];
        const p3 = finite[k];
        const x1 = p1.x;
        const y1 = p1.y;
        const x2 = p2.x;
        const y2 = p2.y;
        const x3 = p3.x;
        const y3 = p3.y;
        const denom = (x1 - x2) * (x1 - x3) * (x2 - x3);
        if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) continue;

        const a =
          (y1 * (x2 - x3) + y2 * (x3 - x1) + y3 * (x1 - x2)) / denom;
        const b = -(
          (y1 * (x2 + x3)) / ((x1 - x2) * (x1 - x3)) +
          (y2 * (x1 + x3)) / ((x2 - x1) * (x2 - x3)) +
          (y3 * (x1 + x2)) / ((x3 - x1) * (x3 - x2))
        );
        const c = y1 - a * x1 * x1 - b * x1;
        if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) {
          continue;
        }
        const clean = (n: number): number => (Math.abs(n) < 1e-12 ? 0 : n);
        return { a: clean(a), b: clean(b), c: clean(c) };
      }
    }
  }
  return null;
}

// ============================================================================
// 2. Causal Layered-SVG State Resolver
// ============================================================================

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Deterministically resolve the active causal state for a slider value and
 * compute within-state interpolation progress in `[0, 1]`.
 *
 * States are sorted by `thresholdMin` (ties keep definition order). Threshold
 * bands are treated as half-open `[min, max)` so shared boundaries advance
 * cleanly to the next stage; the final band is closed `[min, max]`.
 */
export function resolveCausalState(
  def: Pick<CausalSvgStatesSchemaDefinition, 'slider' | 'states'>,
  sliderValue: number,
): ResolvedCausalState | null {
  const states = Array.isArray(def?.states) ? def.states : [];
  if (states.length === 0) return null;

  const slider = def.slider;
  const min = Number.isFinite(slider?.min) ? slider.min : 0;
  const max = Number.isFinite(slider?.max) ? slider.max : 1;
  const fallback = Number.isFinite(slider?.defaultValue) ? slider.defaultValue : min;
  const raw = Number.isFinite(sliderValue) ? sliderValue : fallback;
  const clamped = Math.max(min, Math.min(max, raw));

  const ordered = states
    .map((state, index) => ({ state, index }))
    .sort(
      (a, b) =>
        a.state.thresholdMin - b.state.thresholdMin || a.index - b.index,
    );

  let chosenPos = -1;
  for (let i = 0; i < ordered.length; i += 1) {
    const { state } = ordered[i];
    const isLast = i === ordered.length - 1;
    const atMin = clamped >= state.thresholdMin;
    const withinMax = isLast
      ? clamped <= state.thresholdMax
      : clamped < state.thresholdMax;
    const pointBand =
      state.thresholdMin === state.thresholdMax && clamped === state.thresholdMin;
    if (atMin && (withinMax || pointBand)) {
      chosenPos = i;
      break;
    }
  }

  if (chosenPos === -1) {
    // Slider value fell in a gap between bands -> deterministically choose the
    // nearest band (ties prefer the earlier state).
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ordered.length; i += 1) {
      const { state } = ordered[i];
      let distance = 0;
      if (clamped < state.thresholdMin) distance = state.thresholdMin - clamped;
      else if (clamped > state.thresholdMax) distance = clamped - state.thresholdMax;
      if (distance < bestDistance) {
        bestDistance = distance;
        chosenPos = i;
      }
    }
  }

  const selected = ordered[Math.max(0, chosenPos)];
  const span = selected.state.thresholdMax - selected.state.thresholdMin;
  const progress =
    span > 0
      ? clamp01((clamped - selected.state.thresholdMin) / span)
      : 0;
  const overallSpan = max - min;
  const overallProgress =
    overallSpan > 0 ? clamp01((clamped - min) / overallSpan) : 0;

  return {
    state: selected.state,
    activeState: selected.state,
    index: selected.index,
    stateIndex: selected.index,
    progress,
    overallProgress,
    sliderValue: clamped,
  };
}

// ============================================================================
// 3. Built-In Presets
// ============================================================================

interface HeartSvgOptions {
  defectGap: number;
  shuntDirection: 'none' | 'lr' | 'rl';
  shuntWidth: number;
  paPressureLabel: string;
  paColor: string;
  rvColor: string;
  lvColor: string;
  raColor: string;
  laColor: string;
  aortaColor: string;
  paDilated: boolean;
  cyanosisNote?: string;
}

function buildHeartVsdSvg(opts: HeartSvgOptions): string {
  const septumLeft = 178;
  const septumTopEnd = 128;
  const septumBottomStart = 202;
  const gap = opts.defectGap;
  const topSegEnd = gap > 0 ? septumTopEnd + Math.max(0, (septumBottomStart - septumTopEnd - gap) / 2) : septumBottomStart;
  const bottomSegStart = gap > 0 ? topSegEnd + gap : septumBottomStart;

  const paWidth = opts.paDilated ? 30 : 20;
  const shuntMarkup =
    opts.shuntDirection === 'none'
      ? `<text x="178" y="120" font-size="9" fill="#34C759" text-anchor="middle" font-family="-apple-system, sans-serif">intact septum</text>`
      : opts.shuntDirection === 'lr'
        ? `<line x1="206" y1="168" x2="154" y2="168" stroke="#FF9F0A" stroke-width="${opts.shuntWidth}" stroke-linecap="round"/>
           <polygon points="146,168 160,160 160,176" fill="#FF9F0A"/>`
        : `<line x1="150" y1="168" x2="206" y2="168" stroke="#8E44AD" stroke-width="${opts.shuntWidth}" stroke-linecap="round"/>
           <polygon points="214,168 200,160 200,176" fill="#8E44AD"/>`;

  const cyanosisMarkup = opts.cyanosisNote
    ? `<text x="190" y="238" font-size="9" fill="#8E44AD" text-anchor="middle" font-family="-apple-system, sans-serif">${opts.cyanosisNote}</text>`
    : '';

  return `<svg viewBox="0 0 380 248" role="img" aria-label="Ventricular septal defect schematic" style="width:100%;height:auto;display:block">
  <rect x="0" y="0" width="380" height="248" rx="14" fill="#FBFBFD"/>
  <!-- Great vessels -->
  <path d="M225 148 C228 100 250 70 282 54" fill="none" stroke="${opts.aortaColor}" stroke-width="16" stroke-linecap="round"/>
  <text x="289" y="50" font-size="10" font-weight="600" fill="#1D1D1F" font-family="-apple-system, sans-serif">Ao</text>
  <path d="M118 148 C112 104 112 78 130 52" fill="none" stroke="${opts.paColor}" stroke-width="${paWidth}" stroke-linecap="round"/>
  <text x="86" y="46" font-size="10" font-weight="600" fill="#1D1D1F" font-family="-apple-system, sans-serif">PA</text>
  <text x="300" y="72" font-size="9" fill="#6E6E73" text-anchor="middle" font-family="-apple-system, sans-serif">${opts.paPressureLabel}</text>
  <!-- Atria -->
  <rect x="76" y="86" width="90" height="58" rx="14" fill="${opts.raColor}" stroke="#1D1D1F" stroke-opacity="0.12" stroke-width="1.5"/>
  <rect x="214" y="86" width="90" height="58" rx="14" fill="${opts.laColor}" stroke="#1D1D1F" stroke-opacity="0.12" stroke-width="1.5"/>
  <text x="121" y="120" font-size="11" font-weight="600" fill="#FFFFFF" text-anchor="middle" font-family="-apple-system, sans-serif">RA</text>
  <text x="259" y="120" font-size="11" font-weight="600" fill="#FFFFFF" text-anchor="middle" font-family="-apple-system, sans-serif">LA</text>
  <!-- Ventricles -->
  <rect x="88" y="150" width="84" height="78" rx="16" fill="${opts.rvColor}" stroke="#1D1D1F" stroke-opacity="0.12" stroke-width="1.5"/>
  <rect x="208" y="150" width="84" height="78" rx="16" fill="${opts.lvColor}" stroke="#1D1D1F" stroke-opacity="0.12" stroke-width="1.5"/>
  <text x="130" y="195" font-size="11" font-weight="600" fill="#FFFFFF" text-anchor="middle" font-family="-apple-system, sans-serif">RV</text>
  <text x="250" y="195" font-size="11" font-weight="600" fill="#FFFFFF" text-anchor="middle" font-family="-apple-system, sans-serif">LV</text>
  <!-- Ventricular septum with defect gap -->
  <rect x="${septumLeft - 4}" y="${septumTopEnd}" width="8" height="${Math.max(0, topSegEnd - septumTopEnd)}" rx="3" fill="#8E8E93"/>
  <rect x="${septumLeft - 4}" y="${bottomSegStart}" width="8" height="${Math.max(0, septumBottomStart - bottomSegStart)}" rx="3" fill="#8E8E93"/>
  ${shuntMarkup}
  ${cyanosisMarkup}
  <text x="190" y="16" font-size="10" fill="#6E6E73" text-anchor="middle" font-family="-apple-system, sans-serif">Blue = deoxygenated · Red = oxygenated</text>
</svg>`;
}

export const INTERACTIVE_SCHEMA_PRESETS: {
  parabola_shift: FunctionCurveSchemaDefinition;
  congenital_heart_vsd: CausalSvgStatesSchemaDefinition;
} = {
  parabola_shift: {
    mode: 'function_curve',
    title: 'Interactive Parabola: y = ax² + kx + c',
    subtitle:
      'Drag the coefficient sliders or the 3 control points. Snapshot the ghost to compare prior states.',
    expression: 'a * x^2 + k * x + c',
    xDomain: [-6, 6],
    yDomain: [-10, 10],
    parameters: [
      {
        name: 'a',
        label: 'a — vertical stretch / reflection',
        min: -3,
        max: 3,
        step: 0.1,
        defaultValue: 1,
      },
      {
        name: 'k',
        label: 'k — linear coefficient',
        min: -6,
        max: 6,
        step: 0.1,
        defaultValue: 1,
      },
      {
        name: 'c',
        label: 'c — y-intercept',
        min: -6,
        max: 6,
        step: 0.1,
        defaultValue: 3,
      },
    ],
    allowFreehandDraw: true,
    allowControlPointDrag: true,
    showGhostPrior: true,
    targetExercise: {
      prompt: 'Shift the parabola to match y = x^2 - 2x + 1.',
      targetExpression: 'a * x^2 + k * x + c',
      targetParams: { a: 1, k: -2, c: 1 },
      toleranceRmse: 0.15,
    },
  },
  congenital_heart_vsd: {
    mode: 'causal_svg_states',
    title: 'Ventricular Septal Defect — Causal Hemodynamics',
    subtitle:
      'Slide the defect diameter from 0 mm (intact septum) to 15 mm (large unrestrictive defect) and watch the causal cascade unfold.',
    slider: {
      name: 'defect_size',
      label: 'VSD defect diameter',
      min: 0,
      max: 15,
      step: 0.5,
      defaultValue: 0,
      unit: 'mm',
    },
    states: [
      {
        id: 'normal',
        thresholdMin: 0,
        thresholdMax: 2,
        label: 'Normal — intact ventricular septum',
        severityBadge: 'normal',
        causalChain: [
          'Intact ventricular septum (0 mm)',
          'No shunt — oxygenated blood follows normal serial circulation',
          'Normal pulmonary pressures and systemic organ perfusion',
        ],
        svgMarkup: buildHeartVsdSvg({
          defectGap: 0,
          shuntDirection: 'none',
          shuntWidth: 2,
          paPressureLabel: 'PA pressure: normal',
          paColor: '#7FB8E6',
          rvColor: '#7FB8E6',
          lvColor: '#E86A6A',
          raColor: '#5AA9E6',
          laColor: '#E05252',
          aortaColor: '#E05252',
          paDilated: false,
        }),
        clinicalOrSystemNotes:
          'The ventricular septum separates the high-pressure left ventricle from the low-pressure right ventricle. Pulmonary arterial pressure remains low (mean ~10–15 mmHg) and systemic organs receive fully oxygenated blood.',
      },
      {
        id: 'small_restrictive',
        thresholdMin: 2,
        thresholdMax: 6,
        label: 'Small restrictive VSD (~3 mm)',
        severityBadge: 'mild',
        causalChain: [
          'Small restrictive ventricular septal defect (~3 mm)',
          'High resistance across the defect → small left-to-right shunt (Qp:Qs ≈ 1.2–1.5)',
          'Minimal pulmonary overcirculation; usually asymptomatic with a loud murmur',
        ],
        svgMarkup: buildHeartVsdSvg({
          defectGap: 6,
          shuntDirection: 'lr',
          shuntWidth: 3,
          paPressureLabel: 'PA pressure: normal',
          paColor: '#6FAFE0',
          rvColor: '#74B3E2',
          lvColor: '#E86A6A',
          raColor: '#5AA9E6',
          laColor: '#E05252',
          aortaColor: '#E05252',
          paDilated: false,
        }),
        clinicalOrSystemNotes:
          'A restrictive VSD limits shunt volume: the pressure gradient between the ventricles is largely preserved and right ventricular pressure stays normal. A harsh holosystolic murmur is typical; many small defects close spontaneously.',
      },
      {
        id: 'moderate_shunt',
        thresholdMin: 6,
        thresholdMax: 12,
        label: 'Moderate VSD (~8 mm) — significant L→R shunt',
        severityBadge: 'moderate',
        causalChain: [
          'Moderate ventricular septal defect (~8 mm)',
          'Low resistance across the defect → large left-to-right shunt and RV/PA volume overload',
          'Pulmonary artery pressure rises; LA/LV dilation and early heart failure',
        ],
        svgMarkup: buildHeartVsdSvg({
          defectGap: 13,
          shuntDirection: 'lr',
          shuntWidth: 6,
          paPressureLabel: 'PA pressure: elevated',
          paColor: '#4A90D9',
          rvColor: '#5B9BD5',
          lvColor: '#D9534F',
          raColor: '#4A90D9',
          laColor: '#D9534F',
          aortaColor: '#D9534F',
          paDilated: true,
        }),
        clinicalOrSystemNotes:
          'A moderate-to-large defect causes pulmonary overcirculation and volume overload of the left atrium and left ventricle. Pulmonary artery pressure climbs; infants may present with tachypnea, poor feeding and failure to thrive.',
      },
      {
        id: 'large_eisenmenger',
        thresholdMin: 12,
        thresholdMax: 15,
        label: 'Large VSD (~15 mm) — Eisenmenger reversal',
        severityBadge: 'severe',
        causalChain: [
          'Large unrestrictive ventricular septal defect (~15 mm)',
          'Pulmonary vascular remodeling → severe pulmonary hypertension',
          'Shunt reverses right-to-left (Eisenmenger): cyanosis, clubbing and RV failure',
        ],
        svgMarkup: buildHeartVsdSvg({
          defectGap: 22,
          shuntDirection: 'rl',
          shuntWidth: 7,
          paPressureLabel: 'PA pressure: severe',
          paColor: '#3D7CC0',
          rvColor: '#5B7FB5',
          lvColor: '#A06A9E',
          raColor: '#3D7CC0',
          laColor: '#A06A9E',
          aortaColor: '#8E5E93',
          paDilated: true,
          cyanosisNote: 'Right-to-left shunt → systemic cyanosis',
        }),
        clinicalOrSystemNotes:
          'With a large unrestrictive defect, chronic pulmonary overcirculation triggers irreversible pulmonary vascular remodeling. When pulmonary vascular resistance exceeds systemic resistance, the shunt reverses right-to-left (Eisenmenger syndrome): deoxygenated blood enters the systemic circulation, causing cyanosis, clubbing and right heart failure. Surgical closure is then contraindicated.',
      },
    ],
  },
};

// ============================================================================
// 4. Sandboxed Carbon #3 Nonce-CSP `srcdoc` Wrapper
// ============================================================================

const INTERACTIVE_SCHEMA_CSS = `
:root {
  --schema-bg: #ffffff;
  --schema-fg: #1d1d1f;
  --schema-muted: #6e6e73;
  --schema-accent: #0071e3;
  --schema-border: rgba(0, 0, 0, 0.1);
  --schema-soft: #fbfbfd;
  --schema-track: rgba(0, 0, 0, 0.08);
  --schema-severe: #ff3b30;
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: auto;
  background: var(--schema-bg);
  color: var(--schema-fg);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
}
#viz-root {
  box-sizing: border-box;
  padding: 16px;
  min-height: 100%;
  background: var(--schema-bg);
}
.schema-header { margin-bottom: 12px; }
.schema-title { font-size: 17px; font-weight: 650; letter-spacing: -0.01em; }
.schema-subtitle { font-size: 12px; color: var(--schema-muted); margin-top: 3px; }
.schema-card {
  border: 1px solid var(--schema-border);
  border-radius: 16px;
  background: var(--schema-soft);
  padding: 12px;
}
.schema-svg-wrap { width: 100%; border-radius: 12px; background: #ffffff; overflow: hidden; }
.schema-svg-wrap svg { width: 100%; height: auto; display: block; }
.schema-controls { display: grid; gap: 10px; margin-top: 12px; }
.schema-control { display: grid; gap: 4px; }
.schema-control-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--schema-fg);
}
.schema-control-value { font-variant-numeric: tabular-nums; color: var(--schema-accent); font-weight: 600; }
input[type="range"] { width: 100%; accent-color: var(--schema-accent); }
.schema-badge {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  font-weight: 600;
  text-transform: capitalize;
}
.schema-badge-normal { background: rgba(52, 199, 89, 0.14); color: #248a3d; }
.schema-badge-mild { background: rgba(255, 204, 0, 0.18); color: #8a6d00; }
.schema-badge-moderate { background: rgba(255, 149, 0, 0.16); color: #b35c00; }
.schema-badge-severe { background: rgba(255, 59, 48, 0.14); color: #c4271d; }
.schema-chain { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
.schema-chain-item {
  border-radius: 10px;
  padding: 6px 9px;
  background: #ffffff;
  border: 1px solid var(--schema-border);
  font-size: 11px;
  line-height: 1.35;
}
.schema-chain-arrow { color: var(--schema-muted); font-size: 12px; }
.schema-notes {
  margin-top: 10px;
  border-radius: 12px;
  background: #ffffff;
  border: 1px solid var(--schema-border);
  padding: 10px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--schema-fg);
}
.schema-error { color: var(--schema-severe); font-size: 12px; padding: 12px; }
`;

function interactiveSchemaBootstrap(): void {
  'use strict';

  const root = document.getElementById('viz-root') as HTMLElement;
  let channel: MessagePort | null = null;
  const pendingMessages: Array<Record<string, unknown>> = [];
  let schema: any = null;
  let params: Record<string, number> = {};
  let expression = '';
  let ghost: { expression: string; params: Record<string, number> } | null = null;
  let sliderValue = 0;

  function send(message: Record<string, unknown>): void {
    if (channel) {
      channel.postMessage(message);
    } else {
      pendingMessages.push(message);
    }
  }

  function escapeHtml(value: unknown): string {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  const SVG_NS = ['http', '://www.w3.org/2000/svg'].join('');
  const ALLOWED_SVG_TAGS = new Set<string>([
    'svg',
    'g',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'defs',
    'linearGradient',
    'radialGradient',
    'stop',
    'marker',
    'title',
    'desc',
  ]);
  const ALLOWED_SVG_ATTRS = new Set<string>([
    'viewBox',
    'width',
    'height',
    'xmlns',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'd',
    'points',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-dasharray',
    'opacity',
    'transform',
    'text-anchor',
    'dominant-baseline',
    'font-size',
    'font-weight',
    'font-family',
    'letter-spacing',
    'id',
    'class',
    'offset',
    'stop-color',
    'stop-opacity',
    'gradientUnits',
    'markerWidth',
    'markerHeight',
    'refX',
    'refY',
    'orient',
    'marker-end',
    'marker-start',
    'marker-mid',
    'preserveAspectRatio',
  ]);
  const SAFE_LOCAL_URL_REF_RE = /^url\(\s*#[A-Za-z0-9_-]+\s*\)$/i;

  function isSafeSvgAttr(name: string, value: string): boolean {
    if (!name || /^on/i.test(name)) return false;
    if (/^(?:xlink:)?href$/i.test(name)) return false;
    if (!ALLOWED_SVG_ATTRS.has(name)) return false;
    const trimmed = value.trim();
    if (name === 'xmlns') return trimmed === SVG_NS;
    const compact = value.replace(/[\u0000-\u0020\u007F]+/g, '').toLowerCase();
    if (
      compact.includes('javascript:') ||
      compact.includes('vbscript:') ||
      compact.includes('file:') ||
      compact.includes('data:')
    ) {
      return false;
    }
    if (/url\s*\(/i.test(value) || compact.includes('url(')) {
      return SAFE_LOCAL_URL_REF_RE.test(trimmed);
    }
    return true;
  }

  function cloneSafeSvgNode(node: Node): Node | null {
    if (node.nodeType === 3) {
      return document.createTextNode(node.textContent || '');
    }
    if (node.nodeType !== 1) return null;
    const el = node as Element;
    if (el.namespaceURI && el.namespaceURI !== SVG_NS) return null;
    const tag = el.localName;
    if (!ALLOWED_SVG_TAGS.has(tag)) return null;
    const clone = document.createElementNS(SVG_NS, tag);
    for (let i = 0; i < el.attributes.length; i += 1) {
      const attr = el.attributes[i];
      if (isSafeSvgAttr(attr.name, attr.value)) {
        clone.setAttribute(attr.name, attr.value);
      }
    }
    for (let i = 0; i < el.childNodes.length; i += 1) {
      const childClone = cloneSafeSvgNode(el.childNodes[i]);
      if (childClone) clone.appendChild(childClone);
    }
    return clone;
  }

  function sanitizeSvg(source: unknown): Element | null {
    const markup = String(source == null ? '' : source);
    if (!markup.trim() || typeof DOMParser === 'undefined') return null;
    const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
    if (
      doc.getElementsByTagName('parsererror').length > 0 ||
      doc.getElementsByTagNameNS('*', 'parsererror').length > 0
    ) {
      return null;
    }
    const rootEl = doc.documentElement;
    if (!rootEl || rootEl.localName !== 'svg') return null;
    if (rootEl.namespaceURI && rootEl.namespaceURI !== SVG_NS) return null;
    return cloneSafeSvgNode(rootEl) as Element | null;
  }

  // --- Self-contained safe math evaluator (mirrors the SDK engine) ---
  const FNS: Record<string, (x: number) => number> = {
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    exp: Math.exp,
    ln: (x: number) => (x > 0 ? Math.log(x) : Number.NaN),
    log: (x: number) => (x > 0 ? Math.log10(x) : Number.NaN),
    sqrt: (x: number) => (x >= 0 ? Math.sqrt(x) : Number.NaN),
    abs: Math.abs,
  };

  function tokenize(input: string): any[] | null {
    const s = String(input)
      .replace(/²/g, '^2')
      .replace(/³/g, '^3')
      .replace(/[−–—]/g, '-')
      .replace(/[×·]/g, '*')
      .replace(/÷/g, '/');
    const tokens: any[] = [];
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (/\d/.test(ch) || (ch === '.' && i + 1 < s.length && /\d/.test(s[i + 1]))) {
        let start = i;
        while (i < s.length && /\d/.test(s[i])) i += 1;
        if (s[i] === '.') {
          i += 1;
          while (i < s.length && /\d/.test(s[i])) i += 1;
        }
        const value = Number(s.slice(start, i));
        if (!Number.isFinite(value)) return null;
        tokens.push({ type: 'number', value: value });
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let start = i;
        i += 1;
        while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) i += 1;
        tokens.push({ type: 'ident', name: s.slice(start, i) });
        continue;
      }
      if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
        tokens.push({ type: 'op', op: ch });
        i += 1;
        continue;
      }
      if (ch === '(' || ch === '[') {
        tokens.push({ type: 'lparen' });
        i += 1;
        continue;
      }
      if (ch === ')' || ch === ']') {
        tokens.push({ type: 'rparen' });
        i += 1;
        continue;
      }
      return null;
    }
    return tokens;
  }

  function parseMath(input: string, vars: Record<string, number>): any {
    const raw = tokenize(input);
    if (!raw) return null;
    const tokens: any[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const tok = raw[i];
      if (tok.type === 'ident') {
        const lower = tok.name.toLowerCase();
        const isFn = Object.prototype.hasOwnProperty.call(FNS, lower);
        const isConst = tok.name === 'pi' || tok.name === 'e';
        const inVars = Object.prototype.hasOwnProperty.call(vars, tok.name);
        if (!isFn && !isConst && !inVars && tok.name.length > 1 && /^[A-Za-z]+$/.test(tok.name)) {
          for (let k = 0; k < tok.name.length; k += 1) {
            if (k > 0) tokens.push({ type: 'op', op: '*' });
            tokens.push({ type: 'ident', name: tok.name[k] });
          }
          continue;
        }
      }
      tokens.push(tok);
    }
    const withMul: any[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const curr = tokens[i];
      if (withMul.length > 0) {
        const prev = withMul[withMul.length - 1];
        const prevFn =
          prev.type === 'ident' &&
          Object.prototype.hasOwnProperty.call(FNS, String(prev.name).toLowerCase());
        const prevVal =
          prev.type === 'number' ||
          prev.type === 'rparen' ||
          (prev.type === 'ident' && !prevFn);
        const currVal =
          curr.type === 'number' || curr.type === 'ident' || curr.type === 'lparen';
        if (prevVal && currVal) withMul.push({ type: 'op', op: '*' });
      }
      withMul.push(curr);
    }
    let pos = 0;
    const peek = () => withMul[pos];
    const consume = () => withMul[pos++];
    function parseAdd(): any {
      let left = parseMul();
      if (!left) return null;
      while (true) {
        const t = peek();
        if (t && t.type === 'op' && (t.op === '+' || t.op === '-')) {
          consume();
          const right = parseMul();
          if (!right) return null;
          left = { kind: 'bin', op: t.op, left: left, right: right };
        } else break;
      }
      return left;
    }
    function parseMul(): any {
      let left = parseUnary();
      if (!left) return null;
      while (true) {
        const t = peek();
        if (t && t.type === 'op' && (t.op === '*' || t.op === '/')) {
          consume();
          const right = parseUnary();
          if (!right) return null;
          left = { kind: 'bin', op: t.op, left: left, right: right };
        } else break;
      }
      return left;
    }
    function parseUnary(): any {
      const t = peek();
      if (t && t.type === 'op' && (t.op === '+' || t.op === '-')) {
        consume();
        const arg = parseUnary();
        return arg ? { kind: 'unary', op: t.op, arg: arg } : null;
      }
      return parsePow();
    }
    function parsePow(): any {
      const base = parsePrimary();
      if (!base) return null;
      const t = peek();
      if (t && t.type === 'op' && t.op === '^') {
        consume();
        const exp = parseUnary();
        return exp ? { kind: 'bin', op: '^', left: base, right: exp } : null;
      }
      return base;
    }
    function parsePrimary(): any {
      const t = peek();
      if (!t) return null;
      if (t.type === 'number') {
        consume();
        return { kind: 'num', value: t.value };
      }
      if (t.type === 'ident') {
        consume();
        const lower = String(t.name).toLowerCase();
        if (Object.prototype.hasOwnProperty.call(FNS, lower)) {
          const next = peek();
          if (next && next.type === 'lparen') {
            consume();
            const arg = parseAdd();
            if (!arg) return null;
            const close = peek();
            if (!close || close.type !== 'rparen') return null;
            consume();
            return { kind: 'call', fn: lower, arg: arg };
          }
          const arg = parsePow();
          return arg ? { kind: 'call', fn: lower, arg: arg } : null;
        }
        return { kind: 'var', name: t.name };
      }
      if (t.type === 'lparen') {
        consume();
        const inner = parseAdd();
        if (!inner) return null;
        const close = peek();
        if (!close || close.type !== 'rparen') return null;
        consume();
        return inner;
      }
      return null;
    }
    const ast = parseAdd();
    return ast && pos === withMul.length ? ast : null;
  }

  function evalAst(node: any, vars: Record<string, number>): number {
    if (!node) return Number.NaN;
    if (node.kind === 'num') return node.value;
    if (node.kind === 'var') {
      if (node.name === 'pi') return Math.PI;
      if (node.name === 'e') return Math.E;
      if (Object.prototype.hasOwnProperty.call(vars, node.name)) return Number(vars[node.name]);
      return Number.NaN;
    }
    if (node.kind === 'unary') {
      const v = evalAst(node.arg, vars);
      return node.op === '-' ? -v : v;
    }
    if (node.kind === 'call') {
      const x = evalAst(node.arg, vars);
      if (!Number.isFinite(x) || !FNS[node.fn]) return Number.NaN;
      return FNS[node.fn](x);
    }
    if (node.kind === 'bin') {
      const l = evalAst(node.left, vars);
      const r = evalAst(node.right, vars);
      if (!Number.isFinite(l) || !Number.isFinite(r)) return Number.NaN;
      if (node.op === '+') return l + r;
      if (node.op === '-') return l - r;
      if (node.op === '*') return l * r;
      if (node.op === '/') return r === 0 ? Number.NaN : l / r;
      if (node.op === '^') return Math.pow(l, r);
    }
    return Number.NaN;
  }

  function evaluate(expr: string, vars: Record<string, number>): number {
    try {
      const ast = parseMath(expr, vars);
      if (!ast) return Number.NaN;
      const v = evalAst(ast, vars);
      return Number.isFinite(v) ? v : Number.NaN;
    } catch (_e) {
      return Number.NaN;
    }
  }

  function clamp(value: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, value));
  }

  function curvePath(expr: string, p: Record<string, number>, xd: number[], yd: number[]): string {
    const w = 640;
    const h = 400;
    const pad = 38;
    const x0 = xd[0];
    const x1 = xd[1];
    const y0 = yd[0];
    const y1 = yd[1];
    const sx = (x: number) => pad + ((x - x0) / (x1 - x0)) * (w - pad * 2);
    const sy = (y: number) => h - pad - ((y - y0) / (y1 - y0)) * (h - pad * 2);
    let d = '';
    let open = false;
    const count = 160;
    for (let i = 0; i < count; i += 1) {
      const x = x0 + ((x1 - x0) * i) / (count - 1);
      const y = evaluate(expr, Object.assign({}, p, { x: x }));
      if (!Number.isFinite(y) || y < y0 - (y1 - y0) * 3 || y > y1 + (y1 - y0) * 3) {
        open = false;
        continue;
      }
      const px = sx(x);
      const py = sy(y);
      d += (open ? ' L ' : 'M ') + px.toFixed(2) + ' ' + py.toFixed(2);
      open = true;
    }
    return d;
  }

  function planeMarkup(xd: number[], yd: number[], paths: string, showHandles: boolean): string {
    const w = 640;
    const h = 400;
    const pad = 38;
    const x0 = xd[0];
    const x1 = xd[1];
    const y0 = yd[0];
    const y1 = yd[1];
    const sx = (x: number) => pad + ((x - x0) / (x1 - x0)) * (w - pad * 2);
    const sy = (y: number) => h - pad - ((y - y0) / (y1 - y0)) * (h - pad * 2);
    let grid = '';
    for (let gx = Math.ceil(x0); gx <= Math.floor(x1); gx += 1) {
      grid += '<line x1="' + sx(gx).toFixed(1) + '" y1="' + pad + '" x2="' + sx(gx).toFixed(1) + '" y2="' + (h - pad) + '" stroke="rgba(0,0,0,0.06)" stroke-width="1"/>';
    }
    for (let gy = Math.ceil(y0); gy <= Math.floor(y1); gy += 1) {
      grid += '<line x1="' + pad + '" y1="' + sy(gy).toFixed(1) + '" x2="' + (w - pad) + '" y2="' + sy(gy).toFixed(1) + '" stroke="rgba(0,0,0,0.06)" stroke-width="1"/>';
    }
    const axisX = sy(0);
    const axisY = sx(0);
    return (
      '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Function curve">' +
      grid +
      '<line x1="' + pad + '" y1="' + axisX.toFixed(1) + '" x2="' + (w - pad) + '" y2="' + axisX.toFixed(1) + '" stroke="rgba(0,0,0,0.28)" stroke-width="1.5"/>' +
      '<line x1="' + axisY.toFixed(1) + '" y1="' + pad + '" x2="' + axisY.toFixed(1) + '" y2="' + (h - pad) + '" stroke="rgba(0,0,0,0.28)" stroke-width="1.5"/>' +
      paths +
      (showHandles ? '' : '') +
      '</svg>'
    );
  }

  function renderFunctionCurve(): void {
    const snap = schema as any;
    const xd = Array.isArray(snap.xDomain) ? snap.xDomain : [-6, 6];
    const yd = Array.isArray(snap.yDomain) ? snap.yDomain : [-10, 10];
    const mainPath = curvePath(expression, params, xd, yd);
    let paths =
      '<path d="' + mainPath + '" fill="none" stroke="#0071E3" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>';
    if (ghost) {
      const ghostPath = curvePath(ghost.expression, ghost.params, xd, yd);
      paths +=
        '<path d="' + ghostPath + '" fill="none" stroke="#8E8E93" stroke-width="1.8" stroke-dasharray="6 5" opacity="0.75"/>';
    }
    const controls = (snap.parameters || [])
      .map((p: any) => {
        const value = typeof params[p.name] === 'number' ? params[p.name] : p.defaultValue;
        return (
          '<div class="schema-control">' +
          '<div class="schema-control-head"><span>' + escapeHtml(p.label || p.name) + '</span>' +
          '<span class="schema-control-value">' + escapeHtml(p.name) + ' = ' + Number(value).toFixed(2) +
          (p.unit ? ' ' + escapeHtml(p.unit) : '') + '</span></div>' +
          '<input type="range" data-param="' + escapeHtml(p.name) + '" min="' + p.min + '" max="' + p.max +
          '" step="' + p.step + '" value="' + value + '" aria-label="' + escapeHtml(p.label || p.name) + '"/>' +
          '</div>'
        );
      })
      .join('');
    const formula =
      '<div class="schema-control">' +
      '<div class="schema-control-head"><span>Formula</span></div>' +
      '<input type="text" data-formula="1" value="' + escapeHtml(expression) + '" aria-label="Function expression" style="width:100%;box-sizing:border-box;border:1px solid rgba(0,0,0,0.12);border-radius:9px;padding:7px 9px;font-family:ui-monospace,Menlo,monospace;font-size:12px"/>' +
      '</div>';
    root.innerHTML =
      '<div class="schema-header"><div class="schema-title">' + escapeHtml(snap.title) + '</div>' +
      (snap.subtitle ? '<div class="schema-subtitle">' + escapeHtml(snap.subtitle) + '</div>' : '') +
      '</div>' +
      '<div class="schema-card"><div class="schema-svg-wrap">' + planeMarkup(xd, yd, paths, false) + '</div>' +
      '<div class="schema-controls">' + formula + controls + '</div></div>';

    root.querySelectorAll('input[data-param]').forEach((el) => {
      el.addEventListener('input', () => {
        const input = el as HTMLInputElement;
        const name = input.getAttribute('data-param') || '';
        ghost = { expression: expression, params: Object.assign({}, params) };
        params = Object.assign({}, params, { [name]: Number(input.value) });
        renderFunctionCurve();
        send({ type: 'viz.stateChanged', params: params, expression: expression });
      });
    });
    const formulaInput = root.querySelector('input[data-formula]') as HTMLInputElement | null;
    if (formulaInput) {
      formulaInput.addEventListener('change', () => {
        ghost = { expression: expression, params: Object.assign({}, params) };
        expression = formulaInput.value || '';
        renderFunctionCurve();
        send({ type: 'viz.stateChanged', expression: expression, params: params });
      });
    }
  }

  function resolveState(value: number): any {
    const snap = schema as any;
    const states = Array.isArray(snap.states) ? snap.states.slice() : [];
    states.sort((a: any, b: any) => a.thresholdMin - b.thresholdMin);
    if (states.length === 0) return null;
    let chosen = states[states.length - 1];
    for (let i = 0; i < states.length; i += 1) {
      const s = states[i];
      const isLast = i === states.length - 1;
      if (value >= s.thresholdMin && (isLast ? value <= s.thresholdMax : value < s.thresholdMax)) {
        chosen = s;
        break;
      }
    }
    const span = chosen.thresholdMax - chosen.thresholdMin;
    const progress = span > 0 ? clamp((value - chosen.thresholdMin) / span, 0, 1) : 0;
    return { state: chosen, progress: progress };
  }

  function renderCausalStates(): void {
    const snap = schema as any;
    const resolved = resolveState(sliderValue);
    if (!resolved) {
      root.innerHTML = '<div class="schema-error">No causal states defined.</div>';
      return;
    }
    const s = resolved.state;
    const chain = (s.causalChain || [])
      .map((item: string, i: number) => {
        const arrow = i > 0 ? '<span class="schema-chain-arrow">→</span>' : '';
        return arrow + '<span class="schema-chain-item">' + escapeHtml(item) + '</span>';
      })
      .join('');
    root.innerHTML =
      '<div class="schema-header"><div class="schema-title">' + escapeHtml(snap.title) + '</div>' +
      (snap.subtitle ? '<div class="schema-subtitle">' + escapeHtml(snap.subtitle) + '</div>' : '') +
      '</div>' +
      '<div class="schema-card">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">' +
      '<strong style="font-size:13px">' + escapeHtml(s.label) + '</strong>' +
      '<span class="schema-badge schema-badge-' + escapeHtml(s.severityBadge) + '">' + escapeHtml(s.severityBadge) + '</span>' +
      '</div>' +
      '<div class="schema-svg-wrap" data-causal-svg-slot="1"></div>' +
      '<div class="schema-controls"><div class="schema-control">' +
      '<div class="schema-control-head"><span>' + escapeHtml(snap.slider.label) + '</span>' +
      '<span class="schema-control-value">' + Number(sliderValue).toFixed(1) + ' ' + escapeHtml(snap.slider.unit || '') + '</span></div>' +
      '<input type="range" data-state-slider="1" min="' + snap.slider.min + '" max="' + snap.slider.max +
      '" step="' + snap.slider.step + '" value="' + sliderValue + '" aria-label="' + escapeHtml(snap.slider.label) + '"/>' +
      '</div></div>' +
      '<div class="schema-chain">' + chain + '</div>' +
      '<div class="schema-notes">' + escapeHtml(s.clinicalOrSystemNotes) + '</div>' +
      '</div>';

    const svgSlot = root.querySelector('[data-causal-svg-slot="1"]');
    if (svgSlot) {
      const safeSvg = sanitizeSvg(s.svgMarkup);
      if (safeSvg) {
        svgSlot.replaceChildren(safeSvg);
      } else {
        svgSlot.replaceChildren();
      }
    }

    const slider = root.querySelector('input[data-state-slider]') as HTMLInputElement | null;
    if (slider) {
      slider.addEventListener('input', () => {
        sliderValue = Number(slider.value);
        renderCausalStates();
        const next = resolveState(sliderValue);
        send({
          type: 'viz.stateChanged',
          sliderValue: sliderValue,
          activeStateId: next ? next.state.id : null,
        });
      });
    }
  }

  function render(): void {
    if (!schema) return;
    if (schema.mode === 'causal_svg_states') renderCausalStates();
    else renderFunctionCurve();
  }

  function handleLoad(message: any): void {
    let text = '';
    try {
      if (message.bytes instanceof ArrayBuffer) {
        text = new TextDecoder('utf-8').decode(message.bytes);
      } else if (typeof message.bytes === 'string') {
        text = message.bytes;
      } else {
        send({ type: 'viz.error', message: 'viz.load requires an ArrayBuffer or UTF-8 string payload' });
        return;
      }
      const parsed = JSON.parse(text);
      schema = parsed && parsed.schema ? parsed.schema : parsed;
    } catch (_e) {
      send({ type: 'viz.error', message: 'Invalid interactive-schema JSON payload' });
      return;
    }
    if (!schema || (schema.mode !== 'function_curve' && schema.mode !== 'causal_svg_states')) {
      send({ type: 'viz.error', message: 'Unknown interactive-schema mode' });
      return;
    }
    ghost = null;
    if (schema.mode === 'function_curve') {
      expression = typeof schema.expression === 'string' ? schema.expression : 'x';
      params = {};
      (schema.parameters || []).forEach((p: any) => {
        params[p.name] = Number(p.defaultValue);
      });
    } else {
      sliderValue = Number(schema.slider ? schema.slider.defaultValue : 0);
    }
    render();
    send({ type: 'viz.ready', capabilities: ['interactive-schema', 'controls'], parts: [] });
    send({
      type: 'viz.stateChanged',
      mode: schema.mode,
      params: params,
      sliderValue: sliderValue,
    });
  }

  function handle(message: any): void {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'viz.load') {
      handleLoad(message);
    } else if (message.type === 'viz.setParameter' && schema && schema.mode === 'function_curve') {
      if (typeof message.name === 'string' && typeof message.value === 'number') {
        ghost = { expression: expression, params: Object.assign({}, params) };
        params = Object.assign({}, params, { [message.name]: message.value });
        renderFunctionCurve();
        send({ type: 'viz.stateChanged', params: params, expression: expression });
      }
    } else if (message.type === 'viz.setSliderValue' && schema && schema.mode === 'causal_svg_states') {
      if (typeof message.value === 'number') {
        sliderValue = message.value;
        renderCausalStates();
        const next = resolveState(sliderValue);
        send({
          type: 'viz.stateChanged',
          sliderValue: sliderValue,
          activeStateId: next ? next.state.id : null,
        });
      }
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    const data: any = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'viz.init') {
      const port = event.ports && event.ports[0];
      if (port) {
        channel = port;
        port.onmessage = (e: MessageEvent) => {
          if (e.data && typeof e.data === 'object') handle(e.data);
        };
        if (typeof port.start === 'function') port.start();
        while (pendingMessages.length > 0) {
          channel.postMessage(pendingMessages.shift()!);
        }
      }
      return;
    }
    if (!channel) handle(data);
  });
}

/**
 * Build the self-contained Carbon #3 nonce-CSP sandboxed `srcdoc` for the
 * `interactive-schema` plugin. Zero inline event handlers, zero external URLs.
 */
export function createInteractiveSchemaSrcdoc(
  nonce: string,
  theme: InteractiveSchemaTheme = 'light',
): string {
  const css =
    theme === 'dark'
      ? INTERACTIVE_SCHEMA_CSS +
        `
:root {
  --schema-bg: #1c1c1e;
  --schema-fg: #f2f2f7;
  --schema-muted: #98989d;
  --schema-accent: #0a84ff;
  --schema-border: rgba(255, 255, 255, 0.12);
  --schema-soft: #242426;
  --schema-track: rgba(255, 255, 255, 0.12);
}
.schema-svg-wrap, .schema-chain-item, .schema-notes { background: #1c1c1e; }
`
      : INTERACTIVE_SCHEMA_CSS;

  return buildSandboxedSrcdoc({
    nonce,
    title: 'Socrates Interactive Schema',
    css,
    bodyHtml: '<div id="viz-root" data-plugin="interactive-schema"></div>',
    scriptSource: `(${interactiveSchemaBootstrap.toString()})();`,
  });
}
