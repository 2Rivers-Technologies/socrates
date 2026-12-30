import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Compass,
  Eye,
  EyeOff,
  Focus,
  Grid3x3,
  Layers,
  ListOrdered,
  Maximize2,
  Minimize2,
  Moon,
  PanelRight,
  Pause,
  Play,
  RotateCcw,
  Scan,
  Scissors,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import {
  VisualizerHostController,
  type VisualizerEvent,
  type VisualizerPluginId,
} from '@socrates/visualizers-sdk';
import type { CoreRpcClientLike } from '../lib/core-client';
import { CodeLabPanel } from './CodeLabPanel';

export interface VisualizerFrameProps {
  id?: string;
  kind: VisualizerPluginId;
  title: string;
  mimeType: string;
  payloadBase64: string;
  theme?: 'light' | 'dark';
  coreClient?: CoreRpcClientLike;
  courseId?: string;
  forceLabelsHidden?: boolean;
}

interface DiscoveredPart {
  id: string;
  label: string;
  color?: string;
  description?: string;
  interior?: boolean;
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  } catch {
    return new TextEncoder().encode(b64).buffer as ArrayBuffer;
  }
}

function parseStepCount(kind: VisualizerPluginId, payloadBase64: string): number {
  if (kind !== 'step-diagram') return 0;
  try {
    const binary = atob(payloadBase64);
    const parsed = JSON.parse(binary) as { steps?: unknown[] };
    return Array.isArray(parsed.steps) ? parsed.steps.length : 0;
  } catch {
    return 0;
  }
}

