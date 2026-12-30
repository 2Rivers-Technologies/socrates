/**
 * Neuro-Symbolic Turn Grader & Structured Rubric Verifier.
 *
 * Zero-external-dependency, pure-TypeScript deterministic pre-grader with three
 * engines:
 *   1. `verifyMathExpression` — safe recursive-descent algebraic/numeric parser
 *      and evaluator (NO `eval()` / `new Function()`), LaTeX & unit normalization,
 *      multi-point symbolic equivalence for expressions and rearranged equations.
 *   2. `verifyCodeAnswer` — deterministic output / test-assertion / structural
 *      code verifier with an optional `runCodeFn` hook (so Code Lab's
 *      `evaluateSandboxedCode` can plug in without circular dependencies).
 *   3. `gradeConceptualRubric` — Unicode-aware semantic clause checklist with
 *      anchored negation & polarity-inversion detection (EN / ES / UK + Greek).
 *   4. `gradeLearnerTurnDeterministically` — unified auto-routing entry point.
 */

// ============================================================================
// Public Types
// ============================================================================

export type GradingStrategy = 'math_symbolic' | 'code' | 'conceptual_rubric';
export type DeterministicVerdict = 'pass' | 'partial' | 'miss';
export type CodeLanguageHint = 'python' | 'javascript' | 'c' | 'cpp' | 'sql';

export interface MathVerificationResult {
  applicable: boolean;
  verifiedDeterministically: boolean;
  verdict: DeterministicVerdict;
  confidence: number;
  matchedElements: string[];
  missingElements: string[];
  diagnosticSummary: string;
}

export interface CodeTestAssertion {
  name?: string;
  input?: string;
  expectedStdout: string;
}

export interface CodeRunExecutionResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode?: number;
  timedOut?: boolean;
  testResults?: Array<{
    name: string;
    passed: boolean;
    expected: string;
    actual: string;
  }>;
}

export type RunCodeHook = (request: {
  language: CodeLanguageHint;
  code: string;
  stdin?: string;
  testCases?: Array<{ name: string; input?: string; expectedStdout: string }>;
}) => CodeRunExecutionResult;

export type AsyncRunCodeHook = (request: {
  language: CodeLanguageHint;
  code: string;
  stdin?: string;
  testCases?: Array<{ name: string; input?: string; expectedStdout: string }>;
}) => Promise<CodeRunExecutionResult> | CodeRunExecutionResult;

export interface VerifyCodeInput {
  learnerInput: string;
  referenceText: string;
  language?: CodeLanguageHint;
  expectedOutput?: string;
  testAssertions?: CodeTestAssertion[];
  requiredTokens?: string[];
  runCodeFn?: RunCodeHook;
}

export interface VerifyCodeAsyncInput extends Omit<VerifyCodeInput, 'runCodeFn'> {
  runCodeFn?: AsyncRunCodeHook;
}

export interface CodeVerificationResult {
  applicable: boolean;
  verifiedDeterministically: boolean;
  verdict: DeterministicVerdict;
  confidence: number;
  matchedElements: string[];
  missingElements: string[];
  stdout?: string;
  stderr?: string;
  diagnosticSummary: string;
}

export interface ConceptualRubricResult {
  matchedElements: string[];
  missingElements: string[];
  polarityInversion: boolean;
  polarityDetail?: string;
  coverageRatio: number;
  verdict: DeterministicVerdict;
}

export interface GradeLearnerTurnInput {
  learnerInput: string;
  referenceText: string;
  conceptTitle?: string;
  domainHint?: GradingStrategy | 'math' | 'conceptual';
  rubricElements?: string[];
  codeLanguage?: CodeLanguageHint;
  expectedOutput?: string;
  testAssertions?: CodeTestAssertion[];
  requiredCodeTokens?: string[];
  runCodeFn?: RunCodeHook;
}

export interface NeuroSymbolicGradeResult {
  strategy: GradingStrategy;
  verifiedDeterministically: boolean;
  verdict: DeterministicVerdict;
  confidence: number;
  matchedElements: string[];
  missingElements: string[];
  polarityInversion: boolean;
  diagnosticSummary: string;
}

// ============================================================================
// 1. Symbolic & Numeric Math Equivalence Engine (Zero eval / new Function)
// ============================================================================

const MATH_FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'sinh',
  'cosh',
  'tanh',
  'ln',
  'log',
  'log10',
  'log2',
  'sqrt',
  'abs',
  'exp',
  'floor',
  'ceil',
  'round',
  'min',
  'max',
]);

const GREEK_MAP: Record<string, string> = {
  '\\alpha': 'alpha',
  '\\beta': 'beta',
  '\\gamma': 'gamma',
  '\\delta': 'delta',
  '\\Delta': 'Delta',
  '\\epsilon': 'epsilon',
  '\\varepsilon': 'epsilon',
  '\\zeta': 'zeta',
  '\\eta': 'eta',
  '\\theta': 'theta',
  '\\Theta': 'Theta',
  '\\lambda': 'lambda',
  '\\Lambda': 'Lambda',
  '\\mu': 'mu',
  '\\nu': 'nu',
  '\\xi': 'xi',
  '\\pi': 'pi',
  '\\Pi': 'Pi',
  '\\rho': 'rho',
  '\\sigma': 'sigma',
  '\\Sigma': 'Sigma',
  '\\tau': 'tau',
  '\\phi': 'phi',
  '\\varphi': 'phi',
  '\\Phi': 'Phi',
  '\\chi': 'chi',
  '\\psi': 'psi',
  '\\omega': 'omega',
  '\\Omega': 'Omega',
  α: 'alpha',
  β: 'beta',
  γ: 'gamma',
  δ: 'delta',
  Δ: 'Delta',
  ε: 'epsilon',
  ζ: 'zeta',
  η: 'eta',
  θ: 'theta',
  Θ: 'Theta',
  λ: 'lambda',
  Λ: 'Lambda',
  μ: 'mu',
  ν: 'nu',
  ξ: 'xi',
  π: 'pi',
  Π: 'Pi',
  ρ: 'rho',
  σ: 'sigma',
  Σ: 'Sigma',
  τ: 'tau',
  φ: 'phi',
  Φ: 'Phi',
  χ: 'chi',
  ψ: 'psi',
  ω: 'omega',
  Ω: 'Omega',
};

const KNOWN_MULTI_LETTER_TOKENS = new Set([
  ...MATH_FUNCTIONS,
  'pi',
  'alpha',
  'beta',
  'gamma',
  'delta',
  'Delta',
  'epsilon',
  'zeta',
  'eta',
  'theta',
  'Theta',
  'lambda',
  'Lambda',
  'mu',
  'nu',
  'xi',
  'Pi',
  'rho',
  'sigma',
  'Sigma',
  'tau',
  'phi',
  'Phi',
  'chi',
  'psi',
  'omega',
  'Omega',
]);

interface UnitSpec {
  dimension: string;
  scaleToBase: number;
  canonical: string;
}

const UNIT_TABLE: Record<string, UnitSpec> = {
  // Pressure
  mmhg: { dimension: 'pressure', scaleToBase: 133.322368, canonical: 'mmHg' },
  pa: { dimension: 'pressure', scaleToBase: 1, canonical: 'Pa' },
  kpa: { dimension: 'pressure', scaleToBase: 1e3, canonical: 'kPa' },
  mpa: { dimension: 'pressure', scaleToBase: 1e6, canonical: 'MPa' },
  atm: { dimension: 'pressure', scaleToBase: 101325, canonical: 'atm' },
  bar: { dimension: 'pressure', scaleToBase: 1e5, canonical: 'bar' },
  cmh2o: { dimension: 'pressure', scaleToBase: 98.0665, canonical: 'cmH2O' },
  // Velocity & acceleration
  'm/s': { dimension: 'velocity', scaleToBase: 1, canonical: 'm/s' },
  'cm/s': { dimension: 'velocity', scaleToBase: 0.01, canonical: 'cm/s' },
  'km/h': { dimension: 'velocity', scaleToBase: 1 / 3.6, canonical: 'km/h' },
  'm/s^2': { dimension: 'acceleration', scaleToBase: 1, canonical: 'm/s^2' },
  'm/s2': { dimension: 'acceleration', scaleToBase: 1, canonical: 'm/s^2' },
  // Length
  nm: { dimension: 'length', scaleToBase: 1e-9, canonical: 'nm' },
  um: { dimension: 'length', scaleToBase: 1e-6, canonical: 'um' },
  µm: { dimension: 'length', scaleToBase: 1e-6, canonical: 'um' },
  mm: { dimension: 'length', scaleToBase: 1e-3, canonical: 'mm' },
  cm: { dimension: 'length', scaleToBase: 1e-2, canonical: 'cm' },
  m: { dimension: 'length', scaleToBase: 1, canonical: 'm' },
  km: { dimension: 'length', scaleToBase: 1e3, canonical: 'km' },
  // Time
  ns: { dimension: 'time', scaleToBase: 1e-9, canonical: 'ns' },
  us: { dimension: 'time', scaleToBase: 1e-6, canonical: 'us' },
  µs: { dimension: 'time', scaleToBase: 1e-6, canonical: 'us' },
  ms: { dimension: 'time', scaleToBase: 1e-3, canonical: 'ms' },
  s: { dimension: 'time', scaleToBase: 1, canonical: 's' },
  sec: { dimension: 'time', scaleToBase: 1, canonical: 's' },
  min: { dimension: 'time', scaleToBase: 60, canonical: 'min' },
  h: { dimension: 'time', scaleToBase: 3600, canonical: 'h' },
  hr: { dimension: 'time', scaleToBase: 3600, canonical: 'h' },
  // Frequency
  hz: { dimension: 'frequency', scaleToBase: 1, canonical: 'Hz' },
  khz: { dimension: 'frequency', scaleToBase: 1e3, canonical: 'kHz' },
  mhz: { dimension: 'frequency', scaleToBase: 1e6, canonical: 'MHz' },
  ghz: { dimension: 'frequency', scaleToBase: 1e9, canonical: 'GHz' },
  bpm: { dimension: 'frequency', scaleToBase: 1 / 60, canonical: 'bpm' },
  // Mass
  ug: { dimension: 'mass', scaleToBase: 1e-9, canonical: 'ug' },
  µg: { dimension: 'mass', scaleToBase: 1e-9, canonical: 'ug' },
  mg: { dimension: 'mass', scaleToBase: 1e-6, canonical: 'mg' },
  g: { dimension: 'mass', scaleToBase: 1e-3, canonical: 'g' },
  kg: { dimension: 'mass', scaleToBase: 1, canonical: 'kg' },
  // Amount
  umol: { dimension: 'amount', scaleToBase: 1e-6, canonical: 'umol' },
  µmol: { dimension: 'amount', scaleToBase: 1e-6, canonical: 'umol' },
  mmol: { dimension: 'amount', scaleToBase: 1e-3, canonical: 'mmol' },
  mol: { dimension: 'amount', scaleToBase: 1, canonical: 'mol' },
  // Concentration
  'mmol/l': { dimension: 'molarity', scaleToBase: 1e-3, canonical: 'mmol/L' },
  'mol/l': { dimension: 'molarity', scaleToBase: 1, canonical: 'mol/L' },
  'meq/l': { dimension: 'meq_conc', scaleToBase: 1, canonical: 'mEq/L' },
  'mg/dl': { dimension: 'mass_conc', scaleToBase: 1e-2, canonical: 'mg/dL' },
  'g/dl': { dimension: 'mass_conc', scaleToBase: 10, canonical: 'g/dL' },
  // Volume & flow
  ml: { dimension: 'volume', scaleToBase: 1e-3, canonical: 'mL' },
  dl: { dimension: 'volume', scaleToBase: 1e-1, canonical: 'dL' },
  l: { dimension: 'volume', scaleToBase: 1, canonical: 'L' },
  'ml/min': { dimension: 'flow', scaleToBase: 1e-3 / 60, canonical: 'mL/min' },
  'l/min': { dimension: 'flow', scaleToBase: 1 / 60, canonical: 'L/min' },
  // Force, Energy, Power, Electric
  n: { dimension: 'force', scaleToBase: 1, canonical: 'N' },
  j: { dimension: 'energy', scaleToBase: 1, canonical: 'J' },
  kj: { dimension: 'energy', scaleToBase: 1e3, canonical: 'kJ' },
  cal: { dimension: 'energy', scaleToBase: 4.184, canonical: 'cal' },
  kcal: { dimension: 'energy', scaleToBase: 4184, canonical: 'kcal' },
  mw: { dimension: 'power', scaleToBase: 1e-3, canonical: 'mW' },
  w: { dimension: 'power', scaleToBase: 1, canonical: 'W' },
  kw: { dimension: 'power', scaleToBase: 1e3, canonical: 'kW' },
  mv: { dimension: 'voltage', scaleToBase: 1e-3, canonical: 'mV' },
  v: { dimension: 'voltage', scaleToBase: 1, canonical: 'V' },
  kv: { dimension: 'voltage', scaleToBase: 1e3, canonical: 'kV' },
  ma: { dimension: 'current', scaleToBase: 1e-3, canonical: 'mA' },
  a: { dimension: 'current', scaleToBase: 1, canonical: 'A' },
  ohm: { dimension: 'resistance', scaleToBase: 1, canonical: 'ohm' },
  ω: { dimension: 'resistance', scaleToBase: 1, canonical: 'ohm' },
  // Dimensionless / angles / compute
  '%': { dimension: 'percent', scaleToBase: 1, canonical: '%' },
  deg: { dimension: 'angle', scaleToBase: Math.PI / 180, canonical: 'deg' },
  '°': { dimension: 'angle', scaleToBase: Math.PI / 180, canonical: 'deg' },
  rad: { dimension: 'angle', scaleToBase: 1, canonical: 'rad' },
  bytes: { dimension: 'data', scaleToBase: 1, canonical: 'bytes' },
  kb: { dimension: 'data', scaleToBase: 1024, canonical: 'KB' },
  mb: { dimension: 'data', scaleToBase: 1024 ** 2, canonical: 'MB' },
  gb: { dimension: 'data', scaleToBase: 1024 ** 3, canonical: 'GB' },
};

