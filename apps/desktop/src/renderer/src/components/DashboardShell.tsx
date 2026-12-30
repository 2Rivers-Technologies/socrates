import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Brain,
  Calendar,
  CheckCircle2,
  CloudUpload,
  FileText,
  FolderOpen,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Wand2,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  CompletedCoursesStatus,
  CourseCardSummary,
  VaultStatus,
  WeeklyMilestoneProgress,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import type { SocratesDesktopApi } from '../types/global';
import { CompletedCoursesView } from './CompletedCoursesView';
import { CourseAuthoringModal } from './CourseAuthoringModal';
import { CourseFilesTab } from './CourseFilesTab';
import { ImporterBackupModal } from './ImporterBackupModal';
import { LearningPatternsView } from './LearningPatternsView';
import { LessonWorkspace } from './LessonWorkspace';
import { ReviewStrengthenView } from './ReviewStrengthenView';
import { RiddledNotesView } from './RiddledNotesView';
import { SettingsPanel } from './SettingsPanel';
import { StudySessionView } from './StudySessionView';

export type WorkspaceTabKind =
  | 'learn'
  | 'review'
  | 'study'
  | 'notes'
  | 'completed'
  | 'patterns'
  | 'files';

function progressPct(actual: number, target: number): number {
  if (target <= 0) return 100;
  return Number(Math.min(100, (actual / target) * 100).toFixed(2));
}

function formatMilestonePct(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function buildFallbackMilestone(): WeeklyMilestoneProgress {
  const now = new Date();
  const weekStartIso = now.toISOString().slice(0, 10);
  const weekEndIso = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  return {
    milestoneId: null,
    courseId: null,
    weekStartIso,
    weekEndIso,
    targetReviews: 100,
    targetSessions: 5,
    targetConcepts: 5,
    completedReviews: 0,
    completedSessions: 0,
    masteredConcepts: 0,
    reviewPct: 0,
    sessionPct: 0,
    conceptPct: 0,
    overallPct: 0,
    isMet: false,
    notes: null,
    hasExplicitContract: false,
  };
}

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  courseId?: string;
  conceptId?: string;
  studyMode?: 'alvar_learn' | 'socratic_exam';
}

export interface DashboardShellProps {
  coreClient: CoreRpcClientLike;
  desktopApi?: SocratesDesktopApi;
  initialCourses: CourseCardSummary[];
  initialTotalDueCards: number;
  appliedMigrations: string[];
  enginePid: number;
  vaultStatus: VaultStatus | null;
  onVaultStatusChange: (status: VaultStatus) => void;
}

