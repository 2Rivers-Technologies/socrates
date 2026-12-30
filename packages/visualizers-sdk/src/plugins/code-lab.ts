/**
 * @socrates/visualizers-sdk — Tier 1 Zero-Install Sandboxed Code Lab.
 *
 * Provides:
 *  1. `createCodeLabSrcdoc(nonce, theme)` — Carbon #3 nonce-CSP sandboxed iframe
 *     harness with inline Blob Web Worker JS execution (hard `worker.terminate()`
 *     on infinite loops), Pyodide / Clang-WASM pre-cached bundle hooks, plus
 *     built-in 100% offline Python, C/C++, and SQL evaluators.
 *  2. `evaluateSandboxedCode(request)` — deterministic multi-language runner,
 *     test-case grader, prediction checker (`predictionMatched`), timeout guard,
 *     and Socratic compiler/runtime coaching hint generator (never handing over
 *     the full answer).
 */
import type { CodeLanguage, CodeRunResult, CodeTestCase } from '@socrates/contracts';
import { buildSandboxedSrcdoc } from '../nonce-csp.js';

export const CODE_LAB_PLUGIN_ID = 'code-lab' as const;

export type CodeLabTheme = 'light' | 'dark';

export interface CodeLabExerciseDefinition {
  title: string;
  language: CodeLanguage;
  starterCode: string;
  prompt?: string;
  requirePrediction?: boolean;
  testCases?: CodeTestCase[];
}

export interface EvaluateSandboxedCodeRequest {
  language: CodeLanguage;
  code: string;
  stdin?: string;
  predictedOutput?: string;
  testCases?: CodeTestCase[];
  timeoutMs?: number;
}

