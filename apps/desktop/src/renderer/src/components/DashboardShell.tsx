import React, { useState } from 'react';
import {
  BookOpen,
  Calendar,
  CloudUpload,
  FileText,
  LayoutDashboard,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import type { CourseCardSummary, VaultStatus } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import type { SocratesDesktopApi } from '../types/global';
import { ImporterBackupModal } from './ImporterBackupModal';
import { LessonWorkspace } from './LessonWorkspace';
import { ReviewStrengthenView } from './ReviewStrengthenView';
import { RiddledNotesView } from './RiddledNotesView';
import { SettingsPanel } from './SettingsPanel';
import { StudySessionView } from './StudySessionView';

export type WorkspaceTabKind = 'learn' | 'review' | 'study' | 'notes';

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

  const hasAnyKey = (vaultStatus?.configuredProviders.length ?? 0) > 0;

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

  const badgeForTab = (tab: WorkspaceTab): string => {
    if (tab.kind === 'learn') return 'Learn';
    if (tab.kind === 'review') return 'Review';
    if (tab.kind === 'study') return tab.studyMode === 'socratic_exam' ? 'Exam' : 'Alvar';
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
          ) : activeWorkspaceTab.kind === 'review' ? (
            <ReviewStrengthenView
              coreClient={coreClient}
              courseId={activeWorkspaceTab.courseId}
              courseTitle={activeWorkspaceTab.title}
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
    </div>
  );
};
