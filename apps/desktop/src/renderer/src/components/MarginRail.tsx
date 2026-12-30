import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  MessageSquarePlus,
  Send,
  Sparkles,
} from 'lucide-react';
import type { LessonVisualOverlay, MarginThread } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import { MarkdownContent } from '../lib/markdown';

export interface MarginRailProps {
  coreClient: CoreRpcClientLike;
  courseId?: string;
  targetType: 'course_lesson' | 'riddled_note';
  targetId: string;
  threads: MarginThread[];
  orphanedCount: number;
  selectedQuote?: string;
  onCaptureSelection?: () => string;
  surroundingContext?: string;
  onThreadsChange: (threads: MarginThread[], orphanedCount: number) => void;
  onOverlayCreated?: (overlay: LessonVisualOverlay) => void;
  /** Defaults to ON: learners predict before asking AI in the margin. */
  defaultPredictFirst?: boolean;
}

type VisualKindChoice = 'diagram' | 'interactive_schema' | 'layered_svg' | 'step_diagram';
type LayoutAlignChoice = 'center' | 'right_sticky';

interface PendingVisualConfirmation {
  title: string;
  quote: string;
  promptWithPrediction: string;
  visualKind: VisualKindChoice;
  layoutAlign: LayoutAlignChoice;
}

function isVisualRequestPrompt(prompt: string, mode: string): boolean {
  if (mode === 'visualize') return true;
  return /\b(diagram|diagrammatic|visual|visualize|visualise|visualization|image|draw|drawing|chart|graph|schema|slider|plot|illustrate)\b/i.test(prompt);
}

function deterministicHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export const MarginRail: React.FC<MarginRailProps> = ({
  coreClient,
  courseId,
  targetType,
  targetId,
  threads,
  orphanedCount,
  selectedQuote,
  onCaptureSelection,
  surroundingContext,
  onThreadsChange,
  onOverlayCreated,
  defaultPredictFirst = true,
}) => {
  const [anchorQuote, setAnchorQuote] = useState(selectedQuote ?? '');
  const [prompt, setPrompt] = useState('');
  const [predictFirst, setPredictFirst] = useState(defaultPredictFirst);
  const [prediction, setPrediction] = useState('');
  const [quickLookup, setQuickLookup] = useState(false);
  const [mode, setMode] = useState<'when_you_ask' | 'think_with_you' | 'visualize'>('when_you_ask');
  const [creating, setCreating] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [showOrphaned, setShowOrphaned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingVisual, setPendingVisual] = useState<PendingVisualConfirmation | null>(null);

  // Sync external selection prop when provided
  React.useEffect(() => {
    if (selectedQuote && selectedQuote.trim().length > 0) {
      setAnchorQuote(selectedQuote.trim());
    }
  }, [selectedQuote]);

  const activeThreads = threads.filter((t) => t.anchorStatus !== 'orphaned');
  const orphanedThreads = threads.filter((t) => t.anchorStatus === 'orphaned');

  const handleUseSelection = (): void => {
    const captured = onCaptureSelection
      ? onCaptureSelection()
      : window.getSelection()?.toString().trim() ?? '';
    if (captured) {
      setAnchorQuote(captured);
    }
  };

  const handleCreate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const quote = anchorQuote.trim();
    const userPrompt = prompt.trim();
    if (!quote || !userPrompt) return;

    const predictionText = prediction.trim();
    const promptWithPrediction =
      predictFirst && !quickLookup && predictionText.length > 0
        ? `My prediction: ${predictionText}\nQuestion: ${userPrompt}`
        : userPrompt;

    // New #8: Visual generation is confirmation-gated. Never generate or
    // insert a visual before the learner explicitly confirms.
    if (isVisualRequestPrompt(userPrompt, mode)) {
      const proposedTitle = userPrompt
        .replace(/^(please\s+)?(draw|create|generate|make|show|illustrate|plot)\s+(a\s+|an\s+)?/i, '')
        .slice(0, 64)
        .trim();
      setPendingVisual({
        title: proposedTitle || quote.slice(0, 48) || 'Lesson Visual',
        quote,
        promptWithPrediction,
        visualKind: pendingVisual?.visualKind ?? 'diagram',
        layoutAlign: pendingVisual?.layoutAlign ?? 'center',
      });
      setError(null);
      return;
    }

    setCreating(true);
    setError(null);
    try {
      const created = await coreClient.call('margins.createThread', {
        targetType,
        targetId,
        anchorQuote: quote,
        mode,
        userPrompt: promptWithPrediction,
        surroundingContext,
      });
      const next = [created, ...threads];
      onThreadsChange(next, orphanedCount);
      setPrompt('');
      setPrediction('');
      setQuickLookup(false);
      setAnchorQuote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCancelVisualConfirmation = (): void => {
    setPendingVisual(null);
    setError(null);
  };

  const handleConfirmVisual = async (): Promise<void> => {
    if (!pendingVisual || creating) return;
    setCreating(true);
    setError(null);
    try {
      let overlay: LessonVisualOverlay | null = null;
      if (courseId && targetType === 'course_lesson') {
        overlay = await coreClient.call('overlays.saveConfirmed', {
          courseId,
          lessonId: targetId,
          anchorParagraphHash: deterministicHash(
            `${targetId}:${pendingVisual.quote}:${pendingVisual.title}`,
          ),
          anchorQuote: pendingVisual.quote,
          visualKind: pendingVisual.visualKind,
          title: pendingVisual.title,
          payloadJson: JSON.stringify({
            deterministic: true,
            visualKind: pendingVisual.visualKind,
            title: pendingVisual.title,
            sourcePrompt: pendingVisual.promptWithPrediction,
            estimatedUsd: 0,
          }),
          layoutAlign: pendingVisual.layoutAlign,
          userConfirmed: true,
          estimatedUsd: 0,
        });
        if (overlay) onOverlayCreated?.(overlay);
      }

      const created = await coreClient.call('margins.createThread', {
        targetType,
        targetId,
        anchorQuote: pendingVisual.quote,
        mode: mode === 'visualize' ? 'visualize' : mode,
        userPrompt: pendingVisual.promptWithPrediction,
        surroundingContext,
      });
      const next = [created, ...threads];
      onThreadsChange(next, orphanedCount);
      setPendingVisual(null);
      setPrompt('');
      setPrediction('');
      setQuickLookup(false);
      setAnchorQuote('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleReply = async (threadId: string): Promise<void> => {
    const text = (replyDrafts[threadId] ?? '').trim();
    if (!text) return;

    setReplyingId(threadId);
    setError(null);
    try {
      const updated = await coreClient.call('margins.replyThread', {
        threadId,
        userPrompt: text,
      });
      const next = threads.map((t) => (t.id === threadId ? updated : t));
      onThreadsChange(next, orphanedCount);
      setReplyDrafts((prev) => ({ ...prev, [threadId]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReplyingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Inline Ask AI / Explain in Context Composer */}
      <form
        onSubmit={handleCreate}
        className="apple-card rounded-2xl p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <MessageSquarePlus className="h-3.5 w-3.5 text-[#0071E3]" />
            <span className="text-xs font-semibold text-[#1D1D1F]">
              Ask AI / Explain in Context
            </span>
          </div>
          <button
            type="button"
            onClick={handleUseSelection}
            className="text-[11px] font-medium text-[#0071E3] hover:underline cursor-pointer"
          >
            Use Selection
          </button>
        </div>

        <input
          type="text"
          dir="auto"
          value={anchorQuote}
          onChange={(e) => setAnchorQuote(e.target.value)}
          placeholder="Highlight text or type a concept/quote..."
          aria-label="Anchor quote"
          className="w-full rounded-xl border border-black/[0.1] bg-[#FBFBFD] px-3 py-2 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:border-[#0071E3] focus:outline-none"
        />

        <textarea
          value={prompt}
          dir="auto"
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Ask a question or request an explanation..."
          aria-label="Margin question"
          rows={2}
          className="w-full rounded-xl border border-black/[0.1] bg-[#FBFBFD] px-3 py-2 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:border-[#0071E3] focus:outline-none resize-none"
        />

        {/* Predict-First Gate (UDR Task #7) */}
        <div className="rounded-xl border border-black/[0.07] bg-white/70 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-pressed={predictFirst}
              onClick={() => {
                setPredictFirst((prev) => !prev);
                if (predictFirst) setQuickLookup(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                predictFirst
                  ? 'border-[#0071E3]/30 bg-[#0071E3]/10 text-[#0071E3]'
                  : 'border-black/[0.1] bg-white text-[#6E6E73]'
              }`}
            >
              <span>Predict first ({predictFirst ? 'ON' : 'OFF'})</span>
            </button>
            {predictFirst && (
              <button
                type="button"
                aria-pressed={quickLookup}
                onClick={() => setQuickLookup((prev) => !prev)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  quickLookup
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : 'border-black/[0.1] bg-white text-[#424245] hover:bg-black/[0.03]'
                }`}
              >
                Quick Lookup (skip)
              </button>
            )}
          </div>

          {predictFirst && !quickLookup && (
            <input
              type="text"
              dir="auto"
              value={prediction}
              onChange={(e) => setPrediction(e.target.value)}
              placeholder="Quick prediction (5+ words): what do you think this means?"
              aria-label="Quick prediction"
              className="w-full rounded-lg border border-black/[0.1] bg-[#FBFBFD] px-2.5 py-1.5 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:border-[#0071E3] focus:outline-none"
            />
          )}
          {predictFirst && quickLookup && (
            <p className="text-[11px] text-emerald-800">
              Quick Lookup active — pure term definitions skip the prediction gate.
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <select
            value={mode}
            onChange={(e) =>
              setMode(e.target.value as 'when_you_ask' | 'think_with_you' | 'visualize')
            }
            aria-label="Margin mode"
            className="rounded-lg border border-black/[0.1] bg-white px-2 py-1 text-[11px] text-[#424245] focus:border-[#0071E3] focus:outline-none"
          >
            <option value="when_you_ask">Explain in Context</option>
            <option value="think_with_you">Think With You</option>
            <option value="visualize">Visualize Step-by-Step</option>
          </select>

          <button
            type="submit"
            disabled={creating || !anchorQuote.trim() || !prompt.trim()}
            className="inline-flex items-center gap-1 rounded-xl bg-[#0071E3] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
          >
            <Sparkles className="h-3 w-3" />
            <span>{creating ? 'Asking...' : 'Ask AI'}</span>
          </button>
        </div>

        {error && <p className="text-[11px] text-red-600">{error}</p>}
      </form>

      {/* New #8: Mandatory Visual Generation Confirmation Card */}
      {pendingVisual && (
        <div
          data-testid="visual-confirm-card"
          className="rounded-2xl border border-[#0071E3]/30 bg-[#F5F9FF] p-4 space-y-3 shadow-sm"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#1D1D1F]">
              Visual Generation Confirmation
            </span>
            <span className="rounded-full bg-white border border-black/[0.08] px-2 py-0.5 text-[10px] font-semibold text-[#6E6E73]">
              Requires explicit confirmation
            </span>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-[#6E6E73]" htmlFor="visual-confirm-title">
              Proposed Visual Title
            </label>
            <input
              id="visual-confirm-title"
              type="text"
              dir="auto"
              value={pendingVisual.title}
              onChange={(e) =>
                setPendingVisual((prev) =>
                  prev ? { ...prev, title: e.target.value } : prev,
                )
              }
              aria-label="Proposed visual title"
              className="w-full rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#6E6E73]" htmlFor="visual-confirm-kind">
                Visual Kind
              </label>
              <select
                id="visual-confirm-kind"
                aria-label="Visual kind"
                value={pendingVisual.visualKind}
                onChange={(e) =>
                  setPendingVisual((prev) =>
                    prev
                      ? { ...prev, visualKind: e.target.value as VisualKindChoice }
                      : prev,
                  )
                }
                className="w-full rounded-lg border border-black/[0.1] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
              >
                <option value="diagram">Diagram</option>
                <option value="interactive_schema">Interactive Slider Schema</option>
                <option value="layered_svg">Layered SVG</option>
                <option value="step_diagram">Step Diagram</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#6E6E73]" htmlFor="visual-confirm-layout">
                Layout Alignment
              </label>
              <select
                id="visual-confirm-layout"
                aria-label="Layout alignment"
                value={pendingVisual.layoutAlign}
                onChange={(e) =>
                  setPendingVisual((prev) =>
                    prev
                      ? { ...prev, layoutAlign: e.target.value as LayoutAlignChoice }
                      : prev,
                  )
                }
                className="w-full rounded-lg border border-black/[0.1] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
              >
                <option value="center">Center editorial figure</option>
                <option value="right_sticky">Right sticky column</option>
              </select>
            </div>
          </div>

          <div className="rounded-lg border border-black/[0.06] bg-white px-3 py-2 text-[11px] text-[#424245] space-y-1">
            <div>
              <span className="font-semibold text-[#1D1D1F]">Anchor quote:</span>{' '}
              &ldquo;{pendingVisual.quote}&rdquo;
            </div>
            <div>
              <span className="font-semibold text-[#1D1D1F]">Estimated Cost:</span>{' '}
              $0.00 USD (local deterministic)
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-[#424245]">
            Saved as a non-destructive overlay — lesson text will NOT be modified.
          </p>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleCancelVisualConfirmation}
              className="rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 text-xs font-medium text-[#424245] hover:bg-black/[0.03] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={creating || !pendingVisual.title.trim()}
              onClick={() => void handleConfirmVisual()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
            >
              <Sparkles className="h-3 w-3" />
              <span>{creating ? 'Saving...' : 'Confirm & Generate'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Active Margin Threads */}
      {activeThreads.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-black/[0.1] p-5 text-center text-xs text-[#6E6E73]">
          Highlight any phrase or concept to start a branching margin note without mutating your prose.
        </div>
      ) : (
        <div className="space-y-3">
          {activeThreads.map((thread) => (
            <div
              key={thread.id}
              className="apple-card rounded-2xl p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <blockquote className="border-l-2 border-[#0071E3] pl-2.5 text-xs font-medium text-[#1D1D1F] line-clamp-2">
                  &ldquo;{thread.anchorQuote}&rdquo;
                </blockquote>
                <span className="shrink-0 rounded-full bg-black/[0.045] px-2 py-0.5 text-[10px] font-medium text-[#6E6E73]">
                  {thread.anchorStatus === 'fuzzy_matched' ? 'Fuzzy' : 'Anchored'}
                </span>
              </div>

              <div className="space-y-2.5">
                {thread.messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-xl px-3 py-2 text-xs ${
                      msg.role === 'user'
                        ? 'bg-[#0071E3]/[0.07] text-[#1D1D1F]'
                        : 'bg-[#FBFBFD] border border-black/[0.06] text-[#1D1D1F]'
                    }`}
                  >
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-1">
                      {msg.role === 'user' ? 'You' : 'Socrates Margin'}
                    </div>
                    <MarkdownContent markdown={msg.contentMd} className="text-xs leading-relaxed" />
                  </div>
                ))}
              </div>

              {/* Reply Input */}
              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  dir="auto"
                  value={replyDrafts[thread.id] ?? ''}
                  onChange={(e) =>
                    setReplyDrafts((prev) => ({ ...prev, [thread.id]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleReply(thread.id);
                    }
                  }}
                  placeholder="Follow up in margin..."
                  aria-label="Reply in margin thread"
                  className="flex-1 rounded-lg border border-black/[0.1] bg-[#FBFBFD] px-2.5 py-1.5 text-xs focus:border-[#0071E3] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={replyingId === thread.id || !(replyDrafts[thread.id] ?? '').trim()}
                  onClick={() => void handleReply(thread.id)}
                  aria-label="Send reply"
                  className="inline-flex items-center justify-center rounded-lg bg-[#1D1D1F] p-1.5 text-white hover:bg-black disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Collapsible Orphaned Notes Drawer */}
      {(orphanedCount > 0 || orphanedThreads.length > 0) && (
        <div className="apple-card rounded-2xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowOrphaned((prev) => !prev)}
            className="w-full flex items-center justify-between px-4 py-3 text-left text-xs font-medium text-[#6E6E73] hover:bg-black/[0.02] cursor-pointer"
          >
            <span>
              Orphaned Notes ({Math.max(orphanedCount, orphanedThreads.length)})
            </span>
            {showOrphaned ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
          {showOrphaned && (
            <div className="border-t border-black/[0.06] p-3 space-y-2.5">
              {orphanedThreads.length === 0 ? (
                <p className="text-[11px] text-[#6E6E73]">
                  {orphanedCount} margin thread(s) from a previous lesson version.
                </p>
              ) : (
                orphanedThreads.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl border border-amber-200 bg-amber-50/50 p-3 text-xs space-y-1"
                  >
                    <div className="font-medium text-amber-950">&ldquo;{t.anchorQuote}&rdquo;</div>
                    {t.messages[0] && (
                      <div className="text-[#424245]">{t.messages[0].contentMd}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
