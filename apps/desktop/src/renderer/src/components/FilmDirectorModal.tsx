import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  DollarSign,
  Film,
  Lock,
  Pause,
  Play,
  Sparkles,
  Unlock,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CourseCardSummary,
  FilmStoryboard,
  FilmStylePreset,
  PostVideoGateResult,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

export interface FilmDirectorModalProps {
  coreClient: CoreRpcClientLike;
  course: CourseCardSummary;
  lessonUuid?: string;
  onClose: () => void;
}

const STYLE_PRESETS: Array<{ id: FilmStylePreset; label: string }> = [
  { id: 'vox_editorial', label: 'Vox Editorial' },
  { id: '3blue1brown', label: '3Blue1Brown' },
  { id: 'medical_atlas', label: 'Medical Atlas' },
];

export const FilmDirectorModal: React.FC<FilmDirectorModalProps> = ({
  coreClient,
  course,
  lessonUuid,
  onClose,
}) => {
  const [stylePreset, setStylePreset] = useState<FilmStylePreset>('vox_editorial');
  const [includeCinematicHook, setIncludeCinematicHook] = useState(false);
  const [storyboard, setStoryboard] = useState<FilmStoryboard | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Beat Player state
  const [activeBeatIdx, setActiveBeatIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  // 3-Question Anti-Illusion Gate state
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [gateResult, setGateResult] = useState<PostVideoGateResult | null>(null);
  const [submittingGate, setSubmittingGate] = useState(false);

  const compile = async (
    nextPreset: FilmStylePreset = stylePreset,
    nextHook: boolean = includeCinematicHook,
  ): Promise<void> => {
    setCompiling(true);
    setErrorMsg(null);
    setGateResult(null);
    setAnswers({});
    setActiveBeatIdx(0);
    setPlaying(false);
    try {
      const sb = await coreClient.call('media.compileStoryboard', {
        courseId: course.id,
        lessonUuid,
        stylePreset: nextPreset,
        includeCinematicHook: nextHook,
      });
      setStoryboard(sb);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCompiling(false);
    }
  };

  useEffect(() => {
    void compile('vox_editorial', false);
  }, [course.id, lessonUuid]);

  // Auto-advance beats while playing
  useEffect(() => {
    if (!playing || !storyboard) return;
    const beat = storyboard.beats[activeBeatIdx];
    if (!beat) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => {
      if (activeBeatIdx < storyboard.beats.length - 1) {
        const nextBeat = storyboard.beats[activeBeatIdx + 1];
        setActiveBeatIdx(activeBeatIdx + 1);
        if (nextBeat?.pauseForCheck) {
          setPlaying(false);
        }
      } else {
        setPlaying(false);
      }
    }, Math.min(4000, beat.durationSec * 250));
    return () => clearTimeout(timer);
  }, [playing, activeBeatIdx, storyboard]);

  const handleSubmitGate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!storyboard) return;
    const orderedAnswers = storyboard.verificationGate.map((_, idx) => answers[idx] ?? 0);
    setSubmittingGate(true);
    setErrorMsg(null);
    try {
      const res = await coreClient.call('media.submitGateAnswers', {
        storyboardId: storyboard.storyboardId,
        answers: orderedAnswers,
      });
      setGateResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingGate(false);
    }
  };

  const activeBeat = storyboard?.beats[activeBeatIdx] ?? null;
  const previewCostLabel = includeCinematicHook
    ? 'Est. ~$0.15 USD (Paid Cloud Hook)'
    : '$0.00 USD (Local SVG / Manim)';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AI Film Director Storyboard"
        className="apple-card rounded-2xl w-full max-w-3xl overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4">
          <div className="flex items-center gap-2">
            <Film className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-base font-semibold text-[#1D1D1F]">
              AI Film Director · Storyboard
            </h2>
            <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#6E6E73]">
              {course.title}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close storyboard modal"
            className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Style & Cost Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] bg-[#FBFBFD] px-6 py-3">
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-[#6E6E73]">Style</label>
            <select
              aria-label="Film style preset"
              value={stylePreset}
              onChange={(e) => {
                const next = e.target.value as FilmStylePreset;
                setStylePreset(next);
                void compile(next, includeCinematicHook);
              }}
              className="rounded-lg border border-black/[0.12] bg-white px-2.5 py-1 text-xs font-medium text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
            >
              {STYLE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-[#1D1D1F] cursor-pointer">
              <input
                type="checkbox"
                checked={includeCinematicHook}
                onChange={(e) => {
                  const next = e.target.checked;
                  setIncludeCinematicHook(next);
                  void compile(stylePreset, next);
                }}
                className="rounded border-black/20 text-[#0071E3]"
              />
              <span>Cinematic Hook (Opt-In)</span>
            </label>

            <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.05] px-2.5 py-1 text-[11px] font-medium text-[#424245]">
              <DollarSign className="h-3 w-3 text-[#0071E3]" />
              <span>
                {storyboard
                  ? `$${storyboard.estimatedCloudCostUsd.toFixed(2)} USD`
                  : previewCostLabel}
              </span>
            </span>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-6 max-h-[75vh] overflow-y-auto bg-white">
          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          {compiling || !storyboard ? (
            <div className="py-10 text-center text-sm text-[#6E6E73]">
              Compiling lesson storyboard...
            </div>
          ) : (
            <>
              {/* Interactive Beat Player */}
              <div className="rounded-2xl border border-black/[0.08] bg-[#FBFBFD] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#1D1D1F]">
                      {storyboard.title}
                    </h3>
                    <p className="text-[11px] text-[#6E6E73]">
                      {storyboard.beats.length} beats · {storyboard.totalDurationSec}s total
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={activeBeatIdx <= 0}
                      onClick={() => setActiveBeatIdx((i) => Math.max(0, i - 1))}
                      aria-label="Previous beat"
                      className="rounded-lg border border-black/[0.1] bg-white p-1.5 text-[#1D1D1F] disabled:opacity-40 cursor-pointer"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setPlaying((p) => !p)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0077ED] cursor-pointer"
                    >
                      {playing ? (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          <span>Pause</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          <span>Play</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      disabled={activeBeatIdx >= storyboard.beats.length - 1}
                      onClick={() =>
                        setActiveBeatIdx((i) =>
                          Math.min(storyboard.beats.length - 1, i + 1),
                        )
                      }
                      aria-label="Next beat"
                      className="rounded-lg border border-black/[0.1] bg-white p-1.5 text-[#1D1D1F] disabled:opacity-40 cursor-pointer"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Beat Timeline */}
                <div className="flex gap-1.5">
                  {storyboard.beats.map((b, idx) => (
                    <button
                      key={b.beatId}
                      type="button"
                      onClick={() => setActiveBeatIdx(idx)}
                      className={`flex-1 rounded-lg px-2 py-1.5 text-[11px] font-medium truncate transition-colors cursor-pointer ${
                        idx === activeBeatIdx
                          ? 'bg-[#1D1D1F] text-white'
                          : 'bg-white border border-black/[0.08] text-[#6E6E73] hover:text-[#1D1D1F]'
                      }`}
                    >
                      {idx + 1}. {b.title}
                    </button>
                  ))}
                </div>

                {activeBeat && (
                  <div className="rounded-xl border border-black/[0.08] bg-white p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#1D1D1F]">
                        Beat {activeBeatIdx + 1}: {activeBeat.title}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-[#0071E3]/10 px-2 py-0.5 text-[10px] font-semibold text-[#0071E3]">
                          {activeBeat.layerKind}
                        </span>
                        {activeBeat.pauseForCheck && (
                          <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            Pause Checkpoint
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="text-xs text-[#1D1D1F] leading-relaxed">
                      {activeBeat.narration}
                    </p>
                    <p className="text-[11px] text-[#6E6E73] italic">
                      Visual: {activeBeat.visualDirective}
                    </p>
                  </div>
                )}
              </div>

              {/* Mandatory 3-Question Anti-Illusion Verification Gate */}
              <form onSubmit={handleSubmitGate} className="space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {gateResult?.masteryUnlocked ? (
                      <Unlock className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <Lock className="h-4 w-4 text-[#0071E3]" />
                    )}
                    <h3 className="text-sm font-semibold text-[#1D1D1F]">
                      3-Question Anti-Illusion Verification Gate
                    </h3>
                  </div>
                  <span className="text-[11px] text-[#6E6E73]">
                    Requires &ge; 2/3 correct to unlock mastery
                  </span>
                </div>

                <div className="space-y-3">
                  {storyboard.verificationGate.map((q, qIdx) => {
                    const feedbackItem = gateResult?.feedback.find(
                      (f) => f.questionId === q.id,
                    );
                    return (
                      <div
                        key={q.id}
                        className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-4 space-y-2.5"
                      >
                        <div className="text-xs font-semibold text-[#1D1D1F]">
                          {qIdx + 1}. {q.prompt}
                        </div>
                        <div className="space-y-1.5">
                          {q.options.map((opt, optIdx) => (
                            <label
                              key={optIdx}
                              className="flex items-center gap-2 text-xs text-[#424245] cursor-pointer"
                            >
                              <input
                                type="radio"
                                name={`gate-q-${q.id}`}
                                checked={(answers[qIdx] ?? -1) === optIdx}
                                onChange={() =>
                                  setAnswers((prev) => ({ ...prev, [qIdx]: optIdx }))
                                }
                                className="text-[#0071E3]"
                              />
                              <span>{opt}</span>
                            </label>
                          ))}
                        </div>

                        {feedbackItem && (
                          <div
                            className={`rounded-lg px-3 py-2 text-xs flex items-start gap-2 ${
                              feedbackItem.correct
                                ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                                : 'bg-red-50 text-red-900 border border-red-200'
                            }`}
                          >
                            {feedbackItem.correct ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-red-600 shrink-0 mt-0.5" />
                            )}
                            <span>{feedbackItem.explanation}</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {gateResult && (
                  <div
                    className={`rounded-xl border p-3.5 text-xs flex items-center justify-between ${
                      gateResult.passed
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                        : 'border-amber-200 bg-amber-50 text-amber-950'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      <Sparkles className="h-4 w-4" />
                      <span>
                        {gateResult.passed
                          ? `Mastery Unlocked (${gateResult.correctCount}/${gateResult.totalQuestions} correct)`
                          : `Gate Not Passed (${gateResult.correctCount}/${gateResult.totalQuestions} correct — review & retry)`}
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={
                      submittingGate ||
                      Object.keys(answers).length < storyboard.verificationGate.length
                    }
                    className="rounded-xl bg-[#0071E3] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                  >
                    {submittingGate ? 'Verifying...' : 'Verify Mastery Gate'}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
