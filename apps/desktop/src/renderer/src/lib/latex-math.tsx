import React from 'react';
import type { DetailedHTMLProps, HTMLAttributes } from 'react';

interface MathMLElementProps
  extends HTMLAttributes<HTMLElement> {
  mathvariant?: string;
  display?: string;
  fence?: string;
  stretchy?: string;
  accent?: string;
  linebreak?: string;
  width?: string;
  columnalign?: string;
  xmlns?: string;
}

type MathMLIntrinsic = DetailedHTMLProps<MathMLElementProps, HTMLElement>;

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      math: MathMLIntrinsic;
      mrow: MathMLIntrinsic;
      mi: MathMLIntrinsic;
      mn: MathMLIntrinsic;
      mo: MathMLIntrinsic;
      mtext: MathMLIntrinsic;
      mfrac: MathMLIntrinsic;
      msqrt: MathMLIntrinsic;
      mroot: MathMLIntrinsic;
      msub: MathMLIntrinsic;
      msup: MathMLIntrinsic;
      msubsup: MathMLIntrinsic;
      munder: MathMLIntrinsic;
      mover: MathMLIntrinsic;
      munderover: MathMLIntrinsic;
      mstyle: MathMLIntrinsic;
      mtable: MathMLIntrinsic;
      mtr: MathMLIntrinsic;
      mtd: MathMLIntrinsic;
      mspace: MathMLIntrinsic;
    }
  }
}

/**
 * Pure TypeScript LaTeX -> native MathML renderer.
 *
 * Browser-native MathML Core is supported by current Chromium/Electron and
 * requires zero network fonts and zero extra dependencies, keeping Socrates
 * 100% offline-capable.
 */

type MathVariant =
  | 'normal'
  | 'bold'
  | 'italic'
  | 'script'
  | 'double-struck'
  | 'fraktur'
  | 'sans-serif'
  | 'monospace';

type MathNode =
  | { kind: 'row'; children: MathNode[] }
  | { kind: 'mi'; value: string; variant?: MathVariant; limits?: boolean }
  | { kind: 'mn'; value: string }
  | { kind: 'mo'; value: string; variant?: MathVariant; limits?: boolean; fence?: boolean }
  | { kind: 'mtext'; value: string }
  | { kind: 'frac'; num: MathNode; den: MathNode }
  | { kind: 'sqrt'; body: MathNode; index?: MathNode }
  | {
      kind: 'script';
      base: MathNode;
      sub?: MathNode;
      sup?: MathNode;
      limits?: boolean;
    }
  | { kind: 'style'; variant: MathVariant; body: MathNode }
  | { kind: 'table'; rows: MathNode[][][]; env: string }
  | { kind: 'fenced'; open: string; close: string; body: MathNode }
  | { kind: 'space'; width?: string; linebreak?: boolean }
  | { kind: 'accent'; accent: string; body: MathNode };

interface Token {
  type:
    | 'command'
    | 'char'
    | 'number'
    | 'lbrace'
    | 'rbrace'
    | 'sup'
    | 'sub'
    | 'amp'
    | 'text';
  value: string;
}

const GREEK_LETTERS: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  varkappa: 'ϰ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'ϕ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Alpha: 'Α',
  Beta: 'Β',
  Gamma: 'Γ',
  Delta: 'Δ',
  Epsilon: 'Ε',
  Zeta: 'Ζ',
  Eta: 'Η',
  Theta: 'Θ',
  Iota: 'Ι',
  Kappa: 'Κ',
  Lambda: 'Λ',
  Mu: 'Μ',
  Nu: 'Ν',
  Xi: 'Ξ',
  Omicron: 'Ο',
  Pi: 'Π',
  Rho: 'Ρ',
  Sigma: 'Σ',
  Tau: 'Τ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Chi: 'Χ',
  Psi: 'Ψ',
  Omega: 'Ω',
};

const GREEK_NAMED_VARIANTS = new Set([
  'varepsilon',
  'vartheta',
  'varkappa',
  'varpi',
  'varrho',
  'varsigma',
  'varphi',
]);

