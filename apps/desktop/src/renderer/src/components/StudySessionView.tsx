import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  GraduationCap,
  HelpCircle,
  PauseCircle,
  Send,
  ShieldAlert,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import type { SpecificSessionPraise, StudyTurnResponse } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import { MarkdownContent } from '../lib/markdown';
import { RichStudyTextarea } from '../lib/writing-surface';

export interface StudySessionViewProps {
  coreClient: CoreRpcClientLike;
  courseId?: string;
  conceptId?: string;
  initialMode: 'alvar_learn' | 'socratic_exam';
  courseTitle?: string;
  /** 0–3 mastery level; < 2 enables the worked→faded scaffold and novice gate. */
  conceptMasteryLevel?: number;
  onBackToBasics?: () => void;
}

interface TranscriptEntry {
  id: string;
  role: 'assistant' | 'user';
  text: string;
  confidencePct?: number;
  turnMeta?: StudyTurnResponse;
}

const TIER_LABELS: Record<StudyTurnResponse['tierUsed'], string> = {
  primary_cloud: 'Primary Cloud AI',
  secondary_cheap_api: 'Secondary Cloud AI',
  opt_in_local_llm: 'Local LLM',
  zero_ai_offline: 'Zero-AI Offline',
};

export const StudySessionView: React.FC<StudySessionViewProps> = ({
  coreClient,
  courseId,
  conceptId,
  initialMode,
  courseTitle,
  conceptMasteryLevel,
  onBackToBasics,
}) => {
  const [activeMode, setActiveMode] = useState<'alvar_learn' | 'socratic_exam'>(initialMode);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [targetConceptTitle, setTargetConceptTitle] = useState<string | null>(null);
  const [tierUsed, setTierUsed] = useState<StudyTurnResponse['tierUsed']>('zero_ai_offline');
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [input, setInput] = useState('');
  const [confidencePct, setConfidencePct] = useState(60);
  const [einstellungTriggered, setEinstellungTriggered] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [praise, setPraise] = useState<SpecificSessionPraise | null>(null);
  const [summarizing, setSummarizing] = useState(false);

  // Task #2: Socratic Novice Gate state
  const [socraticGateDismissed, setSocraticGateDismissed] = useState(false);
  const lowMastery = (conceptMasteryLevel ?? 0) < 2;
  const gateActive =
    activeMode === 'socratic_exam' && lowMastery && !socraticGateDismissed;

  // Task #1: Worked → Faded Example state
  const [workedEnabled, setWorkedEnabled] = useState(lowMastery);
  const [workedStep, setWorkedStep] = useState<1 | 2>(1);
  const [fadedAnswer, setFadedAnswer] = useState('');
  const [fadedCompleted, setFadedCompleted] = useState(false);
  const [workedSkipped, setWorkedSkipped] = useState(false);
  const showWorkedPanel =
    activeMode === 'alvar_learn' && workedEnabled && !fadedCompleted && !workedSkipped;

  useEffect(() => {
    // Do not start strict Socratic turns until the novice gate is cleared.
    if (gateActive) {
      setLoading(true);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setSessionId(null);
    setTranscript([]);

    coreClient
      .call('study.startSession', {
        courseId,
        conceptId,
        mode: activeMode,
      })
      .then((res) => {
        if (cancelled) return;
        setSessionId(res.sessionId);
        setTargetConceptTitle(res.targetConceptTitle);
        setTierUsed(res.tierUsed);
        setTranscript([
          {
            id: 'init-prompt',
            role: 'assistant',
            text: res.initialPrompt,
          },
        ]);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeMode, conceptId, coreClient, courseId, gateActive]);

  const submitAction = async (
    action: 'answer' | 'park_and_return' | 'idk',
  ): Promise<void> => {
    if (!sessionId || submitting) return;
    const learnerText =
      action === 'idk'
        ? "I don't know"
        : action === 'park_and_return'
          ? 'Park & Return: switching to another concept for now.'
          : input.trim();

    if (!learnerText) return;

    setSubmitting(true);
    setError(null);

    const userEntry: TranscriptEntry = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: learnerText,
      confidencePct: action === 'answer' ? confidencePct : undefined,
    };
    setTranscript((prev) => [...prev, userEntry]);
    if (action === 'answer') {
      setInput('');
    }

    try {
      const res = await coreClient.call('study.submitTurn', {
        sessionId,
        learnerInput: learnerText,
        statedConfidence: confidencePct / 100,
        action,
      });

      setTierUsed(res.tierUsed);
      setEinstellungTriggered(res.einstellungTriggered);

      const assistantBody = res.nextQuestion
        ? `${res.feedbackMd}\n\n**Next:** ${res.nextQuestion}`
        : res.feedbackMd;

      setTranscript((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: assistantBody,
          turnMeta: res,
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleEndSummarize = async (): Promise<void> => {
    if (!sessionId || summarizing) return;
    setSummarizing(true);
    setError(null);
    try {
      const result = await coreClient.call('study.getSessionPraise', { sessionId });
      setPraise(result);
    } catch {
      // Graceful deterministic fallback for mock/offline clients.
      const userEntries = transcript.filter((entry) => entry.role === 'user');
      const repaired = Array.from(
        new Set(
          transcript
            .filter((entry) => entry.turnMeta?.highConfidenceMisconception)
            .map(() => targetConceptTitle ?? 'Key concept'),
        ),
      );
      setPraise({
        headline: 'Session complete — your reasoning moves are now on record.',
        specificWins:
          userEntries.length > 0
            ? userEntries
                .slice(-3)
                .map((entry) => `Articulated: ${entry.text.slice(0, 90)}`)
            : ['Completed the session with a grounded attempt.'],
        repairedConcepts: repaired,
        nextFocus: targetConceptTitle
          ? `Re-apply ${targetConceptTitle} under a changed condition.`
          : null,
      });
    } finally {
      setSummarizing(false);
    }
  };

  if (gateActive) {
    return (
      <div className="max-w-3xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#1D1D1F] px-3 py-1 text-xs font-semibold text-white">
            <GraduationCap className="h-3.5 w-3.5" />
            <span>Strict Socratic Exam · No Hints</span>
          </span>
        </div>

        <div
          role="alert"
          className="apple-card rounded-2xl border border-[#0071E3]/15 bg-[#F5F9FF] p-6 space-y-4"
        >
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[#1D1D1F]">
              Build a baseline first?
            </h2>
            <p className="text-sm leading-relaxed text-[#424245]">
              Strict Socratic works best after you have a baseline on the fundamentals. If you
              already know this topic, you can jump straight in.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSocraticGateDismissed(true)}
              className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] cursor-pointer"
            >
              Continue Either Way
            </button>
            <button
              type="button"
              onClick={() => {
                if (onBackToBasics) {
                  onBackToBasics();
                } else {
                  setActiveMode('alvar_learn');
                  setWorkedEnabled(true);
                  setWorkedSkipped(false);
                  setFadedCompleted(false);
                  setWorkedStep(1);
                }
              }}
              className="rounded-xl border border-black/[0.1] bg-white px-4 py-2 text-xs font-medium text-[#424245] hover:bg-black/[0.03] cursor-pointer"
            >
              Learn the Basics / Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto apple-card rounded-2xl p-10 text-center text-sm text-[#6E6E73]">
        Starting {activeMode === 'socratic_exam' ? 'Strict Socratic Exam' : 'Alvar Deep Loop'}...
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                activeMode === 'socratic_exam'
                  ? 'bg-[#1D1D1F] text-white'
                  : 'bg-[#0071E3]/10 text-[#0071E3]'
              }`}
            >
              {activeMode === 'socratic_exam' ? (
                <>
                  <GraduationCap className="h-3.5 w-3.5" />
                  <span>Strict Socratic Exam · No Hints</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Alvar Deep Loop</span>
                </>
              )}
            </span>

            <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.045] px-2.5 py-1 text-[11px] font-medium text-[#6E6E73]">
              {tierUsed === 'zero_ai_offline' && <WifiOff className="h-3 w-3" />}
              <span>{TIER_LABELS[tierUsed]}</span>
            </span>

            {activeMode === 'alvar_learn' && (
              <button
                type="button"
                aria-pressed={workedEnabled}
                onClick={() => {
                  const next = !workedEnabled;
                  setWorkedEnabled(next);
                  if (next) {
                    setWorkedSkipped(false);
                    setFadedCompleted(false);
                    setWorkedStep(1);
                  }
                }}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  workedEnabled
                    ? 'border-[#0071E3]/30 bg-[#0071E3]/10 text-[#0071E3]'
                    : 'border-black/[0.1] bg-white text-[#6E6E73]'
                }`}
              >
                <span>Worked Example First: {workedEnabled ? 'ON' : 'OFF'}</span>
              </button>
            )}
          </div>
          <h1 className="text-lg font-semibold text-[#1D1D1F] pt-1">
            {targetConceptTitle ?? courseTitle ?? 'Study Session'}
          </h1>
        </div>

        <button
          type="button"
          disabled={!sessionId || summarizing}
          onClick={() => void handleEndSummarize()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.1] bg-white px-3.5 py-2 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] disabled:opacity-40 cursor-pointer"
        >
          <Sparkles className="h-3.5 w-3.5 text-[#0071E3]" />
          <span>{summarizing ? 'Summarizing...' : 'End & Summarize Session'}</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* #5: Specific Post-Session Verbal Praise */}
      {praise && (
        <section
          data-testid="session-praise-card"
          className="apple-card rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5 space-y-3"
        >
          <div className="space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
              Specific Post-Session Verbal Praise
            </div>
            <h2 className="text-base font-semibold text-[#1D1D1F]">{praise.headline}</h2>
          </div>
          {praise.specificWins.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[#1D1D1F]">Concrete wins</div>
              <ul className="list-disc pl-5 space-y-1 text-xs text-[#424245]">
                {praise.specificWins.map((win, idx) => (
                  <li key={`win-${idx}`} dir="auto">
                    {win}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {praise.repairedConcepts.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs font-semibold text-[#1D1D1F]">
                Repaired misconceptions
              </div>
              <div className="flex flex-wrap gap-1.5">
                {praise.repairedConcepts.map((concept, idx) => (
                  <span
                    key={`repaired-${idx}`}
                    dir="auto"
                    className="rounded-full border border-emerald-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-emerald-800"
                  >
                    {concept}
                  </span>
                ))}
              </div>
            </div>
          )}
          {praise.nextFocus && (
            <p className="text-xs text-[#424245]">
              <span className="font-semibold text-[#1D1D1F]">Next focus:</span>{' '}
              {praise.nextFocus}
            </p>
          )}
        </section>
      )}

      {/* Transcript */}
      <div className="apple-card rounded-2xl p-5 sm:p-6 space-y-4 max-h-[460px] overflow-y-auto">
        {transcript.map((entry) => (
          <div
            key={entry.id}
            className={`rounded-2xl p-4 ${
              entry.role === 'user'
                ? 'bg-[#0071E3]/[0.06] ml-6 sm:ml-12'
                : 'bg-[#FBFBFD] border border-black/[0.06] mr-4 sm:mr-10'
            }`}
          >
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73]">
                {entry.role === 'user' ? 'Your Reasoning' : 'Socrates'}
              </span>
              {entry.confidencePct !== undefined && (
                <span className="text-[10px] font-medium text-[#6E6E73]">
                  Confidence: {entry.confidencePct}%
                </span>
              )}
            </div>

            <MarkdownContent markdown={entry.text} />

            {/* Pedagogical Signals & Grounded Citations */}
            {entry.turnMeta && (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap gap-1.5">
                  {entry.turnMeta.highConfidenceMisconception && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-950">
                      <AlertTriangle className="h-3 w-3" />
                      High-Confidence Misconception
                    </span>
                  )}
                  {entry.turnMeta.devilsAdvocateChallenge && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-purple-100 px-2.5 py-0.5 text-[11px] font-medium text-purple-900">
                      <ShieldAlert className="h-3 w-3" />
                      Devil&apos;s Advocate Challenge
                    </span>
                  )}
                  {entry.turnMeta.einstellungTriggered && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2.5 py-0.5 text-[11px] font-medium text-orange-950">
                      <PauseCircle className="h-3 w-3" />
                      Einstellung Detected — Consider Park &amp; Return
                    </span>
                  )}
                </div>

                {entry.turnMeta.citations.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {entry.turnMeta.citations.map((cit, i) => (
                      <span
                        key={`${cit.sourceId}-${i}`}
                        title={cit.excerpt}
                        className="rounded-full border border-emerald-200 bg-emerald-50/70 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800"
                      >
                        {cit.locator}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Task #1: Worked → Faded Example Panel (Phase 1) */}
      {showWorkedPanel && (
        <div className="apple-card rounded-2xl border border-[#0071E3]/15 p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#1D1D1F]">
              Phase-1 Worked → Faded Example
            </h2>
            <button
              type="button"
              onClick={() => setWorkedSkipped(true)}
              className="text-[11px] font-medium text-[#0071E3] hover:underline cursor-pointer"
            >
              Skip to Predict
            </button>
          </div>

          {workedStep === 1 ? (
            <div className="rounded-xl bg-[#FBFBFD] border border-black/[0.06] p-4 space-y-2">
              <div className="text-xs font-semibold text-[#0071E3]">
                Step 1 · Inspect the worked example mechanism
              </div>
              <p className="text-xs leading-relaxed text-[#424245]">
                Follow each explicit reasoning move in the worked example and notice how the
                mechanism links cause to effect before trying a prediction on your own.
              </p>
              <button
                type="button"
                onClick={() => setWorkedStep(2)}
                className="rounded-xl bg-[#0071E3] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0077ED] cursor-pointer"
              >
                Next: Faded Step
              </button>
            </div>
          ) : (
            <div className="rounded-xl bg-[#FBFBFD] border border-black/[0.06] p-4 space-y-2.5">
              <div className="text-xs font-semibold text-[#0071E3]">
                Step 2 · Complete one faded key step
              </div>
              <p className="text-xs leading-relaxed text-[#424245]">
                Fill in the missing key step left faded from the worked example. Completing it
                unlocks unaided PREDICT.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  dir="auto"
                  value={fadedAnswer}
                  onChange={(e) => setFadedAnswer(e.target.value)}
                  aria-label="Faded key step"
                  placeholder="Write the missing key step..."
                  className="flex-1 min-w-[220px] rounded-xl border border-black/[0.1] bg-white px-3 py-2 text-sm text-[#1D1D1F] placeholder:text-[#86868B] focus:border-[#0071E3] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!fadedAnswer.trim()}
                  onClick={() => setFadedCompleted(true)}
                  className="rounded-xl bg-[#0071E3] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                >
                  Complete Faded Step
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {showWorkedPanel ? (
        <div className="rounded-2xl border border-dashed border-black/[0.1] p-5 text-center text-xs text-[#6E6E73]">
          Complete the faded key step (or Skip to Predict) to unlock unaided PREDICT.
        </div>
      ) : (
      /* Input Composer */
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitAction('answer');
        }}
        className="apple-card rounded-2xl p-5 space-y-3.5"
      >
        {activeMode === 'alvar_learn' && (
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#0071E3]">
            Unaided PREDICT
            {fadedCompleted ? ' · Worked→Faded complete' : ''}
          </div>
        )}
        <div
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (!submitting && sessionId && input.trim()) {
                void submitAction('answer');
              }
            }
          }}
        >
          <RichStudyTextarea
            value={input}
            onChange={setInput}
            rows={3}
            placeholder="Explain your reasoning step-by-step..."
            ariaLabel="Learner response"
            textareaClassName="rounded-xl border border-black/[0.1] bg-[#FBFBFD] px-3.5 py-2.5 text-sm text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
            showPreviewToggle={false}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-1 min-w-[200px]">
            <label className="text-xs font-medium text-[#6E6E73] whitespace-nowrap">
              Confidence: <span className="text-[#1D1D1F] font-semibold">{confidencePct}%</span>
            </label>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={confidencePct}
              aria-label="Study confidence slider"
              onChange={(e) => setConfidencePct(Number(e.target.value))}
              className="flex-1 max-w-[180px] accent-[#0071E3]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting || !sessionId}
              onClick={() => void submitAction('idk')}
              className="inline-flex items-center gap-1 rounded-xl border border-black/[0.1] bg-white px-3 py-2 text-xs font-medium text-[#424245] hover:bg-black/[0.03] disabled:opacity-40 cursor-pointer"
            >
              <HelpCircle className="h-3.5 w-3.5 text-[#6E6E73]" />
              <span>I don&apos;t know</span>
            </button>

            <button
              type="button"
              disabled={submitting || !sessionId}
              onClick={() => void submitAction('park_and_return')}
              className={`inline-flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-medium transition-colors disabled:opacity-40 cursor-pointer ${
                einstellungTriggered
                  ? 'bg-orange-500 text-white hover:bg-orange-600 ring-2 ring-orange-300'
                  : 'border border-black/[0.1] bg-white text-[#424245] hover:bg-black/[0.03]'
              }`}
            >
              <PauseCircle className="h-3.5 w-3.5" />
              <span>Park &amp; Return</span>
            </button>

            <button
              type="submit"
              disabled={submitting || !sessionId || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              <span>{submitting ? 'Checking...' : 'Submit'}</span>
            </button>
          </div>
        </div>
      </form>
      )}
    </div>
  );
};
