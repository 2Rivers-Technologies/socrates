import React from 'react';
import { LatexMath } from './latex-math';

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let buffer = '';
  let i = 0;
  let idx = 0;

  const flush = (): void => {
    if (buffer.length > 0) {
      nodes.push(buffer);
      buffer = '';
    }
  };

  while (i < text.length) {
    const ch = text[i];

    // Escaped dollar sign stays literal
    if (ch === '\\' && text[i + 1] === '$') {
      buffer += '$';
      i += 2;
      continue;
    }

    // Inline code `...`
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i) {
        flush();
        nodes.push(
          <code
            key={`${keyPrefix}-c-${idx}`}
            className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[0.88em] text-[#1D1D1F]"
          >
            {text.slice(i + 1, end)}
          </code>,
        );
        idx += 1;
        i = end + 1;
        continue;
      }
    }

    // Bold **...**
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        nodes.push(
          <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-[#1D1D1F]">
            {renderInline(text.slice(i + 2, end), `${keyPrefix}-b-${idx}`)}
          </strong>,
        );
        idx += 1;
        i = end + 2;
        continue;
      }
    }

    // Italic *...*
    if (ch === '*' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1) {
        flush();
        nodes.push(
          <em key={`${keyPrefix}-i-${idx}`} className="italic">
            {renderInline(text.slice(i + 1, end), `${keyPrefix}-i-${idx}`)}
          </em>,
        );
        idx += 1;
        i = end + 1;
        continue;
      }
    }

    // Inline LaTeX math $...$
    if (ch === '$' && text[i + 1] !== '$') {
      let j = i + 1;
      let close = -1;
      while (j < text.length) {
        if (text[j] === '\\' && j + 1 < text.length) {
          j += 2;
          continue;
        }
        if (text[j] === '$') {
          close = j;
          break;
        }
        if (text[j] === '\n') break;
        j += 1;
      }
      if (close > i + 1) {
        const latex = text.slice(i + 1, close);
        if (latex.trim().length > 0) {
          flush();
          nodes.push(
            <LatexMath
              key={`${keyPrefix}-math-${idx}`}
              latex={latex}
              display={false}
            />,
          );
          idx += 1;
          i = close + 1;
          continue;
        }
      }
    }

    buffer += ch;
    i += 1;
  }

  flush();
  return nodes;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  if (!line.includes('-')) return false;
  const cells = splitTableRow(line);
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-{1,}:?$/.test(cell.trim()));
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  const separator = lines[index + 1];
  if (!header.includes('|') || !separator.includes('|')) return false;
  if (!isTableSeparator(separator)) return false;
  return splitTableRow(header).length > 0;
}

function tableAligns(separator: string): Array<'left' | 'center' | 'right' | undefined> {
  return splitTableRow(separator).map((cell) => {
    const c = cell.trim();
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return undefined;
  });
}