const OPERATOR_SYMBOLS: Record<string, string> = {
  to: '→',
  rightarrow: '→',
  Rightarrow: '⇒',
  leftarrow: '←',
  Leftarrow: '⇐',
  leftrightarrow: '↔',
  Leftrightarrow: '⇔',
  mapsto: '↦',
  implies: '⇒',
  iff: '⇔',
  uparrow: '↑',
  downarrow: '↓',
  infty: '∞',
  approx: '≈',
  neq: '≠',
  ne: '≠',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ll: '≪',
  gg: '≫',
  pm: '±',
  mp: '∓',
  times: '×',
  div: '÷',
  cdot: '·',
  ast: '∗',
  star: '⋆',
  circ: '∘',
  bullet: '•',
  degree: '°',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  cup: '∪',
  cap: '∩',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  neg: '¬',
  lnot: '¬',
  land: '∧',
  wedge: '∧',
  lor: '∨',
  vee: '∨',
  oplus: '⊕',
  otimes: '⊗',
  perp: '⊥',
  parallel: '∥',
  angle: '∠',
  triangle: '△',
  therefore: '∴',
  because: '∵',
  equiv: '≡',
  sim: '∼',
  simeq: '≃',
  cong: '≅',
  propto: '∝',
  ldots: '…',
  cdots: '⋯',
  vdots: '⋮',
  ddots: '⋱',
  dots: '…',
  prime: '′',
  aleph: 'ℵ',
  hbar: 'ℏ',
  ell: 'ℓ',
  Re: 'ℜ',
  Im: 'ℑ',
  wp: '℘',
  langle: '⟨',
  rangle: '⟩',
  lceil: '⌈',
  rceil: '⌉',
  lfloor: '⌊',
  rfloor: '⌋',
  lvert: '|',
  rvert: '|',
  vert: '|',
  mid: '|',
  Vert: '‖',
  backslash: '\\',
  '%': '%',
  '$': '$',
  '#': '#',
  '&': '&',
  _: '_',
  '{': '{',
  '}': '}',
};

const BIG_OPERATORS: Record<string, { symbol: string; limits: boolean }> = {
  sum: { symbol: '∑', limits: true },
  prod: { symbol: '∏', limits: true },
  coprod: { symbol: '∐', limits: true },
  bigcup: { symbol: '⋃', limits: true },
  bigcap: { symbol: '⋂', limits: true },
  int: { symbol: '∫', limits: false },
  iint: { symbol: '∬', limits: false },
  iiint: { symbol: '∭', limits: false },
  oint: { symbol: '∮', limits: false },
};

const FUNCTION_NAMES = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'log',
  'ln',
  'lg',
  'exp',
  'max',
  'min',
  'sup',
  'inf',
  'det',
  'dim',
  'ker',
  'deg',
  'gcd',
  'hom',
]);

const ACCENT_COMMANDS: Record<string, string> = {
  vec: '→',
  bar: '¯',
  hat: '^',
  dot: '˙',
  ddot: '¨',
  tilde: '~',
};

const SPACE_COMMANDS: Record<string, string> = {
  ',': '0.1667em',
  ':': '0.2222em',
  ';': '0.2778em',
  '!': '0em',
  ' ': '0.25em',
  quad: '1em',
  qquad: '2em',
  enspace: '0.5em',
};

const VARIANT_COMMANDS: Record<string, MathVariant> = {
  mathbb: 'double-struck',
  mathrm: 'normal',
  mathbf: 'bold',
  mathit: 'italic',
  mathcal: 'script',
  mathscr: 'script',
  mathfrak: 'fraktur',
  mathsf: 'sans-serif',
  mathtt: 'monospace',
};