function normalizeUnitKey(rawUnit: string): string {
  return rawUnit
    .normalize('NFKC')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function lookupUnit(rawUnit: string): UnitSpec | null {
  const key = normalizeUnitKey(rawUnit);
  if (!key) return null;
  return UNIT_TABLE[key] ?? null;
}

/**
 * Extracts a `{ value, unit }` pair if the text represents a numeric quantity
 * with an optional unit (supports scientific notation like `1e-3 mol`, `120 mmHg`,
 * `9.81 m/s^2`, `50%`, or simple constant numeric expression like `1/2 m/s`).
 */
function parseNumericWithUnit(
  raw: string,
): { value: number; unit: UnitSpec | null; rawUnit: string | null } | null {
  let cleaned = raw
    .normalize('NFKC')
    .trim()
    .replace(/^\$\$|\$\$$/g, '')
    .replace(/^\$|\$$/g, '')
    .replace(/^\\\(|\\\)$/g, '')
    .replace(/^(?:answer|result|value|equals?)\s*[:=]\s*/i, '')
    .replace(/[.,;]+$/g, '')
    .trim();

  // Strip optional leading single-variable assignment like "P = 120 mmHg" or "v = 9.8 m/s"
  const assignMatch = /^[A-Za-z][A-Za-z0-9_]{0,6}\s*[=≈]\s*(.+)$/.exec(cleaned);
  if (assignMatch) {
    cleaned = assignMatch[1].trim();
  }

  // Match number (with optional scientific notation) + optional unit tail
  const numUnitRe =
    /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*(?:\\text\{([^}]+)\}|([%°]|(?:[A-Za-zµΩ]+(?:\s+[A-Za-zµΩ]+)?(?:\/[A-Za-zµΩ0-9^²³]+)?(?:\^[+-]?\d+)?))))?$/;
  const m = numUnitRe.exec(cleaned);
  if (!m) return null;

  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;

  const rawUnit = (m[2] ?? m[3] ?? '').trim() || null;
  if (!rawUnit) {
    return { value, unit: null, rawUnit: null };
  }

  const unit = lookupUnit(rawUnit);
  if (!unit) {
    // Unknown trailing letters like "2x" should NOT be treated as a unit — let algebraic parser handle it
    return null;
  }
  return { value, unit, rawUnit };
}