interface EvalOutcome {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Self-contained offline Python subset interpreter.
 * Supports: variables, arithmetic (+, -, *, /, //, %, **), comparisons,
 * boolean ops (and, or, not, in), lists, dicts, indexing, f-strings,
 * if/elif/else, for (with range/list/str), while, break/continue,
 * def/return, and built-ins (print, len, sum, min, max, abs, int, float,
 * str, list, range, input).
 */
function runPythonSubset(code: string, stdinText: string, maxSteps: number): EvalOutcome {
  const stdoutLines: string[] = [];
  const stdinLines = (stdinText || '').split(/\r?\n/);
  let stdinIdx = 0;
  let steps = 0;

  function tick(): void {
    steps += 1;
    if (steps > maxSteps) {
      throw new Error('__TIMEOUT__');
    }
  }

  class ReturnSignal {
    value: any;
    constructor(value: any) {
      this.value = value;
    }
  }
  class BreakSignal {}
  class ContinueSignal {}

  interface PyFunc {
    params: string[];
    body: Stmt[];
    closure: Record<string, any>;
  }

  interface Stmt {
    lineNo: number;
    indent: number;
    text: string;
    children?: Stmt[];
    elseBody?: Stmt[];
    elifBranches?: Array<{ cond: string; body: Stmt[] }>;
  }

  const rawLines = code.replace(/\r\n/g, '\n').split('\n');
  const flatLines: Array<{ lineNo: number; indent: number; text: string }> = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    flatLines.push({ lineNo: i + 1, indent, text: trimmed });
  }

  function parseBlock(startIdx: number, baseIndent: number): { stmts: Stmt[]; nextIdx: number } {
    const stmts: Stmt[] = [];
    let idx = startIdx;
    while (idx < flatLines.length) {
      const line = flatLines[idx];
      if (line.indent < baseIndent) break;
      if (line.indent > baseIndent) {
        throw new Error(`IndentationError on line ${line.lineNo}: unexpected indent`);
      }
      if (line.text.startsWith('elif ') || line.text === 'else:') {
        break;
      }
      const stmt: Stmt = { lineNo: line.lineNo, indent: line.indent, text: line.text };
      if (line.text.endsWith(':')) {
        idx += 1;
        if (idx >= flatLines.length || flatLines[idx].indent <= baseIndent) {
          throw new Error(`IndentationError on line ${line.lineNo}: expected an indented block`);
        }
        const childBlock = parseBlock(idx, flatLines[idx].indent);
        stmt.children = childBlock.stmts;
        idx = childBlock.nextIdx;

        if (line.text.startsWith('if ')) {
          stmt.elifBranches = [];
          while (idx < flatLines.length && flatLines[idx].indent === baseIndent) {
            const nextTxt = flatLines[idx].text;
            if (nextTxt.startsWith('elif ') && nextTxt.endsWith(':')) {
              const cond = nextTxt.slice(5, -1).trim();
              idx += 1;
              const eb = parseBlock(idx, flatLines[idx].indent);
              stmt.elifBranches.push({ cond, body: eb.stmts });
              idx = eb.nextIdx;
            } else if (nextTxt === 'else:') {
              idx += 1;
              const eb = parseBlock(idx, flatLines[idx].indent);
              stmt.elseBody = eb.stmts;
              idx = eb.nextIdx;
              break;
            } else {
              break;
            }
          }
        }
      } else {
        idx += 1;
      }
      stmts.push(stmt);
    }
    return { stmts, nextIdx: idx };
  }

  function splitTopLevel(expr: string, sep: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let quote: string | null = null;
    let cur = '';
    for (let i = 0; i < expr.length; i += 1) {
      const ch = expr[i];
      if (quote) {
        cur += ch;
        if (ch === '\\' && i + 1 < expr.length) {
          cur += expr[i + 1];
          i += 1;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
      if (depth === 0 && expr.slice(i, i + sep.length) === sep) {
        parts.push(cur.trim());
        cur = '';
        i += sep.length - 1;
      } else {
        cur += ch;
      }
    }
    if (cur.trim().length > 0) parts.push(cur.trim());
    return parts;
  }

  function pyFormat(val: any): string {
    if (val === null || val === undefined) return 'None';
    if (typeof val === 'boolean') return val ? 'True' : 'False';
    if (Array.isArray(val)) return '[' + val.map((x) => (typeof x === 'string' ? `'${x}'` : pyFormat(x))).join(', ') + ']';
    if (typeof val === 'object') {
      const entries = Object.keys(val).map((k) => `'${k}': ${typeof val[k] === 'string' ? `'${val[k]}'` : pyFormat(val[k])}`);
      return '{' + entries.join(', ') + '}';
    }
    return String(val);
  }

  function evalExpr(rawExpr: string, env: Record<string, any>, lineNo: number): any {
    const expr = rawExpr.trim();
    if (!expr) return undefined;

    // Ternary: a if cond else b
    // Handle logical operators at top level: or, and
    const orParts = splitTopLevelWord(expr, 'or');
    if (orParts.length > 1) {
      for (const p of orParts) {
        const v = evalExpr(p, env, lineNo);
        if (isTruthy(v)) return v;
      }
      return evalExpr(orParts[orParts.length - 1], env, lineNo);
    }
    const andParts = splitTopLevelWord(expr, 'and');
    if (andParts.length > 1) {
      let last: any = true;
      for (const p of andParts) {
        last = evalExpr(p, env, lineNo);
        if (!isTruthy(last)) return last;
      }
      return last;
    }
    if (expr.startsWith('not ')) {
      return !isTruthy(evalExpr(expr.slice(4), env, lineNo));
    }

    // Comparisons
    const cmpOps = ['==', '!=', '<=', '>=', '<', '>', ' not in ', ' in '];
    for (const op of cmpOps) {
      const idx = findTopLevelOp(expr, op);
      if (idx !== -1) {
        const left = evalExpr(expr.slice(0, idx), env, lineNo);
        const right = evalExpr(expr.slice(idx + op.length), env, lineNo);
        if (op === '==') return left === right;
        if (op === '!=') return left !== right;
        if (op === '<=') return left <= right;
        if (op === '>=') return left >= right;
        if (op === '<') return left < right;
        if (op === '>') return left > right;
        if (op === ' in ') return Array.isArray(right) || typeof right === 'string' ? right.includes(left) : left in right;
        if (op === ' not in ') return Array.isArray(right) || typeof right === 'string' ? !right.includes(left) : !(left in right);
      }
    }

    // Addition / Subtraction
    for (let i = expr.length - 1; i >= 0; i -= 1) {
      const ch = expr[i];
      if ((ch === '+' || ch === '-') && i > 0 && isTopLevelAt(expr, i)) {
        const prev = expr.slice(0, i).trim();
        const prevChar = prev[prev.length - 1];
        if (prevChar && !'+-*/%(=,[{:'.includes(prevChar)) {
          const l = evalExpr(prev, env, lineNo);
          const r = evalExpr(expr.slice(i + 1), env, lineNo);
          if (ch === '+') return Array.isArray(l) && Array.isArray(r) ? l.concat(r) : l + r;
          return l - r;
        }
      }
    }

    // Multiplication / Division / FloorDiv / Modulo
    for (let i = expr.length - 1; i >= 0; i -= 1) {
      if (!isTopLevelAt(expr, i)) continue;
      if (expr.slice(i - 1, i + 1) === '//') {
        const l = evalExpr(expr.slice(0, i - 1), env, lineNo);
        const r = evalExpr(expr.slice(i + 1), env, lineNo);
        if (r === 0) throw new Error(`ZeroDivisionError on line ${lineNo}: integer division by zero`);
        return Math.floor(l / r);
      }
      const ch = expr[i];
      if ((ch === '*' && expr[i - 1] !== '*' && expr[i + 1] !== '*') || (ch === '/' && expr[i - 1] !== '/' && expr[i + 1] !== '/') || ch === '%') {
        const l = evalExpr(expr.slice(0, i), env, lineNo);
        const r = evalExpr(expr.slice(i + 1), env, lineNo);
        if (ch === '*') {
          if (typeof l === 'string' && typeof r === 'number') return l.repeat(Math.max(0, r));
          return l * r;
        }
        if (r === 0) throw new Error(`ZeroDivisionError on line ${lineNo}: division by zero`);
        if (ch === '/') return l / r;
        return ((l % r) + r) % r;
      }
    }

    // Power **
    const powIdx = findTopLevelOp(expr, '**');
    if (powIdx !== -1) {
      return Math.pow(evalExpr(expr.slice(0, powIdx), env, lineNo), evalExpr(expr.slice(powIdx + 2), env, lineNo));
    }

    // Unary minus
    if (expr.startsWith('-')) {
      return -evalExpr(expr.slice(1), env, lineNo);
    }

    // Parenthesized expression
    if (expr.startsWith('(') && expr.endsWith(')') && matchingBracket(expr, 0) === expr.length - 1) {
      return evalExpr(expr.slice(1, -1), env, lineNo);
    }

    // List literal
    if (expr.startsWith('[') && expr.endsWith(']') && matchingBracket(expr, 0) === expr.length - 1) {
      const inner = expr.slice(1, -1).trim();
      if (!inner) return [];
      return splitTopLevel(inner, ',').map((p) => evalExpr(p, env, lineNo));
    }

    // Dict literal
    if (expr.startsWith('{') && expr.endsWith('}') && matchingBracket(expr, 0) === expr.length - 1) {
      const inner = expr.slice(1, -1).trim();
      const obj: Record<string, any> = {};
      if (!inner) return obj;
      for (const pair of splitTopLevel(inner, ',')) {
        const kv = splitTopLevel(pair, ':');
        if (kv.length !== 2) throw new Error(`SyntaxError on line ${lineNo}: invalid dict entry`);
        obj[String(evalExpr(kv[0], env, lineNo))] = evalExpr(kv[1], env, lineNo);
      }
      return obj;
    }

    // f-string
    if ((expr.startsWith('f"') && expr.endsWith('"')) || (expr.startsWith("f'") && expr.endsWith("'"))) {
      const inner = expr.slice(2, -1);
      return inner.replace(/\{([^}]+)\}/g, (_m, codePart) => pyFormat(evalExpr(codePart, env, lineNo)));
    }

    // String literal
    if ((expr.startsWith('"') && expr.endsWith('"')) || (expr.startsWith("'") && expr.endsWith("'"))) {
      return expr.slice(1, -1).replace(/\\n/g, '\n').replace(/\\t/g, '\t');
    }

    // Number literal
    if (/^\d+(\.\d+)?$/.test(expr)) {
      return Number(expr);
    }
    if (expr === 'True') return true;
    if (expr === 'False') return false;
    if (expr === 'None') return null;

    // Indexing: target[idx]
    if (expr.endsWith(']')) {
      const openIdx = findMatchingOpenBracket(expr, expr.length - 1, '[', ']');
      if (openIdx > 0) {
        const target = evalExpr(expr.slice(0, openIdx), env, lineNo);
        const key = evalExpr(expr.slice(openIdx + 1, -1), env, lineNo);
        if (Array.isArray(target) && typeof key === 'number') {
          return key < 0 ? target[target.length + key] : target[key];
        }
        return target[key];
      }
    }

    // Function or method call: callee(args)
    if (expr.endsWith(')')) {
      const openIdx = findMatchingOpenBracket(expr, expr.length - 1, '(', ')');
      if (openIdx > 0) {
        const calleeExpr = expr.slice(0, openIdx).trim();
        const argStr = expr.slice(openIdx + 1, -1).trim();
        const args = argStr ? splitTopLevel(argStr, ',').map((a) => evalExpr(a, env, lineNo)) : [];

        // Method call obj.method(args)
        const dotIdx = calleeExpr.lastIndexOf('.');
        if (dotIdx !== -1) {
          const obj = evalExpr(calleeExpr.slice(0, dotIdx), env, lineNo);
          const method = calleeExpr.slice(dotIdx + 1).trim();
          if (Array.isArray(obj) && method === 'append') {
            obj.push(args[0]);
            return null;
          }
          if (typeof obj === 'string' && method === 'upper') return obj.toUpperCase();
          if (typeof obj === 'string' && method === 'lower') return obj.toLowerCase();
          if (typeof obj === 'string' && method === 'strip') return obj.trim();
          if (typeof obj === 'string' && method === 'split') return obj.split(args[0] ?? /\s+/);
        }

        return callFunction(calleeExpr, args, env, lineNo);
      }
    }

    // Variable lookup
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(expr)) {
      if (expr in env) return env[expr];
      throw new Error(`NameError on line ${lineNo}: name '${expr}' is not defined`);
    }

    throw new Error(`SyntaxError on line ${lineNo}: cannot parse expression '${expr}'`);
  }

  function isTruthy(val: any): boolean {
    if (Array.isArray(val)) return val.length > 0;
    if (val && typeof val === 'object') return Object.keys(val).length > 0;
    return Boolean(val);
  }

  function isTopLevelAt(expr: string, targetIdx: number): boolean {
    let depth = 0;
    let quote: string | null = null;
    for (let i = 0; i < targetIdx; i += 1) {
      const ch = expr[i];
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    }
    return depth === 0 && quote === null;
  }

  function findTopLevelOp(expr: string, op: string): number {
    let depth = 0;
    let quote: string | null = null;
    for (let i = 0; i <= expr.length - op.length; i += 1) {
      const ch = expr[i];
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
      if (depth === 0 && expr.slice(i, i + op.length) === op) return i;
    }
    return -1;
  }

  function splitTopLevelWord(expr: string, word: string): string[] {
    const token = ` ${word} `;
    const parts: string[] = [];
    let last = 0;
    let depth = 0;
    let quote: string | null = null;
    for (let i = 0; i <= expr.length - token.length; i += 1) {
      const ch = expr[i];
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth += 1;
      else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
      if (depth === 0 && expr.slice(i, i + token.length) === token) {
        parts.push(expr.slice(last, i).trim());
        last = i + token.length;
        i += token.length - 1;
      }
    }
    if (parts.length === 0) return [expr];
    parts.push(expr.slice(last).trim());
    return parts;
  }

  function matchingBracket(expr: string, openIdx: number): number {
    const open = expr[openIdx];
    const close = open === '(' ? ')' : open === '[' ? ']' : '}';
    let depth = 0;
    let quote: string | null = null;
    for (let i = openIdx; i < expr.length; i += 1) {
      const ch = expr[i];
      if (quote) {
        if (ch === '\\') i += 1;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function findMatchingOpenBracket(expr: string, closeIdx: number, open: string, close: string): number {
    let depth = 0;
    let quote: string | null = null;
    for (let i = closeIdx; i >= 0; i -= 1) {
      const ch = expr[i];
      if (quote) {
        if (ch === quote && expr[i - 1] !== '\\') quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === close) depth += 1;
      else if (ch === open) {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function callFunction(name: string, args: any[], env: Record<string, any>, lineNo: number): any {
    if (name === 'print') {
      stdoutLines.push(args.map((a) => (typeof a === 'string' ? a : pyFormat(a))).join(' '));
      return null;
    }
    if (name === 'len') return args[0]?.length ?? Object.keys(args[0] || {}).length;
    if (name === 'sum') return (args[0] as number[]).reduce((acc, x) => acc + x, 0);
    if (name === 'min') return args.length === 1 && Array.isArray(args[0]) ? Math.min(...args[0]) : Math.min(...args);
    if (name === 'max') return args.length === 1 && Array.isArray(args[0]) ? Math.max(...args[0]) : Math.max(...args);
    if (name === 'abs') return Math.abs(args[0]);
    if (name === 'int') return parseInt(String(args[0]), 10);
    if (name === 'float') return parseFloat(String(args[0]));
    if (name === 'str') return pyFormat(args[0]);
    if (name === 'list') return Array.isArray(args[0]) ? [...args[0]] : Array.from(String(args[0] ?? ''));
    if (name === 'input') {
      const line = stdinLines[stdinIdx] ?? '';
      stdinIdx += 1;
      return line;
    }
    if (name === 'range') {
      let start = 0;
      let stop = 0;
      let step = 1;
      if (args.length === 1) stop = Number(args[0]);
      else if (args.length === 2) {
        start = Number(args[0]);
        stop = Number(args[1]);
      } else if (args.length >= 3) {
        start = Number(args[0]);
        stop = Number(args[1]);
        step = Number(args[2]);
      }
      const out: number[] = [];
      if (step > 0) for (let i = start; i < stop; i += step) out.push(i);
      else if (step < 0) for (let i = start; i > stop; i += step) out.push(i);
      return out;
    }

    const fn = env[name] as PyFunc | undefined;
    if (fn && typeof fn === 'object' && Array.isArray(fn.params)) {
      const localEnv: Record<string, any> = Object.assign(Object.create(fn.closure), {});
      for (let i = 0; i < fn.params.length; i += 1) {
        localEnv[fn.params[i]] = args[i];
      }
      try {
        execBlock(fn.body, localEnv);
      } catch (err) {
        if (err instanceof ReturnSignal) return err.value;
        throw err;
      }
      return null;
    }

    throw new Error(`NameError on line ${lineNo}: name '${name}' is not defined`);
  }

  function execBlock(stmts: Stmt[], env: Record<string, any>): void {
    for (const stmt of stmts) {
      tick();
      const t = stmt.text;
      if (t === 'pass') continue;
      if (t === 'break') throw new BreakSignal();
      if (t === 'continue') throw new ContinueSignal();
      if (t === 'return' || t.startsWith('return ')) {
        const val = t === 'return' ? null : evalExpr(t.slice(7), env, stmt.lineNo);
        throw new ReturnSignal(val);
      }
      if (t.startsWith('def ') && t.endsWith(':')) {
        const m = /^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*:$/.exec(t);
        if (!m) throw new Error(`SyntaxError on line ${stmt.lineNo}: invalid function definition`);
        const params = m[2].trim() ? m[2].split(',').map((p) => p.trim()) : [];
        env[m[1]] = { params, body: stmt.children || [], closure: env } as PyFunc;
        continue;
      }
      if (t.startsWith('if ') && t.endsWith(':')) {
        const cond = t.slice(3, -1).trim();
        if (isTruthy(evalExpr(cond, env, stmt.lineNo))) {
          execBlock(stmt.children || [], env);
        } else {
          let ran = false;
          for (const br of stmt.elifBranches || []) {
            if (isTruthy(evalExpr(br.cond, env, stmt.lineNo))) {
              execBlock(br.body, env);
              ran = true;
              break;
            }
          }
          if (!ran && stmt.elseBody) {
            execBlock(stmt.elseBody, env);
          }
        }
        continue;
      }
      if (t.startsWith('for ') && t.endsWith(':')) {
        const m = /^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+(.+):$/.exec(t);
        if (!m) throw new Error(`SyntaxError on line ${stmt.lineNo}: invalid for loop`);
        const iter = evalExpr(m[2], env, stmt.lineNo);
        for (const item of iter) {
          tick();
          env[m[1]] = item;
          try {
            execBlock(stmt.children || [], env);
          } catch (err) {
            if (err instanceof BreakSignal) break;
            if (err instanceof ContinueSignal) continue;
            throw err;
          }
        }
        continue;
      }
      if (t.startsWith('while ') && t.endsWith(':')) {
        const cond = t.slice(6, -1).trim();
        while (isTruthy(evalExpr(cond, env, stmt.lineNo))) {
          tick();
          try {
            execBlock(stmt.children || [], env);
          } catch (err) {
            if (err instanceof BreakSignal) break;
            if (err instanceof ContinueSignal) continue;
            throw err;
          }
        }
        continue;
      }

      // Augmented assignment
      const augMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(\+=|-=|\*=|\/=)\s*(.+)$/.exec(t);
      if (augMatch) {
        const name = augMatch[1];
        const op = augMatch[2];
        const rhs = evalExpr(augMatch[3], env, stmt.lineNo);
        if (!(name in env)) throw new Error(`NameError on line ${stmt.lineNo}: name '${name}' is not defined`);
        if (op === '+=') env[name] += rhs;
        else if (op === '-=') env[name] -= rhs;
        else if (op === '*=') env[name] *= rhs;
        else if (op === '/=') env[name] /= rhs;
        continue;
      }

      // Assignment
      const eqIdx = findTopLevelOp(t, '=');
      if (eqIdx !== -1 && t[eqIdx + 1] !== '=' && t[eqIdx - 1] !== '!' && t[eqIdx - 1] !== '<' && t[eqIdx - 1] !== '>') {
        const lhs = t.slice(0, eqIdx).trim();
        const rhs = evalExpr(t.slice(eqIdx + 1), env, stmt.lineNo);
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(lhs)) {
          env[lhs] = rhs;
          continue;
        }
      }

      // Expression statement
      evalExpr(t, env, stmt.lineNo);
    }
  }

  try {
    const parsed = parseBlock(0, flatLines[0]?.indent ?? 0);
    const globalEnv: Record<string, any> = {};
    execBlock(parsed.stmts, globalEnv);
    return {
      ok: true,
      exitCode: 0,
      stdout: stdoutLines.join('\n'),
      stderr: '',
      timedOut: false,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const timedOut = msg === '__TIMEOUT__';
    return {
      ok: false,
      exitCode: timedOut ? 124 : 1,
      stdout: stdoutLines.join('\n'),
      stderr: timedOut ? 'TimeoutError: execution exceeded time limit (possible infinite loop)' : msg,
      timedOut,
    };
  }
}

/**
 * Self-contained offline C / C++ subset evaluator with compiler diagnostics.
 * Checks braces, parens, semicolons, undeclared variables, and evaluates
 * main(), helper functions, int/float/double/char*, for/while/if, and printf.
 */
function runCSubset(code: string, _stdinText: string, maxSteps: number): EvalOutcome {
  const stdoutBuf: string[] = [];
  let steps = 0;

  function tick(): void {
    steps += 1;
    if (steps > maxSteps) throw new Error('__TIMEOUT__');
  }

  // Strip comments while preserving line numbers
  const noComments = code
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '');

  const lines = noComments.split(/\r?\n/);

  // Basic bracket/brace balance check
  let braceDepth = 0;
  let parenDepth = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let inStr = false;
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j];
      if (ch === '"' && line[j - 1] !== '\\') inStr = !inStr;
      if (inStr) continue;
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth -= 1;
      else if (ch === '(') parenDepth += 1;
      else if (ch === ')') parenDepth -= 1;
      if (braceDepth < 0) {
        return {
          ok: false,
          exitCode: 1,
          stdout: '',
          stderr: `error: line ${i + 1}: unexpected '}' without matching '{'`,
          timedOut: false,
        };
      }
    }
  }
  if (braceDepth !== 0) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `error: unmatched '{' — expected '}' before end of input`,
      timedOut: false,
    };
  }
  if (parenDepth !== 0) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `error: unmatched '(' or ')' in expression`,
      timedOut: false,
    };
  }

  // Semicolon check on non-preprocessor, non-block lines
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('using ')) {
      if (!trimmed.endsWith(';')) {
        return { ok: false, exitCode: 1, stdout: '', stderr: `error: line ${i + 1}: expected ';' after namespace directive`, timedOut: false };
      }
      continue;
    }
    if (trimmed === '{' || trimmed === '}' || trimmed.endsWith('{') || trimmed.endsWith('}') || trimmed.endsWith(';')) {
      continue;
    }
    if (/^(if|else|for|while)\b/.test(trimmed)) continue;
    if (/^(int|float|double|void|char\*?)\s+[A-Za-z_]\w*\s*\([^)]*\)$/.test(trimmed)) continue;
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `error: line ${i + 1}: expected ';' after '${trimmed}'`,
      timedOut: false,
    };
  }

  // Extract functions
  const cleanBody = lines
    .filter((l) => !l.trim().startsWith('#') && !l.trim().startsWith('using '))
    .join('\n');

  interface CFunc {
    name: string;
    params: string[];
    body: string;
  }
  const funcs: Record<string, CFunc> = {};
  const fnRe = /(?:int|float|double|void|const\s+char\*|char\*)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = fnRe.exec(cleanBody)) !== null) {
    const name = match[1];
    const paramRaw = match[2].trim();
    const params = paramRaw && paramRaw !== 'void'
      ? paramRaw.split(',').map((p) => p.trim().split(/\s+/).pop()!.replace(/^\*/, ''))
      : [];
    const bodyStart = match.index + match[0].length;
    let depth = 1;
    let pos = bodyStart;
    while (pos < cleanBody.length && depth > 0) {
      if (cleanBody[pos] === '{') depth += 1;
      else if (cleanBody[pos] === '}') depth -= 1;
      pos += 1;
    }
    funcs[name] = { name, params, body: cleanBody.slice(bodyStart, pos - 1) };
  }

  if (!funcs.main) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: `error: undefined reference to 'main'`,
      timedOut: false,
    };
  }

  class CReturn {
    value: any;
    constructor(value: any) {
      this.value = value;
    }
  }

  function splitArgs(argStr: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let inStr = false;
    let cur = '';
    for (let i = 0; i < argStr.length; i += 1) {
      const ch = argStr[i];
      if (ch === '"' && argStr[i - 1] !== '\\') inStr = !inStr;
      if (!inStr) {
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        else if (ch === ',' && depth === 0) {
          out.push(cur.trim());
          cur = '';
          continue;
        }
      }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  const RESTRICTED_C_IDENTS = new Set<string>([
    'constructor',
    '__proto__',
    'prototype',
    'process',
    'globalThis',
    'global',
    'Function',
    'eval',
    'window',
    'document',
    'require',
    'self',
    'Reflect',
    'Proxy',
  ]);

  const SAFE_C_MATH: Record<string, (...args: number[]) => number> = {
    abs: (x: number) => Math.abs(x),
    fabs: (x: number) => Math.abs(x),
    sqrt: (x: number) => Math.sqrt(x),
    pow: (x: number, y: number) => Math.pow(x, y),
    floor: (x: number) => Math.floor(x),
    ceil: (x: number) => Math.ceil(x),
    min: (x: number, y: number) => Math.min(x, y),
    max: (x: number, y: number) => Math.max(x, y),
    round: (x: number) => Math.round(x),
  };

  interface CToken {
    kind: 'num' | 'str' | 'char' | 'bool' | 'ident' | 'op' | 'punct';
    value: string;
    numValue?: number;
  }

  function decodeCEscape(src: string, idx: number): { ch: string; nextIdx: number } {
    if (idx >= src.length) return { ch: '', nextIdx: idx };
    const esc = src[idx];
    if (esc === 'n') return { ch: '\n', nextIdx: idx + 1 };
    if (esc === 't') return { ch: '\t', nextIdx: idx + 1 };
    if (esc === 'r') return { ch: '\r', nextIdx: idx + 1 };
    if (esc === '0') return { ch: '\0', nextIdx: idx + 1 };
    if (esc === '\\') return { ch: '\\', nextIdx: idx + 1 };
    if (esc === '"') return { ch: '"', nextIdx: idx + 1 };
    if (esc === "'") return { ch: "'", nextIdx: idx + 1 };
    if (esc === 'x' && idx + 2 < src.length && /^[0-9a-fA-F]{2}$/.test(src.slice(idx + 1, idx + 3))) {
      return { ch: String.fromCharCode(parseInt(src.slice(idx + 1, idx + 3), 16)), nextIdx: idx + 3 };
    }
    return { ch: esc, nextIdx: idx + 1 };
  }

  function tokenizeCExpr(source: string): CToken[] {
    const tokens: CToken[] = [];
    let i = 0;
    const n = source.length;
    while (i < n) {
      const ch = source[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (ch === '.') {
        if (i + 1 < n && /\d/.test(source[i + 1])) {
          const start = i;
          i += 1;
          while (i < n && /\d/.test(source[i])) i += 1;
          if (i < n && (source[i] === 'e' || source[i] === 'E')) {
            i += 1;
            if (i < n && (source[i] === '+' || source[i] === '-')) i += 1;
            while (i < n && /\d/.test(source[i])) i += 1;
          }
          const numStr = source.slice(start, i);
          if (i < n && /[fFlL]/.test(source[i])) i += 1;
          const val = Number(numStr);
          if (!Number.isFinite(val)) throw new Error(`error: invalid numeric literal '${numStr}'`);
          tokens.push({ kind: 'num', value: numStr, numValue: val });
          continue;
        }
        throw new Error('Sandbox violation: property access is not permitted in C expression');
      }
      if (/\d/.test(ch)) {
        const start = i;
        if (ch === '0' && i + 1 < n && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
          i += 2;
          while (i < n && /[0-9a-fA-F]/.test(source[i])) i += 1;
          const rawHex = source.slice(start, i);
          if (i < n && /[uUlL]/.test(source[i])) i += 1;
          tokens.push({ kind: 'num', value: rawHex, numValue: parseInt(rawHex, 16) });
          continue;
        }
        while (i < n && /\d/.test(source[i])) i += 1;
        if (i < n && source[i] === '.') {
          i += 1;
          while (i < n && /\d/.test(source[i])) i += 1;
        }
        if (i < n && (source[i] === 'e' || source[i] === 'E')) {
          i += 1;
          if (i < n && (source[i] === '+' || source[i] === '-')) i += 1;
          while (i < n && /\d/.test(source[i])) i += 1;
        }
        const numStr = source.slice(start, i);
        while (i < n && /[fFuUlL]/.test(source[i])) i += 1;
        const val = Number(numStr);
        if (!Number.isFinite(val)) throw new Error(`error: invalid numeric literal '${numStr}'`);
        tokens.push({ kind: 'num', value: numStr, numValue: val });
        continue;
      }
      if (ch === '"') {
        i += 1;
        let out = '';
        while (i < n && source[i] !== '"') {
          if (source[i] === '\\') {
            const dec = decodeCEscape(source, i + 1);
            out += dec.ch;
            i = dec.nextIdx;
          } else {
            out += source[i];
            i += 1;
          }
        }
        if (i >= n || source[i] !== '"') throw new Error('error: unterminated string literal');
        i += 1;
        tokens.push({ kind: 'str', value: out });
        continue;
      }
      if (ch === "'") {
        i += 1;
        let charVal = '';
        if (i < n && source[i] === '\\') {
          const dec = decodeCEscape(source, i + 1);
          charVal = dec.ch;
          i = dec.nextIdx;
        } else if (i < n) {
          charVal = source[i];
          i += 1;
        }
        if (i >= n || source[i] !== "'") throw new Error('error: invalid character literal');
        i += 1;
        tokens.push({ kind: 'char', value: charVal, numValue: charVal.charCodeAt(0) || 0 });
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        const start = i;
        i += 1;
        while (i < n && /[A-Za-z0-9_]/.test(source[i])) i += 1;
        const ident = source.slice(start, i);
        if (RESTRICTED_C_IDENTS.has(ident)) {
          throw new Error(`Sandbox violation: restricted identifier '${ident}'`);
        }
        if (ident === 'true' || ident === 'false') {
          tokens.push({ kind: 'bool', value: ident, numValue: ident === 'true' ? 1 : 0 });
        } else {
          tokens.push({ kind: 'ident', value: ident });
        }
        continue;
      }
      const two = source.slice(i, i + 2);
      if (
        two === '&&' ||
        two === '||' ||
        two === '==' ||
        two === '!=' ||
        two === '<=' ||
        two === '>=' ||
        two === '<<' ||
        two === '>>' ||
        two === '++' ||
        two === '--'
      ) {
        tokens.push({ kind: 'op', value: two });
        i += 2;
        continue;
      }
      if ('+-*/%<>!~&^|?:'.includes(ch)) {
        tokens.push({ kind: 'op', value: ch });
        i += 1;
        continue;
      }
      if ('(),[]'.includes(ch)) {
        tokens.push({ kind: 'punct', value: ch });
        i += 1;
        continue;
      }
      throw new Error(`error: unexpected character '${ch}' in C expression`);
    }
    return tokens;
  }

  function callCFunction(fnName: string, args: any[]): any {
    tick();
    if (fnName === 'printf') {
      const fmt = String(args[0] ?? '');
      let argIdx = 1;
      const formatted = fmt.replace(/%(?:(\.\d+)?[dfisc]|%)/g, (spec, prec) => {
        if (spec === '%%') return '%';
        const v = args[argIdx++];
        if (spec.endsWith('f')) {
          const digits = prec ? parseInt(prec.slice(1), 10) : 6;
          return Number(v).toFixed(digits);
        }
        if (spec.endsWith('d') || spec.endsWith('i')) return String(Math.trunc(Number(v)));
        if (spec.endsWith('c')) return typeof v === 'number' ? String.fromCharCode(v) : String(v ?? '');
        return String(v ?? '');
      });
      stdoutBuf.push(formatted);
      return formatted.length;
    }
    if (Object.prototype.hasOwnProperty.call(SAFE_C_MATH, fnName)) {
      const numArgs = args.map((a) => Number(a));
      return SAFE_C_MATH[fnName](...numArgs);
    }
    if (!Object.prototype.hasOwnProperty.call(funcs, fnName)) {
      throw new Error(`error: implicit declaration of function '${fnName}'`);
    }
    const targetFn = funcs[fnName];
    const localEnv: Record<string, any> = Object.create(null);
    targetFn.params.forEach((p, idx) => {
      if (RESTRICTED_C_IDENTS.has(p)) {
        throw new Error(`Sandbox violation: restricted parameter '${p}'`);
      }
      localEnv[p] = args[idx] ?? 0;
    });
    try {
      execCBlock(targetFn.body, localEnv);
    } catch (err) {
      if (err instanceof CReturn) return err.value;
      throw err;
    }
    return 0;
  }

  function evalCExpr(raw: string, env: Record<string, any>): any {
    const expr = raw.trim();
    if (!expr) return 0;
    const tokens = tokenizeCExpr(expr);
    if (tokens.length === 0) return 0;
    let pos = 0;

    function peek(): CToken | undefined {
      return tokens[pos];
    }

    function consume(): CToken {
      return tokens[pos++];
    }

    function matchOp(value: string): boolean {
      const t = peek();
      if (t && t.kind === 'op' && t.value === value) {
        pos += 1;
        return true;
      }
      return false;
    }

    function matchPunct(value: string): boolean {
      const t = peek();
      if (t && t.kind === 'punct' && t.value === value) {
        pos += 1;
        return true;
      }
      return false;
    }

    type CExprNode =
      | { kind: 'lit'; value: any }
      | { kind: 'ident'; name: string }
      | { kind: 'unary'; op: string; arg: CExprNode }
      | { kind: 'update'; op: '++' | '--'; prefix: boolean; name: string }
      | { kind: 'binary'; op: string; left: CExprNode; right: CExprNode }
      | { kind: 'ternary'; cond: CExprNode; whenTrue: CExprNode; whenFalse: CExprNode }
      | { kind: 'call'; name: string; args: CExprNode[] }
      | { kind: 'index'; target: CExprNode; index: CExprNode };

    function parseTernary(): CExprNode {
      const cond = parseLogicalOr();
      if (matchOp('?')) {
        const whenTrue = parseTernary();
        if (!matchOp(':')) throw new Error("error: expected ':' in ternary expression");
        const whenFalse = parseTernary();
        return { kind: 'ternary', cond, whenTrue, whenFalse };
      }
      return cond;
    }

    function parseLogicalOr(): CExprNode {
      let left = parseLogicalAnd();
      while (matchOp('||')) {
        left = { kind: 'binary', op: '||', left, right: parseLogicalAnd() };
      }
      return left;
    }

    function parseLogicalAnd(): CExprNode {
      let left = parseBitOr();
      while (matchOp('&&')) {
        left = { kind: 'binary', op: '&&', left, right: parseBitOr() };
      }
      return left;
    }

    function parseBitOr(): CExprNode {
      let left = parseBitXor();
      while (matchOp('|')) {
        left = { kind: 'binary', op: '|', left, right: parseBitXor() };
      }
      return left;
    }

    function parseBitXor(): CExprNode {
      let left = parseBitAnd();
      while (matchOp('^')) {
        left = { kind: 'binary', op: '^', left, right: parseBitAnd() };
      }
      return left;
    }

    function parseBitAnd(): CExprNode {
      let left = parseEquality();
      while (matchOp('&')) {
        left = { kind: 'binary', op: '&', left, right: parseEquality() };
      }
      return left;
    }

    function parseEquality(): CExprNode {
      let left = parseRelational();
      while (true) {
        if (matchOp('==')) {
          left = { kind: 'binary', op: '==', left, right: parseRelational() };
        } else if (matchOp('!=')) {
          left = { kind: 'binary', op: '!=', left, right: parseRelational() };
        } else {
          break;
        }
      }
      return left;
    }

    function parseRelational(): CExprNode {
      let left = parseShift();
      while (true) {
        if (matchOp('<=')) left = { kind: 'binary', op: '<=', left, right: parseShift() };
        else if (matchOp('>=')) left = { kind: 'binary', op: '>=', left, right: parseShift() };
        else if (matchOp('<')) left = { kind: 'binary', op: '<', left, right: parseShift() };
        else if (matchOp('>')) left = { kind: 'binary', op: '>', left, right: parseShift() };
        else break;
      }
      return left;
    }

    function parseShift(): CExprNode {
      let left = parseAdditive();
      while (true) {
        if (matchOp('<<')) left = { kind: 'binary', op: '<<', left, right: parseAdditive() };
        else if (matchOp('>>')) left = { kind: 'binary', op: '>>', left, right: parseAdditive() };
        else break;
      }
      return left;
    }

    function parseAdditive(): CExprNode {
      let left = parseMultiplicative();
      while (true) {
        if (matchOp('+')) left = { kind: 'binary', op: '+', left, right: parseMultiplicative() };
        else if (matchOp('-')) left = { kind: 'binary', op: '-', left, right: parseMultiplicative() };
        else break;
      }
      return left;
    }

    function parseMultiplicative(): CExprNode {
      let left = parseUnary();
      while (true) {
        if (matchOp('*')) left = { kind: 'binary', op: '*', left, right: parseUnary() };
        else if (matchOp('/')) left = { kind: 'binary', op: '/', left, right: parseUnary() };
        else if (matchOp('%')) left = { kind: 'binary', op: '%', left, right: parseUnary() };
        else break;
      }
      return left;
    }

    function parseUnary(): CExprNode {
      if (matchOp('!')) return { kind: 'unary', op: '!', arg: parseUnary() };
      if (matchOp('-')) return { kind: 'unary', op: '-', arg: parseUnary() };
      if (matchOp('+')) return { kind: 'unary', op: '+', arg: parseUnary() };
      if (matchOp('~')) return { kind: 'unary', op: '~', arg: parseUnary() };
      if (matchOp('++') || matchOp('--')) {
        const op = tokens[pos - 1].value as '++' | '--';
        const target = peek();
        if (!target || target.kind !== 'ident') {
          throw new Error('error: lvalue required as increment/decrement operand');
        }
        consume();
        return { kind: 'update', op, prefix: true, name: target.value };
      }
      return parsePostfix();
    }

    function parsePostfix(): CExprNode {
      let node = parsePrimary();
      while (true) {
        if (matchOp('++') || matchOp('--')) {
          const op = tokens[pos - 1].value as '++' | '--';
          if (node.kind !== 'ident') {
            throw new Error('error: lvalue required as postfix operand');
          }
          node = { kind: 'update', op, prefix: false, name: node.name };
          continue;
        }
        if (matchPunct('[')) {
          const index = parseTernary();
          if (!matchPunct(']')) throw new Error("error: expected ']' after array index");
          node = { kind: 'index', target: node, index };
          continue;
        }
        break;
      }
      return node;
    }

    function parsePrimary(): CExprNode {
      const t = peek();
      if (!t) throw new Error('error: unexpected end of C expression');
      if (t.kind === 'num' || t.kind === 'char') {
        consume();
        return { kind: 'lit', value: t.numValue! };
      }
      if (t.kind === 'bool') {
        consume();
        return { kind: 'lit', value: t.value === 'true' };
      }
      if (t.kind === 'str') {
        consume();
        return { kind: 'lit', value: t.value };
      }
      if (t.kind === 'punct' && t.value === '(') {
        consume();
        const inner = parseTernary();
        if (!matchPunct(')')) throw new Error("error: expected ')' in C expression");
        return inner;
      }
      if (t.kind === 'ident') {
        consume();
        const name = t.value;
        if (matchPunct('(')) {
          const args: CExprNode[] = [];
          if (!matchPunct(')')) {
            while (true) {
              args.push(parseTernary());
              if (matchPunct(',')) continue;
              if (matchPunct(')')) break;
              throw new Error(`error: expected ',' or ')' in call to '${name}'`);
            }
          }
          return { kind: 'call', name, args };
        }
        return { kind: 'ident', name };
      }
      throw new Error(`error: unexpected token '${t.value}' in C expression`);
    }

    function evalCNode(node: CExprNode): any {
      tick();
      switch (node.kind) {
        case 'lit':
          return node.value;
        case 'ident':
          if (!Object.prototype.hasOwnProperty.call(env, node.name)) {
            throw new Error(`error: '${node.name}' was not declared in this scope`);
          }
          return env[node.name];
        case 'unary': {
          const v = evalCNode(node.arg);
          if (node.op === '!') return !v;
          if (node.op === '-') return -Number(v);
          if (node.op === '+') return +Number(v);
          if (node.op === '~') return ~Number(v);
          return v;
        }
        case 'update': {
          if (!Object.prototype.hasOwnProperty.call(env, node.name)) {
            throw new Error(`error: '${node.name}' was not declared in this scope`);
          }
          const prev = Number(env[node.name]);
          const next = prev + (node.op === '++' ? 1 : -1);
          env[node.name] = next;
          return node.prefix ? next : prev;
        }
        case 'ternary':
          return evalCNode(node.cond) ? evalCNode(node.whenTrue) : evalCNode(node.whenFalse);
        case 'binary': {
          if (node.op === '||') return Boolean(evalCNode(node.left)) || Boolean(evalCNode(node.right));
          if (node.op === '&&') return Boolean(evalCNode(node.left)) && Boolean(evalCNode(node.right));
          const l = evalCNode(node.left);
          const r = evalCNode(node.right);
          switch (node.op) {
            case '|': return Number(l) | Number(r);
            case '^': return Number(l) ^ Number(r);
            case '&': return Number(l) & Number(r);
            case '==': return l === r;
            case '!=': return l !== r;
            case '<=': return Number(l) <= Number(r);
            case '>=': return Number(l) >= Number(r);
            case '<': return Number(l) < Number(r);
            case '>': return Number(l) > Number(r);
            case '<<': return Number(l) << Number(r);
            case '>>': return Number(l) >> Number(r);
            case '+': return Number(l) + Number(r);
            case '-': return Number(l) - Number(r);
            case '*': return Number(l) * Number(r);
            case '/': {
              const denom = Number(r);
              if (denom === 0) throw new Error('error: division by zero');
              return Number(l) / denom;
            }
            case '%': {
              const denom = Number(r);
              if (denom === 0) throw new Error('error: modulo by zero');
              return Number(l) % denom;
            }
            default:
              throw new Error(`error: unsupported C operator '${node.op}'`);
          }
        }
        case 'call':
          return callCFunction(node.name, node.args.map((a) => evalCNode(a)));
        case 'index': {
          const target = evalCNode(node.target);
          const idxVal = evalCNode(node.index);
          if (typeof idxVal !== 'number' || !Number.isInteger(idxVal)) {
            throw new Error('Sandbox violation: array index must be an integer');
          }
          if (Array.isArray(target)) {
            if (idxVal < 0 || idxVal >= target.length) {
              throw new Error(`error: array index ${idxVal} out of bounds`);
            }
            return target[idxVal];
          }
          if (typeof target === 'string') {
            if (idxVal < 0 || idxVal >= target.length) {
              throw new Error(`error: string index ${idxVal} out of bounds`);
            }
            return target.charCodeAt(idxVal);
          }
          throw new Error('Sandbox violation: subscript target is not an array or string');
        }
      }
    }

    const ast = parseTernary();
    if (pos < tokens.length) {
      throw new Error(`error: unexpected trailing token '${tokens[pos].value}' in C expression`);
    }
    return evalCNode(ast);
  }

  function execCStatement(stmt: string, env: Record<string, any>): void {
    tick();
    const s = stmt.trim();
    if (!s || s === ';') return;
    if (s === 'return;' || s.startsWith('return ')) {
      const val = s === 'return;' ? 0 : evalCExpr(s.slice(7, -1), env);
      throw new CReturn(val);
    }

    const arrDeclMatch =
      /^(?:const\s+)?(?:int|float|double|char)\s+([A-Za-z_]\w*)\s*\[\s*(\d*)\s*\]\s*=\s*\{([\s\S]*)\};$/.exec(
        s,
      );
    if (arrDeclMatch) {
      const arrName = arrDeclMatch[1];
      if (RESTRICTED_C_IDENTS.has(arrName)) {
        throw new Error(`Sandbox violation: restricted identifier '${arrName}'`);
      }
      const items = arrDeclMatch[3].trim()
        ? splitArgs(arrDeclMatch[3]).map((item) => evalCExpr(item, env))
        : [];
      env[arrName] = items;
      return;
    }

    const declMatch = /^(?:const\s+)?(?:int|float|double|char\*?)\s+([A-Za-z_]\w*)(?:\s*=\s*(.+))?;$/.exec(s);
    if (declMatch) {
      const varName = declMatch[1];
      if (RESTRICTED_C_IDENTS.has(varName)) {
        throw new Error(`Sandbox violation: restricted identifier '${varName}'`);
      }
      env[varName] = declMatch[2] ? evalCExpr(declMatch[2], env) : 0;
      return;
    }

    const incMatch = /^([A-Za-z_]\w*)(\+\+|--);$/.exec(s);
    if (incMatch) {
      if (!Object.prototype.hasOwnProperty.call(env, incMatch[1])) {
        throw new Error(`error: '${incMatch[1]}' was not declared in this scope`);
      }
      env[incMatch[1]] += incMatch[2] === '++' ? 1 : -1;
      return;
    }

    const augMatch = /^([A-Za-z_]\w*)\s*(\+=|-=|\*=)\s*(.+);$/.exec(s);
    if (augMatch) {
      if (!Object.prototype.hasOwnProperty.call(env, augMatch[1])) {
        throw new Error(`error: '${augMatch[1]}' was not declared in this scope`);
      }
      const rhs = evalCExpr(augMatch[3], env);
      if (augMatch[2] === '+=') env[augMatch[1]] += rhs;
      else if (augMatch[2] === '-=') env[augMatch[1]] -= rhs;
      else env[augMatch[1]] *= rhs;
      return;
    }

    const assignMatch = /^([A-Za-z_]\w*)\s*=\s*(.+);$/.exec(s);
    if (assignMatch && !s.includes('==')) {
      if (!Object.prototype.hasOwnProperty.call(env, assignMatch[1])) {
        throw new Error(`error: '${assignMatch[1]}' was not declared in this scope`);
      }
      env[assignMatch[1]] = evalCExpr(assignMatch[2], env);
      return;
    }

    evalCExpr(s.endsWith(';') ? s.slice(0, -1) : s, env);
  }

  function readParenBlock(src: string, openIdx: number): { inner: string; endIdx: number } {
    let depth = 1;
    let i = openIdx + 1;
    while (i < src.length && depth > 0) {
      if (src[i] === '(') depth += 1;
      else if (src[i] === ')') depth -= 1;
      i += 1;
    }
    return { inner: src.slice(openIdx + 1, i - 1), endIdx: i };
  }

  function readBraceBlock(src: string, openIdx: number): { inner: string; endIdx: number } {
    let depth = 1;
    let i = openIdx + 1;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') depth -= 1;
      i += 1;
    }
    return { inner: src.slice(openIdx + 1, i - 1), endIdx: i };
  }

  function execCBlock(block: string, env: Record<string, any>): void {
    let i = 0;
    while (i < block.length) {
      tick();
      while (i < block.length && /\s/.test(block[i])) i += 1;
      if (i >= block.length) break;

      if (block.slice(i).startsWith('for') && /\bfor\s*\(/.test(block.slice(i, i + 10))) {
        const pOpen = block.indexOf('(', i);
        const hdr = readParenBlock(block, pOpen);
        const parts = hdr.inner.split(';');
        const bOpen = block.indexOf('{', hdr.endIdx);
        const body = readBraceBlock(block, bOpen);
        if (parts[0]?.trim()) execCStatement(parts[0].trim() + ';', env);
        while (!parts[1]?.trim() || Boolean(evalCExpr(parts[1].trim(), env))) {
          tick();
          execCBlock(body.inner, env);
          if (parts[2]?.trim()) execCStatement(parts[2].trim() + ';', env);
        }
        i = body.endIdx;
        continue;
      }

      if (block.slice(i).startsWith('while') && /\bwhile\s*\(/.test(block.slice(i, i + 12))) {
        const pOpen = block.indexOf('(', i);
        const hdr = readParenBlock(block, pOpen);
        const bOpen = block.indexOf('{', hdr.endIdx);
        const body = readBraceBlock(block, bOpen);
        while (Boolean(evalCExpr(hdr.inner, env))) {
          tick();
          execCBlock(body.inner, env);
        }
        i = body.endIdx;
        continue;
      }

      if (block.slice(i).startsWith('if') && /\bif\s*\(/.test(block.slice(i, i + 8))) {
        const pOpen = block.indexOf('(', i);
        const hdr = readParenBlock(block, pOpen);
        const bOpen = block.indexOf('{', hdr.endIdx);
        const body = readBraceBlock(block, bOpen);
        i = body.endIdx;
        let elseBody = '';
        const rest = block.slice(i).trimStart();
        if (rest.startsWith('else')) {
          const eIdx = block.indexOf('else', i);
          const ebOpen = block.indexOf('{', eIdx);
          const eb = readBraceBlock(block, ebOpen);
          elseBody = eb.inner;
          i = eb.endIdx;
        }
        if (Boolean(evalCExpr(hdr.inner, env))) {
          execCBlock(body.inner, env);
        } else if (elseBody) {
          execCBlock(elseBody, env);
        }
        continue;
      }

      // Regular statement up to ';'
      let semi = i;
      let inStr = false;
      while (semi < block.length) {
        if (block[semi] === '"' && block[semi - 1] !== '\\') inStr = !inStr;
        if (!inStr && block[semi] === ';') break;
        semi += 1;
      }
      const stmt = block.slice(i, semi + 1);
      execCStatement(stmt, env);
      i = semi + 1;
    }
  }

  try {
    execCBlock(funcs.main.body, Object.create(null));
    return {
      ok: true,
      exitCode: 0,
      stdout: stdoutBuf.join('').replace(/\n$/, ''),
      stderr: '',
      timedOut: false,
    };
  } catch (err) {
    if (err instanceof CReturn) {
      return {
        ok: true,
        exitCode: Number(err.value) || 0,
        stdout: stdoutBuf.join('').replace(/\n$/, ''),
        stderr: '',
        timedOut: false,
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    const timedOut = msg === '__TIMEOUT__';
    return {
      ok: false,
      exitCode: timedOut ? 124 : 1,
      stdout: stdoutBuf.join('').replace(/\n$/, ''),
      stderr: timedOut ? 'TimeoutError: C execution exceeded step limit' : msg,
      timedOut,
    };
  }
}

/**
 * Self-contained in-memory SQL evaluator.
 * Supports CREATE TABLE, INSERT INTO, UPDATE, DELETE, SELECT ... FROM ... WHERE ... ORDER BY ... LIMIT.
 */
function runSqlSubset(code: string): EvalOutcome {
  interface Table {
    columns: string[];
    rows: Array<Record<string, string | number | null>>;
  }
  const tables: Record<string, Table> = {};
  const outputs: string[] = [];

  function parseLiteral(tok: string): string | number | null {
    const t = tok.trim();
    if (/^NULL$/i.test(t)) return null;
    if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
      return t.slice(1, -1);
    }
    if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
    return t;
  }

  function evalWhere(whereClause: string | undefined, row: Record<string, any>): boolean {
    if (!whereClause) return true;
    const andParts = whereClause.split(/\s+AND\s+/i);
    for (const part of andParts) {
      const m = /^\s*([A-Za-z_]\w*)\s*(=|!=|<>|<=|>=|<|>)\s*(.+?)\s*$/.exec(part);
      if (!m) throw new Error(`SQL SyntaxError in WHERE clause: '${part}'`);
      const lhs = row[m[1]];
      const op = m[2];
      const rhs = parseLiteral(m[3]);
      if (op === '=' && lhs !== rhs) return false;
      if ((op === '!=' || op === '<>') && lhs === rhs) return false;
      if (op === '<' && !(Number(lhs) < Number(rhs))) return false;
      if (op === '>' && !(Number(lhs) > Number(rhs))) return false;
      if (op === '<=' && !(Number(lhs) <= Number(rhs))) return false;
      if (op === '>=' && !(Number(lhs) >= Number(rhs))) return false;
    }
    return true;
  }

  try {
    const statements = code
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.startsWith('--'));

    for (const stmt of statements) {
      const createMatch = /^CREATE\s+TABLE\s+([A-Za-z_]\w*)\s*\(([\s\S]+)\)$/i.exec(stmt);
      if (createMatch) {
        const tblName = createMatch[1].toLowerCase();
        const cols = createMatch[2].split(',').map((c) => c.trim().split(/\s+/)[0]);
        tables[tblName] = { columns: cols, rows: [] };
        continue;
      }

      const insertMatch = /^INSERT\s+INTO\s+([A-Za-z_]\w*)(?:\s*\(([^)]+)\))?\s+VALUES\s*([\s\S]+)$/i.exec(stmt);
      if (insertMatch) {
        const tbl = tables[insertMatch[1].toLowerCase()];
        if (!tbl) throw new Error(`SQL Error: no such table '${insertMatch[1]}'`);
        const cols = insertMatch[2] ? insertMatch[2].split(',').map((c) => c.trim()) : tbl.columns;
        const tupleMatches = insertMatch[3].match(/\(([^)]+)\)/g) || [];
        for (const tup of tupleMatches) {
          const vals = tup.slice(1, -1).split(',').map(parseLiteral);
          const row: Record<string, string | number | null> = {};
          cols.forEach((col, idx) => {
            row[col] = vals[idx] ?? null;
          });
          tbl.rows.push(row);
        }
        continue;
      }

      const selectMatch = /^SELECT\s+([\s\S]+?)\s+FROM\s+([A-Za-z_]\w*)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([A-Za-z_]\w*)(?:\s+(ASC|DESC))?)?(?:\s+LIMIT\s+(\d+))?$/i.exec(stmt);
      if (selectMatch) {
        const selectColsRaw = selectMatch[1].trim();
        const tbl = tables[selectMatch[2].toLowerCase()];
        if (!tbl) throw new Error(`SQL Error: no such table '${selectMatch[2]}'`);
        let matched = tbl.rows.filter((r) => evalWhere(selectMatch[3], r));
        if (selectMatch[4]) {
          const orderCol = selectMatch[4];
          const desc = (selectMatch[5] || '').toUpperCase() === 'DESC';
          matched = [...matched].sort((a, b) => {
            const av = a[orderCol] ?? '';
            const bv = b[orderCol] ?? '';
            if (av < bv) return desc ? 1 : -1;
            if (av > bv) return desc ? -1 : 1;
            return 0;
          });
        }
        if (selectMatch[6]) {
          matched = matched.slice(0, parseInt(selectMatch[6], 10));
        }

        if (/^COUNT\(\*\)$/i.test(selectColsRaw)) {
          outputs.push(String(matched.length));
          continue;
        }
        const cols = selectColsRaw === '*' ? tbl.columns : selectColsRaw.split(',').map((c) => c.trim());
        for (const row of matched) {
          outputs.push(cols.map((c) => String(row[c] ?? 'NULL')).join('|'));
        }
        continue;
      }

      throw new Error(`SQL SyntaxError: unsupported or malformed statement '${stmt}'`);
    }

    return {
      ok: true,
      exitCode: 0,
      stdout: outputs.join('\n'),
      stderr: '',
      timedOut: false,
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      stdout: outputs.join('\n'),
      stderr: err instanceof Error ? err.message : String(err),
      timedOut: false,
    };
  }
}

/**
 * Generates a Socratic compiler/runtime coaching hint without giving away
 * the fixed code or full answer.
 */
function generateSocraticHint(
  language: string,
  stderr: string,
  timedOut: boolean,
  failedTest: { expected: string; actual: string } | null,
  predictionMismatch: boolean,
): string | null {
  if (timedOut) {
    return 'Your program did not finish within the time limit. Which loop condition or exit check might never become false?';
  }
  if (stderr) {
    if (stderr.includes("expected ';'")) {
      return `Look at the line mentioned in the compiler diagnostic (${stderr}). What punctuation marks the end of a ${language.toUpperCase()} statement?`;
    }
    if (stderr.includes('not declared') || stderr.includes('not defined')) {
      return 'An identifier is being used before it is declared or initialized in this scope. Where did you expect that variable or function to be defined?';
    }
    if (stderr.includes('IndentationError')) {
      return 'Check the leading spaces on that block — how does Python know which lines belong inside the loop or condition?';
    }
    if (stderr.includes('ZeroDivisionError')) {
      return 'A divisor evaluated to zero at runtime. What input or edge case could cause the denominator to be 0?';
    }
    if (stderr.includes('SQL')) {
      return 'Check your SQL table name, column list, and WHERE comparison syntax. Does every referenced table exist before your SELECT?';
    }
    return `Examine the diagnostic carefully: "${stderr}". What assumption in that line might not hold?`;
  }
  if (predictionMismatch) {
    return 'Compare your predicted output against what the code actually printed — which step in your mental trace diverged from the actual control flow?';
  }
  if (failedTest) {
    return `Your code ran, but produced "${failedTest.actual}" instead of "${failedTest.expected}". Walk through the edge case or boundary condition — what value is off?`;
  }
  return null;
}

/**
 * Deterministic pure-JS AST interpreter with strict operation budget and zero
 * host code evaluation.
 *
 * Explicitly blocks access to `constructor`, `__proto__`, `prototype`,
 * `Function`, `eval`, `process`, `require`, `globalThis`, `window`, `document`.
 */
function runJavascriptAst(code: string, stdinText: string, maxSteps = 50_000): EvalOutcome {
  const logs: string[] = [];
  const stdinLines = (stdinText || '').split(/\r?\n/);
  let stdinIdx = 0;
  const stepLimit = maxSteps > 0 ? maxSteps : 50_000;
  let steps = 0;
  let callDepth = 0;
  const MAX_CALL_DEPTH = 200;

  const BLOCKED_PROPS = new Set<string>([
    'constructor',
    '__proto__',
    'prototype',
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
  ]);

  const BLOCKED_GLOBALS = new Set<string>([
    'Function',
    'eval',
    'process',
    'require',
    'globalThis',
    'global',
    'window',
    'document',
    'self',
    'Reflect',
    'Proxy',
    'import',
    'module',
    'exports',
    'Buffer',
  ]);

  const KEYWORDS = new Set<string>([
    'let',
    'const',
    'var',
    'function',
    'return',
    'if',
    'else',
    'for',
    'of',
    'while',
    'break',
    'continue',
    'try',
    'catch',
    'finally',
    'throw',
    'true',
    'false',
    'null',
    'undefined',
    'typeof',
    'void',
    'new',
  ]);

  class TimeoutSignal extends Error {
    constructor() {
      super('__TIMEOUT__');
    }
  }
  class ReturnSignal {
    value: any;
    constructor(value: any) {
      this.value = value;
    }
  }
  class BreakSignal {}
  class ContinueSignal {}

  function tick(): void {
    steps += 1;
    if (steps > stepLimit) {
      throw new TimeoutSignal();
    }
  }

  interface SandboxCallable {
    __socratesFn: true;
    name: string;
    invoke: (args: any[]) => any;
    props?: Record<string, any>;
  }

  function makeCallable(
    name: string,
    invoke: (args: any[]) => any,
    props?: Record<string, any>,
  ): SandboxCallable {
    const fnObj: SandboxCallable = Object.create(null);
    fnObj.__socratesFn = true;
    fnObj.name = name;
    fnObj.invoke = invoke;
    if (props) fnObj.props = props;
    return fnObj;
  }

  function isCallable(value: any): value is SandboxCallable {
    return Boolean(value && typeof value === 'object' && value.__socratesFn === true);
  }

  function formatValue(value: any): string {
    if (value === null) return 'null';
    if (value === undefined) return 'undefined';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (isCallable(value)) return `[Function: ${value.name || 'anonymous'}]`;
    if (Array.isArray(value)) return value.map((item) => formatValue(item)).join(',');
    if (typeof value === 'object') return '[object Object]';
    return String(value);
  }

  interface JsToken {
    kind: 'num' | 'str' | 'tmpl' | 'ident' | 'kw' | 'op' | 'punct' | 'eof';
    value: string;
    numValue?: number;
    tmplParts?: Array<{ kind: 'str'; value: string } | { kind: 'expr'; source: string }>;
  }

  function decodeJsEscape(src: string, idx: number): { ch: string; nextIdx: number } {
    if (idx >= src.length) return { ch: '', nextIdx: idx };
    const esc = src[idx];
    if (esc === 'n') return { ch: '\n', nextIdx: idx + 1 };
    if (esc === 'r') return { ch: '\r', nextIdx: idx + 1 };
    if (esc === 't') return { ch: '\t', nextIdx: idx + 1 };
    if (esc === '0') return { ch: '\0', nextIdx: idx + 1 };
    if (esc === '\\') return { ch: '\\', nextIdx: idx + 1 };
    if (esc === "'") return { ch: "'", nextIdx: idx + 1 };
    if (esc === '"') return { ch: '"', nextIdx: idx + 1 };
    if (esc === '`') return { ch: '`', nextIdx: idx + 1 };
    if (esc === '$') return { ch: '$', nextIdx: idx + 1 };
    if (esc === 'x' && idx + 2 < src.length && /^[0-9a-fA-F]{2}$/.test(src.slice(idx + 1, idx + 3))) {
      return { ch: String.fromCharCode(parseInt(src.slice(idx + 1, idx + 3), 16)), nextIdx: idx + 3 };
    }
    if (esc === 'u' && idx + 4 < src.length && /^[0-9a-fA-F]{4}$/.test(src.slice(idx + 1, idx + 5))) {
      return { ch: String.fromCharCode(parseInt(src.slice(idx + 1, idx + 5), 16)), nextIdx: idx + 5 };
    }
    return { ch: esc, nextIdx: idx + 1 };
  }

  function tokenizeJs(src: string): JsToken[] {
    const tokens: JsToken[] = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
      const ch = src[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      // Line comment
      if (ch === '/' && src[i + 1] === '/') {
        i += 2;
        while (i < n && src[i] !== '\n') i += 1;
        continue;
      }
      // Block comment
      if (ch === '/' && src[i + 1] === '*') {
        i += 2;
        while (i + 1 < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
        if (i + 1 >= n) throw new SyntaxError('Unterminated block comment');
        i += 2;
        continue;
      }
      // Numbers
      if (/\d/.test(ch) || (ch === '.' && i + 1 < n && /\d/.test(src[i + 1]))) {
        const start = i;
        if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
          i += 2;
          while (i < n && /[0-9a-fA-F]/.test(src[i])) i += 1;
          const raw = src.slice(start, i);
          tokens.push({ kind: 'num', value: raw, numValue: parseInt(raw, 16) });
          continue;
        }
        while (i < n && /\d/.test(src[i])) i += 1;
        if (i < n && src[i] === '.' && (i + 1 >= n || /\d/.test(src[i + 1]))) {
          i += 1;
          while (i < n && /\d/.test(src[i])) i += 1;
        }
        if (i < n && (src[i] === 'e' || src[i] === 'E')) {
          i += 1;
          if (i < n && (src[i] === '+' || src[i] === '-')) i += 1;
          while (i < n && /\d/.test(src[i])) i += 1;
        }
        const raw = src.slice(start, i);
        const val = Number(raw);
        if (!Number.isFinite(val)) throw new SyntaxError(`Invalid numeric literal '${raw}'`);
        tokens.push({ kind: 'num', value: raw, numValue: val });
        continue;
      }
      // Strings
      if (ch === '"' || ch === "'") {
        const quote = ch;
        i += 1;
        let out = '';
        while (i < n && src[i] !== quote) {
          if (src[i] === '\n') throw new SyntaxError('Unterminated string literal');
          if (src[i] === '\\') {
            const dec = decodeJsEscape(src, i + 1);
            out += dec.ch;
            i = dec.nextIdx;
          } else {
            out += src[i];
            i += 1;
          }
        }
        if (i >= n || src[i] !== quote) throw new SyntaxError('Unterminated string literal');
        i += 1;
        tokens.push({ kind: 'str', value: out });
        continue;
      }
      // Template literal
      if (ch === '`') {
        i += 1;
        const parts: Array<{ kind: 'str'; value: string } | { kind: 'expr'; source: string }> = [];
        let buf = '';
        while (i < n && src[i] !== '`') {
          if (src[i] === '\\') {
            const dec = decodeJsEscape(src, i + 1);
            buf += dec.ch;
            i = dec.nextIdx;
            continue;
          }
          if (src[i] === '$' && src[i + 1] === '{') {
            if (buf.length > 0) {
              parts.push({ kind: 'str', value: buf });
              buf = '';
            }
            i += 2;
            const exprStart = i;
            let depth = 1;
            let innerQuote: string | null = null;
            while (i < n && depth > 0) {
              const c = src[i];
              if (innerQuote) {
                if (c === '\\') {
                  i += 2;
                  continue;
                }
                if (c === innerQuote) innerQuote = null;
                i += 1;
                continue;
              }
              if (c === '"' || c === "'" || c === '`') {
                innerQuote = c;
                i += 1;
                continue;
              }
              if (c === '{') depth += 1;
              else if (c === '}') {
                depth -= 1;
                if (depth === 0) break;
              }
              i += 1;
            }
            if (depth !== 0) throw new SyntaxError('Unterminated template expression');
            parts.push({ kind: 'expr', source: src.slice(exprStart, i) });
            i += 1; // skip '}'
            continue;
          }
          buf += src[i];
          i += 1;
        }
        if (i >= n || src[i] !== '`') throw new SyntaxError('Unterminated template literal');
        i += 1;
        if (buf.length > 0 || parts.length === 0) {
          parts.push({ kind: 'str', value: buf });
        }
        tokens.push({ kind: 'tmpl', value: '', tmplParts: parts });
        continue;
      }
      // Identifiers & keywords
      if (/[A-Za-z_$]/.test(ch)) {
        const start = i;
        i += 1;
        while (i < n && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
        const word = src.slice(start, i);
        tokens.push({ kind: KEYWORDS.has(word) ? 'kw' : 'ident', value: word });
        continue;
      }
      // 3-char operators
      const three = src.slice(i, i + 3);
      if (three === '===' || three === '!==' || three === '>>>' || three === '...') {
        tokens.push({ kind: three === '...' ? 'punct' : 'op', value: three });
        i += 3;
        continue;
      }
      // 2-char operators
      const two = src.slice(i, i + 2);
      if (
        two === '==' ||
        two === '!=' ||
        two === '<=' ||
        two === '>=' ||
        two === '&&' ||
        two === '||' ||
        two === '??' ||
        two === '**' ||
        two === '<<' ||
        two === '>>' ||
        two === '++' ||
        two === '--' ||
        two === '+=' ||
        two === '-=' ||
        two === '*=' ||
        two === '/=' ||
        two === '%=' ||
        two === '=>'
      ) {
        tokens.push({ kind: 'op', value: two });
        i += 2;
        continue;
      }
      // 1-char operators & punctuation
      if ('+-*/%<>!&|^~?:='.includes(ch)) {
        tokens.push({ kind: 'op', value: ch });
        i += 1;
        continue;
      }
      if ('()[]{},.;'.includes(ch)) {
        tokens.push({ kind: 'punct', value: ch });
        i += 1;
        continue;
      }
      throw new SyntaxError(`Unexpected character '${ch}'`);
    }
    tokens.push({ kind: 'eof', value: '' });
    return tokens;
  }

  function parseJsSource(src: string, asExpression = false): any {
    const tokens = tokenizeJs(src);
    let pos = 0;

    function peek(offset = 0): JsToken {
      return tokens[pos + offset] ?? tokens[tokens.length - 1];
    }

    function consume(): JsToken {
      return tokens[pos++];
    }

    function matchOp(v: string): boolean {
      const t = peek();
      if (t.kind === 'op' && t.value === v) {
        pos += 1;
        return true;
      }
      return false;
    }

    function matchPunct(v: string): boolean {
      const t = peek();
      if (t.kind === 'punct' && t.value === v) {
        pos += 1;
        return true;
      }
      return false;
    }

    function matchKw(v: string): boolean {
      const t = peek();
      if (t.kind === 'kw' && t.value === v) {
        pos += 1;
        return true;
      }
      return false;
    }

    function expectPunct(v: string): void {
      if (!matchPunct(v)) {
        throw new SyntaxError(`Expected '${v}', got '${peek().value || peek().kind}'`);
      }
    }

    function optionalSemi(): void {
      matchPunct(';');
    }

    function parseProgram(): any {
      const body: any[] = [];
      while (peek().kind !== 'eof') {
        body.push(parseStatement());
      }
      return { type: 'Program', body };
    }

    function parseBlock(): any {
      expectPunct('{');
      const body: any[] = [];
      while (peek().kind !== 'eof' && !(peek().kind === 'punct' && peek().value === '}')) {
        body.push(parseStatement());
      }
      expectPunct('}');
      return { type: 'Block', body };
    }

    function parseVarDecl(expectSemi: boolean): any {
      const kindTok = consume();
      const decls: Array<{ name: string; init: any }> = [];
      while (true) {
        const id = consume();
        if (id.kind !== 'ident') throw new SyntaxError(`Expected variable name, got '${id.value}'`);
        let init: any = null;
        if (matchOp('=')) {
          init = parseAssignment();
        }
        decls.push({ name: id.value, init });
        if (!matchPunct(',')) break;
      }
      if (expectSemi) optionalSemi();
      return { type: 'VarDecl', kind: kindTok.value, decls };
    }

    function parseParams(): string[] {
      expectPunct('(');
      const params: string[] = [];
      if (!matchPunct(')')) {
        while (true) {
          const p = consume();
          if (p.kind !== 'ident') throw new SyntaxError(`Expected parameter name, got '${p.value}'`);
          params.push(p.value);
          if (matchPunct(',')) {
            if (matchPunct(')')) break;
            continue;
          }
          expectPunct(')');
          break;
        }
      }
      return params;
    }

    function parseStatement(): any {
      const t = peek();
      if (t.kind === 'punct' && t.value === ';') {
        consume();
        return { type: 'Empty' };
      }
      if (t.kind === 'punct' && t.value === '{') {
        return parseBlock();
      }
      if (t.kind === 'kw' && (t.value === 'let' || t.value === 'const' || t.value === 'var')) {
        return parseVarDecl(true);
      }
      if (t.kind === 'kw' && t.value === 'function') {
        consume();
        const nameTok = consume();
        if (nameTok.kind !== 'ident') throw new SyntaxError('Expected function name');
        const params = parseParams();
        const body = parseBlock();
        return { type: 'FuncDecl', name: nameTok.value, params, body };
      }
      if (t.kind === 'kw' && t.value === 'if') {
        consume();
        expectPunct('(');
        const test = parseExpression();
        expectPunct(')');
        const consequent = parseStatement();
        const alternate = matchKw('else') ? parseStatement() : null;
        return { type: 'If', test, consequent, alternate };
      }
      if (t.kind === 'kw' && t.value === 'while') {
        consume();
        expectPunct('(');
        const test = parseExpression();
        expectPunct(')');
        const body = parseStatement();
        return { type: 'While', test, body };
      }
      if (t.kind === 'kw' && t.value === 'for') {
        consume();
        expectPunct('(');
        // Check for..of: for (let/const/var x of iterable) or for (x of iterable)
        const next0 = peek(0);
        const next1 = peek(1);
        const next2 = peek(2);
        if (
          next0.kind === 'kw' &&
          (next0.value === 'let' || next0.value === 'const' || next0.value === 'var') &&
          next1.kind === 'ident' &&
          next2.kind === 'kw' &&
          next2.value === 'of'
        ) {
          const declKind = consume().value;
          const varName = consume().value;
          consume(); // 'of'
          const iterable = parseExpression();
          expectPunct(')');
          const body = parseStatement();
          return { type: 'ForOf', declKind, varName, iterable, body };
        }
        if (next0.kind === 'ident' && next1.kind === 'kw' && next1.value === 'of') {
          const varName = consume().value;
          consume(); // 'of'
          const iterable = parseExpression();
          expectPunct(')');
          const body = parseStatement();
          return { type: 'ForOf', declKind: null, varName, iterable, body };
        }
        let init: any = null;
        if (!matchPunct(';')) {
          if (
            peek().kind === 'kw' &&
            (peek().value === 'let' || peek().value === 'const' || peek().value === 'var')
          ) {
            init = parseVarDecl(false);
          } else {
            init = parseExpression();
          }
          expectPunct(';');
        }
        let test: any = null;
        if (!matchPunct(';')) {
          test = parseExpression();
          expectPunct(';');
        }
        let update: any = null;
        if (!matchPunct(')')) {
          update = parseExpression();
          expectPunct(')');
        }
        const body = parseStatement();
        return { type: 'For', init, test, update, body };
      }
      if (t.kind === 'kw' && t.value === 'return') {
        consume();
        let argument: any = null;
        if (
          peek().kind !== 'eof' &&
          !(peek().kind === 'punct' && (peek().value === ';' || peek().value === '}'))
        ) {
          argument = parseExpression();
        }
        optionalSemi();
        return { type: 'Return', argument };
      }
      if (t.kind === 'kw' && t.value === 'break') {
        consume();
        optionalSemi();
        return { type: 'Break' };
      }
      if (t.kind === 'kw' && t.value === 'continue') {
        consume();
        optionalSemi();
        return { type: 'Continue' };
      }
      if (t.kind === 'kw' && t.value === 'throw') {
        consume();
        const argument = parseExpression();
        optionalSemi();
        return { type: 'Throw', argument };
      }
      if (t.kind === 'kw' && t.value === 'try') {
        consume();
        const block = parseBlock();
        let handler: { param: string | null; body: any } | null = null;
        let finalizer: any = null;
        if (matchKw('catch')) {
          let param: string | null = null;
          if (matchPunct('(')) {
            const p = consume();
            if (p.kind !== 'ident') throw new SyntaxError('Expected catch parameter name');
            param = p.value;
            expectPunct(')');
          }
          handler = { param, body: parseBlock() };
        }
        if (matchKw('finally')) {
          finalizer = parseBlock();
        }
        if (!handler && !finalizer) {
          throw new SyntaxError('Missing catch or finally after try');
        }
        return { type: 'Try', block, handler, finalizer };
      }

      const expr = parseExpression();
      optionalSemi();
      return { type: 'ExprStmt', expr };
    }

    function parseExpression(): any {
      return parseAssignment();
    }

    function isArrowParamListAhead(): boolean {
      if (!(peek().kind === 'punct' && peek().value === '(')) return false;
      let idx = pos + 1;
      if (tokens[idx]?.kind === 'punct' && tokens[idx]?.value === ')') {
        return tokens[idx + 1]?.kind === 'op' && tokens[idx + 1]?.value === '=>';
      }
      while (idx < tokens.length) {
        if (tokens[idx]?.kind !== 'ident') return false;
        idx += 1;
        if (tokens[idx]?.kind === 'punct' && tokens[idx]?.value === ',') {
          idx += 1;
          if (tokens[idx]?.kind === 'punct' && tokens[idx]?.value === ')') {
            return tokens[idx + 1]?.kind === 'op' && tokens[idx + 1]?.value === '=>';
          }
          continue;
        }
        if (tokens[idx]?.kind === 'punct' && tokens[idx]?.value === ')') {
          return tokens[idx + 1]?.kind === 'op' && tokens[idx + 1]?.value === '=>';
        }
        return false;
      }
      return false;
    }

    function parseAssignment(): any {
      // Single-identifier arrow function: x => ...
      if (peek(0).kind === 'ident' && peek(1).kind === 'op' && peek(1).value === '=>') {
        const param = consume().value;
        consume(); // '=>'
        const body =
          peek().kind === 'punct' && peek().value === '{' ? parseBlock() : parseAssignment();
        return { type: 'ArrowFunc', params: [param], body };
      }
      // Parenthesized arrow function: (a, b) => ...
      if (isArrowParamListAhead()) {
        const params = parseParams();
        consume(); // '=>'
        const body =
          peek().kind === 'punct' && peek().value === '{' ? parseBlock() : parseAssignment();
        return { type: 'ArrowFunc', params, body };
      }

      const left = parseTernary();
      const opTok = peek();
      if (
        opTok.kind === 'op' &&
        (opTok.value === '=' ||
          opTok.value === '+=' ||
          opTok.value === '-=' ||
          opTok.value === '*=' ||
          opTok.value === '/=' ||
          opTok.value === '%=')
      ) {
        consume();
        const right = parseAssignment();
        return { type: 'Assign', op: opTok.value, left, right };
      }
      return left;
    }

    function parseTernary(): any {
      const test = parseNullish();
      if (matchOp('?')) {
        const consequent = parseAssignment();
        if (!matchOp(':')) throw new SyntaxError("Expected ':' in ternary expression");
        const alternate = parseAssignment();
        return { type: 'Ternary', test, consequent, alternate };
      }
      return test;
    }

    function parseNullish(): any {
      let left = parseLogicalOr();
      while (matchOp('??')) {
        left = { type: 'Logical', op: '??', left, right: parseLogicalOr() };
      }
      return left;
    }

    function parseLogicalOr(): any {
      let left = parseLogicalAnd();
      while (matchOp('||')) {
        left = { type: 'Logical', op: '||', left, right: parseLogicalAnd() };
      }
      return left;
    }

    function parseLogicalAnd(): any {
      let left = parseBitOr();
      while (matchOp('&&')) {
        left = { type: 'Logical', op: '&&', left, right: parseBitOr() };
      }
      return left;
    }

    function parseBitOr(): any {
      let left = parseBitXor();
      while (matchOp('|')) {
        left = { type: 'Binary', op: '|', left, right: parseBitXor() };
      }
      return left;
    }

    function parseBitXor(): any {
      let left = parseBitAnd();
      while (matchOp('^')) {
        left = { type: 'Binary', op: '^', left, right: parseBitAnd() };
      }
      return left;
    }

    function parseBitAnd(): any {
      let left = parseEquality();
      while (matchOp('&')) {
        left = { type: 'Binary', op: '&', left, right: parseEquality() };
      }
      return left;
    }

    function parseEquality(): any {
      let left = parseRelational();
      while (true) {
        if (matchOp('===')) left = { type: 'Binary', op: '===', left, right: parseRelational() };
        else if (matchOp('!==')) left = { type: 'Binary', op: '!==', left, right: parseRelational() };
        else if (matchOp('==')) left = { type: 'Binary', op: '==', left, right: parseRelational() };
        else if (matchOp('!=')) left = { type: 'Binary', op: '!=', left, right: parseRelational() };
        else break;
      }
      return left;
    }

    function parseRelational(): any {
      let left = parseShift();
      while (true) {
        if (matchOp('<=')) left = { type: 'Binary', op: '<=', left, right: parseShift() };
        else if (matchOp('>=')) left = { type: 'Binary', op: '>=', left, right: parseShift() };
        else if (matchOp('<')) left = { type: 'Binary', op: '<', left, right: parseShift() };
        else if (matchOp('>')) left = { type: 'Binary', op: '>', left, right: parseShift() };
        else break;
      }
      return left;
    }

    function parseShift(): any {
      let left = parseAdditive();
      while (true) {
        if (matchOp('<<')) left = { type: 'Binary', op: '<<', left, right: parseAdditive() };
        else if (matchOp('>>')) left = { type: 'Binary', op: '>>', left, right: parseAdditive() };
        else if (matchOp('>>>')) left = { type: 'Binary', op: '>>>', left, right: parseAdditive() };
        else break;
      }
      return left;
    }

    function parseAdditive(): any {
      let left = parseMultiplicative();
      while (true) {
        if (matchOp('+')) left = { type: 'Binary', op: '+', left, right: parseMultiplicative() };
        else if (matchOp('-')) left = { type: 'Binary', op: '-', left, right: parseMultiplicative() };
        else break;
      }
      return left;
    }

    function parseMultiplicative(): any {
      let left = parsePower();
      while (true) {
        if (matchOp('*')) left = { type: 'Binary', op: '*', left, right: parsePower() };
        else if (matchOp('/')) left = { type: 'Binary', op: '/', left, right: parsePower() };
        else if (matchOp('%')) left = { type: 'Binary', op: '%', left, right: parsePower() };
        else break;
      }
      return left;
    }

    function parsePower(): any {
      const left = parseUnary();
      if (matchOp('**')) {
        return { type: 'Binary', op: '**', left, right: parsePower() };
      }
      return left;
    }

    function parseUnary(): any {
      if (matchOp('!')) return { type: 'Unary', op: '!', arg: parseUnary() };
      if (matchOp('-')) return { type: 'Unary', op: '-', arg: parseUnary() };
      if (matchOp('+')) return { type: 'Unary', op: '+', arg: parseUnary() };
      if (matchOp('~')) return { type: 'Unary', op: '~', arg: parseUnary() };
      if (matchKw('typeof')) return { type: 'Unary', op: 'typeof', arg: parseUnary() };
      if (matchKw('void')) return { type: 'Unary', op: 'void', arg: parseUnary() };
      if (matchOp('++')) return { type: 'Update', op: '++', prefix: true, arg: parseUnary() };
      if (matchOp('--')) return { type: 'Update', op: '--', prefix: true, arg: parseUnary() };
      if (matchKw('new')) {
        const callee = parseMemberOnly();
        const args: any[] = [];
        if (matchPunct('(')) {
          if (!matchPunct(')')) {
            while (true) {
              args.push(parseAssignment());
              if (matchPunct(',')) {
                if (matchPunct(')')) break;
                continue;
              }
              expectPunct(')');
              break;
            }
          }
        }
        return { type: 'New', callee, args };
      }
      return parsePostfix();
    }

    function parseMemberOnly(): any {
      let node = parsePrimary();
      while (true) {
        if (matchPunct('.')) {
          const prop = consume();
          if (prop.kind !== 'ident' && prop.kind !== 'kw') {
            throw new SyntaxError(`Expected property name after '.', got '${prop.value}'`);
          }
          node = { type: 'Member', object: node, property: prop.value, computed: false };
          continue;
        }
        if (matchPunct('[')) {
          const propExpr = parseExpression();
          expectPunct(']');
          node = { type: 'Member', object: node, property: propExpr, computed: true };
          continue;
        }
        break;
      }
      return node;
    }

    function parsePostfix(): any {
      let node = parsePrimary();
      while (true) {
        if (matchPunct('.')) {
          const prop = consume();
          if (prop.kind !== 'ident' && prop.kind !== 'kw') {
            throw new SyntaxError(`Expected property name after '.', got '${prop.value}'`);
          }
          node = { type: 'Member', object: node, property: prop.value, computed: false };
          continue;
        }
        if (matchPunct('[')) {
          const propExpr = parseExpression();
          expectPunct(']');
          node = { type: 'Member', object: node, property: propExpr, computed: true };
          continue;
        }
        if (matchPunct('(')) {
          const args: any[] = [];
          if (!matchPunct(')')) {
            while (true) {
              if (matchPunct('...')) {
                args.push({ type: 'Spread', arg: parseAssignment() });
              } else {
                args.push(parseAssignment());
              }
              if (matchPunct(',')) {
                if (matchPunct(')')) break;
                continue;
              }
              expectPunct(')');
              break;
            }
          }
          node = { type: 'Call', callee: node, args };
          continue;
        }
        if (matchOp('++')) {
          node = { type: 'Update', op: '++', prefix: false, arg: node };
          continue;
        }
        if (matchOp('--')) {
          node = { type: 'Update', op: '--', prefix: false, arg: node };
          continue;
        }
        break;
      }
      return node;
    }

    function parsePrimary(): any {
      const t = peek();
      if (t.kind === 'num') {
        consume();
        return { type: 'Literal', value: t.numValue! };
      }
      if (t.kind === 'str') {
        consume();
        return { type: 'Literal', value: t.value };
      }
      if (t.kind === 'tmpl') {
        consume();
        const parts = (t.tmplParts || []).map((part) =>
          part.kind === 'str'
            ? { kind: 'str', value: part.value }
            : { kind: 'expr', ast: parseJsSource(part.source, true) },
        );
        return { type: 'Template', parts };
      }
      if (t.kind === 'kw') {
        if (t.value === 'true') {
          consume();
          return { type: 'Literal', value: true };
        }
        if (t.value === 'false') {
          consume();
          return { type: 'Literal', value: false };
        }
        if (t.value === 'null') {
          consume();
          return { type: 'Literal', value: null };
        }
        if (t.value === 'undefined') {
          consume();
          return { type: 'Literal', value: undefined };
        }
        if (t.value === 'function') {
          consume();
          let name = '';
          if (peek().kind === 'ident') name = consume().value;
          const params = parseParams();
          const body = parseBlock();
          return { type: 'FuncExpr', name, params, body };
        }
      }
      if (t.kind === 'ident') {
        consume();
        return { type: 'Ident', name: t.value };
      }
      if (t.kind === 'punct' && t.value === '(') {
        consume();
        const expr = parseExpression();
        expectPunct(')');
        return expr;
      }
      if (t.kind === 'punct' && t.value === '[') {
        consume();
        const elements: any[] = [];
        if (!matchPunct(']')) {
          while (true) {
            if (matchPunct('...')) {
              elements.push({ type: 'Spread', arg: parseAssignment() });
            } else {
              elements.push(parseAssignment());
            }
            if (matchPunct(',')) {
              if (matchPunct(']')) break;
              continue;
            }
            expectPunct(']');
            break;
          }
        }
        return { type: 'ArrayLit', elements };
      }
      if (t.kind === 'punct' && t.value === '{') {
        consume();
        const props: Array<{ key: string; value: any }> = [];
        if (!matchPunct('}')) {
          while (true) {
            const keyTok = consume();
            let key: string;
            if (keyTok.kind === 'ident' || keyTok.kind === 'kw' || keyTok.kind === 'str' || keyTok.kind === 'num') {
              key = keyTok.value;
            } else {
              throw new SyntaxError(`Unexpected property key '${keyTok.value}'`);
            }
            let value: any;
            if (matchOp(':')) {
              value = parseAssignment();
            } else if (keyTok.kind === 'ident') {
              value = { type: 'Ident', name: keyTok.value };
            } else {
              throw new SyntaxError(`Expected ':' after property key '${key}'`);
            }
            props.push({ key, value });
            if (matchPunct(',')) {
              if (matchPunct('}')) break;
              continue;
            }
            expectPunct('}');
            break;
          }
        }
        return { type: 'ObjectLit', props };
      }
      throw new SyntaxError(`Unexpected token '${t.value || t.kind}'`);
    }

    if (asExpression) {
      const expr = parseExpression();
      if (peek().kind !== 'eof') {
        throw new SyntaxError(`Unexpected trailing token '${peek().value}'`);
      }
      return expr;
    }
    return parseProgram();
  }

  interface Scope {
    parent: Scope | null;
    bindings: Record<string, { value: any; isConst: boolean }>;
  }

  function createScope(parent: Scope | null): Scope {
    return { parent, bindings: Object.create(null) };
  }

  function defineVar(scope: Scope, name: string, value: any, isConst: boolean): void {
    if (BLOCKED_PROPS.has(name) || BLOCKED_GLOBALS.has(name)) {
      throw new Error('Sandbox violation: restricted identifier access');
    }
    scope.bindings[name] = { value, isConst };
  }

  function resolveBinding(scope: Scope, name: string): { value: any; isConst: boolean } | null {
    let cur: Scope | null = scope;
    while (cur) {
      if (Object.prototype.hasOwnProperty.call(cur.bindings, name)) {
        return cur.bindings[name];
      }
      cur = cur.parent;
    }
    return null;
  }

  function lookupVar(scope: Scope, name: string): any {
    if (BLOCKED_PROPS.has(name)) {
      throw new Error('Sandbox violation: restricted property access');
    }
    if (BLOCKED_GLOBALS.has(name)) {
      throw new Error('Sandbox violation: restricted identifier access');
    }
    const binding = resolveBinding(scope, name);
    if (!binding) {
      throw new ReferenceError(`${name} is not defined`);
    }
    return binding.value;
  }

  function assignVar(scope: Scope, name: string, value: any): any {
    if (BLOCKED_PROPS.has(name)) {
      throw new Error('Sandbox violation: restricted property access');
    }
    if (BLOCKED_GLOBALS.has(name)) {
      throw new Error('Sandbox violation: restricted identifier access');
    }
    const binding = resolveBinding(scope, name);
    if (!binding) {
      throw new ReferenceError(`${name} is not defined`);
    }
    if (binding.isConst) {
      throw new TypeError(`Assignment to constant variable '${name}'`);
    }
    binding.value = value;
    return value;
  }

  function sanitizeParsedJson(val: any): any {
    if (val === null || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map((item) => sanitizeParsedJson(item));
    const clean: Record<string, any> = Object.create(null);
    for (const key of Object.keys(val)) {
      if (BLOCKED_PROPS.has(key)) continue;
      clean[key] = sanitizeParsedJson(val[key]);
    }
    return clean;
  }

  function getArrayMethod(arr: any[], key: string): SandboxCallable | undefined {
    switch (key) {
      case 'push':
        return makeCallable('push', (args) => arr.push(...args));
      case 'pop':
        return makeCallable('pop', () => arr.pop());
      case 'shift':
        return makeCallable('shift', () => arr.shift());
      case 'unshift':
        return makeCallable('unshift', (args) => arr.unshift(...args));
      case 'join':
        return makeCallable('join', (args) => arr.map((x) => (x == null ? '' : formatValue(x))).join(args.length > 0 && args[0] !== undefined ? String(args[0]) : ','));
      case 'slice':
        return makeCallable('slice', (args) => arr.slice(args[0], args[1]));
      case 'concat':
        return makeCallable('concat', (args) => arr.concat(...args));
      case 'includes':
        return makeCallable('includes', (args) => arr.includes(args[0], args[1]));
      case 'indexOf':
        return makeCallable('indexOf', (args) => arr.indexOf(args[0], args[1]));
      case 'lastIndexOf':
        return makeCallable('lastIndexOf', (args) => (args.length > 1 ? arr.lastIndexOf(args[0], args[1]) : arr.lastIndexOf(args[0])));
      case 'reverse':
        return makeCallable('reverse', () => arr.reverse());
      case 'flat':
        return makeCallable('flat', (args) => arr.flat(args[0] ?? 1));
      case 'map':
        return makeCallable('map', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.map callback is not a function');
          const out: any[] = [];
          for (let i = 0; i < arr.length; i += 1) {
            tick();
            out.push(cb.invoke([arr[i], i, arr]));
          }
          return out;
        });
      case 'filter':
        return makeCallable('filter', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.filter callback is not a function');
          const out: any[] = [];
          for (let i = 0; i < arr.length; i += 1) {
            tick();
            if (cb.invoke([arr[i], i, arr])) out.push(arr[i]);
          }
          return out;
        });
      case 'reduce':
        return makeCallable('reduce', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.reduce callback is not a function');
          let startIdx = 0;
          let acc: any;
          if (args.length >= 2) {
            acc = args[1];
          } else {
            if (arr.length === 0) throw new TypeError('Reduce of empty array with no initial value');
            acc = arr[0];
            startIdx = 1;
          }
          for (let i = startIdx; i < arr.length; i += 1) {
            tick();
            acc = cb.invoke([acc, arr[i], i, arr]);
          }
          return acc;
        });
      case 'forEach':
        return makeCallable('forEach', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.forEach callback is not a function');
          for (let i = 0; i < arr.length; i += 1) {
            tick();
            cb.invoke([arr[i], i, arr]);
          }
          return undefined;
        });
      case 'find':
        return makeCallable('find', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.find callback is not a function');
          for (let i = 0; i < arr.length; i += 1) {
            tick();
            if (cb.invoke([arr[i], i, arr])) return arr[i];
          }
          return undefined;
        });
      case 'findIndex':
        return makeCallable('findIndex', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.findIndex callback is not a function');
          for (let i = 0; i < arr.length; i += 1) {
            tick();
            if (cb.invoke([arr[i], i, arr])) return i;
          }
          return -1;
        });
      case 'some':
        return makeCallable('some', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.some callback is not a function');
          for (let i = 0; i < arr.length; i += 1) {
            tick();
            if (cb.invoke([arr[i], i, arr])) return true;
          }
          return false;
        });
      case 'every':
        return makeCallable('every', (args) => {
          const cb = args[0];
          if (!isCallable(cb)) throw new TypeError('Array.prototype.every callback is not a function');
          for (let i = 0; i < arr.length; i += 1) {
            tick();
            if (!cb.invoke([arr[i], i, arr])) return false;
          }
          return true;
        });
      case 'sort':
        return makeCallable('sort', (args) => {
          const cb = args[0];
          if (cb === undefined) return arr.sort();
          if (!isCallable(cb)) throw new TypeError('Array.prototype.sort comparator is not a function');
          return arr.sort((a, b) => {
            tick();
            return Number(cb.invoke([a, b]));
          });
        });
      default:
        return undefined;
    }
  }

  function getStringMethod(str: string, key: string): SandboxCallable | undefined {
    switch (key) {
      case 'slice':
        return makeCallable('slice', (args) => str.slice(args[0], args[1]));
      case 'substring':
        return makeCallable('substring', (args) => str.substring(args[0], args[1]));
      case 'split':
        return makeCallable('split', (args) => str.split(args[0], args[1]));
      case 'trim':
        return makeCallable('trim', () => str.trim());
      case 'trimStart':
        return makeCallable('trimStart', () => str.trimStart());
      case 'trimEnd':
        return makeCallable('trimEnd', () => str.trimEnd());
      case 'toLowerCase':
        return makeCallable('toLowerCase', () => str.toLowerCase());
      case 'toUpperCase':
        return makeCallable('toUpperCase', () => str.toUpperCase());
      case 'includes':
        return makeCallable('includes', (args) => str.includes(String(args[0]), args[1]));
      case 'indexOf':
        return makeCallable('indexOf', (args) => str.indexOf(String(args[0]), args[1]));
      case 'lastIndexOf':
        return makeCallable('lastIndexOf', (args) => str.lastIndexOf(String(args[0]), args[1]));
      case 'startsWith':
        return makeCallable('startsWith', (args) => str.startsWith(String(args[0]), args[1]));
      case 'endsWith':
        return makeCallable('endsWith', (args) => str.endsWith(String(args[0]), args[1]));
      case 'replace':
        return makeCallable('replace', (args) => str.replace(String(args[0]), String(args[1])));
      case 'replaceAll':
        return makeCallable('replaceAll', (args) => str.split(String(args[0])).join(String(args[1])));
      case 'repeat':
        return makeCallable('repeat', (args) => {
          const count = Number(args[0]);
          if (!Number.isFinite(count) || count < 0 || count > 10_000) {
            throw new RangeError('Invalid repeat count');
          }
          return str.repeat(count);
        });
      case 'padStart':
        return makeCallable('padStart', (args) => str.padStart(Number(args[0]), args[1] !== undefined ? String(args[1]) : undefined));
      case 'padEnd':
        return makeCallable('padEnd', (args) => str.padEnd(Number(args[0]), args[1] !== undefined ? String(args[1]) : undefined));
      case 'charAt':
        return makeCallable('charAt', (args) => str.charAt(Number(args[0] ?? 0)));
      case 'charCodeAt':
        return makeCallable('charCodeAt', (args) => str.charCodeAt(Number(args[0] ?? 0)));
      default:
        return undefined;
    }
  }

  function getProp(obj: any, rawKey: any): any {
    const key = String(rawKey);
    if (BLOCKED_PROPS.has(key)) {
      throw new Error('Sandbox violation: restricted property access');
    }
    if (obj === null || obj === undefined) {
      throw new TypeError(`Cannot read properties of ${String(obj)} (reading '${key}')`);
    }
    if (isCallable(obj)) {
      if (obj.props && Object.prototype.hasOwnProperty.call(obj.props, key)) {
        return obj.props[key];
      }
      if (key === 'name') return obj.name;
      return undefined;
    }
    if (Array.isArray(obj)) {
      if (key === 'length') return obj.length;
      if (/^\d+$/.test(key)) return obj[Number(key)];
      return getArrayMethod(obj, key);
    }
    if (typeof obj === 'string') {
      if (key === 'length') return obj.length;
      if (/^\d+$/.test(key)) return obj[Number(key)];
      return getStringMethod(obj, key);
    }
    if (typeof obj === 'number') {
      if (key === 'toFixed') return makeCallable('toFixed', (args) => obj.toFixed(args[0]));
      if (key === 'toString') return makeCallable('toString', (args) => obj.toString(args[0]));
      return undefined;
    }
    if (typeof obj === 'boolean') {
      if (key === 'toString') return makeCallable('toString', () => String(obj));
      return undefined;
    }
    if (typeof obj === 'object') {
      return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
    }
    return undefined;
  }

  function setProp(obj: any, rawKey: any, value: any): any {
    const key = String(rawKey);
    if (BLOCKED_PROPS.has(key)) {
      throw new Error('Sandbox violation: restricted property access');
    }
    if (obj === null || obj === undefined || typeof obj !== 'object' || isCallable(obj)) {
      throw new TypeError(`Cannot set property '${key}' on ${typeof obj}`);
    }
    if (Object.isFrozen(obj)) {
      throw new TypeError(`Cannot assign to read-only property '${key}'`);
    }
    obj[key] = value;
    return value;
  }

  function createUserCallable(name: string, params: string[], body: any, closure: Scope): SandboxCallable {
    return makeCallable(name, (args: any[]) => {
      callDepth += 1;
      if (callDepth > MAX_CALL_DEPTH) {
        callDepth -= 1;
        throw new RangeError('Maximum call stack size exceeded');
      }
      const fnScope = createScope(closure);
      for (let i = 0; i < params.length; i += 1) {
        defineVar(fnScope, params[i], args[i], false);
      }
      try {
        if (body.type === 'Block') {
          execBlock(body.body, fnScope);
          return undefined;
        }
        return evalExpr(body, fnScope);
      } catch (err) {
        if (err instanceof ReturnSignal) return err.value;
        throw err;
      } finally {
        callDepth -= 1;
      }
    });
  }

  function hoistFunctions(stmts: any[], scope: Scope): void {
    for (const stmt of stmts) {
      if (stmt.type === 'FuncDecl') {
        defineVar(scope, stmt.name, createUserCallable(stmt.name, stmt.params, stmt.body, scope), false);
      }
    }
  }

  function execBlock(stmts: any[], scope: Scope): void {
    hoistFunctions(stmts, scope);
    for (const stmt of stmts) {
      execStmt(stmt, scope);
    }
  }

  function execStmt(stmt: any, scope: Scope): void {
    tick();
    switch (stmt.type) {
      case 'Empty':
      case 'FuncDecl':
        return;
      case 'Block':
        execBlock(stmt.body, createScope(scope));
        return;
      case 'VarDecl':
        for (const decl of stmt.decls) {
          const val = decl.init ? evalExpr(decl.init, scope) : undefined;
          defineVar(scope, decl.name, val, stmt.kind === 'const');
        }
        return;
      case 'ExprStmt':
        evalExpr(stmt.expr, scope);
        return;
      case 'If':
        if (evalExpr(stmt.test, scope)) {
          execStmt(stmt.consequent, scope);
        } else if (stmt.alternate) {
          execStmt(stmt.alternate, scope);
        }
        return;
      case 'While':
        while (evalExpr(stmt.test, scope)) {
          tick();
          try {
            execStmt(stmt.body, scope);
          } catch (err) {
            if (err instanceof BreakSignal) break;
            if (err instanceof ContinueSignal) continue;
            throw err;
          }
        }
        return;
      case 'For': {
        const loopScope = createScope(scope);
        if (stmt.init) {
          if (stmt.init.type === 'VarDecl') execStmt(stmt.init, loopScope);
          else evalExpr(stmt.init, loopScope);
        }
        while (!stmt.test || evalExpr(stmt.test, loopScope)) {
          tick();
          try {
            execStmt(stmt.body, loopScope);
          } catch (err) {
            if (err instanceof BreakSignal) break;
            if (err instanceof ContinueSignal) {
              if (stmt.update) evalExpr(stmt.update, loopScope);
              continue;
            }
            throw err;
          }
          if (stmt.update) evalExpr(stmt.update, loopScope);
        }
        return;
      }
      case 'ForOf': {
        const iterable = evalExpr(stmt.iterable, scope);
        if (!Array.isArray(iterable) && typeof iterable !== 'string') {
          throw new TypeError('for..of target is not iterable');
        }
        for (const item of iterable) {
          tick();
          const iterScope = createScope(scope);
          if (stmt.declKind) {
            defineVar(iterScope, stmt.varName, item, stmt.declKind === 'const');
          } else {
            assignVar(scope, stmt.varName, item);
          }
          try {
            execStmt(stmt.body, iterScope);
          } catch (err) {
            if (err instanceof BreakSignal) break;
            if (err instanceof ContinueSignal) continue;
            throw err;
          }
        }
        return;
      }
      case 'Return':
        throw new ReturnSignal(stmt.argument ? evalExpr(stmt.argument, scope) : undefined);
      case 'Break':
        throw new BreakSignal();
      case 'Continue':
        throw new ContinueSignal();
      case 'Throw': {
        const val = evalExpr(stmt.argument, scope);
        throw { __socratesThrown: true, value: val };
      }
      case 'Try': {
        try {
          execBlock(stmt.block.body, createScope(scope));
        } catch (err) {
          if (
            err instanceof TimeoutSignal ||
            err instanceof ReturnSignal ||
            err instanceof BreakSignal ||
            err instanceof ContinueSignal
          ) {
            throw err;
          }
          if (!stmt.handler) throw err;
          const catchScope = createScope(scope);
          if (stmt.handler.param) {
            let caughtVal: any;
            if (err && typeof err === 'object' && (err as any).__socratesThrown) {
              caughtVal = (err as any).value;
            } else {
              const safeErr: Record<string, any> = Object.create(null);
              safeErr.name = err instanceof Error ? err.name : 'Error';
              safeErr.message = err instanceof Error ? err.message : String(err);
              caughtVal = safeErr;
            }
            defineVar(catchScope, stmt.handler.param, caughtVal, false);
          }
          execBlock(stmt.handler.body.body, catchScope);
        } finally {
          if (stmt.finalizer) {
            execBlock(stmt.finalizer.body, createScope(scope));
          }
        }
        return;
      }
      default:
        throw new SyntaxError(`Unsupported statement '${stmt.type}'`);
    }
  }

  function applyCompound(op: string, current: any, rhs: any): any {
    switch (op) {
      case '=': return rhs;
      case '+=': return current + rhs;
      case '-=': return current - rhs;
      case '*=': return current * rhs;
      case '/=': return current / rhs;
      case '%=': return current % rhs;
      default: throw new SyntaxError(`Unsupported assignment operator '${op}'`);
    }
  }

  function evalExpr(node: any, scope: Scope): any {
    tick();
    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'Ident':
        return lookupVar(scope, node.name);
      case 'Template': {
        let out = '';
        for (const part of node.parts) {
          if (part.kind === 'str') out += part.value;
          else out += formatValue(evalExpr(part.ast, scope));
        }
        return out;
      }
      case 'ArrayLit': {
        const arr: any[] = [];
        for (const el of node.elements) {
          if (el.type === 'Spread') {
            const val = evalExpr(el.arg, scope);
            if (!Array.isArray(val) && typeof val !== 'string') {
              throw new TypeError('Spread target is not iterable');
            }
            for (const item of val) arr.push(item);
          } else {
            arr.push(evalExpr(el, scope));
          }
        }
        return arr;
      }
      case 'ObjectLit': {
        const obj: Record<string, any> = Object.create(null);
        for (const prop of node.props) {
          if (BLOCKED_PROPS.has(prop.key)) {
            throw new Error('Sandbox violation: restricted property access');
          }
          obj[prop.key] = evalExpr(prop.value, scope);
        }
        return obj;
      }
      case 'ArrowFunc':
        return createUserCallable('arrow', node.params, node.body, scope);
      case 'FuncExpr':
        return createUserCallable(node.name || 'anonymous', node.params, node.body, scope);
      case 'Member': {
        const target = evalExpr(node.object, scope);
        const key = node.computed ? evalExpr(node.property, scope) : node.property;
        return getProp(target, key);
      }
      case 'Call': {
        const callee = evalExpr(node.callee, scope);
        if (!isCallable(callee)) {
          throw new TypeError('Callee is not a function');
        }
        const args: any[] = [];
        for (const arg of node.args) {
          if (arg.type === 'Spread') {
            const val = evalExpr(arg.arg, scope);
            if (!Array.isArray(val) && typeof val !== 'string') {
              throw new TypeError('Spread argument is not iterable');
            }
            for (const item of val) args.push(item);
          } else {
            args.push(evalExpr(arg, scope));
          }
        }
        return callee.invoke(args);
      }
      case 'New': {
        const callee = evalExpr(node.callee, scope);
        if (!isCallable(callee)) {
          throw new TypeError('Constructor is not a function');
        }
        const args = node.args.map((a: any) => evalExpr(a, scope));
        return callee.invoke(args);
      }
      case 'Unary': {
        if (node.op === 'typeof') {
          if (node.arg.type === 'Ident') {
            if (BLOCKED_GLOBALS.has(node.arg.name)) {
              throw new Error('Sandbox violation: restricted identifier access');
            }
            const b = resolveBinding(scope, node.arg.name);
            if (!b) return 'undefined';
            return isCallable(b.value) ? 'function' : typeof b.value;
          }
          const v = evalExpr(node.arg, scope);
          return isCallable(v) ? 'function' : typeof v;
        }
        const v = evalExpr(node.arg, scope);
        if (node.op === '!') return !v;
        if (node.op === '-') return -v;
        if (node.op === '+') return +v;
        if (node.op === '~') return ~v;
        if (node.op === 'void') return undefined;
        return v;
      }
      case 'Update': {
        const delta = node.op === '++' ? 1 : -1;
        if (node.arg.type === 'Ident') {
          const prev = Number(lookupVar(scope, node.arg.name));
          const next = prev + delta;
          assignVar(scope, node.arg.name, next);
          return node.prefix ? next : prev;
        }
        if (node.arg.type === 'Member') {
          const target = evalExpr(node.arg.object, scope);
          const key = node.arg.computed ? evalExpr(node.arg.property, scope) : node.arg.property;
          const prev = Number(getProp(target, key));
          const next = prev + delta;
          setProp(target, key, next);
          return node.prefix ? next : prev;
        }
        throw new SyntaxError('Invalid left-hand side expression in update');
      }
      case 'Assign': {
        const rhs = evalExpr(node.right, scope);
        if (node.left.type === 'Ident') {
          const nextVal =
            node.op === '=' ? rhs : applyCompound(node.op, lookupVar(scope, node.left.name), rhs);
          return assignVar(scope, node.left.name, nextVal);
        }
        if (node.left.type === 'Member') {
          const target = evalExpr(node.left.object, scope);
          const key = node.left.computed ? evalExpr(node.left.property, scope) : node.left.property;
          const nextVal =
            node.op === '=' ? rhs : applyCompound(node.op, getProp(target, key), rhs);
          return setProp(target, key, nextVal);
        }
        throw new SyntaxError('Invalid left-hand side in assignment');
      }
      case 'Logical': {
        const left = evalExpr(node.left, scope);
        if (node.op === '&&') return left ? evalExpr(node.right, scope) : left;
        if (node.op === '||') return left ? left : evalExpr(node.right, scope);
        if (node.op === '??') return left !== null && left !== undefined ? left : evalExpr(node.right, scope);
        return left;
      }
      case 'Ternary':
        return evalExpr(node.test, scope)
          ? evalExpr(node.consequent, scope)
          : evalExpr(node.alternate, scope);
      case 'Binary': {
        const l = evalExpr(node.left, scope);
        const r = evalExpr(node.right, scope);
        switch (node.op) {
          case '+': return l + r;
          case '-': return l - r;
          case '*': return l * r;
          case '/': return l / r;
          case '%': return l % r;
          case '**': return Math.pow(l, r);
          case '<<': return l << r;
          case '>>': return l >> r;
          case '>>>': return l >>> r;
          case '<': return l < r;
          case '<=': return l <= r;
          case '>': return l > r;
          case '>=': return l >= r;
          case '==': return l == r;
          case '!=': return l != r;
          case '===': return l === r;
          case '!==': return l !== r;
          case '&': return l & r;
          case '^': return l ^ r;
          case '|': return l | r;
          default: throw new SyntaxError(`Unsupported binary operator '${node.op}'`);
        }
      }
      default:
        throw new SyntaxError(`Unsupported expression '${node.type}'`);
    }
  }

  // Build frozen, prototype-free sandbox globals
  const globalScope = createScope(null);

  const consoleObj: Record<string, any> = Object.create(null);
  const logFn = makeCallable('log', (args) => {
    logs.push(args.map((a) => formatValue(a)).join(' '));
    return undefined;
  });
  consoleObj.log = logFn;
  consoleObj.error = makeCallable('error', (args) => {
    logs.push(args.map((a) => formatValue(a)).join(' '));
    return undefined;
  });
  consoleObj.warn = makeCallable('warn', (args) => {
    logs.push(args.map((a) => formatValue(a)).join(' '));
    return undefined;
  });
  Object.freeze(consoleObj);
  defineVar(globalScope, 'console', consoleObj, true);

  const readStdin = makeCallable('readline', () => stdinLines[stdinIdx++] ?? '');
  defineVar(globalScope, 'readline', readStdin, true);
  defineVar(globalScope, 'input', readStdin, true);

  const mathObj: Record<string, any> = Object.create(null);
  mathObj.PI = Math.PI;
  mathObj.E = Math.E;
  mathObj.LN2 = Math.LN2;
  mathObj.LN10 = Math.LN10;
  mathObj.SQRT2 = Math.SQRT2;
  for (const fnName of [
    'abs',
    'acos',
    'asin',
    'atan',
    'atan2',
    'cbrt',
    'ceil',
    'clz32',
    'cos',
    'exp',
    'floor',
    'fround',
    'hypot',
    'imul',
    'log',
    'log10',
    'log2',
    'max',
    'min',
    'pow',
    'random',
    'round',
    'sign',
    'sin',
    'sqrt',
    'tan',
    'trunc',
  ] as const) {
    const nativeFn = Math[fnName] as (...nums: number[]) => number;
    mathObj[fnName] = makeCallable(fnName, (args) => nativeFn(...args.map((x) => Number(x))));
  }
  Object.freeze(mathObj);
  defineVar(globalScope, 'Math', mathObj, true);

  const numberProps: Record<string, any> = Object.create(null);
  numberProps.isNaN = makeCallable('isNaN', (args) => Number.isNaN(args[0]));
  numberProps.isFinite = makeCallable('isFinite', (args) => Number.isFinite(args[0]));
  numberProps.isInteger = makeCallable('isInteger', (args) => Number.isInteger(args[0]));
  numberProps.parseInt = makeCallable('parseInt', (args) => Number.parseInt(String(args[0]), args[1]));
  numberProps.parseFloat = makeCallable('parseFloat', (args) => Number.parseFloat(String(args[0])));
  numberProps.MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
  numberProps.MIN_SAFE_INTEGER = Number.MIN_SAFE_INTEGER;
  Object.freeze(numberProps);
  defineVar(globalScope, 'Number', makeCallable('Number', (args) => Number(args[0]), numberProps), true);

  const stringProps: Record<string, any> = Object.create(null);
  stringProps.fromCharCode = makeCallable('fromCharCode', (args) =>
    String.fromCharCode(...args.map((x) => Number(x))),
  );
  Object.freeze(stringProps);
  defineVar(
    globalScope,
    'String',
    makeCallable('String', (args) => (args.length === 0 ? '' : formatValue(args[0])), stringProps),
    true,
  );

  defineVar(globalScope, 'Boolean', makeCallable('Boolean', (args) => Boolean(args[0])), true);

  const arrayObj: Record<string, any> = Object.create(null);
  arrayObj.isArray = makeCallable('isArray', (args) => Array.isArray(args[0]));
  arrayObj.from = makeCallable('from', (args) => {
    const src = args[0];
    if (Array.isArray(src)) return [...src];
    if (typeof src === 'string') return Array.from(src);
    return [];
  });
  Object.freeze(arrayObj);
  defineVar(globalScope, 'Array', arrayObj, true);

  const objectObj: Record<string, any> = Object.create(null);
  objectObj.keys = makeCallable('keys', (args) => {
    const target = args[0];
    if (!target || typeof target !== 'object' || isCallable(target)) return [];
    return Object.keys(target).filter((k) => !BLOCKED_PROPS.has(k));
  });
  objectObj.values = makeCallable('values', (args) => {
    const target = args[0];
    if (!target || typeof target !== 'object' || isCallable(target)) return [];
    return Object.keys(target)
      .filter((k) => !BLOCKED_PROPS.has(k))
      .map((k) => target[k]);
  });
  objectObj.entries = makeCallable('entries', (args) => {
    const target = args[0];
    if (!target || typeof target !== 'object' || isCallable(target)) return [];
    return Object.keys(target)
      .filter((k) => !BLOCKED_PROPS.has(k))
      .map((k) => [k, target[k]]);
  });
  Object.freeze(objectObj);
  defineVar(globalScope, 'Object', objectObj, true);

  const jsonObj: Record<string, any> = Object.create(null);
  jsonObj.stringify = makeCallable('stringify', (args) => JSON.stringify(args[0], undefined, args[2]));
  jsonObj.parse = makeCallable('parse', (args) => sanitizeParsedJson(JSON.parse(String(args[0]))));
  Object.freeze(jsonObj);
  defineVar(globalScope, 'JSON', jsonObj, true);

  defineVar(globalScope, 'Error', makeCallable('Error', (args) => {
    const e: Record<string, any> = Object.create(null);
    e.name = 'Error';
    e.message = args[0] !== undefined ? formatValue(args[0]) : '';
    return e;
  }), true);

  defineVar(globalScope, 'parseInt', makeCallable('parseInt', (args) => parseInt(String(args[0]), args[1])), true);
  defineVar(globalScope, 'parseFloat', makeCallable('parseFloat', (args) => parseFloat(String(args[0]))), true);
  defineVar(globalScope, 'isNaN', makeCallable('isNaN', (args) => isNaN(args[0])), true);
  defineVar(globalScope, 'isFinite', makeCallable('isFinite', (args) => isFinite(args[0])), true);
  defineVar(globalScope, 'NaN', Number.NaN, true);
  defineVar(globalScope, 'Infinity', Number.POSITIVE_INFINITY, true);

  try {
    const program = parseJsSource(code, false);
    execBlock(program.body, globalScope);
    return {
      ok: true,
      exitCode: 0,
      stdout: logs.join('\n'),
      stderr: '',
      timedOut: false,
    };
  } catch (err) {
    if (err instanceof TimeoutSignal) {
      return {
        ok: false,
        exitCode: 124,
        stdout: logs.join('\n'),
        stderr: `TimeoutError: JS execution exceeded operation budget (${stepLimit} steps)`,
        timedOut: true,
      };
    }
    if (err && typeof err === 'object' && (err as any).__socratesThrown) {
      const thrown = (err as any).value;
      const msg =
        thrown && typeof thrown === 'object' && typeof thrown.message === 'string'
          ? thrown.message
          : formatValue(thrown);
      return {
        ok: false,
        exitCode: 1,
        stdout: logs.join('\n'),
        stderr: msg,
        timedOut: false,
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      exitCode: 1,
      stdout: logs.join('\n'),
      stderr: msg,
      timedOut: false,
    };
  }
}