function isAsciiLetter(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    const ch = input[i];

    if (ch === '\\') {
      if (i + 1 >= len) {
        tokens.push({ type: 'char', value: '\\' });
        i += 1;
        continue;
      }
      const next = input[i + 1];
      if (isAsciiLetter(next)) {
        let j = i + 1;
        while (j < len && isAsciiLetter(input[j])) j += 1;
        const name = input.slice(i + 1, j);

        // Preserve literal spaces/content inside \text{...} and \operatorname{...}
        if (name === 'text' || name === 'textrm' || name === 'operatorname' || name === 'mbox') {
          let k = j;
          while (k < len && /\s/.test(input[k])) k += 1;
          if (input[k] === '{') {
            let depth = 1;
            let p = k + 1;
            let raw = '';
            while (p < len && depth > 0) {
              const c = input[p];
              if (c === '\\' && p + 1 < len) {
                raw += input[p + 1];
                p += 2;
                continue;
              }
              if (c === '{') {
                depth += 1;
                if (depth > 1) raw += c;
                p += 1;
                continue;
              }
              if (c === '}') {
                depth -= 1;
                if (depth > 0) raw += c;
                p += 1;
                continue;
              }
              raw += c;
              p += 1;
            }
            tokens.push({ type: 'text', value: raw });
            i = p;
            continue;
          }
        }

        tokens.push({ type: 'command', value: name });
        i = j;
        continue;
      }
      tokens.push({ type: 'command', value: next });
      i += 2;
      continue;
    }

    if (ch === '{') {
      tokens.push({ type: 'lbrace', value: '{' });
      i += 1;
      continue;
    }
    if (ch === '}') {
      tokens.push({ type: 'rbrace', value: '}' });
      i += 1;
      continue;
    }
    if (ch === '^') {
      tokens.push({ type: 'sup', value: '^' });
      i += 1;
      continue;
    }
    if (ch === '_') {
      tokens.push({ type: 'sub', value: '_' });
      i += 1;
      continue;
    }
    if (ch === '&') {
      tokens.push({ type: 'amp', value: '&' });
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
      let j = i;
      while (j < len && /[0-9]/.test(input[j])) j += 1;
      if (input[j] === '.' && /[0-9]/.test(input[j + 1] ?? '')) {
        j += 1;
        while (j < len && /[0-9]/.test(input[j])) j += 1;
      }
      tokens.push({ type: 'number', value: input.slice(i, j) });
      i = j;
      continue;
    }

    tokens.push({ type: 'char', value: ch });
    i += 1;
  }

  return tokens;
}

class LatexParser {
  private readonly tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  private next(): Token | undefined {
    const tok = this.tokens[this.pos];
    if (tok) this.pos += 1;
    return tok;
  }

  parse(): MathNode {
    const children: MathNode[] = [];
    let guard = 0;
    while (this.pos < this.tokens.length && guard < 100_000) {
      guard += 1;
      const before = this.pos;
      const seq = this.parseSequence();
      children.push(...seq);
      if (this.pos === before) {
        const stray = this.next();
        if (!stray) break;
        if (stray.type === 'amp') {
          children.push({ kind: 'space', width: '0.25em' });
        } else if (stray.type === 'command' && (stray.value === '\\' || stray.value === 'cr')) {
          children.push({ kind: 'space', linebreak: true });
        } else if (stray.type === 'command' && stray.value === 'end') {
          this.readBracedRawName();
        }
      }
    }
    if (children.length === 1) return children[0];
    return { kind: 'row', children };
  }

  private parseSequence(stop?: (tok: Token) => boolean): MathNode[] {
    const out: MathNode[] = [];
    while (this.pos < this.tokens.length) {
      const tok = this.tokens[this.pos];
      if (stop && stop(tok)) break;
      if (tok.type === 'rbrace' || tok.type === 'amp') break;
      if (
        tok.type === 'command' &&
        (tok.value === '\\' || tok.value === 'cr' || tok.value === 'end')
      ) {
        break;
      }
      const node = this.parseScripted();
      if (!node) {
        if (this.pos === this.tokens.indexOf(tok)) {
          this.next();
        }
        continue;
      }
      out.push(node);
    }
    return out;
  }

  private parseScripted(): MathNode | null {
    let base: MathNode | null;
    const first = this.peek();
    if (first && (first.type === 'sup' || first.type === 'sub')) {
      base = { kind: 'mi', value: '' };
    } else {
      base = this.parsePrimary();
    }
    if (!base) return null;

    let sub: MathNode | undefined;
    let sup: MathNode | undefined;

    while (this.pos < this.tokens.length) {
      const tok = this.peek();
      if (!tok || (tok.type !== 'sup' && tok.type !== 'sub')) break;
      this.pos += 1;
      const arg = this.parseArgument();
      if (tok.type === 'sup') sup = arg;
      else sub = arg;
    }

    if (!sub && !sup) return base;

    const limits =
      (base.kind === 'mo' || base.kind === 'mi') && base.limits === true;
    return { kind: 'script', base, sub, sup, limits };
  }

  private parseArgument(): MathNode {
    const tok = this.peek();
    if (!tok) return { kind: 'mi', value: '' };
    if (tok.type === 'lbrace') {
      this.pos += 1;
      const children = this.parseSequence((t) => t.type === 'rbrace');
      if (this.peek()?.type === 'rbrace') this.pos += 1;
      return { kind: 'row', children };
    }
    if (
      tok.type === 'rbrace' ||
      tok.type === 'sup' ||
      tok.type === 'sub' ||
      tok.type === 'amp'
    ) {
      return { kind: 'mi', value: '' };
    }
    return this.parsePrimary() ?? { kind: 'mi', value: '' };
  }

