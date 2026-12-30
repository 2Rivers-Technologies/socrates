import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type {
  CompletedCoursesStatus,
  CoreRpcResult,
  MaintenanceExamQueueItem,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

type SubmitReviewResult = CoreRpcResult<'fsrs.submitReview'>;
type CompletedCourseStatus = CoreRpcResult<'courses.getCompletedStatus'>['completedCourses'][number];

export interface CompletedCoursesViewProps {
  coreClient: CoreRpcClientLike;
  onOpenTheory: (courseId: string) => void;
  onBackToDashboard?: () => void;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return value.slice(0, 10);
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export const CompletedCoursesView: React.FC<CompletedCoursesViewProps> = ({
  coreClient,
  onOpenTheory,
  onBackToDashboard,
}) => {
  const [status, setStatus] = useState<CompletedCoursesStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyCourseId, setBusyCourseId] = useState<string | null>(null);

  // Inline Maintenance Exam state
  const [examCourseId, setExamCourseId] = useState<string | null>(null);
  const [examItems, setExamItems] = useState<MaintenanceExamQueueItem[]>([]);
  const [examIndex, setExamIndex] = useState(0);
  const [examLoading, setExamLoading] = useState(false);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [textAnswer, setTextAnswer] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [wasCorrect, setWasCorrect] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [lastReview, setLastReview] = useState<SubmitReviewResult | null>(null);
  const [examCompletedCount, setExamCompletedCount] = useState(0);
  const [examFinished, setExamFinished] = useState(false);

  const loadStatus = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await coreClient.call('courses.getCompletedStatus', {});
      setStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [coreClient]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const courses = status?.completedCourses ?? status?.courses ?? [];

  const handleReopen = async (course: CompletedCourseStatus): Promise<void> => {
    setBusyCourseId(course.courseId);
    setActionError(null);
    try {
      await coreClient.call('courses.markCompleted', {
        courseId: course.courseId,
        completed: false,
      });
      if (examCourseId === course.courseId) {
        closeExam();
      }
      await loadStatus();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyCourseId(null);
    }
  };

  const resetExamAnswerState = (): void => {
    setSelectedOption(null);
    setTextAnswer('');
    setSubmitted(false);
    setWasCorrect(null);
    setLastReview(null);
  };

  const closeExam = (): void => {
    setExamCourseId(null);
    setExamItems([]);
    setExamIndex(0);
    setExamFinished(false);
    setExamCompletedCount(0);
    resetExamAnswerState();
  };

  const handleStartMaintenanceExam = async (course: CompletedCourseStatus): Promise<void> => {
    setBusyCourseId(course.courseId);
    setActionError(null);
    resetExamAnswerState();
    setExamFinished(false);
    setExamCompletedCount(0);
    setExamLoading(true);
    try {
      const res = await coreClient.call('courses.getMaintenanceExam', {
        courseId: course.courseId,
      });
      setExamCourseId(course.courseId);
      setExamItems(res.items);
      setExamIndex(0);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setExamLoading(false);
      setBusyCourseId(null);
    }
  };

  const currentItem = examItems[examIndex] ?? null;

  const gradeCurrent = (): boolean => {
    if (!currentItem) return false;
    const normalizedCorrect = currentItem.correctAnswer.trim().toLowerCase();
    if (currentItem.options && currentItem.options.length > 0) {
      return (selectedOption ?? '').trim().toLowerCase() === normalizedCorrect;
    }
    const supplied = textAnswer.trim().toLowerCase();
    if (!supplied) return false;
    return supplied === normalizedCorrect || supplied.includes(normalizedCorrect);
  };

  const handleSubmitExamAnswer = async (): Promise<void> => {
    if (!currentItem || submitted || submitting) return;
    const correct = gradeCurrent();
    setSubmitting(true);
    setActionError(null);
    try {
      if (currentItem.cardId) {
        const res = await coreClient.call('fsrs.submitReview', {
          cardId: currentItem.cardId,
          rating: correct ? 3 : 1,
          wasCorrect: correct,
          sourceEvent: 'fsrs_review',
          retrievalMode: 'maintenance_exam',
          unassisted: true,
        });
        setLastReview(res);
      }
      setWasCorrect(correct);
      setSubmitted(true);
      setExamCompletedCount((prev) => prev + 1);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleNextExamItem = async (): Promise<void> => {
    if (examIndex + 1 < examItems.length) {
      setExamIndex((prev) => prev + 1);
      resetExamAnswerState();
      return;
    }
    setExamFinished(true);
    try {
      const res = await coreClient.call('courses.getCompletedStatus', {});
      setStatus(res);
    } catch {
      // Refresh failure should never hide the completed exam screen.
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {onBackToDashboard && (
            <button
              type="button"
              onClick={onBackToDashboard}
              className="mb-2 inline-flex items-center gap-1 text-xs font-medium text-[#0071E3] hover:underline cursor-pointer"
            >
              ← Back to Dashboard
            </button>
          )}
          <h1 className="text-2xl font-semibold tracking-tight">Completed Courses</h1>
          <p className="text-sm text-[#6E6E73]">
            Review reference theory or run a focused maintenance exam over fading concepts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200/70 px-2.5 py-1 text-[11px] font-medium text-emerald-700">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{status?.totalCompletedCourses ?? courses.length} completed</span>
          </span>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
        >
          {error}
        </div>
      )}
      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800"
        >
          {actionError}
        </div>
      )}

      {loading && courses.length === 0 ? (
        <div className="apple-card rounded-2xl p-8 text-sm text-[#6E6E73]">
          Loading completed courses…
        </div>
      ) : courses.length === 0 ? (
        <div className="apple-card rounded-2xl p-10 text-center space-y-2">
          <CheckCircle2 className="mx-auto h-6 w-6 text-[#6E6E73]" />
          <h2 className="text-base font-semibold">No completed courses yet</h2>
          <p className="text-sm text-[#6E6E73]">
            Mark a course complete from the Dashboard to keep its knowledge fresh here.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {courses.map((course) => {
            const hasImplicitCredit = course.fadingConcepts.some(
              (c) => c.implicitCreditCount > 0,
            );
            const isExamOpen = examCourseId === course.courseId;

            return (
              <article key={course.courseId} className="apple-card rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#424245]">
                        {course.domain}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        Completed {formatDate(course.completedAt)}
                      </span>
                      {course.needsMaintenance ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200/70 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
                          <AlertTriangle className="h-3 w-3" />
                          {course.fadingConceptsCount} fading
                        </span>
                      ) : (
                        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
                          Fresh
                        </span>
                      )}
                    </div>
                    <h2 className="text-lg font-semibold tracking-tight text-[#1D1D1F]">
                      {course.title}
                    </h2>
                  </div>

                  <div className="text-right">
                    <div className="text-[11px] uppercase tracking-wide text-[#6E6E73]">
                      Avg retrievability
                    </div>
                    <div className="text-xl font-semibold text-[#1D1D1F]">
                      {pct(course.averageRetrievability)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl bg-black/[0.025] px-3.5 py-3">
                    <div className="text-[11px] text-[#6E6E73]">Total concepts</div>
                    <div className="text-sm font-semibold">{course.totalConcepts}</div>
                  </div>
                  <div className="rounded-xl bg-black/[0.025] px-3.5 py-3">
                    <div className="text-[11px] text-[#6E6E73]">Fading unreinforced</div>
                    <div className="text-sm font-semibold">{course.fadingConceptsCount}</div>
                  </div>
                  <div className="rounded-xl bg-black/[0.025] px-3.5 py-3">
                    <div className="text-[11px] text-[#6E6E73]">Average retrievability</div>
                    <div className="text-sm font-semibold">{pct(course.averageRetrievability)}</div>
                  </div>
                </div>

                {hasImplicitCredit && (
                  <div className="rounded-xl border border-sky-200/70 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-800">
                    Knowledge-graph implicit reinforcement kept prerequisite concepts fresh.
                  </div>
                )}

                {course.fadingConcepts.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium uppercase tracking-wide text-[#6E6E73]">
                      Fading unreinforced concepts
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {course.fadingConcepts.map((concept) => (
                        <span
                          key={concept.conceptId}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.08] bg-white px-2.5 py-1 text-[11px] text-[#424245]"
                        >
                          <span>{concept.title}</span>
                          <span className="text-[#6E6E73]">{pct(concept.retrievability)}</span>
                          {concept.implicitCreditCount > 0 && (
                            <span className="rounded bg-sky-100 px-1 text-[10px] text-sky-700">
                              KG +{concept.implicitCreditCount}
                            </span>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenTheory(course.courseId)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.12] bg-white px-4 py-2 text-xs font-semibold text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>Theory</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleStartMaintenanceExam(course)}
                    disabled={busyCourseId === course.courseId}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                  >
                    <ClipboardList className="h-3.5 w-3.5" />
                    <span>Maintenance Exam</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleReopen(course)}
                    disabled={busyCourseId === course.courseId}
                    className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-[#6E6E73] hover:bg-black/[0.04] hover:text-[#1D1D1F] disabled:opacity-50 cursor-pointer"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reopen Course</span>
                  </button>
                </div>

                {isExamOpen && (
                  <div
                    data-testid="maintenance-exam-panel"
                    className="mt-2 rounded-xl border border-[#0071E3]/20 bg-[#0071E3]/[0.03] p-4 space-y-3"
                  >
                    {examLoading ? (
                      <div className="text-xs text-[#6E6E73]">Loading maintenance exam…</div>
                    ) : examItems.length === 0 ? (
                      <div className="text-xs text-[#424245]">
                        All concepts are fresh — no fading unreinforced items need maintenance
                        right now.
                      </div>
                    ) : examFinished ? (
                      <div className="space-y-2">
                        <div className="text-sm font-semibold text-[#1D1D1F]">
                          Maintenance exam complete
                        </div>
                        <div className="text-xs text-[#6E6E73]">
                          Reviewed {examCompletedCount} fading item
                          {examCompletedCount === 1 ? '' : 's'}.
                        </div>
                        <button
                          type="button"
                          onClick={closeExam}
                          className="rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-xs font-medium cursor-pointer"
                        >
                          Close Exam
                        </button>
                      </div>
                    ) : currentItem ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between text-[11px] text-[#6E6E73]">
                          <span>
                            Maintenance item {examIndex + 1} / {examItems.length} ·{' '}
                            {currentItem.conceptTitle}
                          </span>
                          <span>
                            Retrievability {pct(currentItem.conceptRetrievability)}
                          </span>
                        </div>
                        <div className="text-sm font-medium text-[#1D1D1F]">
                          {currentItem.stem}
                        </div>

                        {currentItem.options && currentItem.options.length > 0 ? (
                          <div className="space-y-1.5">
                            {currentItem.options.map((option) => (
                              <label
                                key={option}
                                className="flex items-center gap-2 rounded-lg border border-black/[0.08] bg-white px-3 py-2 text-xs cursor-pointer hover:bg-black/[0.02]"
                              >
                                <input
                                  type="radio"
                                  name={`maintenance-option-${currentItem.conceptId}-${examIndex}`}
                                  value={option}
                                  checked={selectedOption === option}
                                  disabled={submitted}
                                  onChange={() => setSelectedOption(option)}
                                />
                                <span>{option}</span>
                              </label>
                            ))}
                          </div>
                        ) : (
                          <textarea
                            aria-label="Maintenance answer"
                            value={textAnswer}
                            disabled={submitted}
                            onChange={(e) => setTextAnswer(e.target.value)}
                            rows={2}
                            className="w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
                            placeholder="Type your answer..."
                          />
                        )}

                        {!submitted ? (
                          <button
                            type="button"
                            onClick={() => void handleSubmitExamAnswer()}
                            disabled={
                              submitting ||
                              (currentItem.options && currentItem.options.length > 0
                                ? !selectedOption
                                : !textAnswer.trim())
                            }
                            className="rounded-lg bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                          >
                            {submitting ? 'Submitting…' : 'Submit Answer'}
                          </button>
                        ) : (
                          <div className="space-y-2">
                            <div
                              role="status"
                              className={`rounded-lg border px-3 py-2 text-xs ${
                                wasCorrect
                                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                  : 'border-amber-200 bg-amber-50 text-amber-800'
                              }`}
                            >
                              <div className="font-semibold">
                                {wasCorrect ? 'Correct' : 'Needs reinforcement'} · Answer:{' '}
                                {currentItem.correctAnswer}
                              </div>
                              {currentItem.explanation && (
                                <div className="mt-1">{currentItem.explanation}</div>
                              )}
                              {lastReview && (
                                <div className="mt-1 text-[11px] opacity-80">
                                  Next review in {lastReview.scheduledDays}d · stability{' '}
                                  {lastReview.newStability.toFixed(1)}d
                                </div>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleNextExamItem()}
                              className="rounded-lg bg-[#1D1D1F] px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                            >
                              {examIndex + 1 < examItems.length ? 'Next Item' : 'Finish Exam'}
                            </button>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