export const DashboardShell: React.FC<DashboardShellProps> = ({
  coreClient,
  desktopApi,
  initialCourses,
  initialTotalDueCards,
  appliedMigrations,
  enginePid,
  vaultStatus,
  onVaultStatusChange,
}) => {
  const [courses, setCourses] = useState<CourseCardSummary[]>(initialCourses);
  const [totalDueCards, setTotalDueCards] = useState<number>(initialTotalDueCards);
  const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('dashboard');
  const [showSettings, setShowSettings] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);

  const [completedStatus, setCompletedStatus] = useState<CompletedCoursesStatus | null>(null);
  const [milestoneProgress, setMilestoneProgress] = useState<WeeklyMilestoneProgress | null>(
    null,
  );
  const [editingMilestone, setEditingMilestone] = useState(false);
  const [targetReviewsInput, setTargetReviewsInput] = useState('100');
  const [targetSessionsInput, setTargetSessionsInput] = useState('5');
  const [targetConceptsInput, setTargetConceptsInput] = useState('5');
  const [milestoneNotesInput, setMilestoneNotesInput] = useState('');
  const [milestoneSaving, setMilestoneSaving] = useState(false);
  const [milestoneError, setMilestoneError] = useState<string | null>(null);
  const [showAuthoringModal, setShowAuthoringModal] = useState(false);
  const [authoringInitialSource, setAuthoringInitialSource] = useState<{
    title: string;
    text: string;
  } | null>(null);
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [markingCourseId, setMarkingCourseId] = useState<string | null>(null);

  const hasAnyKey = (vaultStatus?.configuredProviders.length ?? 0) > 0;

  const refreshCompletedStatus = useCallback(async (): Promise<void> => {
    try {
      const res = await coreClient.call('courses.getCompletedStatus', {});
      setCompletedStatus(res);
    } catch {
      // Legacy/mock clients may not implement Wave 2 RPCs; stay graceful.
    }
  }, [coreClient]);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const status = await coreClient.call('courses.getCompletedStatus', {});
        if (!cancelled) setCompletedStatus(status);
      } catch {
        // Gracefully handle mock clients that only stub legacy RPCs.
      }
      if (cancelled) return;
      try {
        const progress = await coreClient.call('milestones.getProgress', {});
        if (!cancelled) {
          setMilestoneProgress(progress);
          setTargetReviewsInput(String(progress.targetReviews));
          setTargetSessionsInput(String(progress.targetSessions));
          setTargetConceptsInput(String(progress.targetConcepts));
          setMilestoneNotesInput(progress.notes ?? '');
        }
      } catch {
        // Gracefully handle mock clients that only stub legacy RPCs.
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [coreClient]);

  const openOrFocusTab = (tab: WorkspaceTab): void => {
    setTabs((prev) => {
      if (prev.some((t) => t.id === tab.id)) {
        return prev;
      }
      return [...prev, tab];
    });
    setActiveTabId(tab.id);
    setShowSettings(false);
  };

  const openCourseTab = (course: CourseCardSummary, kind: 'learn' | 'review'): void => {
    openOrFocusTab({
      id: `${course.id}:${kind}`,
      kind,
      courseId: course.id,
      title: course.title,
    });
  };

  const openStudyTab = (
    course: CourseCardSummary,
    mode: 'alvar_learn' | 'socratic_exam',
    conceptId?: string,
  ): void => {
    openOrFocusTab({
      id: `${course.id}:study:${mode}`,
      kind: 'study',
      courseId: course.id,
      conceptId,
      studyMode: mode,
      title: `${course.title} (${mode === 'socratic_exam' ? 'Socratic' : 'Alvar'})`,
    });
  };

  const openNotesTab = (): void => {
    openOrFocusTab({
      id: 'riddled-notes',
      kind: 'notes',
      title: 'Riddled Notes',
    });
  };

  const openCompletedTab = (): void => {
    openOrFocusTab({
      id: 'completed-courses',
      kind: 'completed',
      title: 'Completed Courses',
    });
  };

  const openLearningPatternsTab = (): void => {
    openOrFocusTab({
      id: 'learning-patterns',
      kind: 'patterns',
      title: 'Learning Patterns',
    });
  };

  const openCourseFilesTab = (course: CourseCardSummary): void => {
    openOrFocusTab({
      id: `${course.id}:files`,
      kind: 'files',
      courseId: course.id,
      title: `${course.title} Files`,
    });
  };

  const openAuthoringModal = (source?: { title: string; text: string }): void => {
    setAuthoringInitialSource(source ?? null);
    setShowAuthoringModal(true);
  };

  const openCourseTheory = (courseId: string): void => {
    const course = courses.find((c) => c.id === courseId);
    if (course) {
      openCourseTab(course, 'learn');
      return;
    }
    const completed = completedStatus?.completedCourses.find((c) => c.courseId === courseId);
    openOrFocusTab({
      id: `${courseId}:learn`,
      kind: 'learn',
      courseId,
      title: completed?.title ?? 'Course Theory',
    });
  };

  const closeTab = (tabId: string, e: React.MouseEvent): void => {
    e.stopPropagation();
    setTabs((prev) => prev.filter((t) => t.id !== tabId));
    if (activeTabId === tabId) {
      setActiveTabId('dashboard');
    }
  };

  const handleQuickOpenTab = (): void => {
    const firstCourse = courses[0];
    if (firstCourse) {
      openCourseTab(firstCourse, 'learn');
    }
  };

  const refreshCourses = async (): Promise<void> => {
    const res = await coreClient.call('courses.list', {});
    setCourses(res.courses);
    setTotalDueCards(res.totalDueCards);
  };

  const refreshCoursesSafely = async (): Promise<void> => {
    try {
      await refreshCourses();
    } catch {
      // Keep the current list if the backend list refresh is unavailable.
    }
  };

  const handleMarkComplete = async (course: CourseCardSummary): Promise<void> => {
    setMarkingCourseId(course.id);
    setDashboardError(null);
    try {
      await coreClient.call('courses.markCompleted', {
        courseId: course.id,
        completed: true,
      });
      await refreshCoursesSafely();
      await refreshCompletedStatus();
    } catch (err) {
      setDashboardError(err instanceof Error ? err.message : String(err));
    } finally {
      setMarkingCourseId(null);
    }
  };

  const openMilestoneEditor = (): void => {
    const current = milestoneProgress ?? buildFallbackMilestone();
    setTargetReviewsInput(String(current.targetReviews));
    setTargetSessionsInput(String(current.targetSessions));
    setTargetConceptsInput(String(current.targetConcepts));
    setMilestoneNotesInput(current.notes ?? '');
    setMilestoneError(null);
    setEditingMilestone(true);
  };

  const handleSaveMilestone = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const targetReviews = Math.max(1, Math.floor(Number(targetReviewsInput) || 1));
    const targetSessions = Math.max(1, Math.floor(Number(targetSessionsInput) || 1));
    const targetConcepts = Math.max(0, Math.floor(Number(targetConceptsInput) || 0));
    setMilestoneSaving(true);
    setMilestoneError(null);
    try {
      const record = await coreClient.call('milestones.upsert', {
        targetReviews,
        targetSessions,
        targetConcepts,
        notes: milestoneNotesInput.trim() || null,
      });
      const current = milestoneProgress ?? buildFallbackMilestone();
      const reviewPct = progressPct(current.completedReviews, record.targetReviews);
      const sessionPct = progressPct(current.completedSessions, record.targetSessions);
      const conceptPct = progressPct(current.masteredConcepts, record.targetConcepts);
      const overallPct = Number(((reviewPct + sessionPct + conceptPct) / 3).toFixed(2));
      setMilestoneProgress({
        ...current,
        milestoneId: record.id,
        courseId: record.courseId,
        weekStartIso: record.weekStartIso,
        targetReviews: record.targetReviews,
        targetSessions: record.targetSessions,
        targetConcepts: record.targetConcepts,
        reviewPct,
        sessionPct,
        conceptPct,
        overallPct,
        isMet:
          current.completedReviews >= record.targetReviews &&
          current.completedSessions >= record.targetSessions &&
          current.masteredConcepts >= record.targetConcepts,
        notes: record.notes,
        hasExplicitContract: true,
      });
      setEditingMilestone(false);
    } catch (err) {
      setMilestoneError(err instanceof Error ? err.message : String(err));
    } finally {
      setMilestoneSaving(false);
    }
  };

  const handleSeedDemo = async (): Promise<void> => {
    setSeedingDemo(true);
    try {
      const res = await coreClient.call('courses.seedDemo', {});
      setCourses(res.courses);
      const due = res.courses.reduce((sum, c) => sum + c.dueCardCount, 0);
      setTotalDueCards(due);
    } finally {
      setSeedingDemo(false);
    }
  };

  const activeWorkspaceTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const fadingCount = completedStatus?.totalFadingConcepts ?? 0;
  const milestone = milestoneProgress ?? buildFallbackMilestone();

  const badgeForTab = (tab: WorkspaceTab): string => {
    if (tab.kind === 'learn') return 'Learn';
    if (tab.kind === 'review') return 'Review';
    if (tab.kind === 'study') return tab.studyMode === 'socratic_exam' ? 'Exam' : 'Alvar';
    if (tab.kind === 'completed') return 'Completed';
    if (tab.kind === 'patterns') return 'Patterns';
    if (tab.kind === 'files') return 'Files';
    return 'Notes';
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FBFBFD] text-[#1D1D1F]">
      {/* Top Multi-Tab Strip & Status Pills */}
      <header className="sticky top-0 z-20 border-b border-black/[0.07] bg-white/85 backdrop-blur-md">
        <div className="mx-auto max-w-[1440px] px-5 h-13 flex items-center justify-between gap-4">
          {/* Tab Strip */}
          <nav className="flex items-center gap-1 overflow-x-auto no-scrollbar py-1">
            <button
              type="button"
              onClick={() => {
                setActiveTabId('dashboard');
                setShowSettings(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTabId === 'dashboard' && !showSettings
                  ? 'bg-[#1D1D1F] text-white'
                  : 'text-[#6E6E73] hover:bg-black/[0.04] hover:text-[#1D1D1F]'
              }`}
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              <span>Dashboard</span>
            </button>

            {tabs.map((tab) => {
              const isActive = activeTabId === tab.id && !showSettings;
              return (
                <div
                  key={tab.id}
                  onClick={() => {
                    setActiveTabId(tab.id);
                    setShowSettings(false);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setActiveTabId(tab.id);
                      setShowSettings(false);
                    }
                  }}
                  className={`group inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                    isActive
                      ? 'bg-[#0071E3] text-white'
                      : 'bg-black/[0.035] text-[#424245] hover:bg-black/[0.06]'
                  }`}
                >
                  <span className="truncate max-w-[160px]">{tab.title}</span>
                  <span
                    className={`text-[10px] uppercase tracking-wide px-1.5 py-0.2 rounded ${
                      isActive ? 'bg-white/20 text-white' : 'bg-black/[0.06] text-[#6E6E73]'
                    }`}
                  >
                    {badgeForTab(tab)}
                  </span>
                  <button
                    type="button"
                    aria-label={`Close ${tab.title}`}
                    onClick={(e) => closeTab(tab.id, e)}
                    className={`rounded p-0.5 transition-colors ${
                      isActive ? 'hover:bg-white/20' : 'hover:bg-black/10'
                    }`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}

            {courses.length > 0 && (
              <button
                type="button"
                title="Open course tab"
                aria-label="Open new tab"
                onClick={handleQuickOpenTab}
                className="inline-flex items-center justify-center rounded-lg p-1.5 text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F] transition-colors cursor-pointer shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
          </nav>

          {/* Header Actions & Status Pills */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.045] px-2.5 py-1 text-[11px] font-medium text-[#424245]">
              <RefreshCw className="h-3 w-3 text-[#0071E3]" />
              <span>{totalDueCards} due</span>
            </span>

            <button
              type="button"
              onClick={openLearningPatternsTab}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTabId === 'learning-patterns' && !showSettings
                  ? 'bg-[#1D1D1F] text-white'
                  : 'text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
              }`}
            >
              <Brain className="h-3.5 w-3.5" />
              <span>Learning Patterns</span>
            </button>

            <button
              type="button"
              onClick={openCompletedTab}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTabId === 'completed-courses' && !showSettings
                  ? 'bg-[#1D1D1F] text-white'
                  : fadingCount > 0
                    ? 'bg-amber-50 text-amber-800 border border-amber-200/70 hover:bg-amber-100/70'
                    : 'text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{fadingCount > 0 ? `Completed · ${fadingCount} fading` : 'Completed'}</span>
            </button>

            <button
              type="button"
              onClick={() => openAuthoringModal()}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F] transition-colors cursor-pointer"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>+ Author Course</span>
            </button>

            <button
              type="button"
              onClick={openNotesTab}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTabId === 'riddled-notes' && !showSettings
                  ? 'bg-[#1D1D1F] text-white'
                  : 'text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>+ Notes</span>
            </button>

            <button
              type="button"
              onClick={() => setShowImportModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F] transition-colors cursor-pointer"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              <span>Import / Backup</span>
            </button>

            <span
              className={`hidden sm:inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                hasAnyKey
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                  : 'bg-black/[0.045] text-[#6E6E73]'
              }`}
            >
              {hasAnyKey ? (
                <>
                  <Sparkles className="h-3 w-3" />
                  <span>AI Connected</span>
                </>
              ) : (
                <>
                  <WifiOff className="h-3 w-3" />
                  <span>Zero-AI Offline</span>
                </>
              )}
            </span>

            <button
              type="button"
              onClick={() => setShowSettings((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                showSettings
                  ? 'bg-[#1D1D1F] text-white'
                  : 'text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
              <span>Settings</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 mx-auto w-full max-w-[1440px] px-5 py-8">
        {showSettings ? (
          <SettingsPanel
            coreClient={coreClient}
            desktopApi={desktopApi}
            vaultStatus={vaultStatus}
            onVaultStatusChange={onVaultStatusChange}
            appliedMigrations={appliedMigrations}
            enginePid={enginePid}
            onClose={() => setShowSettings(false)}
          />
        ) : activeWorkspaceTab ? (
          activeWorkspaceTab.kind === 'notes' ? (
            <RiddledNotesView coreClient={coreClient} />
          ) : activeWorkspaceTab.kind === 'completed' ? (
            <CompletedCoursesView
              coreClient={coreClient}
              onOpenTheory={openCourseTheory}
              onBackToDashboard={() => setActiveTabId('dashboard')}
            />
          ) : activeWorkspaceTab.kind === 'patterns' ? (
            <LearningPatternsView coreClient={coreClient} courses={courses} />
          ) : activeWorkspaceTab.kind === 'files' ? (
            (() => {
              const course =
                courses.find((c) => c.id === activeWorkspaceTab.courseId) ?? courses[0];
              if (!course) {
                return (
                  <div className="apple-card rounded-2xl p-8 text-sm text-[#6E6E73]">
                    This course is no longer available.
                  </div>
                );
              }
              return (
                <CourseFilesTab
                  coreClient={coreClient}
                  course={course}
                  onOpenAuthoringWithSource={(title, text) =>
                    openAuthoringModal({ title, text })
                  }
                />
              );
            })()
          ) : activeWorkspaceTab.kind === 'review' ? (
            <ReviewStrengthenView
              coreClient={coreClient}
              courseId={activeWorkspaceTab.courseId}
              courseTitle={activeWorkspaceTab.title}
              defaultQuestionFormat={
                courses.find((c) => c.id === activeWorkspaceTab.courseId)
                  ?.defaultQuestionFormat
              }
            />
          ) : activeWorkspaceTab.kind === 'study' ? (
            <StudySessionView
              coreClient={coreClient}
              courseId={activeWorkspaceTab.courseId}
              conceptId={activeWorkspaceTab.conceptId}
              initialMode={activeWorkspaceTab.studyMode ?? 'alvar_learn'}
              courseTitle={activeWorkspaceTab.title}
            />
          ) : (
            (() => {
              const course =
                courses.find((c) => c.id === activeWorkspaceTab.courseId) ?? courses[0];
              if (!course) return null;
              return (
                <LessonWorkspace
                  coreClient={coreClient}
                  course={course}
                  onLaunchStudy={(mode, conceptId) => openStudyTab(course, mode, conceptId)}
                  onLaunchReview={() => openCourseTab(course, 'review')}
                />
              );
            })()
          )
        ) : (
          /* Screen 1 Dashboard */
          <div className="max-w-6xl mx-auto space-y-6">
            <div className="flex items-end justify-between">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">Your Courses</h1>
                <p className="text-sm text-[#6E6E73]">
                  Pick up where you left off or strengthen due concepts.
                </p>
              </div>
            </div>

            {dashboardError && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
              >
                {dashboardError}
              </div>
            )}

            {/* Weekly Milestone Contract (#5 — no If-Then Plan box) */}
            <section
              aria-label="Weekly Milestone Contract"
              data-testid="weekly-milestone-contract"
              className="apple-card rounded-2xl p-5 space-y-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[#0071E3]" />
                    <h2 className="text-sm font-semibold tracking-tight">
                      Weekly Milestone Contract
                    </h2>
                  </div>
                  <p className="text-[11px] text-[#6E6E73]">
                    {milestone.hasExplicitContract
                      ? 'Your chosen weekly commitment'
                      : 'Default weekly target — edit to make it yours'}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <div className="text-[10px] uppercase tracking-wide text-[#6E6E73]">
                      Overall
                    </div>
                    <div className="text-xl font-semibold text-[#1D1D1F]">
                      {formatMilestonePct(milestone.overallPct)}%
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={openMilestoneEditor}
                    className="rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                  >
                    Edit Target
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#6E6E73]">Reviews</span>
                    <span className="font-medium text-[#1D1D1F]">
                      {milestone.completedReviews} / {milestone.targetReviews}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06]">
                    <div
                      className="h-full rounded-full bg-[#0071E3] transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, milestone.reviewPct))}%` }}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#6E6E73]">Sessions</span>
                    <span className="font-medium text-[#1D1D1F]">
                      {milestone.completedSessions} / {milestone.targetSessions}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06]">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, milestone.sessionPct))}%` }}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#6E6E73]">Concepts</span>
                    <span className="font-medium text-[#1D1D1F]">
                      {milestone.masteredConcepts} / {milestone.targetConcepts}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06]">
                    <div
                      className="h-full rounded-full bg-[#1D1D1F] transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, milestone.conceptPct))}%` }}
                    />
                  </div>
                </div>
              </div>

              {editingMilestone && (
                <form
                  onSubmit={(e) => void handleSaveMilestone(e)}
                  className="rounded-xl border border-black/[0.07] bg-black/[0.02] p-4 space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label
                        htmlFor="milestone-target-reviews"
                        className="block text-[11px] font-medium text-[#6E6E73]"
                      >
                        Target Reviews
                      </label>
                      <input
                        id="milestone-target-reviews"
                        aria-label="Target Reviews"
                        type="number"
                        min={1}
                        value={targetReviewsInput}
                        onChange={(e) => setTargetReviewsInput(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="milestone-target-sessions"
                        className="block text-[11px] font-medium text-[#6E6E73]"
                      >
                        Target Sessions
                      </label>
                      <input
                        id="milestone-target-sessions"
                        aria-label="Target Sessions"
                        type="number"
                        min={1}
                        value={targetSessionsInput}
                        onChange={(e) => setTargetSessionsInput(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="milestone-target-concepts"
                        className="block text-[11px] font-medium text-[#6E6E73]"
                      >
                        Target Concepts
                      </label>
                      <input
                        id="milestone-target-concepts"
                        aria-label="Target Concepts"
                        type="number"
                        min={0}
                        value={targetConceptsInput}
                        onChange={(e) => setTargetConceptsInput(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label
                      htmlFor="milestone-notes"
                      className="block text-[11px] font-medium text-[#6E6E73]"
                    >
                      Milestone Notes
                    </label>
                    <input
                      id="milestone-notes"
                      aria-label="Milestone Notes"
                      value={milestoneNotesInput}
                      onChange={(e) => setMilestoneNotesInput(e.target.value)}
                      placeholder="Optional note to yourself"
                      className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-xs"
                    />
                  </div>
                  {milestoneError && (
                    <div role="alert" className="text-[11px] text-red-700">
                      {milestoneError}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={milestoneSaving}
                      className="rounded-lg bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                    >
                      {milestoneSaving ? 'Saving…' : 'Save Target'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingMilestone(false)}
                      className="rounded-lg px-3 py-2 text-xs font-medium text-[#6E6E73] hover:bg-black/[0.04] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </section>

            {courses.length === 0 ? (
              <div className="apple-card rounded-2xl p-12 text-center space-y-4">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-black/[0.04]">
                  <BookOpen className="h-5 w-5 text-[#6E6E73]" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-base font-semibold">No courses installed yet</h2>
                  <p className="text-sm text-[#6E6E73] max-w-md mx-auto">
                    Load the pre-verified MIR Cardiology &amp; Stanford CS336 starter packs to begin
                    studying immediately—even offline.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={seedingDemo}
                  onClick={() => void handleSeedDemo()}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="h-4 w-4" />
                  <span>{seedingDemo ? 'Loading Starter Packs...' : 'Load Starter Course Packs'}</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {courses.map((course) => {
                  const pct =
                    course.conceptCount > 0
                      ? Math.round((course.masteredConceptCount / course.conceptCount) * 100)
                      : 0;

                  return (
                    <article
                      key={course.id}
                      className="apple-card apple-card-hover rounded-2xl p-6 flex flex-col justify-between gap-5"
                    >
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#424245]">
                            {course.domain}
                          </span>

                          <div className="flex items-center gap-2">
                            {course.examTarget && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200/70 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
                                <Calendar className="h-3 w-3" />
                                {course.examTarget.title} · {course.examTarget.daysRemaining}d
                              </span>
                            )}
                            <span className="rounded-full bg-[#0071E3]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#0071E3]">
                              {course.dueCardCount} due
                            </span>
                          </div>
                        </div>

                        <h2 className="text-lg font-semibold tracking-tight text-[#1D1D1F]">
                          {course.title}
                        </h2>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-xs text-[#6E6E73]">
                            <span>
                              {course.masteredConceptCount} / {course.conceptCount} concepts
                              mastered
                            </span>
                            <span className="font-medium text-[#1D1D1F]">{pct}%</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-black/[0.06] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[#0071E3] transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2.5 pt-1">
                        <button
                          type="button"
                          onClick={() => openCourseTab(course, 'learn')}
                          className="flex-1 rounded-xl bg-[#0071E3] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#0077ED] transition-colors cursor-pointer"
                        >
                          Continue Learning
                        </button>
                        <button
                          type="button"
                          onClick={() => openCourseTab(course, 'review')}
                          className="flex-1 rounded-xl border border-black/[0.12] bg-white px-4 py-2.5 text-xs font-semibold text-[#1D1D1F] hover:bg-black/[0.03] transition-colors cursor-pointer"
                        >
                          Review / Strengthen
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-black/[0.05] pt-2.5">
                        <button
                          type="button"
                          onClick={() => openCourseFilesTab(course)}
                          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-[#6E6E73] hover:bg-black/[0.04] hover:text-[#1D1D1F] transition-colors cursor-pointer"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                          <span>Course Files</span>
                        </button>
                        <button
                          type="button"
                          disabled={markingCourseId === course.id}
                          onClick={() => void handleMarkComplete(course)}
                          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-[#6E6E73] hover:bg-emerald-50 hover:text-emerald-700 disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>
                            {markingCourseId === course.id ? 'Marking…' : 'Mark Complete'}
                          </span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>

      {showImportModal && (
        <ImporterBackupModal
          coreClient={coreClient}
          courses={courses}
          onClose={() => setShowImportModal(false)}
          onCoursesUpdated={refreshCourses}
        />
      )}

      {showAuthoringModal && (
        <CourseAuthoringModal
          key={authoringInitialSource ? `source:${authoringInitialSource.title}` : 'new'}
          coreClient={coreClient}
          courses={courses}
          initialSource={authoringInitialSource}
          onClose={() => {
            setShowAuthoringModal(false);
            setAuthoringInitialSource(null);
          }}
          onCourseCreated={async () => {
            setShowAuthoringModal(false);
            setAuthoringInitialSource(null);
          }}
          onCoursesUpdated={async () => {
            await refreshCoursesSafely();
            await refreshCompletedStatus();
          }}
        />
      )}
    </div>
  );
};