/**
 * Deterministic multi-language code runner, test-case grader, prediction
 * checker, and Socratic error coach for Core Engine and Vitest.
 */
export async function evaluateSandboxedCode(
  request: EvaluateSandboxedCodeRequest,
): Promise<CodeRunResult> {
  const start = performance.now();
  const timeoutMs = request.timeoutMs ?? 1500;
  const maxSteps = Math.max(500, Math.min(50_000, timeoutMs * 40));

  async function runOnce(stdinVal: string): Promise<EvalOutcome> {
    switch (request.language) {
      case 'python':
        return runPythonSubset(request.code, stdinVal, maxSteps);
      case 'c':
      case 'cpp':
        return runCSubset(request.code, stdinVal, maxSteps);
      case 'sql':
        return runSqlSubset(request.code);
      case 'javascript':
        return runJavascriptAst(request.code, stdinVal, maxSteps);
      default:
        return {
          ok: false,
          exitCode: 1,
          stdout: '',
          stderr: `Unsupported language: ${String(request.language)}`,
          timedOut: false,
        };
    }
  }

  const primary = await runOnce(request.stdin ?? '');
  const testResults: CodeRunResult['testResults'] = [];
  let firstFailed: { expected: string; actual: string } | null = null;

  if (primary.ok && Array.isArray(request.testCases) && request.testCases.length > 0) {
    for (const tc of request.testCases) {
      const tcOutcome = tc.input ? await runOnce(tc.input) : primary;
      const actual = tcOutcome.stdout.trim();
      const expected = tc.expectedStdout.trim();
      const passed = tcOutcome.ok && actual === expected;
      if (!passed && !firstFailed) {
        firstFailed = { expected, actual };
      }
      testResults.push({
        id: tc.id,
        name: tc.name,
        passed,
        expected: tc.hidden ? '[hidden]' : expected,
        actual,
      });
    }
  }

  const predictionMatched =
    typeof request.predictedOutput === 'string'
      ? primary.stdout.trim() === request.predictedOutput.trim()
      : null;

  const allTestsPassed = testResults.length === 0 || testResults.every((t) => t.passed);
  const ok = primary.ok && allTestsPassed;
  const durationMs = Math.max(0, Math.round(performance.now() - start));

  const socraticHint = ok && predictionMatched !== false
    ? null
    : generateSocraticHint(
        request.language,
        primary.stderr,
        primary.timedOut,
        firstFailed,
        predictionMatched === false,
      );

  const runtimeMap: Record<CodeLanguage, CodeRunResult['runtime']> = {
    javascript: 'js_worker',
    python: 'offline_eval',
    c: 'offline_eval',
    cpp: 'offline_eval',
    sql: 'offline_eval',
  };

  return {
    language: request.language,
    runtime: runtimeMap[request.language],
    ok,
    exitCode: ok ? 0 : primary.exitCode || 1,
    stdout: primary.stdout,
    stderr: primary.stderr,
    durationMs,
    timedOut: primary.timedOut,
    predictionMatched,
    testResults,
    socraticHint,
  };
}

