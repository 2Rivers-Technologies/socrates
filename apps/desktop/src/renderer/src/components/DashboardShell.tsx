import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  KeyRound,
  LayoutDashboard,
  Lock,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  CourseCardSummary,
  CoreRpcResult,
  ProviderId,
  VaultStatus,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import type { SocratesDesktopApi } from '../types/global';

export type WorkspaceTabMode = 'learn' | 'review';

export interface WorkspaceTab {
  id: string;
  courseId: string;
  title: string;
  mode: WorkspaceTabMode;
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

type CourseOverviewData = CoreRpcResult<'courses.getOverview'>;

const PROVIDER_LABELS: Record<ProviderId, string> = {
  opencode_go: 'OpenCode Go',
  openrouter: 'OpenRouter',
  gemini: 'Google Gemini',
  anthropic: 'Anthropic',
  openai_compatible: 'OpenAI-Compatible / Ollama',
};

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
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);

  // Course overview cache for open workspace tabs
  const [overviews, setOverviews] = useState<Record<string, CourseOverviewData>>({});
  const [loadingCourseId, setLoadingCourseId] = useState<string | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Settings key form state
  const [selectedProvider, setSelectedProvider] = useState<ProviderId>('opencode_go');
  const [passphraseInput, setPassphraseInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const hasAnyKey = (vaultStatus?.configuredProviders.length ?? 0) > 0;

  const openCourseTab = (course: CourseCardSummary, mode: WorkspaceTabMode): void => {
    const tabId = `${course.id}:${mode}`;
    setTabs((prev) => {
      if (prev.some((t) => t.id === tabId)) {
        return prev;
      }
      return [
        ...prev,
        {
          id: tabId,
          courseId: course.id,
          title: course.title,
          mode,
        },
      ];
    });
    setActiveTabId(tabId);
    setShowSettings(false);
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

  useEffect(() => {
    if (!activeWorkspaceTab) return;
    const courseId = activeWorkspaceTab.courseId;
    if (overviews[courseId]) return;

    let cancelled = false;
    setLoadingCourseId(courseId);
    setOverviewError(null);

    coreClient
      .call('courses.getOverview', { courseId })
      .then((data) => {
        if (!cancelled) {
          setOverviews((prev) => ({ ...prev, [courseId]: data }));
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setOverviewError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingCourseId(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeWorkspaceTab, coreClient, overviews]);

  const handleSaveProviderKey = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!desktopApi) return;
    setSettingsError(null);
    setSavingSettings(true);
    try {
      if (vaultStatus && !vaultStatus.unlocked) {
        const nextStatus = vaultStatus.hasPassphraseVault
          ? await desktopApi.unlockPassphraseVault(passphraseInput)
          : await desktopApi.createPassphraseVault(passphraseInput);
        onVaultStatusChange(nextStatus);
        setPassphraseInput('');
      }
      if (apiKeyInput.trim().length > 0) {
        const updated = await desktopApi.saveProviderKey(selectedProvider, apiKeyInput.trim());
        onVaultStatusChange(updated);
        setApiKeyInput('');
      }
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const handleClearKey = async (providerId: ProviderId): Promise<void> => {
    if (!desktopApi) return;
    setSettingsError(null);
    try {
      const updated = await desktopApi.clearProviderKey(providerId);
      onVaultStatusChange(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FBFBFD] text-[#1D1D1F]">
      {/* Top Multi-Tab Strip & Status Pills */}
      <header className="sticky top-0 z-20 border-b border-black/[0.07] bg-white/85 backdrop-blur-md">
        <div className="mx-auto max-w-6xl px-5 h-13 flex items-center justify-between gap-4">
          {/* Tab Strip */}
          <nav className="flex items-center gap-1 overflow-x-auto no-scrollbar py-1">
            <button
              type="button"
              onClick={() => {
                setActiveTabId('dashboard');
                setShowSettings(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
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
                    {tab.mode === 'learn' ? 'Learn' : 'Review'}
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
                className="inline-flex items-center justify-center rounded-lg p-1.5 text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F] transition-colors cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            )}
          </nav>

          {/* Header Status Pills */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.045] px-2.5 py-1 text-[11px] font-medium text-[#424245]">
              <RefreshCw className="h-3 w-3 text-[#0071E3]" />
              <span>{totalDueCards} due</span>
            </span>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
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
      <main className="flex-1 mx-auto w-full max-w-6xl px-5 py-8">
        {showSettings ? (
          <div className="max-w-2xl mx-auto space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
                <p className="text-sm text-[#6E6E73]">
                  Local security, AI provider keys, and system diagnostics.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#6E6E73] hover:bg-black/[0.05]"
              >
                Done
              </button>
            </div>

            {/* Vault Security Status */}
            <div className="apple-card rounded-2xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-[#0071E3]" />
                  <h2 className="text-sm font-semibold">Key Vault Security</h2>
                </div>
                <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#424245]">
                  {vaultStatus?.mode === 'os_keychain'
                    ? `OS Keychain (${vaultStatus.backend})`
                    : 'Argon2id + AES-256-GCM Vault'}
                </span>
              </div>

              {vaultStatus?.rejectedBasicText && (
                <div className="rounded-xl border border-amber-500/25 bg-amber-50/70 p-3 text-xs text-amber-950 flex items-start gap-2">
                  <Lock className="h-3.5 w-3.5 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Chromium&apos;s plaintext <code>basic_text</code> backend was automatically
                    rejected. Keys are protected by your local Argon2id + AES-256-GCM vault.
                  </span>
                </div>
              )}

              {/* Configured Keys */}
              {vaultStatus && vaultStatus.configuredProviders.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-[#6E6E73]">Configured Providers</div>
                  <div className="flex flex-wrap gap-2">
                    {vaultStatus.configuredProviders.map((pid) => (
                      <div
                        key={pid}
                        className="inline-flex items-center gap-2 rounded-xl border border-black/[0.08] bg-[#FBFBFD] px-3 py-1.5 text-xs"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        <span className="font-medium">{PROVIDER_LABELS[pid] ?? pid}</span>
                        <button
                          type="button"
                          onClick={() => void handleClearKey(pid)}
                          className="text-[#86868B] hover:text-red-600 ml-1"
                          title="Remove key"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 1-Key Setup Form */}
              <form onSubmit={handleSaveProviderKey} className="space-y-3 pt-2 border-t border-black/[0.06]">
                <div className="flex items-center gap-2 text-xs font-medium text-[#1D1D1F]">
                  <KeyRound className="h-3.5 w-3.5 text-[#6E6E73]" />
                  <span>Add or Update API Key</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <select
                    value={selectedProvider}
                    onChange={(e) => setSelectedProvider(e.target.value as ProviderId)}
                    className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm focus:border-[#0071E3] focus:outline-none"
                  >
                    {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((pid) => (
                      <option key={pid} value={pid}>
                        {PROVIDER_LABELS[pid]}
                      </option>
                    ))}
                  </select>

                  <input
                    type="password"
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder="Paste API key"
                    className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm focus:border-[#0071E3] focus:outline-none"
                  />
                </div>

                {vaultStatus && !vaultStatus.unlocked && (
                  <input
                    type="password"
                    value={passphraseInput}
                    onChange={(e) => setPassphraseInput(e.target.value)}
                    placeholder={
                      vaultStatus.hasPassphraseVault
                        ? 'Enter vault passphrase to unlock'
                        : 'Create vault passphrase (min 8 chars)'
                    }
                    className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm focus:border-[#0071E3] focus:outline-none"
                    required
                  />
                )}

                {settingsError && (
                  <p className="text-xs text-red-600 font-medium">{settingsError}</p>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingSettings || (!apiKeyInput.trim() && !passphraseInput.trim())}
                    className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40"
                  >
                    {savingSettings ? 'Saving...' : 'Save to Vault'}
                  </button>
                </div>
              </form>
            </div>

            {/* Collapsed Advanced Section */}
            <div className="apple-card rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowAdvanced((prev) => !prev)}
                className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-black/[0.015]"
              >
                <span className="text-sm font-medium text-[#1D1D1F]">Advanced</span>
                {showAdvanced ? (
                  <ChevronDown className="h-4 w-4 text-[#6E6E73]" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-[#6E6E73]" />
                )}
              </button>

              {showAdvanced && (
                <div className="border-t border-black/[0.06] px-6 py-4 space-y-3 text-xs text-[#424245]">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[#6E6E73]">
                      <Cpu className="h-3.5 w-3.5" />
                      Core Engine PID
                    </span>
                    <span className="font-mono">{enginePid}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[#6E6E73]">
                      <Database className="h-3.5 w-3.5" />
                      Applied SQLite Migrations
                    </span>
                    <span className="font-mono">
                      {appliedMigrations.length > 0 ? appliedMigrations.join(', ') : 'none'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[#6E6E73]">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Hard Privacy Boundary
                    </span>
                    <span className="text-emerald-700 font-medium">
                      Enforced (private/ isolated from courses/)
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : activeWorkspaceTab ? (
          /* Course / Review Workspace Tab */
          <div className="space-y-6">
            {loadingCourseId === activeWorkspaceTab.courseId ? (
              <div className="apple-card rounded-2xl p-10 text-center text-sm text-[#6E6E73]">
                Loading course workspace...
              </div>
            ) : overviewError ? (
              <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">
                {overviewError}
              </div>
            ) : overviews[activeWorkspaceTab.courseId] ? (
              (() => {
                const ov = overviews[activeWorkspaceTab.courseId];
                return (
                  <div className="space-y-6">
                    <div className="apple-card rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                      <div className="space-y-1">
                        <div className="inline-flex items-center gap-2">
                          <span className="rounded-full bg-[#0071E3]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#0071E3]">
                            {activeWorkspaceTab.mode === 'learn'
                              ? 'Continue Learning'
                              : 'Review / Strengthen'}
                          </span>
                          <span className="text-xs text-[#6E6E73]">{ov.course.domain}</span>
                        </div>
                        <h1 className="text-2xl font-semibold tracking-tight">{ov.course.title}</h1>
                      </div>

                      <div className="flex items-center gap-4 text-xs text-[#6E6E73]">
                        <div>
                          <span className="font-semibold text-[#1D1D1F]">
                            {ov.verifiedPropositionsCount}
                          </span>{' '}
                          verified propositions
                        </div>
                        <div>
                          <span className="font-semibold text-[#1D1D1F]">
                            {ov.verifiedQuestionsCount}
                          </span>{' '}
                          verified questions
                        </div>
                      </div>
                    </div>

                    <div className="apple-card rounded-2xl divide-y divide-black/[0.06]">
                      <div className="px-6 py-4 flex items-center justify-between">
                        <h2 className="text-sm font-semibold">Knowledge Graph Concepts</h2>
                        <span className="text-xs text-[#6E6E73]">
                          {ov.concepts.length} concepts
                        </span>
                      </div>

                      {ov.concepts.map((concept) => (
                        <div
                          key={concept.id}
                          className="px-6 py-4 flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-[#1D1D1F] truncate">
                              {concept.title}
                            </div>
                            <div className="text-xs text-[#6E6E73]">{concept.domain}</div>
                          </div>

                          <div className="flex items-center gap-4 shrink-0">
                            {concept.dueCardCount > 0 && (
                              <span className="rounded-full bg-[#0071E3]/10 px-2.5 py-0.5 text-[11px] font-medium text-[#0071E3]">
                                {concept.dueCardCount} due
                              </span>
                            )}
                            <div
                              className="flex items-center gap-1"
                              title={`Mastery ${concept.masteryLevel}/5`}
                            >
                              {[0, 1, 2, 3, 4].map((dot) => (
                                <span
                                  key={dot}
                                  className={`h-2 w-2 rounded-full ${
                                    dot < concept.masteryLevel
                                      ? 'bg-[#0071E3]'
                                      : 'bg-black/[0.1]'
                                  }`}
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()
            ) : null}
          </div>
        ) : (
          /* Screen 1 Dashboard */
          <div className="space-y-6">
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
    </div>
  );
};
