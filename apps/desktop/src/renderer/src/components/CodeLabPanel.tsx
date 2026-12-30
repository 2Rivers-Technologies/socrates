import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  Lightbulb,
  Play,
  RotateCcw,
  ShieldAlert,
  Terminal,
  XCircle,
} from 'lucide-react';
import type {
  CodeLanguage,
  CodeRunResult,
  CodeTestCase,
  ShellExecResult,
  ShellPolicy,
} from '@socrates/contracts';
import { evaluateSandboxedCode } from '@socrates/visualizers-sdk';
import type { CoreRpcClientLike } from '../lib/core-client';

export interface CodeLabPanelProps {
  title: string;
  payloadBase64: string;
  coreClient?: CoreRpcClientLike;
  courseId?: string;
  theme?: 'light' | 'dark';
}

interface ParsedExercise {
  title: string;
  language: CodeLanguage;
  starterCode: string;
  prompt: string;
  testCases: CodeTestCase[];
  hints: string[];
  requirePrediction: boolean;
}

const LANGUAGE_OPTIONS: Array<{ id: CodeLanguage; label: string }> = [
  { id: 'python', label: 'Python' },
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
  { id: 'sql', label: 'SQL' },
  { id: 'javascript', label: 'JavaScript' },
];

function decodeBase64Utf8(b64: string): string {
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return b64;
  }
}

function parseExercisePayload(fallbackTitle: string, payloadBase64: string): ParsedExercise {
  const decoded = decodeBase64Utf8(payloadBase64);
  try {
    const parsed = JSON.parse(decoded) as Partial<ParsedExercise> & {
      hints?: unknown[];
      testCases?: unknown[];
    };
    if (parsed && typeof parsed === 'object' && typeof parsed.starterCode === 'string') {
      const lang: CodeLanguage =
        parsed.language &&
        (['python', 'c', 'cpp', 'sql', 'javascript'] as const).includes(parsed.language)
          ? parsed.language
          : 'python';
      return {
        title: typeof parsed.title === 'string' && parsed.title ? parsed.title : fallbackTitle,
        language: lang,
        starterCode: parsed.starterCode,
        prompt: typeof parsed.prompt === 'string' ? parsed.prompt : '',
        testCases: Array.isArray(parsed.testCases)
          ? (parsed.testCases as CodeTestCase[])
          : [],
        hints: Array.isArray(parsed.hints)
          ? parsed.hints.filter((h): h is string => typeof h === 'string')
          : [],
        requirePrediction: Boolean(parsed.requirePrediction),
      };
    }
  } catch {
    // Raw code fallback
  }

  return {
    title: fallbackTitle,
    language: 'python',
    starterCode: decoded || 'print("Hello, Socrates!")',
    prompt: '',
    testCases: [],
    hints: [],
    requirePrediction: false,
  };
}

