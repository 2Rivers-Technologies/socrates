import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Eye,
  EyeOff,
  HelpCircle,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type {
  CoreRpcResult,
  DueReviewCard,
  FsrsRating,
  QuestionFormat,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import { RichStudyTextarea } from '../lib/writing-surface';

type SubmitReviewResult = CoreRpcResult<'fsrs.submitReview'>;

export interface ReviewStrengthenViewProps {
  coreClient: CoreRpcClientLike;
  courseId?: string;
  courseTitle?: string;
  defaultQuestionFormat?: QuestionFormat;
}

export const ReviewStrengthenView: React.FC<ReviewStrengthenViewProps> = ({
  coreClient,
  courseId,
  courseTitle,
  defaultQuestionFormat,
}) => {
  const [questionFormat, setQuestionFormat] = useState<QuestionFormat>(() => {
    if (defaultQuestionFormat) return defaultQuestionFormat;
    if (courseTitle && /MIR/i.test(courseTitle)) return 'mcq_primary';
    return 'mixed';
  });
  const [cards, setCards] = useState<DueReviewCard[]>([]);
  const [totalDue, setTotalDue] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [reviewedCount, setReviewedCount] = useState(0);
  const [dailyTarget, setDailyTarget] = useState(20);
  const [customTargetMode, setCustomTargetMode] = useState(false);
  const [calibrationHistory, setCalibrationHistory] = useState<
    Array<{ predictedPct: number; wasCorrect: boolean }>
  >([]);
  const [delayedJolPct, setDelayedJolPct] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Cover-Up Recall state
  const [coverUpEnabled, setCoverUpEnabled] = useState(true);
  const [revealed, setRevealed] = useState(false);
  const [thinkingText, setThinkingText] = useState('');
  const [elaboratedText, setElaboratedText] = useState('');
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [confidencePct, setConfidencePct] = useState(50);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [idkClicked, setIdkClicked] = useState(false);
  const [manualCorrect, setManualCorrect] = useState<boolean | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [lastResult, setLastResult] = useState<SubmitReviewResult | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await coreClient.call('fsrs.getDueQueue', {
        courseId,
        limit: dailyTarget,
      });
      setCards(res.cards);
      setTotalDue(res.totalDue);
      setCurrentIndex(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [coreClient, courseId, dailyTarget]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const currentCard = cards[currentIndex] ?? null;

  const isAnswerShown = !coverUpEnabled || revealed;
  const mcqPrimaryImmediate =
    questionFormat === 'mcq_primary' &&
    Boolean(currentCard?.options && currentCard.options.length > 0);

  const wasCorrect = (() => {
    if (!currentCard) return false;
    if (idkClicked) return false;
    if (currentCard.options && currentCard.options.length > 0 && selectedOption !== null) {
      return selectedOption.trim() === currentCard.correctAnswer.trim();
    }
    if (manualCorrect !== null) return manualCorrect;
    return true;
  })();

  const isHighConfidenceMisconception =
    isAnswerShown && !wasCorrect && confidencePct >= 75;

  const resetCardState = (): void => {
    setRevealed(false);
    setThinkingText('');
    setElaboratedText('');
    setReasoningOpen(false);
    setConfidencePct(50);
    setDelayedJolPct(null);
    setSelectedOption(null);
    setIdkClicked(false);
    setManualCorrect(null);
  };

  const handleIdk = (): void => {
    setIdkClicked(true);
    setManualCorrect(false);
    setRevealed(true);
  };

  const handleToggleQuestionFormat = (): void => {
    const next: QuestionFormat =
      questionFormat === 'mcq_primary' ? 'mixed' : 'mcq_primary';
    setQuestionFormat(next);
    if (courseId) {
      try {
        void Promise.resolve(
          coreClient.call('courses.setQuestionFormat', {
            courseId,
            defaultQuestionFormat: next,
          }),
        ).catch(() => {
          // Non-blocking: older/mock clients may not implement persistence.
        });
      } catch {
        // Non-blocking: synchronous mock rejection also leaves UI responsive.
      }
    }
  };

  const handleSubmitRating = async (rating: FsrsRating): Promise<void> => {
    if (!currentCard || submitting) return;
    setSubmitting(true);
    setError(null);
    const derivedCorrect =
      rating === 1 ? false : currentCard.options && selectedOption ? wasCorrect : wasCorrect;

    try {
      const result = await coreClient.call('fsrs.submitReview', {
        cardId: currentCard.cardId,
        rating,
        wasCorrect: derivedCorrect,
        statedConfidence: confidencePct / 100,
        thinkingFieldText:
          [thinkingText.trim(), elaboratedText.trim()].filter(Boolean).join('\n\n') ||
          undefined,
        sourceEvent: 'fsrs_review',
        retrievalMode:
          currentCard.reps >= 2 ? 'elaborated_why_apply' : 'standard',
      });
      setLastResult(result);
      setReviewedCount((prev) => prev + 1);
      const calibrationPrediction = delayedJolPct ?? confidencePct;
      setCalibrationHistory((prev) => [
        ...prev,
        { predictedPct: calibrationPrediction, wasCorrect: derivedCorrect },
      ]);
      resetCardState();

      if (currentIndex + 1 < cards.length) {
        setCurrentIndex((prev) => prev + 1);
      } else {
        setCards([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const effectiveDailyLoad = Math.max(dailyTarget, reviewedCount);
  const consolidationCount = Math.max(0, Math.min(3, currentCard?.reps ?? 0));
  const calibrationSummary = (() => {
    if (calibrationHistory.length < 2) return null;
    const predicted = Math.round(
      calibrationHistory.reduce((sum, item) => sum + item.predictedPct, 0) /
        calibrationHistory.length,
    );
    const actual = Math.round(
      (calibrationHistory.reduce((sum, item) => sum + (item.wasCorrect ? 100 : 0), 0) /
        calibrationHistory.length),
    );
    const diff = predicted - actual;
    const bias =
      diff > 0
        ? `+${diff}% overconfident`
        : diff < 0
          ? `${Math.abs(diff)}% underconfident`
          : '0% bias';
    return { predicted, actual, bias };
  })();

  if (error) {
    return (
      <div className="max-w-2xl mx-auto rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error}
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      {/* Top Session Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h1 className="text-xl font-semibold tracking-tight text-[#1D1D1F]">
            Review / Strengthen{courseTitle ? ` · ${courseTitle}` : ''}
          </h1>
          <p className="text-xs text-[#6E6E73]">
            {cards.length > 0
              ? `Card ${currentIndex + 1} of ${cards.length} (${totalDue} due) · ${reviewedCount} reviewed`
              : `${reviewedCount} reviewed this session`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {currentCard?.examDaysRemaining !== null &&
            currentCard?.examDaysRemaining !== undefined && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#0071E3]/10 px-2.5 py-1 text-[11px] font-medium text-[#0071E3]">
                <Calendar className="h-3 w-3" />
                <span>Exam · {currentCard.examDaysRemaining}d</span>
              </span>
            )}

          <button
            type="button"
            onClick={() => setCoverUpEnabled((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              coverUpEnabled
                ? 'border-[#0071E3]/30 bg-[#0071E3]/10 text-[#0071E3]'
                : 'border-black/[0.1] bg-white text-[#6E6E73]'
            }`}
          >
            {coverUpEnabled ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            <span>Cover-Up Recall: {coverUpEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            data-testid="question-format-toggle"
            onClick={handleToggleQuestionFormat}
            className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-white px-3 py-1 text-[11px] font-medium text-[#424245] hover:bg-black/[0.03] cursor-pointer"
          >
            <span>
              {questionFormat === 'mcq_primary'
                ? 'Format: MCQ-First (MIR)'
                : 'Format: Mixed'}
            </span>
          </button>
        </div>
      </div>

      {/* Task #3: User-Selectable Daily Review Target */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Daily review target">
          <span className="text-[11px] font-medium text-[#6E6E73]">Daily target</span>
          {[20, 50, 100].map((target) => (
            <button
              key={target}
              type="button"
              aria-pressed={dailyTarget === target}
              onClick={() => {
                setDailyTarget(target);
                setCustomTargetMode(false);
              }}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                dailyTarget === target
                  ? 'border-[#0071E3]/30 bg-[#0071E3]/10 text-[#0071E3]'
                  : 'border-black/[0.1] bg-white text-[#424245] hover:bg-black/[0.03]'
              }`}
            >
              {target}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setCustomTargetMode(true)}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              customTargetMode && ![20, 50, 100].includes(dailyTarget)
                ? 'border-[#0071E3]/30 bg-[#0071E3]/10 text-[#0071E3]'
                : 'border-black/[0.1] bg-white text-[#424245] hover:bg-black/[0.03]'
            }`}
          >
            Custom
          </button>
          <input
            type="number"
            min={1}
            max={1000}
            aria-label="Custom daily review target"
            value={dailyTarget}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed) && parsed >= 1) {
                setDailyTarget(Math.min(1000, Math.floor(parsed)));
                setCustomTargetMode(true);
              }
            }}
            className="w-16 rounded-lg border border-black/[0.1] bg-white px-2 py-1 text-[11px] text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
          />
        </div>

        {calibrationSummary && (
          <span
            data-testid="calibration-tally"
            className="inline-flex items-center rounded-full bg-black/[0.05] px-2.5 py-1 text-[11px] font-medium text-[#424245]"
          >
            Predicted {calibrationSummary.predicted}% · Actual {calibrationSummary.actual}% ·{' '}
            {calibrationSummary.bias}
          </span>
        )}
      </div>

      {/* Tasks #3/#4: Soft Retention Warnings (never hard-block) */}
      {effectiveDailyLoad > 50 && (
        <div
          data-testid="retention-warning-50"
          className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-950"
        >
          <span className="font-semibold">50+ reviews/day:</span> Heavy within-day review
          volume increases retroactive interference and can lower retention per item compared to
          spreading reviews across days. You can still review as much as you like.
        </div>
      )}
      {effectiveDailyLoad > 100 && (
        <div
          data-testid="retention-warning-100"
          className="rounded-xl border border-orange-300 bg-orange-50 px-4 py-2.5 text-xs text-orange-950"
        >
          <span className="font-semibold">100+ reviews/day:</span> Very heavy within-day volume
          increases retroactive interference and can lower retention per item compared to
          spreading reviews across days. Consider spreading reviews across days — nothing is
          blocked.
        </div>
      )}

      {/* Last Review Scheduling Feedback */}
      {lastResult && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
          <div className="inline-flex items-center gap-1.5 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            <span>Next review in {lastResult.scheduledDays}d</span>
          </div>
          <div className="flex items-center gap-2">
            {lastResult.knowledgeCollapseProtected && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                <ShieldCheck className="h-3 w-3" />
                Knowledge-Collapse Protection
              </span>
            )}
          </div>
        </div>
      )}

      {/* Queue Loading / Complete / Card State */}
      {loading ? (
        <div className="apple-card rounded-2xl p-10 text-center text-sm text-[#6E6E73]">
          Loading due FSRS review queue...
        </div>
      ) : !currentCard ? (
        <div className="apple-card rounded-2xl p-10 text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50">
            <CheckCircle2 className="h-6 w-6 text-emerald-600" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold">All caught up!</h2>
            <p className="text-sm text-[#6E6E73]">
              You completed all due cards in this queue. Check back later or load more due cards.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadQueue()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh Due Queue</span>
          </button>
        </div>
      ) : (
        <div className="apple-card rounded-2xl p-6 sm:p-7 space-y-5">
          {/* Card Header Metadata */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] pb-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-[#0071E3]">
                {currentCard.conceptTitle}
              </span>
              <span
                data-testid="consolidation-indicator"
                aria-label={`Consolidation ${consolidationCount} of 3`}
                className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2 py-0.5 text-[10px] font-medium text-[#6E6E73]"
              >
                <span className="flex items-center gap-0.5" aria-hidden="true">
                  {[0, 1, 2].map((dot) => (
                    <span
                      key={dot}
                      className={`h-1.5 w-1.5 rounded-full ${
                        dot < consolidationCount ? 'bg-[#0071E3]' : 'bg-black/[0.12]'
                      }`}
                    />
                  ))}
                </span>
                <span>
                  {consolidationCount >= 3
                    ? '3/3 Consolidated'
                    : `${consolidationCount}/3`}
                </span>
              </span>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.045] px-2.5 py-0.5 text-[11px] font-medium text-[#424245]">
              <ShieldCheck className="h-3 w-3 text-emerald-600" />
              <span>
                {currentCard.verificationStatus === 'verified_source'
                  ? `Verified Source${currentCard.sourceLocator ? ` · ${currentCard.sourceLocator}` : ''}`
                  : 'Human Confirmed'}
              </span>
            </span>
          </div>

          {/* Question Stem */}
          <div className="text-base font-medium leading-relaxed text-[#1D1D1F]">
            {currentCard.stem}
          </div>

          {/* #14: Elaborated Retrieval (reps >= 2) */}
          {currentCard.reps >= 2 && (
            <div
              data-testid="elaborated-retrieval-prompt"
              className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-2"
            >
              <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-900">
                <Sparkles className="h-3 w-3" />
                <span>Elaborated Retrieval · Why / Apply</span>
              </div>
              <p className="text-xs leading-relaxed text-indigo-950">
                Why does this mechanism hold, and how would you apply it if a key condition
                changed?
              </p>
              <RichStudyTextarea
                value={elaboratedText}
                onChange={setElaboratedText}
                rows={2}
                placeholder="Explain why it holds and how you would apply it if a key condition changed..."
                ariaLabel="Elaborated retrieval response"
                showPreviewToggle={false}
              />
            </div>
          )}

          {mcqPrimaryImmediate ? (
            <>
              {/* #4: MIR Official-Style MCQ Choices immediately visible */}
              <div data-testid="mir-mcq-choices" className="space-y-2">
                {currentCard.options!.map((opt) => {
                  const isSelected = selectedOption === opt;
                  const isRight = opt.trim() === currentCard.correctAnswer.trim();
                  return (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => {
                        setSelectedOption(opt);
                        setIdkClicked(false);
                        setRevealed(true);
                      }}
                      className={`w-full text-left rounded-xl border px-4 py-2.5 text-sm transition-colors cursor-pointer ${
                        isSelected
                          ? isRight
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-950 font-medium'
                            : 'border-red-400 bg-red-50 text-red-950'
                          : isRight && revealed
                            ? 'border-emerald-300/80 bg-emerald-50/40 text-[#1D1D1F]'
                            : 'border-black/[0.08] bg-white hover:bg-black/[0.02]'
                      }`}
                    >
                      {opt}
                    </button>
                  );
                })}
              </div>

              {/* Compact collapsible Optional Reasoning Box: never blocks MCQ selection/rating */}
              <div className="rounded-xl border border-black/[0.07] bg-[#FBFBFD] p-4 space-y-2.5">
                <button
                  type="button"
                  aria-expanded={reasoningOpen}
                  onClick={() => setReasoningOpen((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="text-xs font-semibold text-[#1D1D1F]">
                    Optional Reasoning Box
                  </span>
                  <span className="rounded-full bg-black/[0.045] px-2 py-0.5 text-[10px] font-medium text-[#6E6E73]">
                    Optional · never blocks selection
                  </span>
                </button>
                {reasoningOpen && (
                  <RichStudyTextarea
                    value={thinkingText}
                    onChange={setThinkingText}
                    rows={3}
                    placeholder="Optional: explain your reasoning from memory..."
                    ariaLabel="Optional reasoning box"
                    showPreviewToggle={false}
                  />
                )}
                <div className="flex items-center justify-between gap-4">
                  <label className="text-xs font-medium text-[#6E6E73]">
                    Confidence: <span className="font-semibold text-[#1D1D1F]">{confidencePct}%</span>
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={confidencePct}
                    aria-label="Confidence slider"
                    onChange={(e) => setConfidencePct(Number(e.target.value))}
                    className="flex-1 max-w-xs accent-[#0071E3]"
                  />
                </div>
                {currentCard.questionKind !== 'problem_solving' && !isAnswerShown && (
                  <div className="space-y-1.5 border-t border-black/[0.06] pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="delayed-jol-slider"
                        className="text-xs font-medium text-[#6E6E73]"
                      >
                        <span className="block">Delayed Recall Check (JOL)</span>
                        <span className="block text-[11px] text-[#6E6E73]">
                          How likely are you to recall this in 1 week?
                        </span>
                      </label>
                      <span className="text-xs font-semibold text-[#1D1D1F]">
                        {delayedJolPct ?? confidencePct}%
                      </span>
                    </div>
                    <input
                      id="delayed-jol-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={delayedJolPct ?? confidencePct}
                      aria-label="Delayed Recall Check (JOL)"
                      onChange={(e) => setDelayedJolPct(Number(e.target.value))}
                      className="w-full accent-[#0071E3]"
                    />
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Thinking Field + Confidence Slider (Mixed format) */}
              <div className="space-y-3 rounded-xl bg-[#FBFBFD] border border-black/[0.07] p-4">
                <label className="block text-xs font-medium text-[#6E6E73]">
                  Thinking Field (recall unaided before revealing)
                </label>
                <RichStudyTextarea
                  value={thinkingText}
                  onChange={setThinkingText}
                  rows={3}
                  placeholder="Write your reasoning or answer from memory..."
                  ariaLabel="Thinking Field"
                  textareaClassName="rounded-xl border border-black/[0.1] bg-white px-3 py-2 text-sm text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                  showPreviewToggle={false}
                />
                <div className="flex items-center justify-between gap-4">
                  <label className="text-xs font-medium text-[#6E6E73]">
                    Confidence: <span className="font-semibold text-[#1D1D1F]">{confidencePct}%</span>
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={confidencePct}
                    aria-label="Confidence slider"
                    onChange={(e) => setConfidencePct(Number(e.target.value))}
                    className="flex-1 max-w-xs accent-[#0071E3]"
                  />
                </div>

                {/* Task #6: Delayed Cue-Only JOL for factual cards before reveal */}
                {currentCard.questionKind !== 'problem_solving' && !isAnswerShown && (
                  <div className="space-y-1.5 border-t border-black/[0.06] pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="delayed-jol-slider"
                        className="text-xs font-medium text-[#6E6E73]"
                      >
                        <span className="block">Delayed Recall Check (JOL)</span>
                        <span className="block text-[11px] text-[#6E6E73]">
                          How likely are you to recall this in 1 week?
                        </span>
                      </label>
                      <span className="text-xs font-semibold text-[#1D1D1F]">
                        {delayedJolPct ?? confidencePct}%
                      </span>
                    </div>
                    <input
                      id="delayed-jol-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={delayedJolPct ?? confidencePct}
                      aria-label="Delayed Recall Check (JOL)"
                      onChange={(e) => setDelayedJolPct(Number(e.target.value))}
                      className="w-full accent-[#0071E3]"
                    />
                  </div>
                )}
              </div>
            </>
          )}

          {/* Cover-Up Gate Buttons */}
          {!isAnswerShown ? (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setRevealed(true)}
                className="flex-1 rounded-xl bg-[#0071E3] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#0077ED] transition-colors cursor-pointer"
              >
                Reveal Options / Answer
              </button>
              <button
                type="button"
                onClick={handleIdk}
                className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.1] bg-white px-4 py-2.5 text-sm font-medium text-[#424245] hover:bg-black/[0.03] cursor-pointer"
              >
                <HelpCircle className="h-4 w-4 text-[#6E6E73]" />
                <span>I don&apos;t know</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4 pt-1">
              {/* MCQ Options if present (mixed format; MIR MCQ-First renders them above) */}
              {!mcqPrimaryImmediate && currentCard.options && currentCard.options.length > 0 && (
                <div className="space-y-2">
                  {currentCard.options.map((opt) => {
                    const isSelected = selectedOption === opt;
                    const isRight = opt.trim() === currentCard.correctAnswer.trim();
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          setSelectedOption(opt);
                          setIdkClicked(false);
                        }}
                        className={`w-full text-left rounded-xl border px-4 py-2.5 text-sm transition-colors cursor-pointer ${
                          isSelected
                            ? isRight
                              ? 'border-emerald-500 bg-emerald-50 text-emerald-950 font-medium'
                              : 'border-red-400 bg-red-50 text-red-950'
                            : isRight
                              ? 'border-emerald-300/80 bg-emerald-50/40 text-[#1D1D1F]'
                              : 'border-black/[0.08] bg-white hover:bg-black/[0.02]'
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Model Answer & Explanation */}
              <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-4 space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-[#6E6E73]">
                  Model Answer
                </div>
                <div className="text-sm font-medium text-[#1D1D1F]">
                  {currentCard.correctAnswer}
                </div>
                {currentCard.explanation && (
                  <p className="text-xs leading-relaxed text-[#424245]">
                    {currentCard.explanation}
                  </p>
                )}
                {currentCard.sourceExcerpt && (
                  <div className="mt-2 border-l-2 border-emerald-500 pl-3 text-xs text-[#424245] italic">
                    &ldquo;{currentCard.sourceExcerpt}&rdquo;
                    {currentCard.sourceLocator && (
                      <span className="not-italic font-medium text-emerald-700 ml-1.5">
                        ({currentCard.sourceLocator})
                      </span>
                    )}
                  </div>
                )}

                {/* Self-grade toggle for non-MCQ */}
                {(!currentCard.options || currentCard.options.length === 0) && !idkClicked && (
                  <div className="flex items-center gap-2 pt-2">
                    <span className="text-xs text-[#6E6E73]">Self-check:</span>
                    <button
                      type="button"
                      onClick={() => setManualCorrect(true)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
                        manualCorrect !== false
                          ? 'bg-emerald-600 text-white'
                          : 'bg-black/[0.05] text-[#424245]'
                      }`}
                    >
                      Got it right
                    </button>
                    <button
                      type="button"
                      onClick={() => setManualCorrect(false)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
                        manualCorrect === false
                          ? 'bg-red-600 text-white'
                          : 'bg-black/[0.05] text-[#424245]'
                      }`}
                    >
                      Missed
                    </button>
                  </div>
                )}
              </div>

              {/* High-Confidence Misconception Repair Callout */}
              {isHighConfidenceMisconception && (
                <div className="rounded-xl border border-amber-400/50 bg-amber-50 p-4 space-y-1.5 text-xs text-amber-950">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-4 w-4 text-amber-700" />
                    <span>High-Confidence Misconception Repair ({confidencePct}% confidence)</span>
                  </div>
                  <p className="leading-relaxed">
                    You were confident but missed this item. Anchor directly on the verified source
                    {currentCard.sourceLocator ? ` (${currentCard.sourceLocator})` : ''} before
                    rating.
                  </p>
                </div>
              )}

              {/* FSRS Rating Bar */}
              <div className="grid grid-cols-4 gap-2 pt-1">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitRating(1)}
                  className="rounded-xl border border-red-200 bg-red-50/70 py-2.5 text-xs font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 cursor-pointer"
                >
                  1 · Again
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitRating(2)}
                  className="rounded-xl border border-amber-200 bg-amber-50/70 py-2.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                >
                  2 · Hard
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitRating(3)}
                  className="rounded-xl border border-[#0071E3]/30 bg-[#0071E3]/10 py-2.5 text-xs font-semibold text-[#0071E3] hover:bg-[#0071E3]/20 disabled:opacity-50 cursor-pointer"
                >
                  3 · Good
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitRating(4)}
                  className="rounded-xl border border-emerald-200 bg-emerald-50/70 py-2.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50 cursor-pointer"
                >
                  4 · Easy
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
