import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Circle,
  Clock,
  FileCheck2,
  GraduationCap,
  ListTree,
  MessageSquare,
  Mic,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  CourseCardSummary,
  CoreRpcResult,
  LessonVisualOverlay,
  MarginThread,
} from '@socrates/contracts';
import {
  INTERACTIVE_SCHEMA_PRESETS,
  type InteractiveSchemaDefinition,
} from '@socrates/visualizers-sdk';
import type { CoreRpcClientLike } from '../lib/core-client';
import { MarkdownContent } from '../lib/markdown';
import { FilmDirectorModal } from './FilmDirectorModal';
import { InteractiveSchemaPanel } from './InteractiveSchemaPanel';
import { LiveVoiceDefenseModal } from './LiveVoiceDefenseModal';
import { MarginRail } from './MarginRail';
import { VisualizerFrame } from './VisualizerFrame';

type LessonSummaryItem = CoreRpcResult<'courses.listLessons'>['lessons'][number];
type LessonView = CoreRpcResult<'courses.getLesson'>;

export interface LessonWorkspaceProps {
  coreClient: CoreRpcClientLike;
  course: CourseCardSummary;
  onLaunchStudy: (mode: 'alvar_learn' | 'socratic_exam', conceptId?: string) => void;
  onLaunchReview: () => void;
}

function buildBlockBar(pct: number): string {
  const totalCells = 28;
  const filled = Math.max(0, Math.min(totalCells, Math.round((pct / 100) * totalCells)));
  return `${'▓'.repeat(filled)}${'░'.repeat(totalCells - filled)}`;
}