function findMatchingBrace(s: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < s.length; i += 1) {
    if (s[i] === '{') depth += 1;
    else if (s[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function expandLatexConstructs(input: string): string {
  let s = input;

  // Replace \frac{A}{B} (supports arbitrary nesting)
  let guard = 0;
  while (s.includes('\\frac') && guard < 32) {
    guard += 1;
    const idx = s.indexOf('\\frac');
    let pos = idx + 5;
    while (pos < s.length && /\s/.test(s[pos])) pos += 1;
    if (s[pos] !== '{') break;
    const endA = findMatchingBrace(s, pos);
    if (endA === -1) break;
    const num = s.slice(pos + 1, endA);
    let posB = endA + 1;
    while (posB < s.length && /\s/.test(s[posB])) posB += 1;
    if (s[posB] !== '{') break;
    const endB = findMatchingBrace(s, posB);
    if (endB === -1) break;
    const den = s.slice(posB + 1, endB);
    s = `${s.slice(0, idx)}((${num})/(${den}))${s.slice(endB + 1)}`;
  }

  // Replace \sqrt{A} (supports arbitrary nesting)
  guard = 0;
  while (s.includes('\\sqrt') && guard < 32) {
    guard += 1;
    const idx = s.indexOf('\\sqrt');
    let pos = idx + 5;
    while (pos < s.length && /\s/.test(s[pos])) pos += 1;
    if (s[pos] !== '{') break;
    const endA = findMatchingBrace(s, pos);
    if (endA === -1) break;
    const inner = s.slice(pos + 1, endA);
    s = `${s.slice(0, idx)}sqrt(${inner})${s.slice(endA + 1)}`;
  }

  // Replace braced exponents ^{...} -> ^(...)
  guard = 0;
  while (s.includes('^{') && guard < 32) {
    guard += 1;
    const idx = s.indexOf('^{');
    const end = findMatchingBrace(s, idx + 1);
    if (end === -1) break;
    const inner = s.slice(idx + 2, end);
    s = `${s.slice(0, idx)}^(${inner})${s.slice(end + 1)}`;
  }

  // Replace braced subscripts _{...} -> _...
  s = s.replace(/_\{([A-Za-z0-9_]+)\}/g, '_$1');

  return s;
}

function normalizeMathString(raw: string): string {
  let s = raw
    .normalize('NFKC')
    .trim()
    .replace(/^\$\$|\$\$$/g, '')
    .replace(/^\$|\$$/g, '')
    .replace(/^\\\(|\\\)$/g, '')
    .replace(/^\\\[|\\\]$/g, '')
    .replace(/\\left|\\right|\\quad|\\qquad|\\,|\\;|\\!/g, ' ')
    .replace(/\\cdot|\\times|[·×]/g, '*')
    .replace(/\\div|÷/g, '/')
    .replace(/[−–—]/g, '-')
    .replace(/\\approx|≈/g, '=')
    .replace(/\*\*/g, '^')
    .replace(/⁻¹/g, '^(-1)')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3');

  s = expandLatexConstructs(s);

  // Known LaTeX function commands
  s = s.replace(
    /\\(sin|cos|tan|asin|acos|atan|sinh|cosh|tanh|ln|log|exp|abs|min|max)\b/g,
    '$1',
  );

  // Replace Greek letters (LaTeX commands first, then Unicode symbols)
  for (const [key, val] of Object.entries(GREEK_MAP)) {
    if (key.startsWith('\\')) {
      const escaped = key.replace('\\', '\\\\');
      s = s.replace(new RegExp(`${escaped}\\b`, 'g'), ` ${val} `);
    } else {
      s = s.split(key).join(` ${val} `);
    }
  }

  // Strip trailing sentence punctuation
  s = s.replace(/[.;,]+$/g, '').trim();

  return s;
}

// --- Lexer & Recursive-Descent AST ---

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

function tokenizeMathRaw(expr: string): MathToken[] | null {
  const tokens: MathToken[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Number (including decimals & scientific notation like 1e-3, 2.5E+4, .5)
    if (/\d/.test(ch) || (ch === '.' && i + 1 < expr.length && /\d/.test(expr[i + 1]))) {
      let start = i;
      while (i < expr.length && /\d/.test(expr[i])) i += 1;
      if (i < expr.length && expr[i] === '.') {
        i += 1;
        while (i < expr.length && /\d/.test(expr[i])) i += 1;
      }
      if (i < expr.length && (expr[i] === 'e' || expr[i] === 'E')) {
        const expPos = i;
        let next = i + 1;
        if (next < expr.length && (expr[next] === '+' || expr[next] === '-')) next += 1;
        if (next < expr.length && /\d/.test(expr[next])) {
          i = next;
          while (i < expr.length && /\d/.test(expr[i])) i += 1;
        } else {
          // e.g. `2e` -> number `2`, then ident `e`
          i = expPos;
        }
      }
      const numVal = Number(expr.slice(start, i));
      if (!Number.isFinite(numVal)) return null;
      tokens.push({ type: 'number', value: numVal });
      continue;
    }

    // Identifier (letters, underscores, internal/trailing digits like d_k, v_0, x1)
    if (/[A-Za-z_]/.test(ch)) {
      let start = i;
      i += 1;
      while (i < expr.length && /[A-Za-z0-9_]/.test(expr[i])) i += 1;
      tokens.push({ type: 'ident', name: expr.slice(start, i) });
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

    // Unknown character -> not a valid pure math expression
    return null;
  }

  return tokens;
}

/**
 * Splits implicit juxtaposition variable clusters such as `mv` (in `\frac{1}{2}mv^2`)
 * or `ma` (in `F = ma`) into `m * v` / `m * a` when the individual letters appear
 * in the companion expression's identifier set.
 */
function expandJuxtaposedIdentifiers(
  tokens: MathToken[],
  companionIdents: Set<string>,
  ownIdents: Set<string>,
): MathToken[] {
  const out: MathToken[] = [];
  for (let idx = 0; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    const nextTok = tokens[idx + 1];
    if (
      tok.type === 'ident' &&
      !(nextTok && nextTok.type === 'lparen' && MATH_FUNCTIONS.has(tok.name)) &&
      !KNOWN_MULTI_LETTER_TOKENS.has(tok.name) &&
      !tok.name.includes('_') &&
      /^[A-Za-z]{2,6}$/.test(tok.name) &&
      !companionIdents.has(tok.name)
    ) {
      const chars = [...tok.name];
      const allKnownInCompanionOrOwn = chars.every(
        (c) =>
          companionIdents.has(c) ||
          companionIdents.has(c.toLowerCase()) ||
          ownIdents.has(c),
      );
      if (allKnownInCompanionOrOwn) {
        for (let k = 0; k < chars.length; k += 1) {
          if (k > 0) out.push({ type: 'op', op: '*' });
          out.push({ type: 'ident', name: chars[k] });
        }
        continue;
      }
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
      const prevEndsValue =
        prev.type === 'number' ||
        prev.type === 'rparen' ||
        (prev.type === 'ident' && !MATH_FUNCTIONS.has(prev.name));
      const currStartsValue =
        curr.type === 'number' ||
        curr.type === 'ident' ||
        curr.type === 'lparen';

      if (prevEndsValue && currStartsValue) {
        out.push({ type: 'op', op: '*' });
      }
    }
    out.push(curr);
  }
  return out;
}

function parseMathTokens(tokens: MathToken[]): ExprNode | null {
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
      const next = peek();
      if (MATH_FUNCTIONS.has(t.name) && next && next.type === 'lparen') {
        consume(); // '('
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
        return { kind: 'call', fn: t.name, args };
      }
      // Support function without parens on a single primary, e.g. "sin x" or "sqrt 2"
      if (MATH_FUNCTIONS.has(t.name) && next && (next.type === 'number' || next.type === 'ident')) {
        const arg = parsePrimary();
        if (!arg) return null;
        return { kind: 'call', fn: t.name, args: [arg] };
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

function collectVariables(node: ExprNode, out: Set<string>, treatEAsConstant: boolean): void {
  if (node.kind === 'var') {
    if (node.name === 'pi') return;
    if (treatEAsConstant && node.name === 'e') return;
    out.add(node.name);
    return;
  }
  if (node.kind === 'unary') {
    collectVariables(node.arg, out, treatEAsConstant);
  } else if (node.kind === 'binary') {
    collectVariables(node.left, out, treatEAsConstant);
    collectVariables(node.right, out, treatEAsConstant);
  } else if (node.kind === 'call') {
    for (const a of node.args) collectVariables(a, out, treatEAsConstant);
  }
}

function evaluateAst(
  node: ExprNode,
  env: Record<string, number>,
  treatEAsConstant: boolean,
): number {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'var': {
      if (node.name === 'pi') return Math.PI;
      if (treatEAsConstant && node.name === 'e') return Math.E;
      if (node.name in env) return env[node.name];
      return Number.NaN;
    }
    case 'unary': {
      const v = evaluateAst(node.arg, env, treatEAsConstant);
      return node.op === '-' ? -v : v;
    }
    case 'binary': {
      const l = evaluateAst(node.left, env, treatEAsConstant);
      const r = evaluateAst(node.right, env, treatEAsConstant);
      if (!Number.isFinite(l) || !Number.isFinite(r)) return Number.NaN;
      switch (node.op) {
        case '+':
          return l + r;
        case '-':
          return l - r;
        case '*':
          return l * r;
        case '/':
          return Math.abs(r) < 1e-15 ? Number.NaN : l / r;
        case '^':
          return Math.pow(l, r);
      }
      break;
    }
    case 'call': {
      const vals = node.args.map((a) => evaluateAst(a, env, treatEAsConstant));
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
        case 'exp':
          return Math.exp(x);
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

function remapAstCaseInsensitive(node: ExprNode): ExprNode {
  switch (node.kind) {
    case 'num':
      return node;
    case 'var':
      return { kind: 'var', name: node.name.toLowerCase() };
    case 'unary':
      return { kind: 'unary', op: node.op, arg: remapAstCaseInsensitive(node.arg) };
    case 'binary':
      return {
        kind: 'binary',
        op: node.op,
        left: remapAstCaseInsensitive(node.left),
        right: remapAstCaseInsensitive(node.right),
      };
    case 'call':
      return {
        kind: 'call',
        fn: node.fn,
        args: node.args.map(remapAstCaseInsensitive),
      };
  }
}

interface ParsedMathForm {
  isEquation: boolean;
  lhs: ExprNode;
  rhs?: ExprNode;
}

function extractRawMathSegment(
  raw: string,
): { segment: string; embeddedInProse: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Explicit LaTeX block $...$ or \(...\)
  const latexInline = /\$\$([^$]+)\$\$|\$([^$]+)\$|\\\((.+?)\\\)/.exec(trimmed);
  if (latexInline) {
    const body = (latexInline[1] ?? latexInline[2] ?? latexInline[3] ?? '').trim();
    if (body) {
      const outside = trimmed.replace(latexInline[0], '').trim();
      const outsideWords = outside.match(/\b[A-Za-zÀ-ÿ\u0400-\u04FF]{3,}\b/g) ?? [];
      return { segment: body, embeddedInProse: outsideWords.length >= 4 };
    }
  }

  // Strip common short wrappers ("Answer: ...", "Formula: ...", "Equation: ...")
  const unwrapped = trimmed.replace(
    /^(?:answer|result|formula|equation|expression|solution)\s*[:\-]\s*/i,
    '',
  );

  // If the string has a colon followed by a formula/equation (like "KV cache: 2 * n_layers * ...")
  const colonIdx = unwrapped.indexOf(':');
  if (colonIdx !== -1 && colonIdx < unwrapped.length - 1) {
    const head = unwrapped.slice(0, colonIdx).trim();
    const tail = unwrapped.slice(colonIdx + 1).trim();
    if (/[=+\-*/^]/.test(tail) && !/\b(?:the|and|while|during|when|which|that)\b/i.test(tail)) {
      const headWords = head.match(/\b[A-Za-zÀ-ÿ\u0400-\u04FF]{3,}\b/g) ?? [];
      return { segment: tail, embeddedInProse: headWords.length >= 4 };
    }
  }

  // Reject prose sentences (multiple English/Spanish/Ukrainian stopword-like words)
  const proseWordMatches = unwrapped.match(/\b[A-Za-zÀ-ÿ\u0400-\u04FF]{3,}\b/g) ?? [];
  const nonMathWords = proseWordMatches.filter(
    (w) => !KNOWN_MULTI_LETTER_TOKENS.has(w) && !KNOWN_MULTI_LETTER_TOKENS.has(w.toLowerCase()) && !lookupUnit(w),
  );
  // If >= 3 long non-math words and no underscore identifiers / no '=' equation, it's prose
  const hasUnderscoreIdent = /[A-Za-z]_[A-Za-z0-9]/.test(unwrapped);
  if (nonMathWords.length >= 3 && !hasUnderscoreIdent && !unwrapped.includes('=')) {
    return null;
  }
  // Even with '=', reject prose sentences that happen to contain '=' unless we can isolate an equation clause
  if (nonMathWords.length >= 4 && !hasUnderscoreIdent) {
    const eqCandidate = unwrapped.match(
      /([A-Za-z0-9_\\^()+*/.\-\s]{1,40}=\s*[A-Za-z0-9_\\^()+*/.\-\s]{1,60})/,
    );
    if (eqCandidate) return { segment: eqCandidate[1].trim(), embeddedInProse: true };
    return null;
  }

  return { segment: unwrapped, embeddedInProse: false };
}

function parseMathForm(
  raw: string,
  companionIdents: Set<string>,
): { form: ParsedMathForm; idents: Set<string>; embeddedInProse: boolean } | null {
  const extracted = extractRawMathSegment(raw);
  if (!extracted) return null;
  const norm = normalizeMathString(extracted.segment);
  if (!norm) return null;

  const eqParts = norm.split('=');
  if (eqParts.length > 2) return null;

  const parseSide = (sideStr: string): { ast: ExprNode; idents: Set<string> } | null => {
    const rawTokens = tokenizeMathRaw(sideStr);
    if (!rawTokens || rawTokens.length === 0) return null;
    const ownIdents = new Set(
      rawTokens.filter((t): t is Extract<MathToken, { type: 'ident' }> => t.type === 'ident').map((t) => t.name),
    );
    const expanded = expandJuxtaposedIdentifiers(rawTokens, companionIdents, ownIdents);
    const withMul = insertImplicitMultiplication(expanded);
    const ast = parseMathTokens(withMul);
    if (!ast) return null;
    const finalIdents = new Set<string>();
    collectVariables(ast, finalIdents, false);
    return { ast, idents: finalIdents };
  };

  if (eqParts.length === 2) {
    const leftSide = parseSide(eqParts[0].trim());
    const rightSide = parseSide(eqParts[1].trim());
    if (!leftSide || !rightSide) return null;
    const idents = new Set([...leftSide.idents, ...rightSide.idents]);
    return {
      form: { isEquation: true, lhs: leftSide.ast, rhs: rightSide.ast },
      idents,
      embeddedInProse: extracted.embeddedInProse,
    };
  }

  const single = parseSide(norm);
  if (!single) return null;
  return {
    form: { isEquation: false, lhs: single.ast },
    idents: single.idents,
    embeddedInProse: extracted.embeddedInProse,
  };
}

function collectRawIdents(raw: string): Set<string> {
  const extracted = extractRawMathSegment(raw);
  if (!extracted) return new Set();
  const norm = normalizeMathString(extracted.segment);
  const out = new Set<string>();
  for (const part of norm.split('=')) {
    const toks = tokenizeMathRaw(part);
    if (!toks) continue;
    for (const t of toks) {
      if (t.type === 'ident') out.add(t.name);
    }
  }
  return out;
}

const DETERMINISTIC_TEST_SEEDS = [1.7, 2.3, 3.1, 4.7, 5.3, 6.1, 7.9, 11.3, 13.7];
const SYMBOLIC_REL_TOL = 1e-4;
const NUMERIC_REL_TOL = 0.01; // ±1%

function makeTestPoint(vars: string[], trialIdx: number, allowNegatives: boolean): Record<string, number> {
  const env: Record<string, number> = {};
  for (let k = 0; k < vars.length; k += 1) {
    const base = DETERMINISTIC_TEST_SEEDS[(trialIdx * 3 + k * 2) % DETERMINISTIC_TEST_SEEDS.length];
    let val = base + 0.13 * (trialIdx + 1) + 0.07 * (k + 1);
    if (allowNegatives && (trialIdx + k) % 2 === 1) {
      val = -val;
    }
    env[vars[k]] = val;
  }
  return env;
}

function areExpressionsEquivalent(
  a: ExprNode,
  b: ExprNode,
  vars: string[],
  treatEAsConstant: boolean,
): boolean {
  if (vars.length === 0) {
    const va = evaluateAst(a, {}, treatEAsConstant);
    const vb = evaluateAst(b, {}, treatEAsConstant);
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return false;
    return Math.abs(va - vb) <= SYMBOLIC_REL_TOL * Math.max(1, Math.abs(va), Math.abs(vb));
  }

  let validTrials = 0;
  for (let trial = 0; trial < 9; trial += 1) {
    const env = makeTestPoint(vars, trial, trial >= 6);
    const va = evaluateAst(a, env, treatEAsConstant);
    const vb = evaluateAst(b, env, treatEAsConstant);
    if (!Number.isFinite(va) || !Number.isFinite(vb)) continue;
    validTrials += 1;
    const scale = Math.max(1, Math.abs(va), Math.abs(vb));
    if (Math.abs(va - vb) > SYMBOLIC_REL_TOL * scale) {
      return false;
    }
  }
  return validTrials >= 3;
}

function getIsolatedVar(
  lhs: ExprNode,
  rhs: ExprNode,
  treatEAsConstant: boolean,
): { variable: string; expr: ExprNode } | null {
  if (lhs.kind === 'var') {
    const rhsVars = new Set<string>();
    collectVariables(rhs, rhsVars, treatEAsConstant);
    if (!rhsVars.has(lhs.name)) {
      return { variable: lhs.name, expr: rhs };
    }
  }
  if (rhs.kind === 'var') {
    const lhsVars = new Set<string>();
    collectVariables(lhs, lhsVars, treatEAsConstant);
    if (!lhsVars.has(rhs.name)) {
      return { variable: rhs.name, expr: lhs };
    }
  }
  return null;
}

function evalResidual(
  lhs: ExprNode,
  rhs: ExprNode,
  env: Record<string, number>,
  treatEAsConstant: boolean,
): { diff: number; scale: number } | null {
  const l = evaluateAst(lhs, env, treatEAsConstant);
  const r = evaluateAst(rhs, env, treatEAsConstant);
  if (!Number.isFinite(l) || !Number.isFinite(r)) return null;
  return { diff: l - r, scale: Math.max(1, Math.abs(l), Math.abs(r)) };
}

/**
 * Finds a deterministic root of `lhs(v) - rhs(v) = 0` for variable `solveVar`
 * via secant iteration from several deterministic initial seeds.
 */
function findRootForVar(
  lhs: ExprNode,
  rhs: ExprNode,
  solveVar: string,
  baseEnv: Record<string, number>,
  treatEAsConstant: boolean,
): number | null {
  const seeds: Array<[number, number]> = [
    [1.3, 2.7],
    [0.5, 4.1],
    [-1.7, -3.2],
    [6.5, 9.1],
  ];

  for (const [s0, s1] of seeds) {
    let x0 = s0;
    let x1 = s1;
    const f = (x: number): number => {
      const res = evalResidual(lhs, rhs, { ...baseEnv, [solveVar]: x }, treatEAsConstant);
      return res ? res.diff : Number.NaN;
    };
    let f0 = f(x0);
    let f1 = f(x1);
    if (!Number.isFinite(f0) || !Number.isFinite(f1)) continue;

    for (let iter = 0; iter < 40; iter += 1) {
      if (Math.abs(f1) < 1e-10) {
        return x1;
      }
      const denom = f1 - f0;
      if (Math.abs(denom) < 1e-14) break;
      const x2 = x1 - (f1 * (x1 - x0)) / denom;
      if (!Number.isFinite(x2) || Math.abs(x2) > 1e9) break;
      x0 = x1;
      f0 = f1;
      x1 = x2;
      f1 = f(x1);
      if (!Number.isFinite(f1)) break;
    }
    if (Number.isFinite(f1) && Math.abs(f1) < 1e-8) {
      return x1;
    }
  }
  return null;
}

/**
 * Checks whether every solution of `eqA` satisfies `eqB` (and `eqB` is non-trivial).
 */
function equationImplies(
  eqA: { lhs: ExprNode; rhs: ExprNode },
  eqB: { lhs: ExprNode; rhs: ExprNode },
  allVars: string[],
  treatEAsConstant: boolean,
): boolean {
  const iso = getIsolatedVar(eqA.lhs, eqA.rhs, treatEAsConstant);
  let validTrials = 0;
  let nonTrivialObserved = false;

  for (let trial = 0; trial < 7; trial += 1) {
    const baseEnv = makeTestPoint(allVars, trial, false);
    let targetVar: string;
    let rootVal: number | null;

    if (iso) {
      targetVar = iso.variable;
      const computed = evaluateAst(iso.expr, baseEnv, treatEAsConstant);
      rootVal = Number.isFinite(computed) ? computed : null;
    } else {
      const varsInA = new Set<string>();
      collectVariables(eqA.lhs, varsInA, treatEAsConstant);
      collectVariables(eqA.rhs, varsInA, treatEAsConstant);
      const firstVar = [...varsInA][0];
      if (!firstVar) return false;
      targetVar = firstVar;
      rootVal = findRootForVar(eqA.lhs, eqA.rhs, targetVar, baseEnv, treatEAsConstant);
    }

    if (rootVal === null || !Number.isFinite(rootVal)) continue;

    const solEnv = { ...baseEnv, [targetVar]: rootVal };
    const resB = evalResidual(eqB.lhs, eqB.rhs, solEnv, treatEAsConstant);
    if (!resB) continue;

    validTrials += 1;
    if (Math.abs(resB.diff) > SYMBOLIC_REL_TOL * resB.scale) {
      return false;
    }

    // Perturbation check: ensure eqB is not trivially 0 = 0
    const perturbedEnv = { ...baseEnv, [targetVar]: rootVal + 1.37 };
    const pertB = evalResidual(eqB.lhs, eqB.rhs, perturbedEnv, treatEAsConstant);
    if (pertB && Math.abs(pertB.diff) > 1e-3 * pertB.scale) {
      nonTrivialObserved = true;
    }
  }

  return validTrials >= 3 && nonTrivialObserved;
}

function isTrivialVariableOnly(node: ExprNode): boolean {
  return node.kind === 'var';
}

function isMathCandidateApplicable(raw: string): boolean {
  if (parseNumericWithUnit(raw) !== null) return true;
  const extracted = extractRawMathSegment(raw);
  if (!extracted) return false;
  const seg = extracted.segment;
  // Require at least one explicit math signal (=, operator, LaTeX, superscript, or pure numeric)
  if (!/[=+\-*/^\\]|\b(?:sqrt|sin|cos|tan|ln|log)\b/i.test(seg)) return false;
  // Reject hyphenated prose terms without real math structure (e.g. "Frank-Starling" or "end-diastolic")
  if (/^[A-Za-zÀ-ÿ\u0400-\u04FF]+-[A-Za-zÀ-ÿ\u0400-\u04FF]+$/.test(seg.trim())) return false;
  const parsed = parseMathForm(seg, new Set());
  return parsed !== null;
}

export function verifyMathExpression(
  learnerInput: string,
  referenceText: string,
): MathVerificationResult {
  const refTrimmed = referenceText.trim();
  const lrnTrimmed = learnerInput.trim();

  // 1. Numeric + optional unit path (when reference is a numeric quantity)
  const refNum = parseNumericWithUnit(refTrimmed);
  if (refNum) {
    const lrnNum = parseNumericWithUnit(lrnTrimmed);
    if (!lrnNum) {
      // Maybe learner wrote a constant arithmetic expression like "240 / 2" with no unit
      const parsedLrn = parseMathForm(lrnTrimmed, new Set());
      if (parsedLrn && !parsedLrn.form.isEquation) {
        const lrnVars = new Set<string>();
        collectVariables(parsedLrn.form.lhs, lrnVars, true);
        if (lrnVars.size === 0) {
          const val = evaluateAst(parsedLrn.form.lhs, {}, true);
          if (Number.isFinite(val)) {
            const relErr =
              refNum.value === 0
                ? Math.abs(val)
                : Math.abs(val - refNum.value) / Math.abs(refNum.value);
            if (relErr <= NUMERIC_REL_TOL) {
              if (refNum.unit) {
                return {
                  applicable: true,
                  verifiedDeterministically: true,
                  verdict: 'partial',
                  confidence: 0.92,
                  matchedElements: [`numeric value ≈ ${refNum.value}`],
                  missingElements: [`unit: ${refNum.unit.canonical}`],
                  diagnosticSummary: `Numeric value matches (${val} ≈ ${refNum.value}), but expected unit "${refNum.unit.canonical}" was omitted.`,
                };
              }
              return {
                applicable: true,
                verifiedDeterministically: true,
                verdict: 'pass',
                confidence: 0.98,
                matchedElements: [`numeric value = ${refNum.value}`],
                missingElements: [],
                diagnosticSummary: `Numeric expression evaluates to ${val}, matching ${refNum.value} within ±1% tolerance.`,
              };
            }
            return {
              applicable: true,
              verifiedDeterministically: true,
              verdict: 'miss',
              confidence: 0.97,
              matchedElements: [],
              missingElements: [`expected ${refNum.value}${refNum.unit ? ` ${refNum.unit.canonical}` : ''}`],
              diagnosticSummary: `Numeric mismatch: learner evaluated to ${val}, expected ${refNum.value}${refNum.unit ? ` ${refNum.unit.canonical}` : ''}.`,
            };
          }
        }
      }
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict: 'miss',
        confidence: 0.95,
        matchedElements: [],
        missingElements: [`expected ${refNum.value}${refNum.unit ? ` ${refNum.unit.canonical}` : ''}`],
        diagnosticSummary: `Could not parse a matching numeric answer; expected ${refNum.value}${refNum.unit ? ` ${refNum.unit.canonical}` : ''}.`,
      };
    }

    // Both parsed as numeric (+ optional unit)
    if (refNum.unit && lrnNum.unit) {
      if (refNum.unit.dimension !== lrnNum.unit.dimension) {
        return {
          applicable: true,
          verifiedDeterministically: true,
          verdict: 'miss',
          confidence: 0.98,
          matchedElements: [],
          missingElements: [`compatible unit (${refNum.unit.canonical})`],
          diagnosticSummary: `Unit mismatch: learner used "${lrnNum.unit.canonical}" (${lrnNum.unit.dimension}), expected "${refNum.unit.canonical}" (${refNum.unit.dimension}).`,
        };
      }
      const refBase = refNum.value * refNum.unit.scaleToBase;
      const lrnBase = lrnNum.value * lrnNum.unit.scaleToBase;
      const relErr =
        refBase === 0 ? Math.abs(lrnBase) : Math.abs(lrnBase - refBase) / Math.abs(refBase);
      if (relErr <= NUMERIC_REL_TOL) {
        return {
          applicable: true,
          verifiedDeterministically: true,
          verdict: 'pass',
          confidence: 0.99,
          matchedElements: [
            `${lrnNum.value} ${lrnNum.unit.canonical} ≡ ${refNum.value} ${refNum.unit.canonical}`,
          ],
          missingElements: [],
          diagnosticSummary: `Numeric value and unit verified: ${lrnNum.value} ${lrnNum.unit.canonical} matches ${refNum.value} ${refNum.unit.canonical} (relative error ${(relErr * 100).toFixed(2)}%).`,
        };
      }
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict: 'miss',
        confidence: 0.98,
        matchedElements: [`unit dimension: ${refNum.unit.dimension}`],
        missingElements: [`expected ${refNum.value} ${refNum.unit.canonical}`],
        diagnosticSummary: `Numeric magnitude mismatch: got ${lrnNum.value} ${lrnNum.unit.canonical}, expected ${refNum.value} ${refNum.unit.canonical} (outside ±1% tolerance).`,
      };
    }

    if (refNum.unit && !lrnNum.unit) {
      const relErr =
        refNum.value === 0
          ? Math.abs(lrnNum.value)
          : Math.abs(lrnNum.value - refNum.value) / Math.abs(refNum.value);
      if (relErr <= NUMERIC_REL_TOL) {
        return {
          applicable: true,
          verifiedDeterministically: true,
          verdict: 'partial',
          confidence: 0.92,
          matchedElements: [`numeric value ≈ ${refNum.value}`],
          missingElements: [`unit: ${refNum.unit.canonical}`],
          diagnosticSummary: `Numeric value (${lrnNum.value}) matches ${refNum.value}, but required unit "${refNum.unit.canonical}" is missing.`,
        };
      }
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict: 'miss',
        confidence: 0.97,
        matchedElements: [],
        missingElements: [`${refNum.value} ${refNum.unit.canonical}`],
        diagnosticSummary: `Numeric mismatch (${lrnNum.value} vs ${refNum.value}) and missing unit "${refNum.unit.canonical}".`,
      };
    }

    // Reference has no unit
    const relErr =
      refNum.value === 0
        ? Math.abs(lrnNum.value)
        : Math.abs(lrnNum.value - refNum.value) / Math.abs(refNum.value);
    if (relErr <= NUMERIC_REL_TOL) {
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict: 'pass',
        confidence: 0.98,
        matchedElements: [`numeric value ≈ ${refNum.value}`],
        missingElements: [],
        diagnosticSummary: `Numeric answer ${lrnNum.value} matches expected ${refNum.value} within ±1% tolerance.`,
      };
    }
    return {
      applicable: true,
      verifiedDeterministically: true,
      verdict: 'miss',
      confidence: 0.97,
      matchedElements: [],
      missingElements: [`expected ${refNum.value}`],
      diagnosticSummary: `Numeric answer ${lrnNum.value} does not match expected ${refNum.value}.`,
    };
  }

  // 2. Symbolic algebraic expression / equation path
  if (!isMathCandidateApplicable(refTrimmed)) {
    return {
      applicable: false,
      verifiedDeterministically: false,
      verdict: 'miss',
      confidence: 0,
      matchedElements: [],
      missingElements: [],
      diagnosticSummary: 'Reference is not a symbolic or numeric math expression.',
    };
  }

  const refRawIdents = collectRawIdents(refTrimmed);
  const lrnRawIdents = collectRawIdents(lrnTrimmed);

  const parsedRef = parseMathForm(refTrimmed, lrnRawIdents);
  if (!parsedRef) {
    return {
      applicable: false,
      verifiedDeterministically: false,
      verdict: 'miss',
      confidence: 0,
      matchedElements: [],
      missingElements: [],
      diagnosticSummary: 'Reference could not be parsed as a symbolic math form.',
    };
  }

  const parsedLrn = parseMathForm(lrnTrimmed, refRawIdents);
  if (!parsedLrn) {
    // If the reference was conceptual prose with an embedded formula, let conceptual rubric grade prose answers
    if (parsedRef.embeddedInProse) {
      return {
        applicable: false,
        verifiedDeterministically: false,
        verdict: 'miss',
        confidence: 0,
        matchedElements: [],
        missingElements: [],
        diagnosticSummary:
          'Reference embeds a formula inside conceptual prose and learner responded in prose; deferring to conceptual rubric.',
      };
    }
    return {
      applicable: true,
      verifiedDeterministically: true,
      verdict: 'miss',
      confidence: 0.92,
      matchedElements: [],
      missingElements: [`valid mathematical form equivalent to: ${refTrimmed}`],
      diagnosticSummary: `Learner answer "${lrnTrimmed}" is not a valid algebraic expression or equation matching "${refTrimmed}".`,
    };
  }

  // Decide whether 'e' should be treated as Euler's constant (true unless isolated as a variable)
  const eIsIsolatedVar =
    (parsedRef.form.isEquation &&
      ((parsedRef.form.lhs.kind === 'var' && parsedRef.form.lhs.name === 'e') ||
        (parsedRef.form.rhs?.kind === 'var' && parsedRef.form.rhs.name === 'e'))) ||
    (parsedLrn.form.isEquation &&
      ((parsedLrn.form.lhs.kind === 'var' && parsedLrn.form.lhs.name === 'e') ||
        (parsedLrn.form.rhs?.kind === 'var' && parsedLrn.form.rhs.name === 'e')));
  const treatEAsConstant = !eIsIsolatedVar;

  const tryMatch = (refForm: ParsedMathForm, lrnForm: ParsedMathForm): boolean => {
    const vars = new Set<string>();
    collectVariables(refForm.lhs, vars, treatEAsConstant);
    if (refForm.rhs) collectVariables(refForm.rhs, vars, treatEAsConstant);
    collectVariables(lrnForm.lhs, vars, treatEAsConstant);
    if (lrnForm.rhs) collectVariables(lrnForm.rhs, vars, treatEAsConstant);
    const varList = [...vars];

    // Both equations
    if (refForm.isEquation && refForm.rhs && lrnForm.isEquation && lrnForm.rhs) {
      const refEq = { lhs: refForm.lhs, rhs: refForm.rhs };
      const lrnEq = { lhs: lrnForm.lhs, rhs: lrnForm.rhs };
      return (
        equationImplies(refEq, lrnEq, varList, treatEAsConstant) &&
        equationImplies(lrnEq, refEq, varList, treatEAsConstant)
      );
    }

    // Both expressions
    if (!refForm.isEquation && !lrnForm.isEquation) {
      return areExpressionsEquivalent(refForm.lhs, lrnForm.lhs, varList, treatEAsConstant);
    }

    // Equation vs Expression (e.g. reference "KE = 1/2 m v^2", learner "0.5 * m * v^2")
    if (refForm.isEquation && refForm.rhs && !lrnForm.isEquation) {
      const iso = getIsolatedVar(refForm.lhs, refForm.rhs, treatEAsConstant);
      if (iso && !isTrivialVariableOnly(iso.expr)) {
        const exprVars = new Set<string>();
        collectVariables(iso.expr, exprVars, treatEAsConstant);
        collectVariables(lrnForm.lhs, exprVars, treatEAsConstant);
        return areExpressionsEquivalent(iso.expr, lrnForm.lhs, [...exprVars], treatEAsConstant);
      }
      return false;
    }

    if (!refForm.isEquation && lrnForm.isEquation && lrnForm.rhs) {
      const iso = getIsolatedVar(lrnForm.lhs, lrnForm.rhs, treatEAsConstant);
      if (iso && !isTrivialVariableOnly(iso.expr)) {
        const exprVars = new Set<string>();
        collectVariables(refForm.lhs, exprVars, treatEAsConstant);
        collectVariables(iso.expr, exprVars, treatEAsConstant);
        return areExpressionsEquivalent(refForm.lhs, iso.expr, [...exprVars], treatEAsConstant);
      }
      return false;
    }

    return false;
  };

  let equivalent = tryMatch(parsedRef.form, parsedLrn.form);

  // Case-insensitive fallback if safe (no case collisions like `m` and `M` in the same formula)
  if (!equivalent) {
    const refVars = new Set<string>();
    collectVariables(parsedRef.form.lhs, refVars, treatEAsConstant);
    if (parsedRef.form.rhs) collectVariables(parsedRef.form.rhs, refVars, treatEAsConstant);
    const refLower = new Set([...refVars].map((v) => v.toLowerCase()));
    const lrnVars = new Set<string>();
    collectVariables(parsedLrn.form.lhs, lrnVars, treatEAsConstant);
    if (parsedLrn.form.rhs) collectVariables(parsedLrn.form.rhs, lrnVars, treatEAsConstant);
    const lrnLower = new Set([...lrnVars].map((v) => v.toLowerCase()));

    if (refLower.size === refVars.size && lrnLower.size === lrnVars.size) {
      const ciRef: ParsedMathForm = {
        isEquation: parsedRef.form.isEquation,
        lhs: remapAstCaseInsensitive(parsedRef.form.lhs),
        rhs: parsedRef.form.rhs ? remapAstCaseInsensitive(parsedRef.form.rhs) : undefined,
      };
      const ciLrn: ParsedMathForm = {
        isEquation: parsedLrn.form.isEquation,
        lhs: remapAstCaseInsensitive(parsedLrn.form.lhs),
        rhs: parsedLrn.form.rhs ? remapAstCaseInsensitive(parsedLrn.form.rhs) : undefined,
      };
      equivalent = tryMatch(ciRef, ciLrn);
    }
  }

  if (equivalent) {
    return {
      applicable: true,
      verifiedDeterministically: true,
      verdict: 'pass',
      confidence: 0.99,
      matchedElements: [`algebraically equivalent to ${refTrimmed}`],
      missingElements: [],
      diagnosticSummary: `Symbolic equivalence verified across deterministic test points: "${lrnTrimmed}" ≡ "${refTrimmed}".`,
    };
  }

  return {
    applicable: true,
    verifiedDeterministically: true,
    verdict: 'miss',
    confidence: 0.98,
    matchedElements: [],
    missingElements: [`algebraic equivalence to ${refTrimmed}`],
    diagnosticSummary: `Symbolic equivalence FAILED: "${lrnTrimmed}" is NOT algebraically equivalent to "${refTrimmed}".`,
  };
}

// ============================================================================
// 2. Code Snippet / Output Verification Engine
// ============================================================================

function extractCodeSnippet(raw: string): { code: string; fenceLang?: CodeLanguageHint } {
  const fence = /```([a-zA-Z0-9+#_-]*)\s*\n([\s\S]*?)```/.exec(raw);
  if (fence) {
    const tag = fence[1].trim().toLowerCase();
    const langMap: Record<string, CodeLanguageHint> = {
      py: 'python',
      python: 'python',
      js: 'javascript',
      javascript: 'javascript',
      ts: 'javascript',
      c: 'c',
      cpp: 'cpp',
      'c++': 'cpp',
      sql: 'sql',
    };
    return { code: fence[2].trim(), fenceLang: langMap[tag] };
  }
  const inline = /^`([^`]+)`$/.exec(raw.trim());
  if (inline) return { code: inline[1].trim() };
  return { code: raw.trim() };
}

function inferCodeLanguage(code: string, explicit?: CodeLanguageHint): CodeLanguageHint {
  if (explicit) return explicit;
  if (/^\s*#include\b|\bprintf\s*\(|\bint\s+main\s*\(/m.test(code)) return 'c';
  if (/^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE)\b/im.test(code)) return 'sql';
  if (/\b(?:function\s+\w+|const\s+\w+\s*=|let\s+\w+\s*=|console\.log\s*\(|=>)/.test(code)) {
    return 'javascript';
  }
  return 'python';
}

function looksLikeCode(text: string): boolean {
  if (/```[\s\S]*?```/.test(text)) return true;
  if (/^\s*(?:def\s+\w+\s*\(|class\s+\w+|for\s+\w+\s+in\s+|print\s*\(|import\s+\w+)/m.test(text)) {
    return true;
  }
  if (/^\s*(?:function\s+\w+\s*\(|const\s+\w+\s*=|let\s+\w+\s*=|console\.log\s*\()/m.test(text)) {
    return true;
  }
  if (/^\s*(?:#include\s*<|int\s+main\s*\(|printf\s*\()/m.test(text)) return true;
  if (/^\s*SELECT\s+.+\s+FROM\s+/im.test(text)) return true;
  return false;
}

function normalizeOutputText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

function normalizeCodeForComparison(code: string): string {
  return code
    .replace(/#[^\n]*/g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function verifyCodeAnswer(input: VerifyCodeInput): CodeVerificationResult {
  const extracted = extractCodeSnippet(input.learnerInput);
  const code = extracted.code;
  const language = inferCodeLanguage(code, input.language ?? extracted.fenceLang);

  const hasExecutionTarget =
    input.expectedOutput !== undefined ||
    (input.testAssertions !== undefined && input.testAssertions.length > 0);
  const hasRequiredTokens =
    input.requiredTokens !== undefined && input.requiredTokens.length > 0;
  const referenceIsCode = looksLikeCode(input.referenceText);

  if (!hasExecutionTarget && !hasRequiredTokens && !referenceIsCode) {
    return {
      applicable: false,
      verifiedDeterministically: false,
      verdict: 'miss',
      confidence: 0,
      matchedElements: [],
      missingElements: [],
      diagnosticSummary: 'Turn does not involve code execution or code output verification.',
    };
  }

  // Case A: Executable verification via injected runCodeFn hook
  if (input.runCodeFn && hasExecutionTarget && looksLikeCode(input.learnerInput)) {
    const normalizedTests = (input.testAssertions ?? []).map((t, idx) => ({
      name: t.name ?? `Test ${idx + 1}`,
      input: t.input,
      expectedStdout: t.expectedStdout,
    }));

    const runRes = input.runCodeFn({
      language,
      code,
      testCases: normalizedTests.length > 0 ? normalizedTests : undefined,
    });

    if (runRes.timedOut) {
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict: 'miss',
        confidence: 0.98,
        matchedElements: [],
        missingElements: ['execution completed within timeout'],
        stdout: runRes.stdout,
        stderr: runRes.stderr,
        diagnosticSummary: `Code execution timed out (${language}): ${runRes.stderr || 'possible infinite loop'}.`,
      };
    }

    if (normalizedTests.length > 0) {
      const results =
        runRes.testResults && runRes.testResults.length > 0
          ? runRes.testResults
          : normalizedTests.map((tc) => {
              const single = input.runCodeFn!({
                language,
                code,
                stdin: tc.input,
              });
              const actual = normalizeOutputText(single.stdout);
              const expected = normalizeOutputText(tc.expectedStdout);
              return {
                name: tc.name,
                passed: single.ok && actual === expected,
                expected,
                actual,
              };
            });

      const passed = results.filter((r) => r.passed);
      const failed = results.filter((r) => !r.passed);
      const matchedElements = passed.map((r) => `${r.name}: passed`);
      const missingElements = failed.map(
        (r) => `${r.name}: expected "${r.expected}", got "${r.actual}"`,
      );

      if (failed.length === 0 && runRes.ok) {
        return {
          applicable: true,
          verifiedDeterministically: true,
          verdict: 'pass',
          confidence: 0.99,
          matchedElements,
          missingElements: [],
          stdout: runRes.stdout,
          stderr: runRes.stderr,
          diagnosticSummary: `All ${results.length}/${results.length} deterministic code test assertions passed (${language}).`,
        };
      }

      const verdict: DeterministicVerdict = passed.length > 0 ? 'partial' : 'miss';
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict,
        confidence: 0.96,
        matchedElements,
        missingElements,
        stdout: runRes.stdout,
        stderr: runRes.stderr,
        diagnosticSummary: runRes.stderr
          ? `Code execution error (${language}): ${runRes.stderr}`
          : `${passed.length}/${results.length} code test assertions passed; failing: ${missingElements.join('; ')}.`,
      };
    }

    // Single expectedOutput check
    const expectedOut = normalizeOutputText(input.expectedOutput ?? '');
    const actualOut = normalizeOutputText(runRes.stdout);
    if (runRes.ok && actualOut === expectedOut) {
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict: 'pass',
        confidence: 0.99,
        matchedElements: [`stdout === "${expectedOut}"`],
        missingElements: [],
        stdout: runRes.stdout,
        stderr: runRes.stderr,
        diagnosticSummary: `Code executed cleanly (${language}) and matched expected output "${expectedOut}".`,
      };
    }

    return {
      applicable: true,
      verifiedDeterministically: true,
      verdict: 'miss',
      confidence: 0.97,
      matchedElements: [],
      missingElements: [`expected stdout "${expectedOut}"`],
      stdout: runRes.stdout,
      stderr: runRes.stderr,
      diagnosticSummary: runRes.stderr
        ? `Code runtime/compile error (${language}): ${runRes.stderr}`
        : `Output mismatch: expected "${expectedOut}", got "${actualOut}".`,
    };
  }

  // Case B: Output prediction comparison (learner supplied predicted output text)
  if (input.expectedOutput !== undefined) {
    const expectedOut = normalizeOutputText(input.expectedOutput);
    const actualOut = normalizeOutputText(code);
    if (actualOut === expectedOut) {
      return {
        applicable: true,
        verifiedDeterministically: true,
        verdict: 'pass',
        confidence: 0.96,
        matchedElements: [`predicted output "${expectedOut}"`],
        missingElements: [],
        stdout: actualOut,
        diagnosticSummary: `Predicted output "${actualOut}" matches expected output "${expectedOut}".`,
      };
    }
    return {
      applicable: true,
      verifiedDeterministically: true,
      verdict: 'miss',
      confidence: 0.94,
      matchedElements: [],
      missingElements: [`expected output "${expectedOut}"`],
      stdout: actualOut,
      diagnosticSummary: `Predicted output "${actualOut}" does not match expected output "${expectedOut}".`,
    };
  }

  // Case C: Required tokens / normalized code snippet comparison
  if (hasRequiredTokens && input.requiredTokens) {
    const matched = input.requiredTokens.filter((tok) => code.includes(tok));
    const missing = input.requiredTokens.filter((tok) => !code.includes(tok));
    const ratio = matched.length / input.requiredTokens.length;
    const verdict: DeterministicVerdict =
      missing.length === 0 ? 'pass' : ratio >= 0.5 ? 'partial' : 'miss';
    return {
      applicable: true,
      verifiedDeterministically: true,
      verdict,
      confidence: missing.length === 0 ? 0.93 : 0.91,
      matchedElements: matched,
      missingElements: missing,
      diagnosticSummary:
        missing.length === 0
          ? `All ${matched.length} required code constructs present.`
          : `Missing required code constructs: ${missing.join(', ')}.`,
    };
  }

  const refCode = extractCodeSnippet(input.referenceText).code;
  const normRef = normalizeCodeForComparison(refCode);
  const normLrn = normalizeCodeForComparison(code);
  if (normRef && normLrn === normRef) {
    return {
      applicable: true,
      verifiedDeterministically: true,
      verdict: 'pass',
      confidence: 0.95,
      matchedElements: ['exact normalized code match'],
      missingElements: [],
      diagnosticSummary: 'Learner code matches the reference implementation.',
    };
  }

  return {
    applicable: true,
    verifiedDeterministically: false,
    verdict: 'miss',
    confidence: 0.5,
    matchedElements: [],
    missingElements: ['functional equivalence to reference code'],
    diagnosticSummary:
      'Code differs syntactically from reference and no runtime test assertions were supplied for deterministic execution.',
  };
}

/**
 * Async variant of `verifyCodeAnswer` allowing async runners (such as Code Lab's
 * `evaluateSandboxedCode`) to plug straight in without circular dependencies.
 */
export async function verifyCodeAnswerAsync(
  input: VerifyCodeAsyncInput,
): Promise<CodeVerificationResult> {
  const extracted = extractCodeSnippet(input.learnerInput);
  const code = extracted.code;
  const language = inferCodeLanguage(code, input.language ?? extracted.fenceLang);
  const hasExecutionTarget =
    input.expectedOutput !== undefined ||
    (input.testAssertions !== undefined && input.testAssertions.length > 0);

  if (input.runCodeFn && hasExecutionTarget && looksLikeCode(input.learnerInput)) {
    const normalizedTests = (input.testAssertions ?? []).map((t, idx) => ({
      name: t.name ?? `Test ${idx + 1}`,
      input: t.input,
      expectedStdout: t.expectedStdout,
    }));

    const runRes = await input.runCodeFn({
      language,
      code,
      testCases: normalizedTests.length > 0 ? normalizedTests : undefined,
    });

    const resolvedResults: Array<{
      name: string;
      passed: boolean;
      expected: string;
      actual: string;
    }> = [];
    if (normalizedTests.length > 0 && (!runRes.testResults || runRes.testResults.length === 0)) {
      for (const tc of normalizedTests) {
        const single = await input.runCodeFn({
          language,
          code,
          stdin: tc.input,
        });
        const actual = normalizeOutputText(single.stdout);
        const expected = normalizeOutputText(tc.expectedStdout);
        resolvedResults.push({
          name: tc.name,
          passed: single.ok && actual === expected,
          expected,
          actual,
        });
      }
    }

    const syncResult: CodeRunExecutionResult =
      resolvedResults.length > 0 ? { ...runRes, testResults: resolvedResults } : runRes;

    return verifyCodeAnswer({
      ...input,
      runCodeFn: () => syncResult,
    });
  }

  return verifyCodeAnswer({
    learnerInput: input.learnerInput,
    referenceText: input.referenceText,
    language: input.language,
    expectedOutput: input.expectedOutput,
    testAssertions: input.testAssertions,
    requiredTokens: input.requiredTokens,
  });
}

// ============================================================================
// 3. Structured Conceptual Rubric & Negation / Polarity Inversion Engine
// ============================================================================

const MULTILINGUAL_STOPWORDS = new Set([
  // English
  'the', 'and', 'or', 'of', 'to', 'in', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'a', 'an', 'by', 'for', 'with', 'as', 'at', 'on', 'from', 'that', 'this', 'these', 'those',
  'it', 'its', 'via', 'such', 'into', 'onto', 'over', 'under', 'about', 'after', 'before',
  'during', 'while', 'whereas', 'when', 'where', 'which', 'who', 'whom', 'both', 'all', 'each',
  'than', 'then', 'so', 'if', 'but', 'can', 'could', 'may', 'might', 'must', 'should', 'would',
  'will', 'has', 'have', 'had', 'do', 'does', 'did', 'up', 'down', 'out', 'off', 'per', 'their',
  'there', 'here', 'also', 'only', 'just', 'very', 'much', 'many', 'most', 'some', 'any',
  'keeping', 'marks', 'caused', 'causes', 'occurs', 'remains', 'remain', 'comprises',
  // Manner adverbs & copulas (skip so polar verbs bind to their noun anchors)
  'rapidly', 'quickly', 'slowly', 'gradually', 'directly', 'indirectly', 'sharply',
  'significantly', 'slightly', 'roughly', 'linearly', 'proportionally', 'iteratively',
  'rapidamente', 'rápidamente', 'lentamente', 'directamente', 'indirectamente',
  'permanece', 'permanecen', 'queda', 'quedan', 'швидко', 'повільно', 'залишається',
  // Spanish
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'en', 'y', 'e', 'o', 'u',
  'que', 'por', 'para', 'con', 'es', 'son', 'fue', 'fueron', 'ser', 'estar', 'está', 'están',
  'al', 'se', 'su', 'sus', 'lo', 'le', 'les', 'como', 'cuando', 'donde', 'mientras', 'aunque',
  'porque', 'pero', 'más', 'muy', 'este', 'esta', 'estos', 'estas', 'ese', 'esa', 'entre',
  'hacia', 'hasta', 'desde', 'durante', 'mediante', 'ambos', 'ambas', 'cada', 'todo', 'toda',
  'todos', 'todas', 'si', 'así', 'también', 'solo', 'sólo', 'puede', 'pueden', 'debe', 'deben',
  // Ukrainian
  'і', 'й', 'та', 'в', 'у', 'на', 'з', 'зі', 'із', 'до', 'від', 'за', 'по', 'це', 'що', 'як',
  'для', 'при', 'є', 'або', 'але', 'бо', 'чи', 'який', 'яка', 'яке', 'які', 'його', 'її', 'їх',
  'під', 'над', 'між', 'через', 'після', 'перед', 'коли', 'де', 'тому', 'проте', 'однак',
  'лише', 'тільки', 'також', 'всі', 'усі', 'кожен', 'кожна', 'може', 'можуть', 'бути', 'буде',
]);

const NEGATION_CUES = new Set([
  // English
  'not', 'no', 'never', 'without', 'neither', 'nor', 'none', 'nothing',
  "don't", "doesn't", "didn't", "isn't", "aren't", "wasn't", "weren't",
  "cannot", "can't", "won't", "wouldn't", "shouldn't", "couldn't", "hasn't", "haven't",
  'fails', 'fail', 'failed', 'lacks', 'lack', 'absent', 'absence',
  // Spanish
  'sin', 'nunca', 'jamás', 'jamas', 'tampoco', 'ningún', 'ningun', 'ninguna', 'ninguno',
  // Ukrainian
  'не', 'ні', 'ніколи', 'без', 'жоден', 'жодна', 'відсутній', 'відсутня', 'відсутність',
]);

interface PolarLexiconEntry {
  axis: string;
  sign: 1 | -1;
}

const POLAR_LEXICON: Record<string, PolarLexiconEntry> = {};

function registerPolarAxis(axis: string, positiveWords: string[], negativeWords: string[]): void {
  for (const w of positiveWords) {
    POLAR_LEXICON[foldLatinAccents(w.normalize('NFKC').toLowerCase())] = { axis, sign: 1 };
  }
  for (const w of negativeWords) {
    POLAR_LEXICON[foldLatinAccents(w.normalize('NFKC').toLowerCase())] = { axis, sign: -1 };
  }
}

function foldLatinAccents(str: string): string {
  // Fold diacritics ONLY on Latin characters so Spanish/French accents forgive typos
  // while preserving Ukrainian Cyrillic letters (й, ї, є, і).
  return str.replace(/[\u00C0-\u024F\u1E00-\u1EFF]/g, (ch) =>
    ch.normalize('NFD').replace(/\p{Mn}/gu, ''),
  );
}

// Register multilingual antonym / polarity axes
registerPolarAxis(
  'magnitude',
  [
    'increase', 'increases', 'increasing', 'increased', 'rise', 'rises', 'rising', 'risen',
    'higher', 'high', 'elevate', 'elevates', 'elevated', 'elevation', 'augment', 'augments',
    'augmented', 'grow', 'grows', 'growing', 'greater', 'larger', 'large', 'lengthen',
    'lengthens', 'longer', 'more', 'expand', 'expands', 'expanding', 'boost', 'boosts',
    'maximize', 'maximizes', 'gain', 'gains',
    // Spanish
    'aumenta', 'aumentan', 'aumentar', 'aumentado', 'aumentada', 'aumento', 'eleva', 'elevan',
    'elevar', 'elevado', 'elevada', 'elevación', 'incrementa', 'incrementan', 'incrementar',
    'incremento', 'mayor', 'mayores', 'sube', 'suben', 'subir', 'crece', 'crecen', 'alarga',
    // Ukrainian
    'збільшує', 'збільшують', 'збільшується', 'збільшення', 'підвищує', 'підвищують',
    'підвищується', 'підвищення', 'зростає', 'зростають', 'зростання', 'більший', 'більша',
    'вищий', 'вища',
  ],
  [
    'decrease', 'decreases', 'decreasing', 'decreased', 'drop', 'drops', 'dropping', 'dropped',
    'fall', 'falls', 'falling', 'fallen', 'lower', 'lowers', 'lowering', 'low', 'reduce',
    'reduces', 'reducing', 'reduced', 'reduction', 'diminish', 'diminishes', 'diminished',
    'shrink', 'shrinks', 'shrinking', 'smaller', 'small', 'shorten', 'shortens', 'shortening',
    'shorter', 'less', 'fewer', 'decline', 'declines', 'minimize', 'minimizes', 'halve',
    'halves', 'halving', 'loss', 'deplete', 'depletes',
    // Spanish
    'disminuye', 'disminuyen', 'disminuir', 'disminuido', 'disminuida', 'disminución',
    'reduce', 'reducen', 'reducir', 'reducido', 'reducida', 'reducción', 'baja', 'bajan',
    'bajar', 'descenso', 'desciende', 'menor', 'menores', 'acorta', 'acortan',
    // Ukrainian
    'зменшує', 'зменшують', 'зменшується', 'зменшення', 'знижує', 'знижують', 'знижується',
    'зниження', 'падає', 'падають', 'падіння', 'менший', 'менша', 'нижчий', 'нижча',
    'скорочує', 'скорочується',
  ],
);

registerPolarAxis(
  'valve_state',
  [
    'close', 'closes', 'closed', 'closing', 'closure', 'shut', 'shuts', 'occlude', 'occludes',
    'occluded', 'occlusion', 'sealed',
    // Spanish
    'cierra', 'cierran', 'cerrar', 'cerrada', 'cerradas', 'cerrado', 'cerrados', 'cierre',
    'oclusión', 'ocluida', 'ocluido',
    // Ukrainian
    'закриває', 'закривається', 'закритий', 'закрита', 'закриті', 'закриття', 'змикання',
  ],
  [
    'open', 'opens', 'opened', 'opening', 'patent', 'unobstructed',
    // Spanish
    'abre', 'abren', 'abrir', 'abierta', 'abiertas', 'abierto', 'abiertos', 'apertura',
    'permeable',
    // Ukrainian
    'відкриває', 'відкривається', 'відкритий', 'відкрита', 'відкриті', 'відкриття',
  ],
);

registerPolarAxis(
  'activation',
  [
    'activate', 'activates', 'activated', 'activation', 'stimulate', 'stimulates', 'stimulated',
    'stimulation', 'agonist', 'excite', 'excites', 'excitatory', 'promote', 'promotes',
    'induce', 'induces', 'enhance', 'enhances', 'potentiate', 'potentiates', 'enable', 'enables',
    // Spanish
    'activa', 'activan', 'activar', 'activación', 'estimula', 'estimulan', 'estimular',
    'agonista', 'promueve', 'induce',
    // Ukrainian
    'активує', 'активують', 'активація', 'стимулює', 'стимулюють', 'агоніст',
  ],
  [
    'inhibit', 'inhibits', 'inhibited', 'inhibition', 'inhibitor', 'block', 'blocks', 'blocked',
    'blocker', 'antagonist', 'suppress', 'suppresses', 'suppressed', 'prevent', 'prevents',
    'preventing', 'attenuate', 'attenuates', 'abolish', 'abolishes', 'disable', 'disables',
    // Spanish
    'inhibe', 'inhiben', 'inhibir', 'inhibición', 'inhibidor', 'bloquea', 'bloquean',
    'bloqueador', 'antagonista', 'suprime', 'previene', 'impide',
    // Ukrainian
    'інгібує', 'інгібують', 'інгібітор', 'блокує', 'блокують', 'блокатор', 'антагоніст',
    'пригнічує', 'запобігає',
  ],
);

registerPolarAxis(
  'vascular_tone',
  [
    'constrict', 'constricts', 'constriction', 'vasoconstrict', 'vasoconstriction',
    'vasoconstrictor', 'narrow', 'narrows', 'narrowing', 'contract', 'contracts', 'contracting',
    'contraction',
    // Spanish
    'vasoconstricción', 'vasoconstrictor', 'contrae', 'contracción', 'estrecha',
    // Ukrainian
    'звужує', 'звуження', 'вазоконстрикція', 'скорочується', 'скорочення',
  ],
  [
    'dilate', 'dilates', 'dilation', 'dilatation', 'vasodilate', 'vasodilation', 'vasodilator',
    'venodilator', 'venodilators', 'widen', 'widens', 'relax', 'relaxes', 'relaxation',
    // Spanish
    'vasodilatación', 'vasodilatador', 'venodilatador', 'dilata', 'relaja', 'relajación',
    // Ukrainian
    'розширює', 'розширення', 'вазодилатація', 'розслаблюється', 'розслаблення',
  ],
);

registerPolarAxis(
  'cardiac_phase',
  ['systole', 'systolic', 'sístole', 'sistólica', 'систола', 'систолічний'],
  ['diastole', 'diastolic', 'diástole', 'diastólica', 'діастола', 'діастолічний'],
);

registerPolarAxis(
  'clinical_indication',
  [
    'indicated', 'preferred', 'recommended', 'beneficial', 'safe', 'protects', 'relieves',
    'relieving', 'treats',
    'indicado', 'indicada', 'preferido', 'recomendado', 'beneficioso', 'alivia',
    'показано', 'рекомендовано', 'полегшує',
  ],
  [
    'contraindicated', 'avoided', 'harmful', 'toxic', 'worsens', 'exacerbates', 'aggravates',
    'contraindicado', 'contraindicada', 'evitar', 'empeora', 'agrava',
    'протипоказано', 'погіршує', 'шкідливий',
  ],
);

registerPolarAxis(
  'stability',
  ['constant', 'unchanged', 'fixed', 'preserved', 'preserves', 'constante', 'незмінний'],
  ['varies', 'varying', 'fluctuates', 'changes', 'changing', 'unstable', 'varía', 'змінюється'],
);

registerPolarAxis(
  'electrophysiology',
  ['depolarize', 'depolarizes', 'depolarization', 'despolarización', 'деполяризація'],
  [
    'hyperpolarize', 'hyperpolarizes', 'hyperpolarization', 'repolarize', 'repolarizes',
    'repolarization', 'hiperpolarización', 'repolarización', 'гіперполяризація', 'реполяризація',
  ],
);

registerPolarAxis(
  'anatomical_side',
  ['left', 'izquierdo', 'izquierda', 'лівий', 'ліва', 'лівого'],
  ['right', 'derecho', 'derecha', 'правий', 'права', 'правого'],
);

registerPolarAxis(
  'anatomical_ap',
  ['anterior', 'передній', 'передня', 'передньої'],
  ['posterior', 'inferior', 'задній', 'задня', 'нижній', 'нижня'],
);

registerPolarAxis(
  'flow_direction',
  ['afferent', 'aferente', 'аферентний', 'приносний'],
  ['efferent', 'eferente', 'еферентний', 'виносний'],
);

registerPolarAxis(
  'heart_rate',
  ['tachycardia', 'taquicardia', 'тахікардія'],
  ['bradycardia', 'bradicardia', 'брадикардія'],
);

registerPolarAxis(
  'acid_base',
  ['acidosis', 'acidemia', 'ацидоз'],
  ['alkalosis', 'alkalemia', 'alcalosis', 'алкалоз'],
);

registerPolarAxis(
  'convergence',
  ['converge', 'converges', 'convergent', 'convergence', 'збігається'],
  ['diverge', 'diverges', 'divergent', 'divergence', 'розбігається'],
);

registerPolarAxis(
  'boolean_truth',
  ['true', 'always', 'verdadero', 'siempre', 'істина', 'завжди'],
  ['false', 'never', 'falso', 'nunca', 'хибно', 'ніколи'],
);

// Domain synonym canonical groups (maps abbreviations & clinical equivalents)
const DOMAIN_SYNONYMS: Record<string, string> = {
  preload: 'preload',
  edv: 'preload',
  lvedv: 'preload',
  lvedp: 'preload',
  precarga: 'preload',
  преднавантаження: 'preload',
  переднавантаження: 'preload',
  sv: 'strokevolume',
  contractility: 'contractility',
  inotropy: 'contractility',
  inotropism: 'contractility',
  contractilidad: 'contractility',
  bicuspid: 'mitral',
  bicuspide: 'mitral',
  atrioventricular: 'av',
  pci: 'pci',
  angioplasty: 'pci',
  acei: 'ace',
  arni: 'arni',
  mra: 'mra',
  sglt2: 'sglt2',
  gqa: 'gqa',
  mha: 'mha',
  bpe: 'bpe',
  kv: 'kv',
};

function canonicalizeWord(raw: string): string {
  const folded = foldLatinAccents(raw.normalize('NFKC').toLowerCase());
  return DOMAIN_SYNONYMS[folded] ?? folded;
}

function tokenizeOrderedWords(text: string): string[] {
  const normalized = text.normalize('NFKC');
  const rawMatches = normalized.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) ?? [];
  return rawMatches.map((w) => foldLatinAccents(w.toLowerCase()));
}

function extractContentTokens(text: string): string[] {
  const words = tokenizeOrderedWords(text);
  const out: string[] = [];
  for (const w of words) {
    if (MULTILINGUAL_STOPWORDS.has(w)) continue;
    if (NEGATION_CUES.has(w)) continue;
    if (w.length < 2 && !/^\d+$/.test(w)) continue;
    out.push(canonicalizeWord(w));
  }
  // Also recognize multi-word canonical phrases
  const lowered = foldLatinAccents(text.normalize('NFKC').toLowerCase());
  if (lowered.includes('end-diastolic') || lowered.includes('end diastolic')) {
    out.push('preload');
  }
  if (lowered.includes('stroke volume') || lowered.includes('volumen sistolico')) {
    out.push('strokevolume');
  }
  return [...new Set(out)];
}

function tokensEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4) {
    // Prefix stem matching (safe for EN / ES / UK inflections, never matches increase vs decrease)
    const minLen = Math.min(a.length, b.length);
    const needed = Math.max(4, Math.floor(minLen * 0.72));
    let common = 0;
    while (common < minLen && a[common] === b[common]) common += 1;
    if (common >= needed) return true;
  }
  return false;
}

function lookupPolar(word: string): PolarLexiconEntry | null {
  if (word in POLAR_LEXICON) return POLAR_LEXICON[word];
  // Check prefix match ONLY for long inflected non-ASCII (e.g. Ukrainian/Spanish) words
  // so short English nouns like "length" never falsely match verbs like "lengthen".
  const hasNonAscii = /[^\x00-\x7F]/.test(word);
  if (hasNonAscii && word.length >= 6) {
    for (const [key, entry] of Object.entries(POLAR_LEXICON)) {
      if (key.length >= 6 && Math.abs(key.length - word.length) <= 3) {
        const minLen = Math.min(key.length, word.length);
        const needed = Math.max(5, Math.floor(minLen * 0.78));
        let common = 0;
        while (common < minLen && key[common] === word[common]) common += 1;
        if (common >= needed) return entry;
      }
    }
  }
  return null;
}

interface PolarAssertion {
  axis: string;
  sign: 1 | -1;
  anchors: string[];
  clauseTokens: string[];
  rawPhrase: string;
}

function splitIntoClauses(text: string): string[] {
  const normalized = text.normalize('NFKC').trim();
  if (!normalized) return [];

  // Split on sentence boundaries and strong contrastive/subordinating clause connectors
  const rawParts = normalized
    .split(
      /(?:[.;!?]+|,\s*(?:whereas|while|keeping|relieving|avoiding|preventing|yielding|which|because|causing|but|yet|and|mientras|aunque|pero|sin embargo|y|однак|проте|але|оскільки)\b|\b(?:whereas|while|mientras|aunque)\b)/gi,
    )
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  // Split bare ` and ` / ` y ` / ` та ` when both sides are substantial clauses (>= 3 content
  // tokens) and NOT a coordinate noun-phrase modifier like "the mitral and tricuspid valves".
  const refined: string[] = [];
  for (const part of rawParts) {
    const subParts = part.split(/\s+(?:and|y|та)\s+/i);
    if (
      subParts.length > 1 &&
      subParts.every((sp) => extractContentTokens(sp).length >= 3) &&
      !subParts.slice(0, -1).some((sp) => /\b(?:the|la|el|los|las|both)\s+[\p{L}\p{N}-]+$/iu.test(sp.trim()))
    ) {
      refined.push(...subParts.map((sp) => sp.trim()));
    } else {
      refined.push(part);
    }
  }

  // Merge tiny fragments (< 2 content tokens) into their preceding clause
  const merged: string[] = [];
  for (const clause of refined) {
    if (merged.length > 0 && extractContentTokens(clause).length < 2) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}, ${clause}`;
    } else {
      merged.push(clause);
    }
  }

  return merged.length > 0 ? merged : [normalized];
}