function isHorizontalRule(line: string): boolean {
  return /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function isTableRowStop(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (line.trim() === '') return true;
  if (!line.includes('|')) return true;
  if (/^\s*(#{1,6})\s+/.test(line)) return true;
  if (line.trimStart().startsWith('```')) return true;
  if (line.trimStart().startsWith('>')) return true;
  return false;
}

function isParagraphBoundary(lines: string[], index: number): boolean {
  const line = lines[index];
  const trimmed = line.trim();
  if (trimmed === '') return true;
  if (/^#{1,3}\s+/.test(line)) return true;
  if (line.trimStart().startsWith('```')) return true;
  if (line.trimStart().startsWith('> ')) return true;
  if (trimmed.startsWith('$$')) return true;
  if (/^\s*[-*]\s+/.test(line)) return true;
  if (/^\s*\d+\.\s+/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (isTableStart(lines, index)) return true;
  if (isDirectiveBoundaryLine(line)) return true;
  return false;
}

function parseAlignStyle(align?: 'left' | 'center' | 'right'): React.CSSProperties | undefined {
  if (!align) return undefined;
  return { textAlign: align };
}

const SAFE_DATA_IMAGE_SRC_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_RELATIVE_ASSET_SRC_RE = /^(?:\.\/)?[A-Za-z0-9._/-]+$/;

/**
 * Strict media URL gate for Markdown `<img>` and `<video>` elements.
 * Allows ONLY raster base64 data URIs (never SVG/HTML) or safe relative asset paths.
 */
export function isSafeMediaSrc(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  // Reject ASCII control characters, backslashes / UNC paths, and protocol-relative URLs.
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  if (trimmed.includes('\\')) return false;
  if (trimmed.startsWith('//')) return false;

  if (SAFE_DATA_IMAGE_SRC_RE.test(trimmed)) {
    const commaIdx = trimmed.indexOf(',');
    const payload = commaIdx >= 0 ? trimmed.slice(commaIdx + 1).trim() : '';
    return payload.length > 0;
  }

  // Reject any URL scheme, absolute paths, or path traversal segments.
  if (trimmed.includes(':')) return false;
  if (trimmed.startsWith('/')) return false;
  if (trimmed.split('/').some((segment) => segment === '..')) return false;

  return SAFE_RELATIVE_ASSET_SRC_RE.test(trimmed);
}

export interface LayoutDirective {
  align: 'center' | 'right' | 'left' | null;
  sticky: boolean;
  title: string | null;
}

/**
 * Parse layout directives such as `{align=center}`, `{align=right sticky=true}`,
 * or `:::visual{align=right sticky=true title="Cardiac Shunt"}`.
 */
export function parseLayoutDirectives(raw: string): LayoutDirective {
  const result: LayoutDirective = { align: null, sticky: false, title: null };
  if (!raw) return result;

  let text = raw.trim();
  const braceMatch = /\{([^}]*)\}/.exec(text);
  if (braceMatch) {
    text = braceMatch[1];
  } else if (text.startsWith(':::')) {
    text = text.replace(/^:::[\w-]*\s*/, '');
  }

  const alignMatch = /\balign\s*=\s*["']?(center|right|left)["']?/i.exec(text);
  if (alignMatch) {
    result.align = alignMatch[1].toLowerCase() as 'center' | 'right' | 'left';
  }

  if (
    /\bsticky\s*=\s*(?:true|1|yes)\b/i.test(text) ||
    /(?:^|\s)sticky(?:\s|$)/i.test(text)
  ) {
    result.sticky = true;
  }

  const titleMatch = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/i.exec(text);
  if (titleMatch) {
    result.title = titleMatch[1] ?? titleMatch[2] ?? titleMatch[3] ?? null;
  }
  if (!result.title) {
    const bracketMatch = /\[([^\]]+)\]/.exec(raw);
    if (bracketMatch && bracketMatch[1].trim()) {
      result.title = bracketMatch[1].trim();
    }
  }
  return result;
}

interface ParsedVisual {
  title: string;
  target: string;
  kind: 'image' | 'video' | 'visual' | 'block';
  directive: LayoutDirective;
  description: string;
  nextIndex: number;
}

function parseVisualAt(lines: string[], index: number): ParsedVisual | null {
  const line = lines[index];
  const trimmed = line.trim();

  // Standalone fenced visual directive block: :::visual{...} ... :::
  const fenceMatch = /^:::(?:visual|figure|media)(?:\s*\{([^}]*)\})?(?:\s+(.*))?$/.exec(
    trimmed,
  );
  if (fenceMatch) {
    const attrText = fenceMatch[1] ?? fenceMatch[2] ?? '';
    const directive = parseLayoutDirectives(`{${attrText}}`);
    const contentLines: string[] = [];
    let j = index + 1;
    while (j < lines.length && !/^:::\s*$/.test(lines[j].trim())) {
      contentLines.push(lines[j]);
      j += 1;
    }
    if (j < lines.length) j += 1;
    return {
      title: directive.title ?? 'Lesson Visual',
      target: '',
      kind: 'block',
      directive,
      description: contentLines.join('\n').trim(),
      nextIndex: j,
    };
  }

  // Single-line visual directive: ::visual[Title](id){align=right sticky=true}
  const visualMatch = /^::visual\[([^\]]*)\]\(([^)]+)\)\s*(?:\{([^}]*)\})?\s*$/.exec(
    trimmed,
  );
  if (visualMatch) {
    const directive = parseLayoutDirectives(
      visualMatch[3] ? `{${visualMatch[3]}}` : '',
    );
    const title = visualMatch[1].trim() || directive.title || 'Lesson Visual';
    if (!directive.title) directive.title = title;
    return {
      title,
      target: visualMatch[2].trim(),
      kind: 'visual',
      directive,
      description: '',
      nextIndex: index + 1,
    };
  }

  // Markdown media line: ![Alt text](url){align=center}
  const imgMatch = /^!\[([^\]]*)\]\(([^)]+)\)\s*(?:\{([^}]*)\})?\s*$/.exec(trimmed);
  if (imgMatch) {
    const attrText = imgMatch[3] ?? '';
    const directive = parseLayoutDirectives(attrText ? `{${attrText}}` : '');
    const target = imgMatch[2].trim();
    const isVideo = /\.(?:mp4|webm)(?:\?.*)?$/i.test(target);
    const isVisualRef = target.startsWith('visual:');
    if (!imgMatch[3] && !isVideo && !isVisualRef) return null;
    const alt = imgMatch[1].trim();
    if (!directive.title) directive.title = alt || null;
    return {
      title: alt || directive.title || (isVideo ? 'Video' : 'Figure'),
      target,
      kind: isVideo ? 'video' : isVisualRef ? 'visual' : 'image',
      directive,
      description: '',
      nextIndex: index + 1,
    };
  }

  // Bare video link: [Caption](clip.mp4){align=center}
  const linkMatch = /^\[([^\]]*)\]\(([^)]+)\)\s*(?:\{([^}]*)\})?\s*$/.exec(trimmed);
  if (linkMatch && /\.(?:mp4|webm)(?:\?.*)?$/i.test(linkMatch[2].trim())) {
    const attrText = linkMatch[3] ?? '';
    const directive = parseLayoutDirectives(attrText ? `{${attrText}}` : '');
    const caption = linkMatch[1].trim();
    if (!directive.title) directive.title = caption || null;
    return {
      title: caption || 'Video',
      target: linkMatch[2].trim(),
      kind: 'video',
      directive,
      description: '',
      nextIndex: index + 1,
    };
  }

  return null;
}

