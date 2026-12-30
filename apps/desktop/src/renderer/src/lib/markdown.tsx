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
  return false;
}

function parseAlignStyle(align?: 'left' | 'center' | 'right'): React.CSSProperties | undefined {
  if (!align) return undefined;
  return { textAlign: align };
}

export const MarkdownContent: React.FC<{ markdown: string; className?: string }> = ({
  markdown,
  className = '',
}) => {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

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
