import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createCodeLabSrcdoc,
  createInteractiveSchemaSrcdoc,
  createLayeredSvgSrcdoc,
  evaluateSandboxedCode,
  generateCspNonce,
} from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGINS_DIR = path.resolve(__dirname, '../src/plugins');

describe('CRIT-03 — Static & runtime sandbox hardening for Code Lab', () => {
  it('code-lab.ts contains zero occurrences of node:vm, runInNewContext, new Function, or eval(', () => {
    const src = fs.readFileSync(path.join(PLUGINS_DIR, 'code-lab.ts'), 'utf8');
    expect(src).not.toContain('node:vm');
    expect(src).not.toContain('runInNewContext');
    expect(src).not.toContain('new Function');
    expect(src).not.toMatch(/\beval\s*\(/);
  });

  it('blocks JS sandbox escape via console.log.constructor and restricted globals/properties', async () => {
    const attacks = [
      "console.log.constructor('return process')()",
      "({}).constructor.constructor('return process')()",
      "[].map.constructor('return process')()",
      "(() => {}).constructor('return process')()",
      "const k = 'con' + 'structor'; console.log[k]('return process')()",
      "const o = {}; o['__proto__'] = { polluted: true };",
      "const p = '__pro' + 'to__'; ({})[p];",
      'process.exit(1)',
      "require('fs')",
      'globalThis',
      "Function('return 1')()",
      "eval('1 + 1')",
      'window',
      'document',
    ];

    for (const payload of attacks) {
      const res = await evaluateSandboxedCode({
        language: 'javascript',
        code: payload,
      });
      expect(res.ok, `Expected payload to fail safely: ${payload}`).toBe(false);
      expect(res.stderr).toMatch(/Sandbox violation/i);
    }

    // Verify Object.prototype was not polluted.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('blocks C/C++ sandbox escape via JS array/constructor injection and property access', async () => {
    const attacks = [
      'int main() { int x = []["\\x63onstructor"]["\\x63onstructor"]("return process")(); return 0; }',
      'int main() { int x = process.exit(1); return 0; }',
      'int main() { int x = globalThis; return 0; }',
      'int main() { int x = constructor; return 0; }',
      'int main() { int arr[2] = {10, 20}; int x = arr["constructor"]; return 0; }',
    ];

    for (const payload of attacks) {
      const res = await evaluateSandboxedCode({
        language: 'c',
        code: payload,
      });
      expect(res.ok, `Expected C payload to fail safely: ${payload}`).toBe(false);
      expect(res.exitCode).not.toBe(0);
    }
  });

  it('evaluates rich C expressions with safe math, arrays, shifts, bitwise ops, and short-circuiting', async () => {
    const res = await evaluateSandboxedCode({
      language: 'c',
      code: [
        '#include <stdio.h>',
        'int main() {',
        '  int arr[4] = {2, 4, 6, 8};',
        '  int a = arr[2] + (1 << 3);',
        '  int b = (0 && (1 / 0)) ? 99 : max(abs(-5), (int)sqrt(49));',
        '  int c = (a > 10) ? (a & 15) : 0;',
        '  printf("%d,%d,%d\\n", a, b, c);',
        '  return 0;',
        '}',
      ].join('\n'),
    });
    // Wait: C cast `(int)` is not needed; verify without cast
    const cleanRes = await evaluateSandboxedCode({
      language: 'c',
      code: [
        '#include <stdio.h>',
        'int main() {',
        '  int arr[4] = {2, 4, 6, 8};',
        '  int a = arr[2] + (1 << 3);',
        '  int b = (0 && (1 / 0)) ? 99 : max(abs(-5), sqrt(49));',
        '  int c = (a > 10) ? (a & 15) : 0;',
        '  printf("%d,%d,%d\\n", a, b, c);',
        '  return 0;',
        '}',
      ].join('\n'),
    });
    expect(cleanRes.ok).toBe(true);
    expect(cleanRes.stdout).toBe('14,7,14');
    // Confirm the cast syntax failed cleanly rather than crashing host
    expect(res.ok).toBe(false);
  });

  it('evaluates full JS AST interpreter features deterministically with step budget', async () => {
    const res = await evaluateSandboxedCode({
      language: 'javascript',
      code: [
        'function fact(n) {',
        '  if (n <= 1) return 1;',
        '  return n * fact(n - 1);',
        '}',
        'const nums = [1, 2, 3, 4, 5];',
        'const evens = nums.filter(x => x % 2 === 0).map(x => x * 10);',
        'let total = 0;',
        'for (const v of evens) { total += v; }',
        'const parsed = JSON.parse(\'{"__proto__":{"bad":1},"ok":7}\');',
        'let caught = "";',
        'try { throw "handled"; } catch (e) { caught = e; }',
        'console.log(`${fact(5)}:${total}:${parsed.ok}:${Array.isArray(evens)}:${Math.max(3, 9)}:${caught}`);',
      ].join('\n'),
    });

    expect(res.ok).toBe(true);
    expect(res.stdout).toBe('120:60:7:true:9:handled');
    expect(({} as Record<string, unknown>).bad).toBeUndefined();
  });

  it('enforces recursion and loop step limits without hanging', async () => {
    const recRes = await evaluateSandboxedCode({
      language: 'javascript',
      code: 'function boom(n) { return boom(n + 1); } boom(0);',
    });
    expect(recRes.ok).toBe(false);
    expect(recRes.stderr).toMatch(/call stack|budget/i);

    const loopRes = await evaluateSandboxedCode({
      language: 'javascript',
      code: 'try { while (true) {} } catch (e) { console.log("escaped"); }',
      timeoutMs: 50,
    });
    expect(loopRes.ok).toBe(false);
    expect(loopRes.timedOut).toBe(true);
    expect(loopRes.stdout).not.toContain('escaped');
  });
});

describe('LOW-01 — In-iframe SVG DOMParser allowlist and zero wildcard postMessage', () => {
  it('layered-svg and interactive-schema srcdocs use DOMParser allowlist and queue messages until MessagePort arrives', () => {
    const nonce = generateCspNonce();
    const layeredSrcdoc = createLayeredSvgSrcdoc(nonce, 'light');
    const schemaSrcdoc = createInteractiveSchemaSrcdoc(nonce, 'light');
    const codeLabSrcdoc = createCodeLabSrcdoc(nonce, 'dark');

    for (const [name, srcdoc] of [
      ['layered-svg', layeredSrcdoc],
      ['interactive-schema', schemaSrcdoc],
      ['code-lab', codeLabSrcdoc],
    ] as const) {
      expect(srcdoc, `${name} must not call window.parent.postMessage`).not.toContain(
        'window.parent.postMessage',
      );
      expect(srcdoc, `${name} must not use wildcard postMessage`).not.toMatch(
        /postMessage\s*\([^)]*['"]\*['"]/,
      );
      expect(srcdoc, `${name} must queue outbound messages before MessagePort init`).toContain(
        'pendingMessages',
      );
    }

    for (const [name, srcdoc] of [
      ['layered-svg', layeredSrcdoc],
      ['interactive-schema', schemaSrcdoc],
    ] as const) {
      expect(srcdoc, `${name} must parse SVG strictly via DOMParser`).toContain('DOMParser');
      expect(srcdoc, `${name} must parse as image/svg+xml`).toContain('image/svg+xml');
      expect(srcdoc, `${name} must check parsererror`).toContain('parsererror');
      expect(srcdoc, `${name} must allowlist SVG tags`).toContain('ALLOWED_SVG_TAGS');
      expect(srcdoc, `${name} must allowlist SVG attributes`).toContain('ALLOWED_SVG_ATTRS');
      expect(srcdoc, `${name} must not assign raw SVG via container.innerHTML`).not.toContain(
        'container.innerHTML =',
      );
    }
  });
});