export const CodeLabPanel: React.FC<CodeLabPanelProps> = ({
  title,
  payloadBase64,
  coreClient,
  courseId,
}) => {
  const exercise = useMemo(
    () => parseExercisePayload(title, payloadBase64),
    [title, payloadBase64],
  );

  const [activeTier, setActiveTier] = useState<'sandbox' | 'native_shell'>('sandbox');
  const [language, setLanguage] = useState<CodeLanguage>(exercise.language);
  const [code, setCode] = useState<string>(exercise.starterCode);
  const [showPredict, setShowPredict] = useState<boolean>(exercise.requirePrediction);
  const [predictedOutput, setPredictedOutput] = useState<string>('');
  const [runResult, setRunResult] = useState<CodeRunResult | null>(null);
  const [running, setRunning] = useState(false);
  const [showHints, setShowHints] = useState(false);

  // Tier 2: Opt-In Native Shell state
  const [shellPolicy, setShellPolicy] = useState<ShellPolicy | null>(null);
  const [shellCommand, setShellCommand] = useState('python3 --version');
  const [shellResult, setShellResult] = useState<ShellExecResult | null>(null);
  const [shellBusy, setShellBusy] = useState(false);
  const [shellError, setShellError] = useState<string | null>(null);

  useEffect(() => {
    setLanguage(exercise.language);
    setCode(exercise.starterCode);
    setRunResult(null);
  }, [exercise]);

  useEffect(() => {
    if (activeTier !== 'native_shell' || !coreClient) return;
    let cancelled = false;
    coreClient
      .call('shell.getPolicy', {})
      .then((policy) => {
        if (!cancelled) {
          setShellPolicy(policy);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setShellError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeTier, coreClient]);

  const handleRunCode = async (): Promise<void> => {
    setRunning(true);
    try {
      const result = await evaluateSandboxedCode({
        language,
        code,
        predictedOutput: predictedOutput.trim().length > 0 ? predictedOutput : undefined,
        testCases: exercise.testCases,
      });
      setRunResult(result);
    } finally {
      setRunning(false);
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = `${code.slice(0, start)}  ${code.slice(end)}`;
      setCode(next);
      requestAnimationFrame(() => {
        target.selectionStart = start + 2;
        target.selectionEnd = start + 2;
      });
    }
  };

  const getDesktopShellBridge = (): {
    shellSetOptIn?: (params: { enabled: boolean }) => Promise<ShellPolicy>;
    shellExecCommand?: (params: {
      courseId: string;
      command: string;
      userConfirmed?: boolean;
    }) => Promise<ShellExecResult>;
  } | undefined =>
    (
      window as unknown as {
        socratesDesktop?: {
          shellSetOptIn?: (params: { enabled: boolean }) => Promise<ShellPolicy>;
          shellExecCommand?: (params: {
            courseId: string;
            command: string;
            userConfirmed?: boolean;
          }) => Promise<ShellExecResult>;
        };
      }
    ).socratesDesktop;

  const handleEnableShell = async (): Promise<void> => {
    const desktop = getDesktopShellBridge();
    if (!desktop?.shellSetOptIn) {
      setShellError('Native shell execution requires desktop main-process confirmation.');
      return;
    }
    setShellBusy(true);
    setShellError(null);
    try {
      const updated = await desktop.shellSetOptIn({ enabled: true });
      setShellPolicy(updated);
    } catch (err) {
      setShellError(err instanceof Error ? err.message : String(err));
    } finally {
      setShellBusy(false);
    }
  };

  const handleExecShell = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!shellCommand.trim()) return;
    const desktop = getDesktopShellBridge();
    if (!desktop?.shellExecCommand) {
      setShellError('Native shell execution requires desktop main-process confirmation.');
      return;
    }
    setShellBusy(true);
    setShellError(null);
    try {
      const res = await desktop.shellExecCommand({
        courseId: courseId ?? 'default-course',
        command: shellCommand.trim(),
        userConfirmed: true,
      });
      setShellResult(res);
    } catch (err) {
      setShellError(err instanceof Error ? err.message : String(err));
    } finally {
      setShellBusy(false);
    }
  };

  const handleResetWorkspace = async (): Promise<void> => {
    if (!coreClient) return;
    setShellBusy(true);
    setShellError(null);
    try {
      await coreClient.call('shell.resetWorkspace', {
        courseId: courseId ?? 'default-course',
      });
      setShellResult(null);
    } catch (err) {
      setShellError(err instanceof Error ? err.message : String(err));
    } finally {
      setShellBusy(false);
    }
  };

  return (
    <div className="apple-card rounded-2xl overflow-hidden my-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] bg-[#FBFBFD] px-4 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          <Code2 className="h-3.5 w-3.5 text-[#0071E3] shrink-0" />
          <span className="text-xs font-semibold text-[#1D1D1F] truncate">
            {exercise.title}
          </span>
          <span className="rounded-full bg-[#0071E3]/10 px-2 py-0.5 text-[10px] font-medium text-[#0071E3] shrink-0">
            WASM Sandbox
          </span>
        </div>

        {/* Tier Switcher */}
        <div className="flex items-center gap-1 rounded-lg bg-black/[0.04] p-0.5">
          <button
            type="button"
            onClick={() => setActiveTier('sandbox')}
            className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              activeTier === 'sandbox'
                ? 'bg-white text-[#1D1D1F] shadow-xs'
                : 'text-[#6E6E73] hover:text-[#1D1D1F]'
            }`}
          >
            Sandboxed Lab
          </button>
          <button
            type="button"
            onClick={() => setActiveTier('native_shell')}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              activeTier === 'native_shell'
                ? 'bg-white text-[#1D1D1F] shadow-xs'
                : 'text-[#6E6E73] hover:text-[#1D1D1F]'
            }`}
          >
            <Terminal className="h-3 w-3" />
            <span>Native Shell (Opt-In)</span>
          </button>
        </div>
      </div>

      {activeTier === 'sandbox' ? (
        <div className="p-4 space-y-4 bg-white">
          {exercise.prompt && (
            <p className="text-xs text-[#424245] leading-relaxed bg-[#FBFBFD] rounded-xl border border-black/[0.06] px-3.5 py-2.5">
              {exercise.prompt}
            </p>
          )}

          {/* Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <label className="text-[11px] font-medium text-[#6E6E73]">
                Language
              </label>
              <select
                aria-label="Code language"
                value={language}
                onChange={(e) => setLanguage(e.target.value as CodeLanguage)}
                className="rounded-lg border border-black/[0.12] bg-white px-2.5 py-1 text-xs font-medium text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setShowPredict((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded-lg border border-black/[0.1] bg-[#FBFBFD] px-2.5 py-1 text-[11px] font-medium text-[#424245] hover:bg-black/[0.04] cursor-pointer"
              >
                {showPredict ? (
                  <ChevronDown className="h-3 w-3" />
                ) : (
                  <ChevronRight className="h-3 w-3" />
                )}
                <span>Predict Output Before Running</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              {exercise.hints.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowHints((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#6E6E73] hover:text-[#1D1D1F] cursor-pointer"
                >
                  <Lightbulb className="h-3 w-3 text-amber-500" />
                  <span>{showHints ? 'Hide Hints' : `Hints (${exercise.hints.length})`}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setCode(exercise.starterCode);
                  setRunResult(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#6E6E73] hover:text-[#1D1D1F] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>

              <button
                type="button"
                disabled={running}
                onClick={() => void handleRunCode()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
              >
                <Play className="h-3 w-3" />
                <span>{running ? 'Running...' : 'Run & Grade'}</span>
              </button>
            </div>
          </div>

          {showHints && exercise.hints.length > 0 && (
            <div className="rounded-xl border border-amber-200/80 bg-amber-50/60 p-3 space-y-1 text-xs text-amber-950">
              {exercise.hints.map((hint, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <Lightbulb className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <span>{hint}</span>
                </div>
              ))}
            </div>
          )}

          {/* Alvar Predict-Before-Run */}
          {showPredict && (
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#424245]">
                Predict Output Before Running (Alvar Mental-Model Check)
              </label>
              <input
                type="text"
                aria-label="Predicted output"
                value={predictedOutput}
                onChange={(e) => setPredictedOutput(e.target.value)}
                placeholder="What exact stdout do you expect?"
                className="w-full rounded-xl border border-black/[0.12] bg-[#FBFBFD] px-3 py-1.5 font-mono text-xs focus:border-[#0071E3] focus:outline-none"
              />
            </div>
          )}

          {/* Monospace Editor */}
          <textarea
            aria-label="Code editor"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={handleEditorKeyDown}
            rows={9}
            spellCheck={false}
            className="w-full rounded-xl border border-black/[0.12] bg-[#1C1C1E] p-3.5 font-mono text-xs leading-relaxed text-[#F2F2F7] focus:border-[#0071E3] focus:outline-none"
          />

          {/* Execution Output & Grading */}
          {runResult && (
            <div className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium ${
                      runResult.ok
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                        : 'bg-red-50 text-red-700 border border-red-200/80'
                    }`}
                  >
                    {runResult.ok ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <XCircle className="h-3 w-3" />
                    )}
                    <span>Exit {runResult.exitCode}</span>
                  </span>
                  <span className="rounded-full bg-black/[0.05] px-2 py-0.5 text-[#6E6E73] font-mono">
                    {runResult.runtime}
                  </span>
                  <span className="text-[#6E6E73] tabular-nums">
                    {runResult.durationMs.toFixed(1)} ms
                  </span>
                </div>

                {runResult.predictionMatched !== null &&
                  runResult.predictionMatched !== undefined && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold ${
                        runResult.predictionMatched
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                      }`}
                    >
                      {runResult.predictionMatched
                        ? 'Prediction Matched ✓'
                        : 'Prediction Mismatch'}
                    </span>
                  )}
              </div>

              {/* stdout / stderr */}
              <div className="grid grid-cols-1 gap-2">
                {runResult.stdout && (
                  <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73] mb-1">
                      stdout
                    </div>
                    <pre className="font-mono text-xs text-[#1D1D1F] whitespace-pre-wrap">
                      {runResult.stdout}
                    </pre>
                  </div>
                )}
                {runResult.stderr && (
                  <div className="rounded-xl border border-red-200 bg-red-50/70 p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-red-700 mb-1">
                      stderr
                    </div>
                    <pre className="font-mono text-xs text-red-800 whitespace-pre-wrap">
                      {runResult.stderr}
                    </pre>
                  </div>
                )}
              </div>

              {/* Socratic Error Coach */}
              {(!runResult.ok || runResult.socraticHint) && (
                <div className="rounded-xl border border-amber-300/70 bg-amber-50/80 p-3.5 flex items-start gap-2.5 text-xs text-amber-950">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold">Socratic Error Coach</div>
                    <p className="leading-relaxed">
                      {runResult.socraticHint ||
                        'Trace your variables line-by-line right before the failure—what assumption about types or bounds didn’t hold?'}
                    </p>
                  </div>
                </div>
              )}

              {/* Unit Test Checklist */}
              {runResult.testResults.length > 0 && (
                <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3 space-y-2">
                  <div className="text-[11px] font-semibold text-[#1D1D1F]">
                    Unit Tests ({runResult.testResults.filter((t) => t.passed).length}/
                    {runResult.testResults.length} passed)
                  </div>
                  <div className="space-y-1.5">
                    {runResult.testResults.map((tr) => {
                      const def = exercise.testCases.find((tc) => tc.id === tr.id);
                      const isHidden = Boolean(def?.hidden);
                      return (
                        <div
                          key={tr.id}
                          className="flex items-center justify-between rounded-lg bg-white px-3 py-1.5 border border-black/[0.06] text-xs"
                        >
                          <div className="flex items-center gap-2">
                            {tr.passed ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-red-600" />
                            )}
                            <span className="font-medium text-[#1D1D1F]">{tr.name}</span>
                            {isHidden && (
                              <span className="inline-flex items-center gap-1 rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px] text-[#6E6E73]">
                                <Eye className="h-2.5 w-2.5" />
                                Hidden
                              </span>
                            )}
                          </div>
                          {!isHidden && !tr.passed && (
                            <span className="font-mono text-[11px] text-[#6E6E73]">
                              expected {JSON.stringify(tr.expected)} · got {JSON.stringify(tr.actual)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Tier 2: Opt-In Local Native Shell */
        <div className="p-4 space-y-4 bg-white">
          {!coreClient ? (
            <div className="text-xs text-[#6E6E73]">
              Core Engine connection is required for Tier 2 Native Shell.
            </div>
          ) : !shellPolicy?.optInEnabled ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs text-amber-950">
                  <div className="font-semibold">
                    Tier 2 Native Shell is Disabled by Default
                  </div>
                  <p className="leading-relaxed">
                    Imported course packs never auto-execute native commands. Enabling this
                    lets you run explicitly confirmed commands inside an isolated per-course
                    workspace directory.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={shellBusy}
                onClick={() => void handleEnableShell()}
                className="rounded-xl bg-[#1D1D1F] px-4 py-2 text-xs font-medium text-white hover:bg-black disabled:opacity-40 cursor-pointer"
              >
                {shellBusy ? 'Enabling...' : 'Enable Local Course Shell'}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-[11px] text-[#6E6E73]">
                <span>
                  Workspace Root:{' '}
                  <code className="font-mono text-[#1D1D1F]">{shellPolicy.workspaceRoot}</code>
                </span>
                <button
                  type="button"
                  disabled={shellBusy}
                  onClick={() => void handleResetWorkspace()}
                  className="inline-flex items-center gap-1 text-[#0071E3] hover:underline cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset Workspace</span>
                </button>
              </div>

              <form onSubmit={handleExecShell} className="flex gap-2">
                <input
                  type="text"
                  aria-label="Native shell command"
                  value={shellCommand}
                  onChange={(e) => setShellCommand(e.target.value)}
                  placeholder="python3 main.py"
                  className="flex-1 rounded-xl border border-black/[0.12] bg-[#FBFBFD] px-3 py-2 font-mono text-xs focus:border-[#0071E3] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={shellBusy || !shellCommand.trim()}
                  className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                >
                  {shellBusy ? 'Running...' : 'Run Confirmed Command'}
                </button>
              </form>

              {shellResult && (
                <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between text-[11px] text-[#6E6E73]">
                    <span className="font-mono">cwd: {shellResult.cwd}</span>
                    <span>
                      Exit {shellResult.exitCode} · {shellResult.durationMs}ms
                    </span>
                  </div>
                  {shellResult.stdout && (
                    <pre className="font-mono text-xs text-[#1D1D1F] whitespace-pre-wrap">
                      {shellResult.stdout}
                    </pre>
                  )}
                  {shellResult.stderr && (
                    <pre className="font-mono text-xs text-red-700 whitespace-pre-wrap">
                      {shellResult.stderr}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}

          {shellError && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              {shellError}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