function extractPolarAssertions(text: string): PolarAssertion[] {
  const assertions: PolarAssertion[] = [];
  const clauses = splitIntoClauses(text);

  for (const clause of clauses) {
    const words = tokenizeOrderedWords(clause);
    const clauseTokens = extractContentTokens(clause);
    const polarIndices: number[] = [];
    const consumedNegationIndices = new Set<number>();

    for (let i = 0; i < words.length; i += 1) {
      if (lookupPolar(words[i])) polarIndices.push(i);
    }

    for (let pIdx = 0; pIdx < polarIndices.length; pIdx += 1) {
      const i = polarIndices[pIdx];
      const entry = lookupPolar(words[i])!;

      // Look back up to 3 tokens (without crossing prior polar word) for negation cues
      const prevPolar = pIdx > 0 ? polarIndices[pIdx - 1] : -1;
      let negCount = 0;
      for (let j = i - 1; j >= Math.max(prevPolar + 1, i - 3); j -= 1) {
        if (NEGATION_CUES.has(words[j])) {
          negCount += 1;
          consumedNegationIndices.add(j);
        }
      }
      const effectiveSign: 1 | -1 = negCount % 2 === 1 ? (entry.sign === 1 ? -1 : 1) : entry.sign;

      // Primary target anchors: forward tokens up to next polar word; fallback to backward tokens
      const nextPolar = pIdx + 1 < polarIndices.length ? polarIndices[pIdx + 1] : words.length;

      const collectWindowAnchors = (start: number, end: number): string[] => {
        const res: string[] = [];
        const slice = words.slice(start, end);
        for (const w of slice) {
          if (MULTILINGUAL_STOPWORDS.has(w) || NEGATION_CUES.has(w)) continue;
          if (lookupPolar(w)) continue;
          if (w.length < 2 && !/^\d+$/.test(w)) continue;
          res.push(canonicalizeWord(w));
        }
        const joined = slice.join(' ');
        if (joined.includes('end diastolic')) res.push('preload');
        if (joined.includes('stroke volume') || joined.includes('volumen sistolico')) {
          res.push('strokevolume');
        }
        return [...new Set(res)];
      };

      const forwardAnchors = collectWindowAnchors(i + 1, Math.min(nextPolar, i + 6));
      const backwardAnchors = collectWindowAnchors(Math.max(prevPolar + 1, i - 5), i);

      // Prefer forward anchors (verb -> object / adj -> noun); if immediately followed
      // by an adverbial preposition (e.g. "constant at EDV", "closed during systole"),
      // merge backward subject anchors as well; fallback to backward if no forward anchors.
      const nextWord = words[i + 1] ?? '';
      const followedByAdverbialPrep =
        nextWord === 'at' ||
        nextWord === 'in' ||
        nextWord === 'during' ||
        nextWord === 'via' ||
        nextWord === 'by' ||
        nextWord === 'on' ||
        nextWord === 'with' ||
        nextWord === 'en' ||
        nextWord === 'durante' ||
        nextWord === 'при' ||
        nextWord === 'під';
      const anchors =
        forwardAnchors.length === 0
          ? backwardAnchors
          : followedByAdverbialPrep && backwardAnchors.length > 0
            ? [...new Set([...backwardAnchors, ...forwardAnchors])]
            : forwardAnchors;
      if (anchors.length > 0) {
        const phraseStart = Math.max(0, i - 2);
        const phraseEnd = Math.min(words.length, i + 4);
        assertions.push({
          axis: entry.axis,
          sign: effectiveSign,
          anchors,
          clauseTokens,
          rawPhrase: words.slice(phraseStart, phraseEnd).join(' '),
        });
      }
    }

    // Also capture standalone predicate negations (not attached to a polar lexicon word)
    for (let i = 0; i < words.length; i += 1) {
      if (!NEGATION_CUES.has(words[i]) || consumedNegationIndices.has(i)) continue;
      const nearby = words
        .slice(Math.max(0, i - 3), Math.min(words.length, i + 5))
        .filter((w) => !MULTILINGUAL_STOPWORDS.has(w) && !NEGATION_CUES.has(w) && w.length >= 2)
        .map(canonicalizeWord);
      if (nearby.length > 0) {
        assertions.push({
          axis: 'truth_negation',
          sign: -1,
          anchors: [...new Set(nearby)],
          clauseTokens,
          rawPhrase: words.slice(Math.max(0, i - 1), Math.min(words.length, i + 4)).join(' '),
        });
      }
    }
  }

  return assertions;
}