  private readBracedRawName(): string {
    if (this.peek()?.type !== 'lbrace') return '';
    this.pos += 1;
    let name = '';
    let depth = 1;
    while (this.pos < this.tokens.length && depth > 0) {
      const tok = this.next();
      if (!tok) break;
      if (tok.type === 'lbrace') {
        depth += 1;
        continue;
      }
      if (tok.type === 'rbrace') {
        depth -= 1;
        if (depth === 0) break;
        continue;
      }
      name += tok.value;
    }
    return name;
  }

  private consumeDelimiter(): string | null {
    const tok = this.peek();
    if (!tok) return null;
    if (tok.type === 'char' && tok.value === '.') {
      this.pos += 1;
      return null;
    }
    if (tok.type === 'lbrace') {
      this.pos += 1;
      return '{';
    }
    if (tok.type === 'rbrace') {
      this.pos += 1;
      return '}';
    }
    if (tok.type === 'char') {
      this.pos += 1;
      return tok.value;
    }
    if (tok.type === 'number') {
      this.pos += 1;
      return tok.value;
    }
    if (tok.type === 'command') {
      this.pos += 1;
      return OPERATOR_SYMBOLS[tok.value] ?? tok.value;
    }
    return null;
  }

  private parseEnvironment(env: string): MathNode {
    const rows: MathNode[][][] = [];
    let row: MathNode[][] = [];
    let cell: MathNode[] = [];

    let guard = 0;
    while (this.pos < this.tokens.length && guard < 100_000) {
      guard += 1;
      const tok = this.peek();
      if (!tok) break;

      if (tok.type === 'command' && tok.value === 'end') {
        this.pos += 1;
        this.readBracedRawName();
        break;
      }

      if (tok.type === 'amp') {
        this.pos += 1;
        row.push(cell);
        cell = [];
        continue;
      }

      if (tok.type === 'command' && (tok.value === '\\' || tok.value === 'cr')) {
        this.pos += 1;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = [];
        continue;
      }

      if (tok.type === 'rbrace') {
        this.pos += 1;
        continue;
      }

      const before = this.pos;
      const nodes = this.parseSequence(
        (t) =>
          t.type === 'amp' ||
          (t.type === 'command' &&
            (t.value === '\\' || t.value === 'cr' || t.value === 'end')),
      );
      if (nodes.length > 0) {
        cell.push(...nodes);
      } else if (this.pos === before) {
        this.pos += 1;
      }
    }

    if (cell.length > 0 || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }

    return { kind: 'table', rows, env };
  }

  private parsePrimary(): MathNode | null {
    const tok = this.next();
    if (!tok) return null;

    switch (tok.type) {
      case 'lbrace': {
        const children = this.parseSequence((t) => t.type === 'rbrace');
        if (this.peek()?.type === 'rbrace') this.pos += 1;
        return { kind: 'row', children };
      }
      case 'rbrace':
      case 'amp':
      case 'sup':
      case 'sub':
        return null;
      case 'text':
        return { kind: 'mtext', value: tok.value };
      case 'number':
        return { kind: 'mn', value: tok.value };
      case 'char': {
        const value = tok.value;
        if (isAsciiLetter(value) || /[α-ωΑ-Ω]/.test(value)) {
          return { kind: 'mi', value };
        }
        if (/[A-Za-z]/.test(value)) {
          return { kind: 'mi', value };
        }
        if (value === "'") {
          return { kind: 'mo', value: '′' };
        }
        return { kind: 'mo', value };
      }
      case 'command':
        return this.parseCommand(tok.value);
      default:
        return null;
    }
  }

  private parseCommand(name: string): MathNode | null {
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
      const num = this.parseArgument();
      const den = this.parseArgument();
      return { kind: 'frac', num, den };
    }

    if (name === 'sqrt') {
      let index: MathNode | undefined;
      const maybeBracket = this.peek();
      if (maybeBracket?.type === 'char' && maybeBracket.value === '[') {
        this.pos += 1;
        const idxChildren = this.parseSequence(
          (t) => t.type === 'char' && t.value === ']',
        );
        if (this.peek()?.type === 'char' && this.peek()?.value === ']') {
          this.pos += 1;
        }
        index = { kind: 'row', children: idxChildren };
      }
      const body = this.parseArgument();
      return { kind: 'sqrt', body, index };
    }