// ============================================================================
// Sandboxed Iframe Builder (Carbon #3 Nonce-CSP)
// ============================================================================
function codeLabCss(theme: CodeLabTheme): string {
  const dark = theme === 'dark';
  return `
:root {
  --bg: ${dark ? '#16161a' : '#ffffff'};
  --panel: ${dark ? '#202026' : '#f5f5f7'};
  --fg: ${dark ? '#f2f2f7' : '#1c1c1e'};
  --muted: ${dark ? '#98989d' : '#6e6e73'};
  --border: ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'};
  --accent: #0a84ff;
  --err: #ff453a;
  --ok: #30d158;
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  background: var(--bg);
  color: var(--fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}
#lab-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 12px;
  box-sizing: border-box;
  gap: 8px;
}
#lab-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
#lab-title { font-size: 15px; font-weight: 600; }
#lab-lang {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--panel);
  border: 1px solid var(--border);
  text-transform: uppercase;
}
#lab-editor {
  flex: 1 1 auto;
  width: 100%;
  box-sizing: border-box;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--fg);
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 13px;
  resize: none;
}
#lab-controls {
  display: flex;
  gap: 8px;
  align-items: center;
}
#lab-predict {
  flex: 1;
  padding: 6px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--fg);
  font-size: 12px;
}
#lab-run {
  padding: 7px 14px;
  border-radius: 6px;
  border: none;
  background: var(--accent);
  color: #ffffff;
  font-weight: 600;
  cursor: pointer;
}
#lab-output {
  min-height: 70px;
  max-height: 140px;
  overflow: auto;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  font-size: 12px;
  white-space: pre-wrap;
}
#lab-hint {
  display: none;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--accent);
  font-size: 12px;
}
`;
}