function countOverlap(a: string[], b: string[]): number {
  let hits = 0;
  for (const x of a) {
    if (b.some((y) => tokensEquivalent(x, y))) hits += 1;
  }
  return hits;
}

function detectPolarityInversion(
  referenceText: string,
  learnerInput: string,
): { inverted: boolean; detail?: string } {
  const refAssertions = extractPolarAssertions(referenceText);
  const lrnAssertions = extractPolarAssertions(learnerInput);

  // 1. Check same-axis opposite-sign polar assertions sharing >= 1 anchor token,
  //    skipping cases where the learner assertion ALREADY matches a same-sign
  //    reference clause with equal or stronger clause/anchor alignment (prevents
  //    false positives on multi-clause contrasting propositions like S1 vs S2).
  for (const lrnA of lrnAssertions) {
    if (lrnA.axis === 'truth_negation') continue;

    let bestSameSignScore = 0;
    for (const refSame of refAssertions) {
      if (refSame.axis !== lrnA.axis || refSame.sign !== lrnA.sign) continue;
      const anchorHits = countOverlap(refSame.anchors, lrnA.anchors);
      if (anchorHits >= 1) {
        const clauseHits = countOverlap(refSame.clauseTokens, lrnA.clauseTokens);
        const score = anchorHits * 3 + clauseHits;
        if (score > bestSameSignScore) bestSameSignScore = score;
      }
    }

    for (const refA of refAssertions) {
      if (refA.axis !== lrnA.axis || refA.sign === lrnA.sign) continue;
      const sharedAnchors = refA.anchors.filter((ra) =>
        lrnA.anchors.some((la) => tokensEquivalent(ra, la)),
      );
      if (sharedAnchors.length >= 1) {
        const clauseHits = countOverlap(refA.clauseTokens, lrnA.clauseTokens);
        const oppScore = sharedAnchors.length * 3 + clauseHits;
        if (oppScore > bestSameSignScore) {
          return {
            inverted: true,
            detail: `Polarity reversal on "${sharedAnchors.join(', ')}" (${refA.axis}): reference states "${refA.rawPhrase}", learner stated "${lrnA.rawPhrase}".`,
          };
        }
      }
    }
  }

  // 2. Check standalone predicate negation mismatch (e.g., ref affirms X, learner negates X)
  const refHasStandaloneNeg = refAssertions.some((a) => a.axis === 'truth_negation');
  const lrnStandaloneNegs = lrnAssertions.filter((a) => a.axis === 'truth_negation');

  if (!refHasStandaloneNeg && lrnStandaloneNegs.length > 0) {
    const refTokens = extractContentTokens(referenceText);
    for (const neg of lrnStandaloneNegs) {
      const overlap = neg.anchors.filter((na) =>
        refTokens.some((rt) => tokensEquivalent(na, rt)),
      );
      if (overlap.length >= 2) {
        return {
          inverted: true,
          detail: `Negation inversion on "${overlap.join(', ')}": learner negated "${neg.rawPhrase}" contrary to the verified reference.`,
        };
      }
    }
  }

  // 3. Reverse: reference has explicit standalone negation (e.g. "without X"), learner affirms X without negation
  if (refHasStandaloneNeg && lrnStandaloneNegs.length === 0) {
    const refNegs = refAssertions.filter((a) => a.axis === 'truth_negation');
    const lrnTokens = extractContentTokens(learnerInput);
    for (const refNeg of refNegs) {
      const overlap = refNeg.anchors.filter((na) =>
        lrnTokens.some((lt) => tokensEquivalent(na, lt)),
      );
      if (overlap.length >= 2) {
        return {
          inverted: true,
          detail: `Negation omission on "${overlap.join(', ')}": reference explicitly negates "${refNeg.rawPhrase}", but learner affirmed it.`,
        };
      }
    }
  }

  return { inverted: false };
}