    if (name in VARIANT_COMMANDS) {
      const body = this.parseArgument();
      return { kind: 'style', variant: VARIANT_COMMANDS[name], body };
    }

    if (name === 'operatorname') {
      const body = this.parseArgument();
      return { kind: 'style', variant: 'normal', body };
    }

    if (name === 'left' || name === 'right') {
      const delim = this.consumeDelimiter();
      if (!delim) return null;
      return { kind: 'mo', value: delim, fence: true };
    }

    if (name === 'begin') {
      const env = this.readBracedRawName();
      if (env === 'array') {
        // Consume optional column specification {cc}
        const next = this.peek();
        if (next?.type === 'lbrace') {
          this.readBracedRawName();
        }
      }
      const table = this.parseEnvironment(env);
      if (env === 'pmatrix') {
        return {
          kind: 'fenced',
          open: '(',
          close: ')',
          body: table,
        };
      }
      if (env === 'bmatrix') {
        return { kind: 'fenced', open: '[', close: ']', body: table };
      }
      if (env === 'Bmatrix') {
        return { kind: 'fenced', open: '{', close: '}', body: table };
      }
      if (env === 'vmatrix') {
        return { kind: 'fenced', open: '|', close: '|', body: table };
      }
      if (env === 'Vmatrix') {
        return { kind: 'fenced', open: '‖', close: '‖', body: table };
      }
      if (env === 'cases') {
        return { kind: 'fenced', open: '{', close: '', body: table };
      }
      return table;
    }

    if (name === 'end') {
      this.readBracedRawName();
      return null;
    }

    if (name === '\\' || name === 'cr') {
      return { kind: 'space', linebreak: true };
    }

    if (name in SPACE_COMMANDS) {
      return { kind: 'space', width: SPACE_COMMANDS[name] };
    }

    if (name in BIG_OPERATORS) {
      const op = BIG_OPERATORS[name];
      return { kind: 'mo', value: op.symbol, limits: op.limits };
    }

    if (name === 'lim') {
      return { kind: 'mo', value: 'lim', variant: 'normal', limits: true };
    }

    if (name in FUNCTION_NAMES) {
      return { kind: 'mo', value: name, variant: 'normal' };
    }

    if (name in ACCENT_COMMANDS) {
      const body = this.parseArgument();
      return { kind: 'accent', accent: ACCENT_COMMANDS[name], body };
    }

    if (name === 'partial' || name === 'nabla') {
      return {
        kind: 'mi',
        value: name === 'partial' ? '∂' : '∇',
        variant: 'normal',
      };
    }

    if (name in GREEK_LETTERS) {
      if (GREEK_NAMED_VARIANTS.has(name)) {
        return { kind: 'mi', value: GREEK_LETTERS[name] };
      }
      return { kind: 'mi', value: GREEK_LETTERS[name] };
    }

    if (name in OPERATOR_SYMBOLS) {
      return { kind: 'mo', value: OPERATOR_SYMBOLS[name] };
    }

    // Graceful fallback for unknown commands: show the command name upright
    // inside MathML rather than crashing or leaking delimiter noise.
    return { kind: 'mtext', value: name };
  }
}