function isDirectiveBoundaryLine(line: string): boolean {
  const trimmed = line.trimStart();
  if (/^:::(?:visual|figure|media)\b/.test(trimmed)) return true;
  if (/^:::\s*$/.test(trimmed)) return true;
  if (/^::visual\[/.test(trimmed)) return true;
  if (/^!\[[^\]]*\]\([^)]+\)\s*\{[^}]*\}/.test(trimmed)) return true;
  if (/^\[[^\]]*\]\([^)]+\.(?:mp4|webm)(?:\?[^)]*)?\)/.test(trimmed)) return true;
  if (/^!\[[^\]]*\]\(visual:[^)]+\)/.test(trimmed)) return true;
  return false;
}

function collectFollowingParagraphs(
  lines: string[],
  start: number,
): { paragraphs: string[]; nextIndex: number } {
  const paragraphs: string[] = [];
  let i = start;
  while (i < lines.length) {
    let j = i;
    while (j < lines.length && lines[j].trim() === '') j += 1;
    if (j >= lines.length) return { paragraphs, nextIndex: j };
    if (isParagraphBoundary(lines, j) || isDirectiveBoundaryLine(lines[j])) {
      return { paragraphs, nextIndex: j };
    }
    const paraLines: string[] = [];
    while (
      j < lines.length &&
      lines[j].trim() !== '' &&
      !isParagraphBoundary(lines, j) &&
      !isDirectiveBoundaryLine(lines[j])
    ) {
      paraLines.push(lines[j]);
      j += 1;
    }
    if (paraLines.length === 0) return { paragraphs, nextIndex: j };
    paragraphs.push(paraLines.join(' '));
    i = j;
  }
  return { paragraphs, nextIndex: i };
}