export function gradeConceptualRubric(input: {
  learnerInput: string;
  referenceText: string;
  conceptTitle?: string;
  rubricElements?: string[];
}): ConceptualRubricResult {
  const learnerTokens = extractContentTokens(input.learnerInput);
  const elements =
    input.rubricElements && input.rubricElements.length > 0
      ? input.rubricElements.map((e) => e.trim()).filter(Boolean)
      : splitIntoClauses(input.referenceText);

  if (learnerTokens.length === 0) {
    return {
      matchedElements: [],
      missingElements: elements,
      polarityInversion: false,
      coverageRatio: 0,
      verdict: 'miss',
    };
  }

  // Always check polarity inversion FIRST
  const polarity = detectPolarityInversion(input.referenceText, input.learnerInput);

  const matchedElements: string[] = [];
  const missingElements: string[] = [];

  for (const el of elements) {
    const elTokens = extractContentTokens(el);
    if (elTokens.length === 0) continue;

    let hitCount = 0;
    for (const et of elTokens) {
      if (learnerTokens.some((lt) => tokensEquivalent(et, lt))) {
        hitCount += 1;
      }
    }

    const ratio = hitCount / elTokens.length;
    const isMatched =
      (elTokens.length === 1 && hitCount === 1) ||
      (elTokens.length === 2 && hitCount >= 1) ||
      ratio >= 0.5;

    if (isMatched) {
      matchedElements.push(el);
    } else {
      missingElements.push(el);
    }
  }

  const totalChecked = matchedElements.length + missingElements.length;
  const coverageRatio = totalChecked > 0 ? matchedElements.length / totalChecked : 0;

  if (polarity.inverted) {
    return {
      matchedElements: [],
      missingElements: elements,
      polarityInversion: true,
      polarityDetail: polarity.detail,
      coverageRatio: 0,
      verdict: 'miss',
    };
  }

  let verdict: DeterministicVerdict;
  if (coverageRatio >= 0.66) {
    verdict = 'pass';
  } else if (coverageRatio >= 0.33 || matchedElements.length >= 1) {
    // For single-element short references, check finer token coverage to distinguish partial vs pass
    if (totalChecked === 1 && matchedElements.length === 1) {
      verdict = 'pass';
    } else {
      verdict = 'partial';
    }
  } else {
    // Fallback check against conceptTitle only if reference was empty
    verdict = 'miss';
  }

  return {
    matchedElements,
    missingElements,
    polarityInversion: false,
    coverageRatio,
    verdict,
  };
}