export const LessonWorkspace: React.FC<LessonWorkspaceProps> = ({
  coreClient,
  course,
  onLaunchStudy,
  onLaunchReview,
}) => {
  const [lessons, setLessons] = useState<LessonSummaryItem[]>([]);
  const [activeLessonUuid, setActiveLessonUuid] = useState<string | null>(null);
  const [lesson, setLesson] = useState<LessonView | null>(null);
  const [threads, setThreads] = useState<MarginThread[]>([]);
  const [orphanedCount, setOrphanedCount] = useState(0);
  const [overlays, setOverlays] = useState<LessonVisualOverlay[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingLesson, setLoadingLesson] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Citation popover state
  const [activeCitationIdx, setActiveCitationIdx] = useState<number | null>(null);

  // Text selection state for Riddled Margins
  const [selectedQuote, setSelectedQuote] = useState('');

  // < 1400px slide-over drawer toggles
  const [mobileOutlineOpen, setMobileOutlineOpen] = useState(false);
  const [mobileMarginsOpen, setMobileMarginsOpen] = useState(false);

  // M2 Modals & Presentation Defense label stripping
  const [showLiveDefenseModal, setShowLiveDefenseModal] = useState(false);
  const [showFilmModal, setShowFilmModal] = useState(false);
  const [defenseLabelsHidden, setDefenseLabelsHidden] = useState(false);

  // Load lesson list
  useEffect(() => {
    let cancelled = false;
    setLoadingList(true);
    setError(null);

    coreClient
      .call('courses.listLessons', { courseId: course.id })
      .then((res) => {
        if (cancelled) return;
        const sorted = [...res.lessons].sort((a, b) => a.order - b.order);
        setLessons(sorted);
        const firstIncomplete = sorted.find((l) => !l.completed) ?? sorted[0];
        if (firstIncomplete) {
          setActiveLessonUuid(firstIncomplete.lessonUuid);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingList(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [coreClient, course.id]);

  // Load active lesson + margin threads
  useEffect(() => {
    if (!activeLessonUuid) return;
    let cancelled = false;
    setLoadingLesson(true);
    setActiveCitationIdx(null);

    Promise.all([
      coreClient.call('courses.getLesson', {
        courseId: course.id,
        lessonUuid: activeLessonUuid,
      }),
      coreClient.call('margins.list', {
        targetType: 'course_lesson',
        targetId: activeLessonUuid,
      }),
    ])
      .then(([lessonData, marginData]) => {
        if (cancelled) return;
        setLesson(lessonData);
        setThreads(marginData.threads);
        setOrphanedCount(marginData.orphanedCount);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingLesson(false);
        }
      });

    // New #8: Load confirmed non-destructive visual overlays. Mock clients in
    // older tests may not implement overlays.list, so fail gracefully.
    Promise.resolve()
      .then(() =>
        coreClient.call('overlays.list', {
          courseId: course.id,
          lessonId: activeLessonUuid,
        }),
      )
      .then((overlayData) => {
        if (cancelled) return;
        const nextOverlays = overlayData.overlays ?? [];
        setOverlays((prev) =>
          prev.length === 0 && nextOverlays.length === 0 ? prev : nextOverlays,
        );
      })
      .catch(() => {
        if (cancelled) return;
        setOverlays((prev) => (prev.length === 0 ? prev : []));
      });

    return () => {
      cancelled = true;
    };
  }, [activeLessonUuid, coreClient, course.id]);

  const handleOverlaySaved = (overlay: LessonVisualOverlay): void => {
    setOverlays((prev) => [overlay, ...prev.filter((o) => o.id !== overlay.id)]);
  };

  const handleRemoveOverlay = async (overlayId: string): Promise<void> => {
    try {
      await coreClient.call('overlays.delete', { overlayId });
    } catch {
      // Keep removal optimistic even if the mock/client cannot delete.
    }
    setOverlays((prev) => prev.filter((o) => o.id !== overlayId));
  };

  const progressPct = useMemo(() => {
    if (lessons.length > 0) {
      const done = lessons.filter((l) => l.completed).length;
      if (done > 0) return Math.round((done / lessons.length) * 100);
    }
    if (course.conceptCount > 0) {
      return Math.round((course.masteredConceptCount / course.conceptCount) * 100);
    }
    return 0;
  }, [lessons, course.conceptCount, course.masteredConceptCount]);

  const blockBar = useMemo(() => buildBlockBar(progressPct), [progressPct]);

  const handleCaptureSelection = (): string => {
    const sel = window.getSelection()?.toString().trim() ?? '';
    if (sel) {
      setSelectedQuote(sel);
    }
    return sel;
  };

  const renderTreeOutline = (): React.ReactNode => (
    <div className="space-y-5">
      {/* Course Progress */}
      <div className="apple-card rounded-2xl p-4 space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[#1D1D1F] tracking-wide uppercase text-[10px]">
            TREE · Outline
          </span>
          <span className="font-mono text-[11px] font-semibold text-[#0071E3]">
            {progressPct}%
          </span>
        </div>
        <div
          className="font-mono text-[10px] tracking-tighter text-[#0071E3] overflow-hidden whitespace-nowrap"
          aria-label={`Course progress ${progressPct}%`}
        >
          {blockBar}
        </div>
        <div className="text-[11px] text-[#6E6E73]">
          {course.masteredConceptCount} / {course.conceptCount} concepts mastered
        </div>
      </div>

      {/* Lesson List */}
      <div className="apple-card rounded-2xl p-2 space-y-1">
        {lessons.length === 0 ? (
          <div className="p-3 text-xs text-[#6E6E73]">No lessons in this course pack yet.</div>
        ) : (
          lessons.map((item) => {
            const isActive = item.lessonUuid === activeLessonUuid;
            return (
              <button
                key={item.lessonUuid}
                type="button"
                onClick={() => {
                  setActiveLessonUuid(item.lessonUuid);
                  setMobileOutlineOpen(false);
                }}
                className={`w-full flex items-start gap-2.5 rounded-xl px-3 py-2.5 text-left transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[#0071E3]/10 text-[#0071E3]'
                    : 'text-[#1D1D1F] hover:bg-black/[0.035]'
                }`}
              >
                <span className="mt-0.5 shrink-0" aria-label={item.completed ? 'Completed' : 'Pending'}>
                  {item.completed ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Circle className="h-3.5 w-3.5 text-[#86868B]" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-snug truncate">{item.title}</div>
                  <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-[#6E6E73]">
                    <Clock className="h-2.5 w-2.5" />
                    <span>{item.readingMinutes} min</span>
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Quick Study Launchers */}
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => onLaunchStudy('alvar_learn', lesson?.conceptIds[0])}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0071E3] px-3.5 py-2.5 text-xs font-medium text-white hover:bg-[#0077ED] transition-colors cursor-pointer"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>Practice (Alvar)</span>
        </button>

        <button
          type="button"
          onClick={() => onLaunchStudy('socratic_exam', lesson?.conceptIds[0])}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-black/[0.1] bg-white px-3.5 py-2.5 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] transition-colors cursor-pointer"
        >
          <GraduationCap className="h-3.5 w-3.5 text-[#6E6E73]" />
          <span>Strict Socratic Exam</span>
        </button>

        <button
          type="button"
          onClick={onLaunchReview}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium text-[#6E6E73] hover:bg-black/[0.04] hover:text-[#1D1D1F] transition-colors cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" />
          <span>Review / Strengthen ({course.dueCardCount} due)</span>
        </button>
      </div>
    </div>
  );

  if (loadingList) {
    return (
      <div className="apple-card rounded-2xl p-10 text-center text-sm text-[#6E6E73]">
        Loading course lessons...
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
        {error}
      </div>
    );
  }

  return (
    <div className="relative">
      {/* Laptop (<1400px) Top Drawer Toggles */}
      <div className="min-[1400px]:hidden flex items-center justify-between gap-2 mb-5 max-w-[720px] mx-auto">
        <button
          type="button"
          onClick={() => setMobileOutlineOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-white px-3.5 py-1.5 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
        >
          <ListTree className="h-3.5 w-3.5 text-[#0071E3]" />
          <span>Outline (TREE)</span>
        </button>

        <button
          type="button"
          onClick={() => setMobileMarginsOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-white px-3.5 py-1.5 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
        >
          <MessageSquare className="h-3.5 w-3.5 text-[#0071E3]" />
          <span>Margins ({threads.length})</span>
        </button>
      </div>

      {/* Responsive 3-Column Wide Layout (>=1400px) / Single-Column Reader (<1400px) */}
      <div className="min-[1400px]:grid min-[1400px]:grid-cols-[260px_minmax(0,1fr)_340px] min-[1400px]:gap-8 items-start">
        {/* Left Sticky TREE Outline (Desktop >=1400px) */}
        <aside className="hidden min-[1400px]:block sticky top-20">
          {renderTreeOutline()}
        </aside>

        {/* Center Editorial Reading Canvas */}
        <article
          className="max-w-[720px] mx-auto w-full space-y-6"
          onMouseUp={() => {
            const sel = window.getSelection()?.toString().trim() ?? '';
            if (sel.length > 2) {
              setSelectedQuote(sel);
            }
          }}
        >
          {loadingLesson || !lesson ? (
            <div className="apple-card rounded-2xl p-10 text-center text-sm text-[#6E6E73]">
              Loading lesson...
            </div>
          ) : (
            <div className="apple-card rounded-2xl px-7 py-8 sm:px-10 sm:py-9 space-y-6">
              {/* Lesson Header */}
              <header className="space-y-3 border-b border-black/[0.06] pb-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#6E6E73]">
                    <span className="inline-flex items-center gap-1 font-medium text-[#0071E3]">
                      <BookOpen className="h-3.5 w-3.5" />
                      <span>{course.title}</span>
                    </span>
                    <span>·</span>
                    <span>{lesson.readingMinutes} min read</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowLiveDefenseModal(true)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-[#FBFBFD] px-3 py-1 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.04] transition-colors cursor-pointer"
                    >
                      <Mic className="h-3 w-3 text-[#0071E3]" />
                      <span>Live / Defense</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowFilmModal(true)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.1] bg-[#FBFBFD] px-3 py-1 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.04] transition-colors cursor-pointer"
                    >
                      <Sparkles className="h-3 w-3 text-[#0071E3]" />
                      <span>Create Visual Learning Materials</span>
                    </button>
                  </div>
                </div>
                <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#1D1D1F]">
                  {lesson.title}
                </h1>
              </header>

              {/* Lesson Markdown (canonical text is never mutated by overlays) */}
              <MarkdownContent markdown={lesson.markdown} />

              {/* New #8: Confirmed Non-Destructive Visual Overlays Dock */}
              {overlays.length > 0 && (
                <section
                  data-testid="lesson-overlays-dock"
                  className="space-y-3 rounded-2xl border border-black/[0.07] bg-[#FBFBFD] p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F]">
                      <Sparkles className="h-3.5 w-3.5 text-[#0071E3]" />
                      <span>Visual Overlays (Non-Destructive)</span>
                    </div>
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                      Lesson text untouched
                    </span>
                  </div>
                  <div className="space-y-3">
                    {overlays.map((overlay) => (
                      <div
                        key={overlay.id}
                        data-testid={`lesson-overlay-${overlay.id}`}
                        data-overlay-align={overlay.layoutAlign}
                        className={`rounded-xl border border-black/[0.08] bg-white p-3.5 space-y-2 ${
                          overlay.layoutAlign === 'right_sticky'
                            ? 'lg:ml-auto lg:max-w-[320px] lg:sticky lg:top-24'
                            : 'w-full'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="text-sm font-semibold text-[#1D1D1F]">
                              {overlay.title}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#6E6E73]">
                              <span className="rounded-full bg-[#0071E3]/10 px-2 py-0.5 font-semibold text-[#0071E3]">
                                {overlay.visualKind}
                              </span>
                              <span className="rounded-full bg-black/[0.045] px-2 py-0.5 font-medium">
                                {overlay.layoutAlign === 'right_sticky'
                                  ? 'Right Sticky Column'
                                  : 'Centered Editorial'}
                              </span>
                              <span>${overlay.estimatedUsd.toFixed(2)} USD</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRemoveOverlay(overlay.id)}
                            className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#424245] hover:bg-black/[0.03] cursor-pointer"
                          >
                            Remove Overlay
                          </button>
                        </div>
                        <div
                          dir="auto"
                          className="rounded-lg border border-black/[0.06] bg-[#FBFBFD] px-3 py-2 text-[11px] text-[#6E6E73]"
                        >
                          <span className="font-semibold text-[#424245]">Anchored to:</span>{' '}
                          &ldquo;{overlay.anchorQuote}&rdquo;
                        </div>
                        {overlay.visualKind === 'interactive_schema' ? (
                          (() => {
                            let schema: InteractiveSchemaDefinition =
                              INTERACTIVE_SCHEMA_PRESETS.parabola_shift;
                            try {
                              const parsed = JSON.parse(overlay.payloadJson) as Record<
                                string,
                                unknown
                              >;
                              if (
                                parsed.mode === 'function_curve' ||
                                parsed.mode === 'causal_svg_states'
                              ) {
                                schema = parsed as unknown as InteractiveSchemaDefinition;
                              } else if (
                                parsed.preset === 'vsd' ||
                                parsed.preset === 'congenital_heart_vsd'
                              ) {
                                schema = INTERACTIVE_SCHEMA_PRESETS.congenital_heart_vsd;
                              }
                            } catch {
                              // Fallback to default parabola_shift preset
                            }
                            return <InteractiveSchemaPanel schema={schema} />;
                          })()
                        ) : (
                          <div
                            dir="auto"
                            className="rounded-lg border border-dashed border-black/[0.1] bg-white px-3 py-3 text-xs text-[#424245]"
                          >
                            <div className="font-medium text-[#1D1D1F]">
                              Deterministic {overlay.visualKind.replace(/_/g, ' ')} preview
                            </div>
                            <div className="mt-1 font-mono text-[10px] text-[#86868B] break-all">
                              {overlay.payloadJson}
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Embedded Sandboxed Visualizers */}
              {lesson.visuals.length > 0 && (
                <section className="space-y-4 pt-2">
                  {lesson.visuals.map((vis) => (
                    <VisualizerFrame
                      key={vis.id}
                      id={vis.id}
                      kind={vis.kind}
                      title={vis.title}
                      mimeType={vis.mimeType}
                      payloadBase64={vis.payloadBase64}
                      coreClient={coreClient}
                      courseId={course.id}
                      forceLabelsHidden={defenseLabelsHidden}
                    />
                  ))}
                </section>
              )}

              {/* Verified Source Citations */}
              {lesson.citations.length > 0 && (
                <section className="border-t border-black/[0.06] pt-5 space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#6E6E73]">
                    <FileCheck2 className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Verified Source Citations</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {lesson.citations.map((cit, idx) => {
                      const isOpen = activeCitationIdx === idx;
                      const pctScore = Math.round(cit.matchScore * 100);
                      return (
                        <div key={`${cit.sourceId}-${idx}`} className="relative">
                          <button
                            type="button"
                            onClick={() =>
                              setActiveCitationIdx(isOpen ? null : idx)
                            }
                            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors cursor-pointer ${
                              isOpen
                                ? 'border-[#0071E3] bg-[#0071E3]/10 text-[#0071E3]'
                                : 'border-black/[0.1] bg-[#FBFBFD] text-[#1D1D1F] hover:bg-black/[0.04]'
                            }`}
                          >
                            <span className="font-medium">{cit.locator}</span>
                            <span className="rounded-full bg-emerald-50 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-700">
                              {pctScore}%
                            </span>
                          </button>

                          {isOpen && (
                            <div className="mt-2 rounded-xl border border-black/[0.1] bg-white p-3.5 shadow-lg text-xs space-y-1.5 max-w-md">
                              <div className="font-semibold text-[#1D1D1F]">{cit.title}</div>
                              <p className="text-[#424245] leading-relaxed italic">
                                &ldquo;{cit.excerpt}&rdquo;
                              </p>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}
        </article>

        {/* Right Riddled Margin Rail (Desktop >=1400px) */}
        <aside className="hidden min-[1400px]:block sticky top-20">
          {activeLessonUuid && (
            <MarginRail
              coreClient={coreClient}
              courseId={course.id}
              targetType="course_lesson"
              targetId={activeLessonUuid}
              threads={threads}
              orphanedCount={orphanedCount}
              selectedQuote={selectedQuote}
              onCaptureSelection={handleCaptureSelection}
              surroundingContext={lesson?.markdown.slice(0, 600)}
              onThreadsChange={(nextThreads, nextOrphaned) => {
                setThreads(nextThreads);
                setOrphanedCount(nextOrphaned);
              }}
              onOverlayCreated={handleOverlaySaved}
            />
          )}
        </aside>
      </div>

      {/* Slide-over Outline Drawer (<1400px) */}
      {mobileOutlineOpen && (
        <div className="fixed inset-0 z-40 flex">
          <div
            className="fixed inset-0 bg-black/25 backdrop-blur-[1px]"
            onClick={() => setMobileOutlineOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] bg-[#FBFBFD] h-full overflow-y-auto p-5 shadow-2xl border-r border-black/[0.08]">
            <div className="flex items-center justify-between mb-4">
              <span className="text-sm font-semibold">Course Outline</span>
              <button
                type="button"
                onClick={() => setMobileOutlineOpen(false)}
                aria-label="Close outline"
                className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {renderTreeOutline()}
          </div>
        </div>
      )}

      {/* Slide-over Margins Drawer (<1400px) */}
      {mobileMarginsOpen && activeLessonUuid && (
        <div className="fixed inset-0 z-40 flex justify-end">
          <div
            className="fixed inset-0 bg-black/25 backdrop-blur-[1px]"
            onClick={() => setMobileMarginsOpen(false)}
          />
          <div className="relative z-10 w-80 max-w-[90vw] bg-[#FBFBFD] h-full overflow-y-auto p-5 shadow-2xl border-l border-black/[0.08]">
            <div className="flex items-center justify-between mb-4">
              <span className="text-sm font-semibold">Riddled Margins</span>
              <button
                type="button"
                onClick={() => setMobileMarginsOpen(false)}
                aria-label="Close margins"
                className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <MarginRail
              coreClient={coreClient}
              courseId={course.id}
              targetType="course_lesson"
              targetId={activeLessonUuid}
              threads={threads}
              orphanedCount={orphanedCount}
              selectedQuote={selectedQuote}
              onCaptureSelection={handleCaptureSelection}
              surroundingContext={lesson?.markdown.slice(0, 600)}
              onThreadsChange={(nextThreads, nextOrphaned) => {
                setThreads(nextThreads);
                setOrphanedCount(nextOrphaned);
              }}
              onOverlayCreated={handleOverlaySaved}
            />
          </div>
        </div>
      )}

      {showLiveDefenseModal && (
        <LiveVoiceDefenseModal
          coreClient={coreClient}
          course={course}
          lessonUuid={activeLessonUuid ?? undefined}
          visualizerId={lesson?.visuals[0]?.id}
          onLabelsStrippedChange={setDefenseLabelsHidden}
          onClose={() => setShowLiveDefenseModal(false)}
        />
      )}

      {showFilmModal && (
        <FilmDirectorModal
          coreClient={coreClient}
          course={course}
          lessonUuid={activeLessonUuid ?? undefined}
          onOverlaySaved={handleOverlaySaved}
          onClose={() => setShowFilmModal(false)}
        />
      )}
    </div>
  );
};