export const MarkdownContent: React.FC<{ markdown: string; className?: string }> = ({
  markdown,
  className = '',
}) => {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  const isRightStickyVisual = (parsed: ParsedVisual): boolean =>
    parsed.directive.align === 'right' ||
    (parsed.directive.sticky && parsed.directive.align !== 'center');

  const renderVisualFigure = (parsed: ParsedVisual, keyPrefix: string): React.ReactNode => {
    const visualId = parsed.target.startsWith('visual:')
      ? parsed.target.slice('visual:'.length)
      : parsed.target;

    let body: React.ReactNode;
    if (parsed.kind === 'video') {
      body = isSafeMediaSrc(parsed.target) ? (
        <video
          controls
          preload="metadata"
          src={parsed.target.trim()}
          aria-label={parsed.title}
          className="max-h-[320px] w-full rounded-lg bg-black/[0.04]"
        />
      ) : (
        <span className="text-xs font-mono text-[#6E6E73]">[Blocked media URL]</span>
      );
    } else if (parsed.kind === 'image') {
      body = isSafeMediaSrc(parsed.target) ? (
        <img
          src={parsed.target.trim()}
          alt={parsed.title}
          className="max-h-[320px] w-full rounded-lg object-contain"
        />
      ) : (
        <span className="text-xs font-mono text-[#6E6E73]">[Blocked media URL]</span>
      );
    } else if (parsed.kind === 'block') {
      const rawLines = parsed.description
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const bulletLines = rawLines.filter((l) => /^[-*•]\s+/.test(l));
      const allBullets = rawLines.length > 0 && bulletLines.length === rawLines.length;

      return (
        <figure className="w-full rounded-2xl border border-[#0071E3]/18 bg-[#F8FAFC] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="space-y-2.5 text-left">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-[#0071E3] shrink-0" />
              <div className="text-sm font-semibold text-[#1D1D1F]">{parsed.title}</div>
            </div>
            {rawLines.length > 0 &&
              (allBullets ? (
                <ul className="list-disc pl-5 space-y-1.5 text-[13px] leading-[1.6] text-[#3A3A3C]">
                  {rawLines.map((item, idx) => (
                    <li key={`${keyPrefix}-b-${idx}`} dir="auto">
                      {renderInline(item.replace(/^[-*•]\s+/, ''), `${keyPrefix}-bi-${idx}`)}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="space-y-1.5 text-[13px] leading-[1.6] text-[#3A3A3C]">
                  {rawLines.map((item, idx) =>
                    /^[-*•]\s+/.test(item) ? (
                      <div key={`${keyPrefix}-l-${idx}`} dir="auto" className="flex gap-2">
                        <span className="text-[#0071E3] select-none">•</span>
                        <span>
                          {renderInline(item.replace(/^[-*•]\s+/, ''), `${keyPrefix}-li-${idx}`)}
                        </span>
                      </div>
                    ) : (
                      <p key={`${keyPrefix}-p-${idx}`} dir="auto">
                        {renderInline(item, `${keyPrefix}-pi-${idx}`)}
                      </p>
                    ),
                  )}
                </div>
              ))}
          </div>
        </figure>
      );
    } else {
      body = (
        <div className="w-full space-y-2 text-center">
          <div className="inline-flex items-center rounded-full bg-[#0071E3]/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#0071E3]">
            Visual Directive
          </div>
          <div className="text-sm font-semibold text-[#1D1D1F]">{parsed.title}</div>
          {visualId && (
            <div className="font-mono text-[10px] text-[#86868B]">{visualId}</div>
          )}
          {parsed.description && (
            <p
              dir="auto"
              className="mx-auto max-w-lg whitespace-pre-line text-xs leading-relaxed text-[#424245]"
            >
              {renderInline(parsed.description.replace(/\n+/g, ' '), `${keyPrefix}-desc`)}
            </p>
          )}
        </div>
      );
    }

    return (
      <figure className="w-full rounded-2xl border border-black/[0.08] bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <div className="flex min-h-[120px] w-full items-center justify-center overflow-hidden rounded-xl bg-[#FBFBFD] px-3 py-4">
          {body}
        </div>
        <figcaption
          dir="auto"
          className="mt-2.5 flex flex-wrap items-center gap-2 px-1 text-xs text-[#6E6E73]"
        >
          <span className="font-semibold text-[#1D1D1F]">{parsed.title}</span>
          <span className="rounded-full bg-black/[0.045] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide">
            {parsed.kind}
          </span>
        </figcaption>
      </figure>
    );
  };

  const renderCenterVisual = (parsed: ParsedVisual, keyPrefix: string): React.ReactNode => (
    <div
      key={`center-${keyPrefix}`}
      data-layout-align="center"
      className="my-5 flex w-full justify-center"
    >
      {renderVisualFigure(parsed, keyPrefix)}
    </div>
  );

  const renderRightStickyRow = (
    paragraphs: string[],
    parsed: ParsedVisual,
    keyPrefix: string,
  ): React.ReactNode => (
    <div
      key={`sticky-row-${keyPrefix}`}
      className="my-6 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start"
    >
      <div className="min-w-0 space-y-3">
        {paragraphs.map((para, idx) => (
          <p
            key={`sticky-p-${keyPrefix}-${idx}`}
            dir="auto"
            className="my-3 text-[15px] leading-[1.7] text-[#1D1D1F]"
          >
            {renderInline(para, `sticky-inline-${keyPrefix}-${idx}`)}
          </p>
        ))}
      </div>
      <aside
        data-layout-align="right-sticky"
        className="lg:sticky lg:top-24 w-full min-w-0"
      >
        {renderVisualFigure(parsed, keyPrefix)}
      </aside>
    </div>
  );

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      elements.push(
        <pre
          key={`code-${i}`}
          className="my-4 overflow-x-auto rounded-xl border border-black/[0.08] bg-[#F5F5F7] p-4 font-mono text-xs leading-relaxed text-[#1D1D1F]"
          data-lang={lang || undefined}
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Layout-directed visual blocks / media lines (New #6 editorial layout)
    const parsedVisual = parseVisualAt(lines, i);
    if (parsedVisual) {
      if (isRightStickyVisual(parsedVisual)) {
        const collected = collectFollowingParagraphs(lines, parsedVisual.nextIndex);
        if (collected.paragraphs.length > 0) {
          elements.push(
            renderRightStickyRow(collected.paragraphs, parsedVisual, `${i}`),
          );
          i = collected.nextIndex;
          continue;
        }
        // No explanatory prose follows before the next heading/block — render cleanly full-width
        // instead of leaving an awkward empty left column beside a right-docked box.
        elements.push(renderCenterVisual(parsedVisual, `${i}`));
        i = parsedVisual.nextIndex;
        continue;
      }
      elements.push(renderCenterVisual(parsedVisual, `${i}`));
      i = parsedVisual.nextIndex;
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Block LaTeX math $$...$$
    if (line.trimStart().startsWith('$$')) {
      const trimmed = line.trim();
      let latex = '';
      if (trimmed.length > 2 && trimmed.endsWith('$$')) {
        latex = trimmed.slice(2, -2).trim();
        i += 1;
      } else {
        const collected: string[] = [];
        const rest = trimmed.slice(2);
        if (rest) collected.push(rest);
        i += 1;
        while (i < lines.length) {
          const cur = lines[i];
          const curTrimmed = cur.trim();
          if (curTrimmed.endsWith('$$')) {
            const before = curTrimmed.slice(0, -2);
            if (before) collected.push(before);
            i += 1;
            break;
          }
          collected.push(cur);
          i += 1;
        }
        latex = collected.join('\n').trim();
      }
      elements.push(
        <div
          key={`math-block-${i}`}
          className="my-4 overflow-x-auto"
          data-block-math="true"
        >
          <LatexMath latex={latex} display />
        </div>,
      );
      continue;
    }

    // Headings
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const content = renderInline(hMatch[2], `h-${i}`);
      if (level === 1) {
        elements.push(
          <h1
            key={`h1-${i}`}
            dir="auto"
            className="mt-6 mb-3 text-2xl font-semibold tracking-tight text-[#1D1D1F]"
          >
            {content}
          </h1>,
        );
      } else if (level === 2) {
        elements.push(
          <h2
            key={`h2-${i}`}
            dir="auto"
            className="mt-6 mb-2.5 text-lg font-semibold tracking-tight text-[#1D1D1F]"
          >
            {content}
          </h2>,
        );
      } else {
        elements.push(
          <h3
            key={`h3-${i}`}
            dir="auto"
            className="mt-4 mb-2 text-base font-semibold text-[#1D1D1F]"
          >
            {content}
          </h3>,
        );
      }
      i += 1;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(line)) {
      elements.push(
        <hr key={`hr-${i}`} className="my-5 border-0 border-t border-black/[0.08]" />,
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith('> ')) {
        quoteLines.push(lines[i].trimStart().slice(2));
        i += 1;
      }
      elements.push(
        <blockquote
          key={`bq-${i}`}
          dir="auto"
          className="my-4 border-l-2 border-[#0071E3]/40 pl-4 text-sm italic text-[#424245]"
        >
          {renderInline(quoteLines.join(' '), `bq-${i}`)}
        </blockquote>,
      );
      continue;
    }

    // Markdown table | col | col |
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRow(lines[i]);
      const sepLine = lines[i + 1];
      const aligns = tableAligns(sepLine);
      i += 2;

      const bodyRows: string[][] = [];
      while (i < lines.length && !isTableRowStop(lines, i)) {
        bodyRows.push(splitTableRow(lines[i]));
        i += 1;
      }

      elements.push(
        <div key={`table-${i}`} className="my-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm text-[#1D1D1F]">
            <thead>
              <tr className="border-b border-black/[0.12]">
                {headerCells.map((cell, colIdx) => (
                  <th
                    key={`th-${colIdx}`}
                    dir="auto"
                    style={parseAlignStyle(aligns[colIdx])}
                    className="px-3 py-2 font-semibold text-[#1D1D1F]"
                  >
                    {renderInline(cell, `th-${i}-${colIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, rowIdx) => (
                <tr
                  key={`tr-${rowIdx}`}
                  className="border-b border-black/[0.06] last:border-b-0"
                >
                  {headerCells.map((_, colIdx) => (
                    <td
                      key={`td-${rowIdx}-${colIdx}`}
                      dir="auto"
                      style={parseAlignStyle(aligns[colIdx])}
                      className="px-3 py-2 align-top leading-relaxed text-[#424245]"
                    >
                      {renderInline(
                        row[colIdx] ?? '',
                        `td-${i}-${rowIdx}-${colIdx}`,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i += 1;
      }
      elements.push(
        <ul
          key={`ul-${i}`}
          className="my-3 list-disc pl-5 space-y-1.5 text-[15px] leading-relaxed text-[#1D1D1F]"
        >
          {items.map((item, idx) => (
            <li key={`li-${idx}`} dir="auto">
              {renderInline(item, `ul-${i}-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      elements.push(
        <ol
          key={`ol-${i}`}
          className="my-3 list-decimal pl-5 space-y-1.5 text-[15px] leading-relaxed text-[#1D1D1F]"
        >
          {items.map((item, idx) => (
            <li key={`oli-${idx}`} dir="auto">
              {renderInline(item, `ol-${i}-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length && !isParagraphBoundary(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length === 0) {
      // Safety valve: consume an unexpected line so the loop always advances.
      paraLines.push(line);
      i += 1;
    }

    // Pair a preceding explanatory paragraph with an immediately following
    // right-sticky visual directive (vertical editorial / Long PowerPoint row).
    let peek = i;
    while (peek < lines.length && lines[peek].trim() === '') peek += 1;
    const peekVisual = peek < lines.length ? parseVisualAt(lines, peek) : null;
    if (peekVisual && isRightStickyVisual(peekVisual)) {
      const rest = collectFollowingParagraphs(lines, peekVisual.nextIndex);
      elements.push(
        renderRightStickyRow(
          [paraLines.join(' '), ...rest.paragraphs],
          peekVisual,
          `${i}`,
        ),
      );
      i = rest.nextIndex;
      continue;
    }

    elements.push(
      <p
        key={`p-${i}`}
        dir="auto"
        className="my-3 text-[15px] leading-[1.7] text-[#1D1D1F]"
      >
        {renderInline(paraLines.join(' '), `p-${i}`)}
      </p>,
    );
  }

  return (
    <div dir="auto" className={className}>
      {elements}
    </div>
  );
};

export default MarkdownContent;
