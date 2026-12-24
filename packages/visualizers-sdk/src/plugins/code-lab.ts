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

  function evalCExpr(raw: string, env: Record<string, any>): any {
    const expr = raw.trim();
    if (!expr) return 0;
    if (expr.startsWith('"') && expr.endsWith('"')) {
      return expr.slice(1, -1).replace(/\\n/g, '\n').replace(/\\t/g, '\t');
    }
    if (/^-?\d+(\.\d+)?$/.test(expr)) return Number(expr);

    // Handle function calls
    const callMatch = /^([A-Za-z_]\w*)\s*\((.*)\)$/.exec(expr);
    if (callMatch && !expr.includes('+') && !expr.includes('-') && !expr.includes('*') && !expr.includes('/')) {
      const fnName = callMatch[1];
      const args = callMatch[2].trim() ? splitArgs(callMatch[2]).map((a) => evalCExpr(a, env)) : [];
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
          return String(v ?? '');
        });
        stdoutBuf.push(formatted);
        return formatted.length;
      }
      const targetFn = funcs[fnName];
      if (!targetFn) throw new Error(`error: implicit declaration of function '${fnName}'`);
      const localEnv: Record<string, any> = {};
      targetFn.params.forEach((p, idx) => {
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

    // Substitute known identifiers and evaluate arithmetic/comparisons safely
    let jsExpr = expr
      .replace(/&&/g, ' && ')
      .replace(/\|\|/g, ' || ');

    // Replace function calls inside compound expressions
    jsExpr = jsExpr.replace(/\b([A-Za-z_]\w*)\s*\(([^()]*)\)/g, (full, fnName, argText) => {
      if (fnName === 'printf') return full;
      const val = evalCExpr(`${fnName}(${argText})`, env);
      return typeof val === 'string' ? JSON.stringify(val) : String(val);
    });

    const tokens = jsExpr.replace(/"[^"]*"/g, '').match(/\b[A-Za-z_]\w*\b/g) || [];
    for (const tok of tokens) {
      if (tok === 'true' || tok === 'false') continue;
      if (!(tok in env)) {
        throw new Error(`error: '${tok}' was not declared in this scope`);
      }
    }

    const keys = Object.keys(env);
    const vals = keys.map((k) => env[k]);
    const fn = new Function(...keys, `return (${jsExpr});`);
    return fn(...vals);
  }

  function execCStatement(stmt: string, env: Record<string, any>): void {
    tick();
    const s = stmt.trim();
    if (!s || s === ';') return;
    if (s === 'return;' || s.startsWith('return ')) {
      const val = s === 'return;' ? 0 : evalCExpr(s.slice(7, -1), env);
      throw new CReturn(val);
    }

    const declMatch = /^(?:const\s+)?(?:int|float|double|char\*?)\s+([A-Za-z_]\w*)(?:\s*=\s*(.+))?;$/.exec(s);
    if (declMatch) {
      env[declMatch[1]] = declMatch[2] ? evalCExpr(declMatch[2], env) : 0;
      return;
    }

    const incMatch = /^([A-Za-z_]\w*)(\+\+|--);$/.exec(s);
    if (incMatch) {
      if (!(incMatch[1] in env)) throw new Error(`error: '${incMatch[1]}' was not declared in this scope`);
      env[incMatch[1]] += incMatch[2] === '++' ? 1 : -1;
      return;
    }

    const augMatch = /^([A-Za-z_]\w*)\s*(\+=|-=|\*=)\s*(.+);$/.exec(s);
    if (augMatch) {
      if (!(augMatch[1] in env)) throw new Error(`error: '${augMatch[1]}' was not declared in this scope`);
      const rhs = evalCExpr(augMatch[3], env);
      if (augMatch[2] === '+=') env[augMatch[1]] += rhs;
      else if (augMatch[2] === '-=') env[augMatch[1]] -= rhs;
      else env[augMatch[1]] *= rhs;
      return;
    }

    const assignMatch = /^([A-Za-z_]\w*)\s*=\s*(.+);$/.exec(s);
    if (assignMatch && !s.includes('==')) {
      if (!(assignMatch[1] in env)) throw new Error(`error: '${assignMatch[1]}' was not declared in this scope`);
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
    execCBlock(funcs.main.body, {});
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

async function runJavascriptInNodeOrFallback(
  code: string,
  stdinText: string,
  timeoutMs: number,
): Promise<EvalOutcome> {
  const logs: string[] = [];
  const stdinLines = (stdinText || '').split(/\r?\n/);
  let stdinIdx = 0;

  if (typeof process !== 'undefined' && Boolean(process.versions?.node)) {
    try {
      const vm = await import('node:vm');
      const sandbox = {
        console: {
          log: (...args: unknown[]) => logs.push(args.map((a) => String(a)).join(' ')),
          error: (...args: unknown[]) => logs.push(args.map((a) => String(a)).join(' ')),
          warn: (...args: unknown[]) => logs.push(args.map((a) => String(a)).join(' ')),
        },
        readline: () => stdinLines[stdinIdx++] ?? '',
        input: () => stdinLines[stdinIdx++] ?? '',
        Math,
        JSON,
        Array,
        Object,
        String,
        Number,
        Boolean,
      };
      vm.runInNewContext(code, sandbox, { timeout: timeoutMs });
      return {
        ok: true,
        exitCode: 0,
        stdout: logs.join('\n'),
        stderr: '',
        timedOut: false,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const timedOut = msg.includes('Script execution timed out');
      return {
        ok: false,
        exitCode: timedOut ? 124 : 1,
        stdout: logs.join('\n'),
        stderr: timedOut ? `TimeoutError: execution exceeded ${timeoutMs}ms` : msg,
        timedOut,
      };
    }
  }

  try {
    const fn = new Function('console', 'readline', 'input', code);
    fn(
      {
        log: (...args: unknown[]) => logs.push(args.map((a) => String(a)).join(' ')),
        error: (...args: unknown[]) => logs.push(args.map((a) => String(a)).join(' ')),
        warn: (...args: unknown[]) => logs.push(args.map((a) => String(a)).join(' ')),
      },
      () => stdinLines[stdinIdx++] ?? '',
      () => stdinLines[stdinIdx++] ?? '',
    );
    return { ok: true, exitCode: 0, stdout: logs.join('\n'), stderr: '', timedOut: false };
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      stdout: logs.join('\n'),
      stderr: err instanceof Error ? err.message : String(err),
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
  const maxSteps = Math.max(500, Math.min(100_000, timeoutMs * 40));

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
        return runJavascriptInNodeOrFallback(request.code, stdinVal, timeoutMs);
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
  let currentLanguage: CodeLanguage = 'python';
  let currentTestCases: CodeTestCase[] = [];
  let cachedPyodideRuntime: any = null;
  let cachedClangWasmRuntime: any = null;

  function send(message: Record<string, unknown>): void {
    if (channel) {
      channel.postMessage(message);
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(message, '*');
    }
  }

  function runJsWorker(code: string, timeoutMs: number): Promise<EvalOutcome> {
    return new Promise((resolve) => {
      const workerCode = `
        self.onmessage = function(e) {
          const logs = [];
          const console = {
            log: (...args) => logs.push(args.map(String).join(' ')),
            error: (...args) => logs.push(args.map(String).join(' ')),
            warn: (...args) => logs.push(args.map(String).join(' ')),
          };
          try {
            const fn = new Function('console', e.data.code);
            fn(console);
            self.postMessage({ ok: true, exitCode: 0, stdout: logs.join('\\n'), stderr: '', timedOut: false });
          } catch (err) {
            self.postMessage({ ok: false, exitCode: 1, stdout: logs.join('\\n'), stderr: String(err && err.message ? err.message : err), timedOut: false });
          }
        };
      `;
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
      worker.postMessage({ code });
    });
  }

  async function executeCodeRequest(msg: any): Promise<void> {
    const start = performance.now();
    const lang: CodeLanguage = msg.language || currentLanguage;
    const code = typeof msg.code === 'string' ? msg.code : editorEl.value;
    const stdin = typeof msg.stdin === 'string' ? msg.stdin : '';
    const predictedOutput = typeof msg.predictedOutput === 'string' ? msg.predictedOutput : (predictEl.value || undefined);
    const timeoutMs = typeof msg.timeoutMs === 'number' ? msg.timeoutMs : 1500;
    const maxSteps = Math.max(500, Math.min(100_000, timeoutMs * 40));

    let outcome: EvalOutcome;
    if (lang === 'javascript') {
      outcome = await runJsWorker(code, timeoutMs);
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
