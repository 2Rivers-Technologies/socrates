import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  MessageSquarePlus,
  Send,
  Sparkles,
} from 'lucide-react';
import type { MarginThread } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import { MarkdownContent } from '../lib/markdown';

export interface MarginRailProps {
  coreClient: CoreRpcClientLike;
  targetType: 'course_lesson' | 'riddled_note';
  targetId: string;
  threads: MarginThread[];
  orphanedCount: number;
  selectedQuote?: string;
  onCaptureSelection?: () => string;
  surroundingContext?: string;
  onThreadsChange: (threads: MarginThread[], orphanedCount: number) => void;
  /** Defaults to ON: learners predict before asking AI in the margin. */
  defaultPredictFirst?: boolean;
}

export const MarginRail: React.FC<MarginRailProps> = ({
  coreClient,
  targetType,
  targetId,
  threads,
  orphanedCount,
  selectedQuote,
  onCaptureSelection,
  surroundingContext,
  onThreadsChange,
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