function codeLabBodyHtml(): string {
  return `
<div id="lab-root">
  <div id="lab-header">
    <div id="lab-title">Sandboxed Code Lab</div>
    <div id="lab-lang">python</div>
  </div>
  <textarea id="lab-editor" spellcheck="false" aria-label="Code editor"></textarea>
  <div id="lab-controls">
    <input id="lab-predict" type="text" placeholder="Predict output before running (optional)" />
    <button id="lab-run" type="button">Run Code</button>
  </div>
  <pre id="lab-output"></pre>
  <div id="lab-hint"></div>
</div>
`;
}

function codeLabBootstrap(): void {
  'use strict';

  const titleEl = document.getElementById('lab-title') as HTMLElement;
  const langEl = document.getElementById('lab-lang') as HTMLElement;
  const editorEl = document.getElementById('lab-editor') as HTMLTextAreaElement;
  const predictEl = document.getElementById('lab-predict') as HTMLInputElement;
  const runBtn = document.getElementById('lab-run') as HTMLButtonElement;
  const outputEl = document.getElementById('lab-output') as HTMLElement;
  const hintEl = document.getElementById('lab-hint') as HTMLElement;

  let channel: MessagePort | null = null;
  const pendingMessages: Array<Record<string, unknown>> = [];
  let currentLanguage: CodeLanguage = 'python';
  let currentTestCases: CodeTestCase[] = [];
  let cachedPyodideRuntime: any = null;
  let cachedClangWasmRuntime: any = null;

  function send(message: Record<string, unknown>): void {
    if (channel) {
      channel.postMessage(message);
    } else {
      pendingMessages.push(message);
    }
  }

  function runJsWorker(code: string, stdin: string, timeoutMs: number, maxSteps: number): Promise<EvalOutcome> {
    return new Promise((resolve) => {
      const workerCode =
        runJavascriptAst.toString() +
        '\nself.onmessage = function(e) { self.postMessage(runJavascriptAst(e.data.code, e.data.stdin || "", e.data.maxSteps || 50000)); };';
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve({
          ok: false,
          exitCode: 124,
          stdout: '',
          stderr: `TimeoutError: JS Web Worker terminated after ${timeoutMs}ms`,
          timedOut: true,
        });
      }, timeoutMs);

      worker.onmessage = (ev) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve(ev.data as EvalOutcome);
      };
      worker.onerror = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve({
          ok: false,
          exitCode: 1,
          stdout: '',
          stderr: err.message || 'Worker execution error',
          timedOut: false,
        });
      };
      worker.postMessage({ code, stdin, maxSteps });
    });
  }

  async function executeCodeRequest(msg: any): Promise<void> {
    const start = performance.now();
    const lang: CodeLanguage = msg.language || currentLanguage;
    const code = typeof msg.code === 'string' ? msg.code : editorEl.value;
    const stdin = typeof msg.stdin === 'string' ? msg.stdin : '';
    const predictedOutput = typeof msg.predictedOutput === 'string' ? msg.predictedOutput : (predictEl.value || undefined);
    const timeoutMs = typeof msg.timeoutMs === 'number' ? msg.timeoutMs : 1500;
    const maxSteps = Math.max(500, Math.min(50_000, timeoutMs * 40));

    let outcome: EvalOutcome;
    if (lang === 'javascript') {
      outcome = await runJsWorker(code, stdin, timeoutMs, maxSteps);
    } else if (lang === 'python') {
      if (cachedPyodideRuntime && typeof cachedPyodideRuntime.runPython === 'function') {
        try {
          const out = String(cachedPyodideRuntime.runPython(code) ?? '');
          outcome = { ok: true, exitCode: 0, stdout: out, stderr: '', timedOut: false };
        } catch (err) {
          outcome = { ok: false, exitCode: 1, stdout: '', stderr: String(err), timedOut: false };
        }
      } else {
        outcome = runPythonSubset(code, stdin, maxSteps);
      }
    } else if (lang === 'c' || lang === 'cpp') {
      if (cachedClangWasmRuntime && typeof cachedClangWasmRuntime.run === 'function') {
        outcome = await cachedClangWasmRuntime.run(code, stdin);
      } else {
        outcome = runCSubset(code, stdin, maxSteps);
      }
    } else if (lang === 'sql') {
      outcome = runSqlSubset(code);
    } else {
      outcome = { ok: false, exitCode: 1, stdout: '', stderr: `Unsupported language: ${lang}`, timedOut: false };
    }

    const predictionMatched = typeof predictedOutput === 'string'
      ? outcome.stdout.trim() === predictedOutput.trim()
      : null;

    let failedTest: { expected: string; actual: string } | null = null;
    if (outcome.ok && currentTestCases.length > 0) {
      for (const tc of currentTestCases) {
        const tcOut = lang === 'python'
          ? runPythonSubset(code, tc.input || '', maxSteps)
          : lang === 'c' || lang === 'cpp'
          ? runCSubset(code, tc.input || '', maxSteps)
          : lang === 'sql'
          ? runSqlSubset(code)
          : outcome;
        if (!tcOut.ok || tcOut.stdout.trim() !== tc.expectedStdout.trim()) {
          failedTest = { expected: tc.expectedStdout.trim(), actual: tcOut.stdout.trim() };
          break;
        }
      }
    }

    const ok = outcome.ok && failedTest === null;
    const hint = ok && predictionMatched !== false
      ? null
      : generateSocraticHint(lang, outcome.stderr, outcome.timedOut, failedTest, predictionMatched === false);

    outputEl.textContent = outcome.stderr
      ? `${outcome.stdout ? outcome.stdout + '\n' : ''}${outcome.stderr}`
      : outcome.stdout;
    if (hint) {
      hintEl.textContent = `Socratic Coach: ${hint}`;
      hintEl.style.display = 'block';
    } else {
      hintEl.style.display = 'none';
    }

    send({
      type: 'code.runResult',
      ok,
      exitCode: ok ? 0 : outcome.exitCode || 1,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      durationMs: Math.max(0, Math.round(performance.now() - start)),
      timedOut: outcome.timedOut,
      predictionMatched,
      socraticHint: hint,
    });
  }

  function handleLoad(message: any): void {
    const meta = (message.metadata && typeof message.metadata === 'object') ? message.metadata : {};
    if (meta.pyodideRuntime) cachedPyodideRuntime = meta.pyodideRuntime;
    if (meta.clangWasmRuntime) cachedClangWasmRuntime = meta.clangWasmRuntime;

    let text = '';
    if (message.bytes instanceof ArrayBuffer) {
      text = new TextDecoder('utf-8').decode(message.bytes);
    } else if (typeof message.bytes === 'string') {
      text = message.bytes;
    }
    if (text.trim().startsWith('{')) {
      const def = JSON.parse(text) as CodeLabExerciseDefinition;
      titleEl.textContent = def.title || 'Sandboxed Code Lab';
      currentLanguage = def.language || 'python';
      langEl.textContent = currentLanguage;
      editorEl.value = def.starterCode || '';
      currentTestCases = Array.isArray(def.testCases) ? def.testCases : [];
    }
    send({
      type: 'viz.ready',
      capabilities: ['code_exec'],
      parts: [{ id: 'editor', label: `${currentLanguage.toUpperCase()} Sandbox` }],
    });
  }

  function handle(message: any): void {
    if (!message || typeof message.type !== 'string') return;
    if (message.type === 'viz.load') handleLoad(message);
    else if (message.type === 'code.run') void executeCodeRequest(message);
  }

  runBtn.addEventListener('click', () => {
    void executeCodeRequest({
      language: currentLanguage,
      code: editorEl.value,
      predictedOutput: predictEl.value || undefined,
    });
  });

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

export function createCodeLabSrcdoc(nonce: string, theme: CodeLabTheme = 'dark'): string {
  const sharedHelpers = [
    runPythonSubset.toString(),
    runCSubset.toString(),
    runSqlSubset.toString(),
    runJavascriptAst.toString(),
    generateSocraticHint.toString(),
  ].join('\n');
  const scriptSource = `${sharedHelpers}\n(${codeLabBootstrap.toString()})();`;

  return buildSandboxedSrcdoc({
    nonce,
    title: 'Socrates Sandboxed Code Lab',
    css: codeLabCss(theme),
    bodyHtml: codeLabBodyHtml(),
    scriptSource,
  });
}
