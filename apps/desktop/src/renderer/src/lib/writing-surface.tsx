import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { MarkdownContent } from './markdown';

export const MATH_TEMPLATES = [
  '\\frac{}{}',
  'x^{}',
  '\\sqrt{}',
  '\\sum',
  '\\int',
] as const;

export const GREEK_SYMBOLS = ['α', 'β', 'γ', 'Δ', 'θ', 'λ', 'μ', 'π', 'σ', 'Ω'] as const;

export const CYRILLIC_UKRAINIAN_SYMBOLS = ['ї', 'є', 'і', 'ґ', 'я', 'ю'] as const;

export const ACCENT_SPANISH_SYMBOLS = ['á', 'é', 'í', 'ó', 'ú', 'ñ', 'ü', '¿', '¡'] as const;

export interface MathUnicodeToolbarProps {
  onInsert: (snippet: string) => void;
  className?: string;
  defaultOpen?: boolean;
}

export const MathUnicodeToolbar: React.FC<MathUnicodeToolbarProps> = ({
  onInsert,
  className = '',
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const renderSymbolButtons = (
    symbols: readonly string[],
    groupKey: string,
  ): React.ReactNode =>
    symbols.map((symbol) => (
      <button
        key={`${groupKey}-${symbol}`}
        type="button"
        data-symbol={symbol}
        title={`Insert ${symbol}`}
        onClick={() => onInsert(symbol)}
        className="inline-flex h-7 min-w-7 items-center justify-center rounded-md border border-black/[0.08] bg-white px-1.5 text-[13px] leading-none text-[#1D1D1F] hover:bg-black/[0.04] cursor-pointer"
      >
        {symbol}
      </button>
    ));

  const renderTemplateButtons = (): React.ReactNode =>
    MATH_TEMPLATES.map((template) => (
      <button
        key={template}
        type="button"
        data-insert={template}
        title={`Insert ${template}`}
        onClick={() => onInsert(template)}
        className="inline-flex h-7 items-center justify-center rounded-md border border-black/[0.08] bg-white px-2 font-mono text-[11px] leading-none text-[#1D1D1F] hover:bg-black/[0.04] cursor-pointer"
      >
        {template}
      </button>
    ));

  return (
    <div className={`relative inline-flex items-center ${className}`}>
      <button
        type="button"
        aria-label="Insert math & symbols"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
          open
            ? 'border-[#0071E3]/40 bg-[#0071E3]/10 text-[#0071E3]'
            : 'border-black/[0.1] bg-white text-[#424245] hover:bg-black/[0.03]'
        }`}
      >
        <span aria-hidden="true" className="font-serif text-[13px] leading-none">
          Σ
        </span>
        <span>Symbols</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Math & multi-alphabet symbol palette"
          className="absolute left-0 top-full z-30 mt-1.5 w-[min(92vw,430px)] rounded-xl border border-black/[0.1] bg-white p-3 shadow-xl space-y-3"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#6E6E73]">
              Math &amp; Symbols
            </span>
            <button
              type="button"
              aria-label="Close symbol palette"
              onClick={() => setOpen(false)}
              className="rounded-md p-1 text-[#86868B] hover:bg-black/[0.05] hover:text-[#1D1D1F] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#86868B]">
              Math
            </div>
            <div className="flex flex-wrap gap-1.5">{renderTemplateButtons()}</div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#86868B]">
              Greek
            </div>
            <div className="flex flex-wrap gap-1.5">
              {renderSymbolButtons(GREEK_SYMBOLS, 'greek')}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#86868B]">
              Cyrillic / Ukrainian
            </div>
            <div className="flex flex-wrap gap-1.5">
              {renderSymbolButtons(CYRILLIC_UKRAINIAN_SYMBOLS, 'cyrillic')}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-[#86868B]">
              Accents / Spanish
            </div>
            <div className="flex flex-wrap gap-1.5">
              {renderSymbolButtons(ACCENT_SPANISH_SYMBOLS, 'accents')}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export interface RichStudyTextareaProps {
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  placeholder?: string;
  className?: string;
  textareaClassName?: string;
  previewClassName?: string;
  ariaLabel?: string;
  id?: string;
  name?: string;
  disabled?: boolean;
  defaultPreviewOpen?: boolean;
  showPreviewToggle?: boolean;
  showToolbar?: boolean;
  onMouseUp?: React.MouseEventHandler<HTMLTextAreaElement>;
  onSelect?: React.MouseEventHandler<HTMLTextAreaElement>;
  onKeyUp?: React.KeyboardEventHandler<HTMLTextAreaElement>;
}

export const RichStudyTextarea = React.forwardRef<
  HTMLTextAreaElement,
  RichStudyTextareaProps
>(
  (
    {
      value,
      onChange,
      rows = 12,
      placeholder = 'Write freely in Markdown, LaTeX ($...$), or any alphabet...',
      className = '',
      textareaClassName = '',
      previewClassName = '',
      ariaLabel = 'Rich study textarea',
      id,
      name,
      disabled = false,
      defaultPreviewOpen = false,
      showPreviewToggle = true,
      showToolbar = true,
      onMouseUp,
      onSelect,
      onKeyUp,
    },
    forwardedRef,
  ) => {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);
    const pendingCaretRef = useRef<number | null>(null);
    const [previewOpen, setPreviewOpen] = useState(defaultPreviewOpen);

    useLayoutEffect(() => {
      if (pendingCaretRef.current === null) return;
      const node = innerRef.current;
      if (!node) return;
      const caret = pendingCaretRef.current;
      pendingCaretRef.current = null;
      node.focus();
      try {
        node.setSelectionRange(caret, caret);
      } catch {
        // Some environments do not support selection APIs on textareas.
      }
    }, [value]);

    const setRef = useCallback(
      (node: HTMLTextAreaElement | null): void => {
        innerRef.current = node;
        if (!forwardedRef) return;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else {
          (forwardedRef as React.MutableRefObject<HTMLTextAreaElement | null>).current =
            node;
        }
      },
      [forwardedRef],
    );

    const handleInsert = useCallback(
      (snippet: string): void => {
        const el = innerRef.current;
        const start = el ? el.selectionStart : value.length;
        const end = el ? el.selectionEnd : value.length;
        const next = `${value.slice(0, start)}${snippet}${value.slice(end)}`;
        pendingCaretRef.current = start + snippet.length;
        onChange(next);
      },
      [onChange, value],
    );

    return (
      <div className={`space-y-2 ${className}`}>
        {(showToolbar || showPreviewToggle) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {showToolbar ? <MathUnicodeToolbar onInsert={handleInsert} /> : <span />}
            {showPreviewToggle && (
              <button
                type="button"
                aria-label="Toggle live preview"
                aria-pressed={previewOpen}
                onClick={() => setPreviewOpen((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  previewOpen
                    ? 'border-[#0071E3]/40 bg-[#0071E3]/10 text-[#0071E3]'
                    : 'border-black/[0.1] bg-white text-[#424245] hover:bg-black/[0.03]'
                }`}
              >
                {previewOpen ? (
                  <EyeOff className="h-3 w-3" />
                ) : (
                  <Eye className="h-3 w-3" />
                )}
                <span>Live Preview</span>
              </button>
            )}
          </div>
        )}

        <div
          className={
            previewOpen
              ? 'grid grid-cols-1 lg:grid-cols-2 gap-3 items-stretch'
              : ''
          }
        >
          <textarea
            ref={setRef}
            id={id}
            name={name}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onMouseUp={onMouseUp}
            onSelect={onSelect}
            onKeyUp={onKeyUp}
            rows={rows}
            disabled={disabled}
            dir="auto"
            aria-label={ariaLabel}
            placeholder={placeholder}
            style={{ unicodeBidi: 'plaintext' }}
            className={`w-full bg-transparent font-sans text-[15px] leading-[1.75] text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none resize-y ${textareaClassName}`}
          />

          {previewOpen && (
            <div
              aria-label="Live preview"
              data-testid="rich-study-preview"
              dir="auto"
              className={`min-h-[220px] max-h-[460px] overflow-y-auto rounded-xl border border-black/[0.08] bg-[#FBFBFD] px-4 py-3 text-[15px] leading-relaxed ${previewClassName}`}
            >
              {value.trim().length > 0 ? (
                <MarkdownContent markdown={value} />
              ) : (
                <p className="text-xs text-[#86868B]">
                  Start writing to see the live math and multi-alphabet preview.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    );
  },
);

RichStudyTextarea.displayName = 'RichStudyTextarea';

export default RichStudyTextarea;
