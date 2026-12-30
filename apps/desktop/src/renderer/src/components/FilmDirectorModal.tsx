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
  LessonVisualOverlay,
  PostVideoGateResult,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

export interface FilmDirectorModalProps {
  coreClient: CoreRpcClientLike;
  course: CourseCardSummary;
  lessonUuid?: string;
  onOverlaySaved?: (overlay: LessonVisualOverlay) => void;
  onClose: () => void;
}

type VisualMaterialsMode = 'explainer' | 'overlay' | 'slider';
type OverlayDiagramKind = 'layered_svg' | 'step_diagram' | 'diagram';
type SliderPresetId = 'parabola' | 'vsd_heart';

const SLIDER_PRESETS: Array<{ id: SliderPresetId; title: string; defaultParam: number }> = [
  { id: 'parabola', title: 'Parabola Shift x^2 + kx + c', defaultParam: 0 },
  { id: 'vsd_heart', title: 'VSD Heart Malformation', defaultParam: 50 },
];

function deterministicHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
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
  onOverlaySaved,
  onClose,
}) => {
  const [materialsMode, setMaterialsMode] = useState<VisualMaterialsMode>('explainer');
  const [stylePreset, setStylePreset] = useState<FilmStylePreset>('vox_editorial');
  const [includeCinematicHook, setIncludeCinematicHook] = useState(false);
  const [storyboard, setStoryboard] = useState<FilmStoryboard | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // New #8: Confirm & Save Visual Overlay state
  const [overlayTitle, setOverlayTitle] = useState(`${course.title} Visual`);
  const [overlayKind, setOverlayKind] = useState<OverlayDiagramKind>('layered_svg');
  const [sliderPreset, setSliderPreset] = useState<SliderPresetId>('parabola');
  const [sliderParam, setSliderParam] = useState(0);
  const [layoutAlign, setLayoutAlign] = useState<'center' | 'right_sticky'>('center');
  const [savingOverlay, setSavingOverlay] = useState(false);
  const [savedOverlay, setSavedOverlay] = useState<LessonVisualOverlay | null>(null);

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

  const selectedSliderPreset =
    SLIDER_PRESETS.find((p) => p.id === sliderPreset) ?? SLIDER_PRESETS[0];

  const handleConfirmSaveOverlay = async (): Promise<void> => {
    if (savingOverlay) return;
    setSavingOverlay(true);
    setErrorMsg(null);
    try {
      const title =
        materialsMode === 'explainer'
          ? storyboard?.title ?? `${course.title} Explainer Clip`
          : materialsMode === 'overlay'
            ? overlayTitle.trim() || `${course.title} Diagram`
            : selectedSliderPreset.title;
      const visualKind =
        materialsMode === 'explainer'
          ? 'explainer_clip'
          : materialsMode === 'overlay'
            ? overlayKind
            : 'interactive_schema';
      const lessonId = lessonUuid ?? 'lesson';
      const payloadJson = JSON.stringify(
        materialsMode === 'explainer'
          ? {
              mode: 'explainer_clip',
              deterministic: true,
              storyboardId: storyboard?.storyboardId ?? null,
              beatCount: storyboard?.beats.length ?? 0,
              stylePreset,
            }
          : materialsMode === 'overlay'
            ? {
                mode: 'diagram_overlay',
                deterministic: true,
                visualKind: overlayKind,
                title,
              }
            : {
                mode: 'interactive_schema',
                deterministic: true,
                preset: sliderPreset,
                title,
                paramValue: sliderParam,
              },
      );
      const saved = await coreClient.call('overlays.saveConfirmed', {
        courseId: course.id,
        lessonId,
        anchorParagraphHash: deterministicHash(`${lessonId}:${title}`),
        anchorQuote: title,
        visualKind,
        title,
        payloadJson,
        layoutAlign,
        userConfirmed: true,
        estimatedUsd: 0,
      });
      setSavedOverlay(saved);
      onOverlaySaved?.(saved);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingOverlay(false);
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
        aria-label="Create Visual Learning Materials"
        className="apple-card rounded-2xl w-full max-w-3xl overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-base font-semibold text-[#1D1D1F]">
              Create Visual Learning Materials
            </h2>
            <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#6E6E73]">
              {course.title}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close visual learning materials modal"
            className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* New #8: Visual Material Mode Switcher */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-black/[0.06] bg-white px-6 py-3">
          {(
            [
              ['explainer', 'Explainer Clip / Storyboard'],
              ['overlay', 'Diagram / Visual Overlay'],
              ['slider', 'Interactive Slider Schema'],
            ] as Array<[VisualMaterialsMode, string]>
          ).map(([modeId, label]) => (
            <button
              key={modeId}
              type="button"
              aria-pressed={materialsMode === modeId}
              onClick={() => {
                setMaterialsMode(modeId);
                setSavedOverlay(null);
                if (modeId === 'slider' && sliderPreset === 'parabola') {
                  setSliderParam(0);
                }
              }}
              className={`rounded-full border px-3 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                materialsMode === modeId
                  ? 'border-[#0071E3]/30 bg-[#0071E3]/10 text-[#0071E3]'
                  : 'border-black/[0.1] bg-white text-[#424242] hover:bg-black/[0.03]'
              }`}
            >
              {label}
            </button>
          ))}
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

          {materialsMode !== 'explainer' ? (
            <div className="space-y-4">
              {materialsMode === 'overlay' ? (
                <>
                  <div className="rounded-2xl border border-black/[0.08] bg-[#FBFBFD] p-5 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-[#1D1D1F]">
                        Diagram / Visual Overlay · Deterministic Preview
                      </h3>
                      <p className="text-[11px] text-[#6E6E73]">
                        Layered SVG or step diagram generated locally at $0.00 USD. Saved only as a
                        non-destructive lesson overlay.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#6E6E73]" htmlFor="overlay-title">
                          Overlay title
                        </label>
                        <input
                          id="overlay-title"
                          type="text"
                          dir="auto"
                          aria-label="Visual overlay title"
                          value={overlayTitle}
                          onChange={(e) => setOverlayTitle(e.target.value)}
                          className="w-full rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#6E6E73]" htmlFor="overlay-kind">
                          Overlay type
                        </label>
                        <select
                          id="overlay-kind"
                          aria-label="Overlay diagram kind"
                          value={overlayKind}
                          onChange={(e) =>
                            setOverlayKind(e.target.value as OverlayDiagramKind)
                          }
                          className="w-full rounded-lg border border-black/[0.1] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                        >
                          <option value="layered_svg">Layered SVG</option>
                          <option value="step_diagram">Step Diagram</option>
                          <option value="diagram">Simple Diagram</option>
                        </select>
                      </div>
                    </div>
                    <div
                      data-testid="overlay-preview"
                      className="rounded-xl border border-black/[0.08] bg-white p-4 space-y-3"
                    >
                      <div className="text-xs font-semibold text-[#1D1D1F]">
                        {overlayTitle || 'Lesson Visual'} · {overlayKind}
                      </div>
                      {overlayKind === 'step_diagram' ? (
                        <ol className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-[#424245]">
                          {['Identify structure', 'Trace mechanism', 'Apply to new condition'].map(
                            (step, idx) => (
                              <li
                                key={step}
                                className="rounded-lg border border-black/[0.08] bg-[#FBFBFD] px-3 py-2"
                              >
                                <span className="font-semibold text-[#0071E3]">{idx + 1}.</span>{' '}
                                {step}
                              </li>
                            ),
                          )}
                        </ol>
                      ) : (
                        <svg
                          viewBox="0 0 320 120"
                          role="img"
                          aria-label="Deterministic layered diagram preview"
                          className="w-full max-h-[180px]"
                        >
                          <rect x="10" y="20" width="90" height="70" rx="12" fill="#E8F1FD" stroke="#0071E3" />
                          <rect x="115" y="10" width="90" height="90" rx="12" fill="#F5F9FF" stroke="#0071E3" />
                          <rect x="220" y="25" width="90" height="60" rx="12" fill="#ECFDF5" stroke="#059669" />
                          <text x="55" y="60" textAnchor="middle" fontSize="11" fill="#1D1D1F">
                            Input
                          </text>
                          <text x="160" y="60" textAnchor="middle" fontSize="11" fill="#1D1D1F">
                            Mechanism
                          </text>
                          <text x="265" y="60" textAnchor="middle" fontSize="11" fill="#1D1D1F">
                            Effect
                          </text>
                          <path d="M100 55 L115 55" stroke="#0071E3" strokeWidth="2" />
                          <path d="M205 55 L220 55" stroke="#059669" strokeWidth="2" />
                        </svg>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="rounded-2xl border border-black/[0.08] bg-[#FBFBFD] p-5 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-[#1D1D1F]">
                        Interactive Slider Schema · Deterministic Preset
                      </h3>
                      <p className="text-[11px] text-[#6E6E73]">
                        Move the slider to test the relationship before saving the interactive
                        schema overlay.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#6E6E73]" htmlFor="slider-preset">
                          Slider preset
                        </label>
                        <select
                          id="slider-preset"
                          aria-label="Slider schema preset"
                          value={sliderPreset}
                          onChange={(e) => {
                            const next = e.target.value as SliderPresetId;
                            setSliderPreset(next);
                            setSliderParam(
                              SLIDER_PRESETS.find((p) => p.id === next)?.defaultParam ?? 0,
                            );
                          }}
                          className="w-full rounded-lg border border-black/[0.1] bg-white px-2 py-1.5 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                        >
                          {SLIDER_PRESETS.map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-[#6E6E73]" htmlFor="slider-param">
                          {sliderPreset === 'parabola' ? 'Linear coefficient k' : 'Shunt fraction (%)'}:{' '}
                          <span className="font-semibold text-[#1D1D1F]">{sliderParam}</span>
                        </label>
                        <input
                          id="slider-param"
                          type="range"
                          min={sliderPreset === 'parabola' ? -5 : 0}
                          max={sliderPreset === 'parabola' ? 5 : 100}
                          value={sliderParam}
                          aria-label="Slider schema parameter"
                          onChange={(e) => setSliderParam(Number(e.target.value))}
                          className="w-full accent-[#0071E3]"
                        />
                      </div>
                    </div>
                    <div
                      data-testid="slider-schema-preview"
                      className="rounded-xl border border-black/[0.08] bg-white p-4 text-xs text-[#424245]"
                    >
                      {sliderPreset === 'parabola' ? (
                        <div className="space-y-1">
                          <div className="font-semibold text-[#1D1D1F]">
                            y = x² + ({sliderParam})x + c
                          </div>
                          <div>
                            Vertex shifts to x = {-sliderParam / 2}. Change k to watch the parabola
                            slide horizontally while c fixes the y-intercept.
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="font-semibold text-[#1D1D1F]">
                            Ventricular Septal Defect · Shunt {sliderParam}%
                          </div>
                          <div>
                            As shunt fraction rises, pulmonary-to-systemic flow ratio increases and
                            left-heart volume overload follows.
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/[0.06] bg-white p-3">
                <label className="text-xs font-medium text-[#6E6E73]" htmlFor="overlay-layout-align">
                  Layout alignment
                </label>
                <select
                  id="overlay-layout-align"
                  aria-label="Overlay layout alignment"
                  value={layoutAlign}
                  onChange={(e) =>
                    setLayoutAlign(e.target.value as 'center' | 'right_sticky')
                  }
                  className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                >
                  <option value="center">Center editorial figure</option>
                  <option value="right_sticky">Right sticky column</option>
                </select>
              </div>
            </div>
          ) : compiling || !storyboard ? (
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

        {/* New #8: Confirm & Save as Lesson Overlay Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.06] bg-[#FBFBFD] px-6 py-3">
          <div className="space-y-0.5">
            <div className="text-[11px] font-medium text-[#424245]">
              Cost preview: <span className="font-semibold text-[#1D1D1F]">$0.00 USD (local deterministic)</span>
            </div>
            <div className="text-[10px] text-[#6E6E73]">
              Saved as a non-destructive overlay — lesson text will NOT be modified.
            </div>
            {savedOverlay && (
              <div className="text-[11px] font-medium text-emerald-700">
                Saved overlay &ldquo;{savedOverlay.title}&rdquo; ({savedOverlay.visualKind}).
              </div>
            )}
          </div>
          <button
            type="button"
            disabled={savingOverlay}
            onClick={() => void handleConfirmSaveOverlay()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>
              {savingOverlay ? 'Saving Overlay...' : 'Confirm & Save as Lesson Overlay'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