function renderNode(
  node: MathNode,
  key: string,
  display: boolean,
): React.ReactNode {
  switch (node.kind) {
    case 'row':
      return (
        <mrow key={key}>
          {node.children.map((child, idx) =>
            renderNode(child, `${key}-${idx}`, display),
          )}
        </mrow>
      );
    case 'mi':
      return (
        <mi key={key} mathvariant={node.variant}>
          {node.value}
        </mi>
      );
    case 'mn':
      return <mn key={key}>{node.value}</mn>;
    case 'mo':
      return (
        <mo
          key={key}
          mathvariant={node.variant}
          fence={node.fence ? 'true' : undefined}
        >
          {node.value}
        </mo>
      );
    case 'mtext':
      return <mtext key={key}>{node.value}</mtext>;
    case 'frac':
      return (
        <mfrac key={key}>
          {renderNode(node.num, `${key}-num`, display)}
          {renderNode(node.den, `${key}-den`, display)}
        </mfrac>
      );
    case 'sqrt':
      if (node.index) {
        return (
          <mroot key={key}>
            {renderNode(node.body, `${key}-body`, display)}
            {renderNode(node.index, `${key}-idx`, display)}
          </mroot>
        );
      }
      return (
        <msqrt key={key}>
          {renderNode(node.body, `${key}-body`, display)}
        </msqrt>
      );
    case 'script': {
      const base = renderNode(node.base, `${key}-base`, display);
      const useLimits = Boolean(node.limits && display);
      if (useLimits) {
        if (node.sub && node.sup) {
          return (
            <munderover key={key}>
              {base}
              {renderNode(node.sub, `${key}-sub`, display)}
              {renderNode(node.sup, `${key}-sup`, display)}
            </munderover>
          );
        }
        if (node.sub) {
          return (
            <munder key={key}>
              {base}
              {renderNode(node.sub, `${key}-sub`, display)}
            </munder>
          );
        }
        if (node.sup) {
          return (
            <mover key={key}>
              {base}
              {renderNode(node.sup, `${key}-sup`, display)}
            </mover>
          );
        }
      }
      if (node.sub && node.sup) {
        return (
          <msubsup key={key}>
            {base}
            {renderNode(node.sub, `${key}-sub`, display)}
            {renderNode(node.sup, `${key}-sup`, display)}
          </msubsup>
        );
      }
      if (node.sub) {
        return (
          <msub key={key}>
            {base}
            {renderNode(node.sub, `${key}-sub`, display)}
          </msub>
        );
      }
      if (node.sup) {
        return (
          <msup key={key}>
            {base}
            {renderNode(node.sup, `${key}-sup`, display)}
          </msup>
        );
      }
      return base;
    }
    case 'style':
      return (
        <mstyle key={key} mathvariant={node.variant}>
          {renderNode(node.body, `${key}-body`, display)}
        </mstyle>
      );
    case 'table': {
      const table = (
        <mtable
          key={key}
          columnalign={node.env === 'cases' ? 'left' : undefined}
        >
          {node.rows.map((row, rIdx) => (
            <mtr key={`${key}-r-${rIdx}`}>
              {row.map((cell, cIdx) => (
                <mtd key={`${key}-r-${rIdx}-c-${cIdx}`}>
                  {cell.length === 0 ? (
                    <mrow />
                  ) : cell.length === 1 ? (
                    renderNode(cell[0], `${key}-r-${rIdx}-c-${cIdx}-0`, display)
                  ) : (
                    <mrow>
                      {cell.map((child, nIdx) =>
                        renderNode(
                          child,
                          `${key}-r-${rIdx}-c-${cIdx}-${nIdx}`,
                          display,
                        ),
                      )}
                    </mrow>
                  )}
                </mtd>
              ))}
            </mtr>
          ))}
        </mtable>
      );
      return table;
    }
    case 'fenced':
      return (
        <mrow key={key}>
          {node.open && (
            <mo fence="true" stretchy="true">
              {node.open}
            </mo>
          )}
          {renderNode(node.body, `${key}-body`, display)}
          {node.close && (
            <mo fence="true" stretchy="true">
              {node.close}
            </mo>
          )}
        </mrow>
      );
    case 'space':
      if (node.linebreak) {
        return <mspace key={key} linebreak="newline" />;
      }
      return <mspace key={key} width={node.width ?? '0.25em'} />;
    case 'accent':
      return (
        <mover key={key} accent="true">
          {renderNode(node.body, `${key}-body`, display)}
          <mo>{node.accent}</mo>
        </mover>
      );
    default:
      return <mrow key={key} />;
  }
}

export function parseLatexToMathML(latex: string): MathNode {
  return new LatexParser(tokenize(latex)).parse();
}

export interface LatexMathProps {
  latex: string;
  display?: boolean;
  className?: string;
}

export const LatexMath: React.FC<LatexMathProps> = ({
  latex,
  display = false,
  className = '',
}) => {
  let ast: MathNode;
  try {
    ast = parseLatexToMathML(latex);
  } catch {
    return (
      <code
        className={`font-mono text-[0.92em] ${className}`}
        aria-label={latex}
        data-math-fallback="true"
      >
        {latex}
      </code>
    );
  }

  return (
    <math
      xmlns="http://www.w3.org/1998/Math/MathML"
      display={display ? 'block' : 'inline'}
      role="math"
      aria-label={latex}
      data-latex={latex}
      className={
        display
          ? `my-4 block overflow-x-auto text-center font-serif text-[1.15em] leading-normal text-[#1D1D1F] ${className}`
          : `mx-0.5 inline-block align-middle font-serif text-[1.05em] leading-none text-[#1D1D1F] ${className}`
      }
    >
      {renderNode(ast, 'math-root', display)}
    </math>
  );
};

export default LatexMath;