export const VisualizerFrame: React.FC<VisualizerFrameProps> = ({
  kind,
  title,
  mimeType,
  payloadBase64,
  theme = 'light',
  coreClient,
  courseId,
  forceLabelsHidden = false,
}) => {
  if (kind === 'code-lab') {
    return (
      <CodeLabPanel
        title={title}
        payloadBase64={payloadBase64}
        coreClient={coreClient}
        courseId={courseId}
        theme={theme}
      />
    );
  }

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const hostRef = useRef<VisualizerHostController | null>(null);

  const [expanded, setExpanded] = useState(false);
  const [partsDrawerOpen, setPartsDrawerOpen] = useState(true);
  const [parts, setParts] = useState<DiscoveredPart[]>([]);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [isolatedPartId, setIsolatedPartId] = useState<string | null>(null);

  const [labelsVisible, setLabelsVisible] = useState(true);
  const [explodeFactor, setExplodeFactor] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [activePart, setActivePart] = useState<string | null>(null);

  // 3D / CAD studio controls
  const [sliceEnabled, setSliceEnabled] = useState(false);
  const [sliceAxis, setSliceAxis] = useState<'x' | 'y' | 'z'>('z');
  const [slicePosition, setSlicePosition] = useState(0);
  const [animPlaying, setAnimPlaying] = useState(true);
  const [animPhase, setAnimPhase] = useState(0);
  const [renderMode, setRenderMode] = useState<'studio' | 'xray' | 'wireframe'>('studio');
  const [backdrop, setBackdrop] = useState<'dark' | 'light'>('dark');

  // Inline 2D diagram zoom (layered-svg / step-diagram)
  const [svgZoom, setSvgZoom] = useState(1);

  const stepCount = useMemo(
    () => parseStepCount(kind, payloadBase64),
    [kind, payloadBase64],
  );

  // Escape key closes the floating in-app overlay window cleanly
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setExpanded(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const host = new VisualizerHostController({
      iframe,
      plugin: kind,
      theme: kind === 'three-cad' ? 'dark' : theme,
    });
    hostRef.current = host;

    host.onEvent((event: VisualizerEvent) => {
      if (event.type === 'viz.ready') {
        setParts(event.parts ?? []);
      } else if (event.type === 'viz.partClick') {
        setActivePart(event.label || event.partId);
        setSelectedPartId(event.partId);
      } else if (event.type === 'viz.partHover') {
        setActivePart(event.partId ? event.label ?? event.partId : null);
      } else if (event.type === 'viz.stateChanged') {
        if (typeof event.labelsVisible === 'boolean') {
          setLabelsVisible(event.labelsVisible);
        }
        if (typeof event.explodeFactor === 'number') {
          setExplodeFactor(event.explodeFactor);
        }
        if (typeof event.stepIndex === 'number') {
          setStepIndex(event.stepIndex);
        }
        if (event.renderMode) {
          setRenderMode(event.renderMode);
        }
        if (event.backdrop) {
          setBackdrop(event.backdrop);
        }
        if (event.isolatedPartId !== undefined) {
          setIsolatedPartId(event.isolatedPartId);
        }
      }
    });

    const bytes = base64ToArrayBuffer(payloadBase64);
    host.load({ bytes, mimeType });
    if (forceLabelsHidden) {
      host.toggleLabels(false);
    }

    return () => {
      host.dispose();
      hostRef.current = null;
    };
  }, [kind, mimeType, payloadBase64, theme]);

  useEffect(() => {
    if (forceLabelsHidden) {
      setLabelsVisible(false);
      hostRef.current?.toggleLabels(false);
    } else {
      setLabelsVisible(true);
      hostRef.current?.toggleLabels(true);
    }
  }, [forceLabelsHidden]);

  const effectiveLabelsVisible = forceLabelsHidden ? false : labelsVisible;
  const is3D = kind === 'three-cad';
  const is2D = kind === 'layered-svg' || kind === 'step-diagram';
  const darkChrome = is3D && (expanded || backdrop === 'dark');

  const clampZoom = (value: number): number =>
    Math.min(4, Math.max(0.25, Math.round(value * 100) / 100));
  const handleZoomOut = (): void => setSvgZoom((z) => clampZoom(z - 0.25));
  const handleZoomIn = (): void => setSvgZoom((z) => clampZoom(z + 0.25));
  const handleZoomReset = (): void => setSvgZoom(1);

  const handleToggleLabels = (): void => {
    if (forceLabelsHidden) return;
    const next = !labelsVisible;
    setLabelsVisible(next);
    hostRef.current?.toggleLabels(next);
  };

  const handleExplodeChange = (val: number): void => {
    setExplodeFactor(val);
    hostRef.current?.explode(val);
  };

  const handleStepChange = (nextIndex: number): void => {
    const clamped = Math.max(0, Math.min(Math.max(0, stepCount - 1), nextIndex));
    setStepIndex(clamped);
    hostRef.current?.setStep(clamped);
  };

  const handleSliceUpdate = (
    nextEnabled: boolean,
    nextAxis: 'x' | 'y' | 'z',
    nextPos: number,
  ): void => {
    setSliceEnabled(nextEnabled);
    setSliceAxis(nextAxis);
    setSlicePosition(nextPos);
    hostRef.current?.setSlicePlane(nextAxis, nextPos, nextEnabled);
  };

  const handleAnimToggle = (): void => {
    const next = !animPlaying;
    setAnimPlaying(next);
    hostRef.current?.setAnimationPhase(animPhase, next);
  };

  const handleAnimPhaseChange = (nextPhase: number): void => {
    setAnimPhase(nextPhase);
    hostRef.current?.setAnimationPhase(nextPhase, animPlaying);
  };

  const handleCameraPreset = (preset: 'default' | 'iso' | 'front' | 'back' | 'side' | 'top'): void => {
    hostRef.current?.focusCamera(undefined, preset);
  };

  const handleRenderModeChange = (mode: 'studio' | 'xray' | 'wireframe'): void => {
    setRenderMode(mode);
    hostRef.current?.setRenderMode(mode);
  };

  const handleBackdropToggle = (): void => {
    const next = backdrop === 'dark' ? 'light' : 'dark';
    setBackdrop(next);
    hostRef.current?.setBackdrop(next);
  };

  const handleSelectPartFromDrawer = (part: DiscoveredPart): void => {
    setSelectedPartId(part.id);
    setActivePart(part.label);
    hostRef.current?.highlightPart(part.id, '#38bdf8', true);
    hostRef.current?.focusCamera(part.id);
  };

  const handleToggleIsolate = (partId: string): void => {
    const next = isolatedPartId === partId ? null : partId;
    setIsolatedPartId(next);
    hostRef.current?.isolatePart(next);
  };

  const selectedPartObj = useMemo(
    () => parts.find((p) => p.id === selectedPartId) ?? null,
    [parts, selectedPartId],
  );

  const kindBadge =
    kind === 'layered-svg'
      ? 'Layered SVG'
      : is3D
        ? '3D WebGL PBR'
        : 'Step Diagram';

  return (
    <>
      {/* Dimmed blurred backdrop when expanded as an in-app overlay window */}
      {expanded && (
        <div
          aria-hidden="true"
          onClick={() => setExpanded(false)}
          className="fixed inset-0 z-40 bg-black/65 backdrop-blur-md transition-opacity"
        />
      )}

      {/* Placeholder keeps document scroll position stable while expanded */}
      {expanded && (
        <div
          aria-hidden="true"
          className={`my-5 rounded-2xl border border-dashed border-black/15 bg-black/[0.02] ${
            is3D ? 'h-[540px]' : 'h-[380px]'
          }`}
        />
      )}

      {/* Single persistent container promoted smoothly between inline card and floating overlay window */}
      <div
        role={expanded ? 'dialog' : undefined}
        aria-modal={expanded ? true : undefined}
        aria-label={expanded ? `${title} — Expanded Studio View` : undefined}
        className={
          expanded
            ? `fixed inset-4 sm:inset-6 lg:inset-8 z-50 flex flex-col rounded-3xl overflow-hidden shadow-[0_32px_96px_rgba(0,0,0,0.72)] ring-1 ${
                darkChrome
                  ? 'bg-[#0A0E17] text-[#F5F7FA] ring-white/15'
                  : 'bg-white text-[#1D1D1F] ring-black/10'
              }`
            : is2D
              ? 'relative my-4 rounded-xl overflow-hidden border border-black/[0.08] bg-transparent'
              : `rounded-2xl overflow-hidden my-5 transition-shadow ${
                  darkChrome
                    ? 'bg-[#0A0E17] text-[#F5F7FA] border border-white/10 shadow-[0_14px_40px_rgba(0,0,0,0.22)]'
                    : 'apple-card'
                }`
        }
      >
        {/* Compact seamless inline bar for 2D diagrams */}
        {is2D && !expanded && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] px-3 py-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              {kind === 'layered-svg' ? (
                <Layers className="h-3 w-3 text-[#0A84FF] shrink-0" />
              ) : (
                <ListOrdered className="h-3 w-3 text-[#0A84FF] shrink-0" />
              )}
              <span className="text-[11px] font-medium text-[#6E6E73] truncate">
                {title}
              </span>
              {activePart && (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#0071E3]/10 px-2 py-0.5 text-[10px] font-medium text-[#0071E3] truncate max-w-[180px]">
                  <Sparkles className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{activePart}</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {kind === 'step-diagram' && (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={stepIndex <= 0}
                    onClick={() => handleStepChange(stepIndex - 1)}
                    className="rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[10px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] disabled:opacity-40 cursor-pointer"
                  >
                    Prev
                  </button>
                  <span className="px-1 text-[10px] text-[#6E6E73] tabular-nums">
                    {stepCount > 0 ? stepIndex + 1 : 0}/{stepCount}
                  </span>
                  <button
                    type="button"
                    disabled={stepCount === 0 || stepIndex >= stepCount - 1}
                    onClick={() => handleStepChange(stepIndex + 1)}
                    className="rounded-md border border-black/[0.08] bg-white px-2 py-0.5 text-[10px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              )}

              <span className="mr-1 hidden sm:inline text-[10px] text-[#86868B] whitespace-nowrap">
                Scroll or +/- to zoom
              </span>

              <button
                type="button"
                aria-label="Zoom out"
                onClick={handleZoomOut}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-black/[0.08] bg-white text-[12px] leading-none text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
              >
                -
              </button>
              <button
                type="button"
                aria-label="Reset zoom"
                onClick={handleZoomReset}
                className="inline-flex h-6 min-w-[42px] items-center justify-center rounded-md border border-black/[0.08] bg-white px-1.5 text-[10px] tabular-nums text-[#424245] hover:bg-black/[0.03] cursor-pointer"
              >
                {Math.round(svgZoom * 100)}%
              </button>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={handleZoomIn}
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-black/[0.08] bg-white text-[12px] leading-none text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
              >
                +
              </button>

              <button
                type="button"
                disabled={forceLabelsHidden}
                aria-pressed={!effectiveLabelsVisible}
                onClick={handleToggleLabels}
                className="inline-flex items-center gap-1 rounded-md border border-black/[0.08] bg-white px-2 py-1 text-[10px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] disabled:opacity-70 cursor-pointer"
              >
                {effectiveLabelsVisible ? (
                  <EyeOff className="h-2.5 w-2.5" />
                ) : (
                  <Eye className="h-2.5 w-2.5" />
                )}
                <span>
                  {forceLabelsHidden
                    ? 'Labels Stripped (Defense)'
                    : effectiveLabelsVisible
                      ? 'Strip Labels (Self-Test)'
                      : 'Restore Labels (Self-Test)'}
                </span>
              </button>

              <button
                type="button"
                aria-label="Expand fullscreen overlay"
                onClick={() => setExpanded(true)}
                className="inline-flex items-center gap-1 rounded-md bg-[#0A84FF] px-2 py-1 text-[10px] font-semibold text-white hover:bg-[#0071E3] cursor-pointer"
              >
                <Maximize2 className="h-2.5 w-2.5" />
                <span>Fullscreen</span>
              </button>
            </div>
          </div>
        )}

        {/* Top Studio Controls Bar */}
        {!(is2D && !expanded) && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-2.5 shrink-0 ${
            darkChrome
              ? 'border-white/10 bg-[#0F1524]/95'
              : 'border-black/[0.06] bg-[#FBFBFD]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {kind === 'layered-svg' ? (
              <Layers className="h-3.5 w-3.5 text-[#0A84FF] shrink-0" />
            ) : is3D ? (
              <Box className="h-3.5 w-3.5 text-[#38BDF8] shrink-0" />
            ) : (
              <ListOrdered className="h-3.5 w-3.5 text-[#0A84FF] shrink-0" />
            )}
            <span
              className={`text-xs font-semibold truncate ${
                darkChrome ? 'text-white' : 'text-[#1D1D1F]'
              }`}
            >
              {title}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-medium shrink-0 ${
                darkChrome
                  ? 'bg-sky-500/15 text-sky-300 border border-sky-400/20'
                  : 'bg-black/[0.05] text-[#6E6E73]'
              }`}
            >
              {kindBadge}
            </span>
            {activePart && (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium truncate max-w-[200px] ${
                  darkChrome
                    ? 'bg-sky-500/20 text-sky-200'
                    : 'bg-[#0071E3]/10 text-[#0071E3]'
                }`}
              >
                <Sparkles className="h-2.5 w-2.5 shrink-0" />
                <span className="truncate">{activePart}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Render Mode Segmented Control (Studio / X-Ray / Wireframe) */}
            {is3D && (
              <div
                role="group"
                aria-label="3D render mode"
                className={`inline-flex items-center rounded-lg p-0.5 border text-[11px] ${
                  darkChrome
                    ? 'border-white/12 bg-white/[0.04]'
                    : 'border-black/[0.08] bg-white'
                }`}
              >
                {(
                  [
                    { id: 'studio', label: 'Studio', Icon: Sparkles },
                    { id: 'xray', label: 'X-Ray', Icon: Scan },
                    { id: 'wireframe', label: 'Wire', Icon: Grid3x3 },
                  ] as const
                ).map(({ id: modeId, label, Icon }) => (
                  <button
                    key={modeId}
                    type="button"
                    aria-pressed={renderMode === modeId}
                    onClick={() => handleRenderModeChange(modeId)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                      renderMode === modeId
                        ? 'bg-[#0A84FF] text-white shadow-sm'
                        : darkChrome
                          ? 'text-slate-300 hover:text-white'
                          : 'text-[#6E6E73] hover:text-[#1D1D1F]'
                    }`}
                  >
                    <Icon className="h-2.5 w-2.5" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Camera Angle Presets (shown in expanded studio overlay) */}
            {is3D && expanded && (
              <div
                role="group"
                aria-label="Camera angle presets"
                className={`inline-flex items-center gap-0.5 rounded-lg p-0.5 border text-[11px] ${
                  darkChrome
                    ? 'border-white/12 bg-white/[0.04]'
                    : 'border-black/[0.08] bg-white'
                }`}
              >
                <Compass className="h-3 w-3 mx-1 opacity-60" />
                {(['iso', 'front', 'side', 'top'] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => handleCameraPreset(preset)}
                    className={`rounded-md px-2 py-0.5 capitalize font-medium cursor-pointer transition-colors ${
                      darkChrome
                        ? 'text-slate-300 hover:bg-white/10 hover:text-white'
                        : 'text-[#6E6E73] hover:bg-black/[0.05] hover:text-[#1D1D1F]'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            )}

            {/* Inline 2D zoom controls (expanded mode) */}
            {is2D && expanded && (
              <div className="inline-flex items-center gap-1">
                <span className="mr-1 hidden sm:inline text-[10px] text-[#86868B] whitespace-nowrap">
                  Scroll or +/- to zoom
                </span>
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={handleZoomOut}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.08] bg-white text-xs text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                >
                  -
                </button>
                <button
                  type="button"
                  aria-label="Reset zoom"
                  onClick={handleZoomReset}
                  className="inline-flex h-7 min-w-[48px] items-center justify-center rounded-lg border border-black/[0.08] bg-white px-2 text-[11px] tabular-nums text-[#424245] hover:bg-black/[0.03] cursor-pointer"
                >
                  {Math.round(svgZoom * 100)}%
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={handleZoomIn}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-black/[0.08] bg-white text-xs text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                >
                  +
                </button>
              </div>
            )}

            {/* Inline sliders when not expanded (expanded puts generous sliders in bottom studio dock) */}
            {!expanded && is3D && (
              <label
                className={`inline-flex items-center gap-1.5 text-[11px] ${
                  darkChrome ? 'text-slate-300' : 'text-[#6E6E73]'
                }`}
              >
                <span>Explode</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={explodeFactor}
                  aria-label="Explode layers"
                  onChange={(e) => handleExplodeChange(Number(e.target.value))}
                  className="w-16 accent-[#0A84FF]"
                />
                {is3D && (
                  <span className="tabular-nums w-7 text-right">
                    {Math.round(explodeFactor * 100)}%
                  </span>
                )}
              </label>
            )}

            {!expanded && is3D && (
              <>
                <div
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 ${
                    darkChrome
                      ? 'border-white/12 bg-white/[0.05]'
                      : 'border-black/[0.08] bg-white'
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={sliceEnabled}
                    onClick={() => handleSliceUpdate(!sliceEnabled, sliceAxis, slicePosition)}
                    className={`inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer ${
                      sliceEnabled
                        ? 'text-[#38BDF8]'
                        : darkChrome
                          ? 'text-slate-300'
                          : 'text-[#6E6E73]'
                    }`}
                  >
                    <Scissors className="h-3 w-3" />
                    <span>Cutaway</span>
                  </button>
                  <select
                    aria-label="Cutaway axis"
                    value={sliceAxis}
                    onChange={(e) =>
                      handleSliceUpdate(
                        sliceEnabled,
                        e.target.value as 'x' | 'y' | 'z',
                        slicePosition,
                      )
                    }
                    className={`bg-transparent text-[11px] font-semibold focus:outline-none ${
                      darkChrome ? 'text-white' : 'text-[#1D1D1F]'
                    }`}
                  >
                    <option value="x" className="text-black">X</option>
                    <option value="y" className="text-black">Y</option>
                    <option value="z" className="text-black">Z</option>
                  </select>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.04}
                    value={slicePosition}
                    aria-label="Cutaway slice position"
                    onChange={(e) =>
                      handleSliceUpdate(sliceEnabled, sliceAxis, Number(e.target.value))
                    }
                    className="w-14 accent-[#0A84FF]"
                  />
                </div>

                <div
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 ${
                    darkChrome
                      ? 'border-white/12 bg-white/[0.05]'
                      : 'border-black/[0.08] bg-white'
                  }`}
                >
                  <button
                    type="button"
                    aria-label={animPlaying ? 'Pause animation' : 'Play animation'}
                    onClick={handleAnimToggle}
                    className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer"
                  >
                    {animPlaying ? (
                      <Pause className="h-3 w-3 text-[#38BDF8]" />
                    ) : (
                      <Play className="h-3 w-3 text-[#38BDF8]" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={animPhase}
                    aria-label="Animation phase"
                    onChange={(e) => handleAnimPhaseChange(Number(e.target.value))}
                    className="w-14 accent-[#0A84FF]"
                  />
                </div>
              </>
            )}

            {kind === 'step-diagram' && (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={stepIndex <= 0}
                  onClick={() => handleStepChange(stepIndex - 1)}
                  className="rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] disabled:opacity-40 cursor-pointer"
                >
                  Prev Step
                </button>
                <span className="px-1.5 text-[11px] text-[#6E6E73] tabular-nums">
                  Step {stepCount > 0 ? stepIndex + 1 : 0} of {stepCount}
                </span>
                <button
                  type="button"
                  disabled={stepCount === 0 || stepIndex >= stepCount - 1}
                  onClick={() => handleStepChange(stepIndex + 1)}
                  className="rounded-lg border border-black/[0.08] bg-white px-2 py-1 text-[11px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] disabled:opacity-40 cursor-pointer"
                >
                  Next Step
                </button>
              </div>
            )}

            {/* Studio Dark / Light Backdrop Toggle */}
            {is3D && (
              <button
                type="button"
                aria-label={backdrop === 'dark' ? 'Switch to clinical light studio' : 'Switch to dark studio'}
                onClick={handleBackdropToggle}
                className={`inline-flex items-center justify-center rounded-lg border p-1.5 transition-colors cursor-pointer ${
                  darkChrome
                    ? 'border-white/12 bg-white/[0.05] text-slate-200 hover:bg-white/10'
                    : 'border-black/[0.08] bg-white text-[#1D1D1F] hover:bg-black/[0.03]'
                }`}
              >
                {backdrop === 'dark' ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
              </button>
            )}

            {/* Reset Camera */}
            {is3D && (
              <button
                type="button"
                onClick={() => handleCameraPreset('default')}
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                  darkChrome
                    ? 'border-white/12 bg-white/[0.05] text-slate-200 hover:bg-white/10'
                    : 'border-black/[0.08] bg-white text-[#1D1D1F] hover:bg-black/[0.03]'
                }`}
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset View</span>
              </button>
            )}

            {/* Strip Labels (Self-Test / Presentation Defense) */}
            <button
              type="button"
              disabled={forceLabelsHidden}
              aria-pressed={!effectiveLabelsVisible}
              onClick={handleToggleLabels}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-70 ${
                !effectiveLabelsVisible
                  ? 'bg-[#0A84FF] text-white'
                  : darkChrome
                    ? 'border border-white/12 bg-white/[0.05] text-slate-200 hover:bg-white/10'
                    : 'border border-black/[0.1] bg-white text-[#1D1D1F] hover:bg-black/[0.03]'
              }`}
            >
              {effectiveLabelsVisible ? (
                <EyeOff className="h-3 w-3" />
              ) : (
                <Eye className="h-3 w-3" />
              )}
              <span>
                {forceLabelsHidden
                  ? 'Labels Stripped (Defense)'
                  : effectiveLabelsVisible
                    ? 'Strip Labels (Self-Test)'
                    : 'Restore Labels (Self-Test)'}
              </span>
            </button>

            {/* Parts Drawer Toggle (in expanded overlay) */}
            {is3D && expanded && parts.length > 0 && (
              <button
                type="button"
                aria-pressed={partsDrawerOpen}
                onClick={() => setPartsDrawerOpen((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition-colors ${
                  partsDrawerOpen
                    ? 'border-sky-400/40 bg-sky-500/20 text-sky-200'
                    : darkChrome
                      ? 'border-white/12 bg-white/[0.05] text-slate-300 hover:bg-white/10'
                      : 'border-black/[0.1] bg-white text-[#1D1D1F]'
                }`}
              >
                <PanelRight className="h-3 w-3" />
                <span>Structures ({parts.length})</span>
              </button>
            )}

            {/* In-App Floating Fullscreen Overlay Toggle */}
            <button
              type="button"
              aria-label={expanded ? 'Exit expanded overlay' : 'Expand fullscreen overlay'}
              onClick={() => setExpanded((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                expanded
                  ? 'bg-white/12 text-white hover:bg-white/20 border border-white/15'
                  : 'bg-[#0A84FF] text-white hover:bg-[#0071E3] shadow-sm'
              }`}
            >
              {expanded ? (
                <>
                  <Minimize2 className="h-3 w-3" />
                  <span>Close</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3 w-3" />
                  <span>Expand</span>
                </>
              )}
            </button>
          </div>
        </div>
        )}

        {/* Main Viewport + Optional Expanded Parts Inspector Drawer */}
        <div
          className={
            expanded
              ? 'flex-1 min-h-0 flex relative'
              : 'relative w-full'
          }
        >
          <iframe
            ref={iframeRef}
            title={title}
            sandbox="allow-scripts"
            style={
              is2D
                ? {
                    transform: `scale(${svgZoom})`,
                    transformOrigin: 'center center',
                  }
                : undefined
            }
            className={
              expanded
                ? `flex-1 w-full h-full border-0 block ${
                    is2D ? 'bg-transparent' : 'bg-transparent'
                  }`
                : `w-full border-0 block ${
                    is3D
                      ? 'h-[500px] bg-[#0A0E17]'
                      : 'h-[340px] bg-transparent'
                  }`
            }
          />

          {/* Expanded Floating Studio Structure / Parts Inspector Drawer */}
          {is3D && expanded && partsDrawerOpen && parts.length > 0 && (
            <aside
              aria-label="3D Structures Inspector"
              className={`w-72 shrink-0 border-l overflow-y-auto p-3.5 flex flex-col gap-3 ${
                darkChrome
                  ? 'border-white/10 bg-[#0D1322]/95 text-slate-100'
                  : 'border-black/[0.08] bg-[#FBFBFD] text-[#1D1D1F]'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider opacity-65">
                  Structures ({parts.length})
                </span>
                {isolatedPartId && (
                  <button
                    type="button"
                    onClick={() => handleToggleIsolate(isolatedPartId)}
                    className="inline-flex items-center gap-1 rounded-md bg-sky-500/20 px-2 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/30 cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" />
                    <span>Show All</span>
                  </button>
                )}
              </div>

              <div className="space-y-1">
                {parts.map((part) => {
                  const isSelected = selectedPartId === part.id;
                  const isIso = isolatedPartId === part.id;
                  return (
                    <div
                      key={part.id}
                      className={`group rounded-xl border p-2 transition-colors ${
                        isSelected
                          ? darkChrome
                            ? 'border-sky-400/50 bg-sky-500/15'
                            : 'border-[#0071E3]/40 bg-[#0071E3]/8'
                          : darkChrome
                            ? 'border-white/[0.06] bg-white/[0.02] hover:bg-white/[0.06]'
                            : 'border-black/[0.06] bg-white hover:bg-black/[0.03]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => handleSelectPartFromDrawer(part)}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0 ring-1 ring-white/30"
                            style={{ backgroundColor: part.color || '#38bdf8' }}
                          />
                          <span className="text-xs font-medium truncate">
                            {part.label}
                          </span>
                        </button>
                        <button
                          type="button"
                          title={isIso ? 'Show all structures' : 'Isolate structure'}
                          onClick={() => handleToggleIsolate(part.id)}
                          className={`rounded-md p-1 text-[10px] cursor-pointer transition-colors ${
                            isIso
                              ? 'bg-[#0A84FF] text-white'
                              : 'opacity-50 hover:opacity-100 hover:bg-white/10'
                          }`}
                        >
                          <Focus className="h-3 w-3" />
                        </button>
                      </div>
                      {part.interior && (
                        <span className="mt-1 inline-block rounded px-1.5 py-0.2 text-[9px] font-semibold uppercase tracking-wide bg-amber-500/15 text-amber-300">
                          Internal · Use Cutaway / X-Ray
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {selectedPartObj?.description && (
                <div
                  className={`mt-auto rounded-xl border p-3 space-y-1.5 ${
                    darkChrome
                      ? 'border-white/10 bg-white/[0.04]'
                      : 'border-black/[0.08] bg-white'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: selectedPartObj.color || '#38bdf8' }}
                    />
                    <span>{selectedPartObj.label}</span>
                  </div>
                  <p className="text-[11px] leading-relaxed opacity-80">
                    {selectedPartObj.description}
                  </p>
                </div>
              )}
            </aside>
          )}
        </div>

        {/* Expanded Bottom Studio Control Dock (generous sliders for Explode, Cutaway, Animation) */}
        {is3D && expanded && (
          <div
            className={`flex flex-wrap items-center justify-between gap-4 border-t px-5 py-3 shrink-0 ${
              darkChrome
                ? 'border-white/10 bg-[#0F1524]/95 text-slate-200'
                : 'border-black/[0.08] bg-[#FBFBFD] text-[#1D1D1F]'
            }`}
          >
            {/* Animation Play/Pause + Scrubber */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                aria-label={animPlaying ? 'Pause animation' : 'Play animation'}
                onClick={handleAnimToggle}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0A84FF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0071E3] cursor-pointer"
              >
                {animPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                <span>{animPlaying ? 'Pause' : 'Play'}</span>
              </button>
              <label className="flex items-center gap-2 text-xs">
                <span className="opacity-70">Cycle</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={animPhase}
                  aria-label="Animation phase"
                  onChange={(e) => handleAnimPhaseChange(Number(e.target.value))}
                  className="w-28 accent-[#0A84FF]"
                />
              </label>
            </div>

            {/* Explode Assembly Slider */}
            <label className="flex items-center gap-2.5 text-xs">
              <span className="font-medium opacity-80">Explode</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={explodeFactor}
                aria-label="Explode layers"
                onChange={(e) => handleExplodeChange(Number(e.target.value))}
                className="w-32 accent-[#0A84FF]"
              />
              <span className="tabular-nums w-9 text-right font-semibold">
                {Math.round(explodeFactor * 100)}%
              </span>
            </label>

            {/* Real-Time GPU Cutaway Slicing Plane */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                aria-pressed={sliceEnabled}
                onClick={() => handleSliceUpdate(!sliceEnabled, sliceAxis, slicePosition)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer transition-colors ${
                  sliceEnabled
                    ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                    : darkChrome
                      ? 'border-white/12 bg-white/[0.05] text-slate-300 hover:bg-white/10'
                      : 'border-black/[0.1] bg-white text-[#1D1D1F]'
                }`}
              >
                <Scissors className="h-3.5 w-3.5" />
                <span>Cutaway {sliceEnabled ? 'ON' : 'OFF'}</span>
              </button>
              <select
                aria-label="Cutaway axis"
                value={sliceAxis}
                onChange={(e) =>
                  handleSliceUpdate(
                    sliceEnabled,
                    e.target.value as 'x' | 'y' | 'z',
                    slicePosition,
                  )
                }
                className={`rounded-lg border px-2 py-1 text-xs font-semibold focus:outline-none ${
                  darkChrome
                    ? 'border-white/12 bg-white/[0.06] text-white'
                    : 'border-black/[0.1] bg-white text-[#1D1D1F]'
                }`}
              >
                <option value="x" className="text-black">X-Axis</option>
                <option value="y" className="text-black">Y-Axis</option>
                <option value="z" className="text-black">Z-Axis</option>
              </select>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.02}
                value={slicePosition}
                aria-label="Cutaway slice position"
                onChange={(e) =>
                  handleSliceUpdate(sliceEnabled, sliceAxis, Number(e.target.value))
                }
                className="w-32 accent-[#0A84FF]"
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
};