// ============================================================================
// 4. Unified Neuro-Symbolic Entry Point
// ============================================================================

export function gradeLearnerTurnDeterministically(
  input: GradeLearnerTurnInput,
): NeuroSymbolicGradeResult {
  const hint = input.domainHint;

  // Explicit strategy routing
  if (hint === 'math' || hint === 'math_symbolic') {
    const mathRes = verifyMathExpression(input.learnerInput, input.referenceText);
    return {
      strategy: 'math_symbolic',
      verifiedDeterministically: mathRes.verifiedDeterministically,
      verdict: mathRes.verdict,
      confidence: mathRes.confidence,
      matchedElements: mathRes.matchedElements,
      missingElements: mathRes.missingElements,
      polarityInversion: false,
      diagnosticSummary: mathRes.diagnosticSummary,
    };
  }

  if (hint === 'code') {
    const codeRes = verifyCodeAnswer({
      learnerInput: input.learnerInput,
      referenceText: input.referenceText,
      language: input.codeLanguage,
      expectedOutput: input.expectedOutput,
      testAssertions: input.testAssertions,
      requiredTokens: input.requiredCodeTokens,
      runCodeFn: input.runCodeFn,
    });
    return {
      strategy: 'code',
      verifiedDeterministically: codeRes.verifiedDeterministically,
      verdict: codeRes.verdict,
      confidence: codeRes.confidence,
      matchedElements: codeRes.matchedElements,
      missingElements: codeRes.missingElements,
      polarityInversion: false,
      diagnosticSummary: codeRes.diagnosticSummary,
    };
  }

  if (hint !== 'conceptual' && hint !== 'conceptual_rubric') {
    // Auto-detect 1: Code execution / output checks
    const codeCandidate = verifyCodeAnswer({
      learnerInput: input.learnerInput,
      referenceText: input.referenceText,
      language: input.codeLanguage,
      expectedOutput: input.expectedOutput,
      testAssertions: input.testAssertions,
      requiredTokens: input.requiredCodeTokens,
      runCodeFn: input.runCodeFn,
    });
    if (codeCandidate.applicable) {
      return {
        strategy: 'code',
        verifiedDeterministically: codeCandidate.verifiedDeterministically,
        verdict: codeCandidate.verdict,
        confidence: codeCandidate.confidence,
        matchedElements: codeCandidate.matchedElements,
        missingElements: codeCandidate.missingElements,
        polarityInversion: false,
        diagnosticSummary: codeCandidate.diagnosticSummary,
      };
    }

    // Auto-detect 2: Symbolic / numeric math checks
    const mathCandidate = verifyMathExpression(input.learnerInput, input.referenceText);
    if (mathCandidate.applicable) {
      return {
        strategy: 'math_symbolic',
        verifiedDeterministically: mathCandidate.verifiedDeterministically,
        verdict: mathCandidate.verdict,
        confidence: mathCandidate.confidence,
        matchedElements: mathCandidate.matchedElements,
        missingElements: mathCandidate.missingElements,
        polarityInversion: false,
        diagnosticSummary: mathCandidate.diagnosticSummary,
      };
    }
  }

  // Default / Auto-detect 3: Structured conceptual rubric with polarity inversion guard
  const rubric = gradeConceptualRubric({
    learnerInput: input.learnerInput,
    referenceText: input.referenceText,
    conceptTitle: input.conceptTitle,
    rubricElements: input.rubricElements,
  });

  if (rubric.polarityInversion) {
    return {
      strategy: 'conceptual_rubric',
      verifiedDeterministically: true,
      verdict: 'miss',
      confidence: 0.94,
      matchedElements: rubric.matchedElements,
      missingElements: rubric.missingElements,
      polarityInversion: true,
      diagnosticSummary:
        rubric.polarityDetail ??
        'Detected causal/factual polarity reversal relative to the verified source.',
    };
  }

  const trimmedInput = input.learnerInput.trim();
  if (!trimmedInput) {
    return {
      strategy: 'conceptual_rubric',
      verifiedDeterministically: true,
      verdict: 'miss',
      confidence: 0.95,
      matchedElements: [],
      missingElements: rubric.missingElements,
      polarityInversion: false,
      diagnosticSummary: 'Learner response is empty.',
    };
  }

  const coveragePct = Math.round(rubric.coverageRatio * 100);
  const diagnosticSummary =
    rubric.verdict === 'pass'
      ? `Conceptual rubric coverage ${coveragePct}% (${rubric.matchedElements.length}/${rubric.matchedElements.length + rubric.missingElements.length} elements matched; no polarity inversion).`
      : rubric.verdict === 'partial'
        ? `Partial rubric coverage ${coveragePct}% (${rubric.matchedElements.length}/${rubric.matchedElements.length + rubric.missingElements.length} elements matched). Missing: ${rubric.missingElements.join('; ')}.`
        : `Low rubric coverage ${coveragePct}% (0/${rubric.missingElements.length} key elements matched).`;

  return {
    strategy: 'conceptual_rubric',
    verifiedDeterministically: false,
    verdict: rubric.verdict,
    confidence: rubric.verdict === 'pass' ? 0.72 : rubric.verdict === 'partial' ? 0.65 : 0.7,
    matchedElements: rubric.matchedElements,
    missingElements: rubric.missingElements,
    polarityInversion: false,
    diagnosticSummary,
  };
}
