import React from 'react';

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Match inline code `...`, bold **...**, or italic *...*
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${idx}`}
          className="rounded bg-black/[0.05] px-1.5 py-0.5 font-mono text-[0.88em] text-[#1D1D1F]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-[#1D1D1F]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`${keyPrefix}-i-${idx}`} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = pattern.lastIndex;
    idx += 1;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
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

    // Headings
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      const content = renderInline(hMatch[2], `h-${i}`);
      if (level === 1) {
        elements.push(
          <h1
            key={`h1-${i}`}
            className="mt-6 mb-3 text-2xl font-semibold tracking-tight text-[#1D1D1F]"
          >
            {content}
          </h1>,
        );
      } else if (level === 2) {
        elements.push(
          <h2
            key={`h2-${i}`}
            className="mt-6 mb-2.5 text-lg font-semibold tracking-tight text-[#1D1D1F]"
          >
            {content}
          </h2>,
        );
      } else {
        elements.push(
          <h3 key={`h3-${i}`} className="mt-4 mb-2 text-base font-semibold text-[#1D1D1F]">
            {content}
          </h3>,
        );
      }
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
          className="my-4 border-l-2 border-[#0071E3]/40 pl-4 text-sm italic text-[#424245]"
        >
          {renderInline(quoteLines.join(' '), `bq-${i}`)}
        </blockquote>,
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
        <ul key={`ul-${i}`} className="my-3 list-disc pl-5 space-y-1.5 text-[15px] leading-relaxed text-[#1D1D1F]">
          {items.map((item, idx) => (
            <li key={`li-${idx}`}>{renderInline(item, `ul-${i}-${idx}`)}</li>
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
        <ol key={`ol-${i}`} className="my-3 list-decimal pl-5 space-y-1.5 text-[15px] leading-relaxed text-[#1D1D1F]">
          {items.map((item, idx) => (
            <li key={`oli-${idx}`}>{renderInline(item, `ol-${i}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trimStart().startsWith('#') &&
      !lines[i].trimStart().startsWith('```') &&
      !lines[i].trimStart().startsWith('> ') &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    elements.push(
      <p key={`p-${i}`} className="my-3 text-[15px] leading-[1.7] text-[#1D1D1F]">
        {renderInline(paraLines.join(' '), `p-${i}`)}
      </p>,
    );
  }

  return <div className={className}>{elements}</div>;
};
