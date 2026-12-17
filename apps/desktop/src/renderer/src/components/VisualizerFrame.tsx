import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Layers, ListOrdered, Sparkles } from 'lucide-react';
import {
  VisualizerHostController,
  type VisualizerEvent,
  type VisualizerPluginId,
} from '@socrates/visualizers-sdk';

export interface VisualizerFrameProps {
  id?: string;
  kind: VisualizerPluginId;
  title: string;
  mimeType: string;
  payloadBase64: string;
  theme?: 'light' | 'dark';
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
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const hostRef = useRef<VisualizerHostController | null>(null);

  const [labelsVisible, setLabelsVisible] = useState(true);
  const [explodeFactor, setExplodeFactor] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [activePart, setActivePart] = useState<string | null>(null);

  const stepCount = useMemo(
    () => parseStepCount(kind, payloadBase64),
    [kind, payloadBase64],
  );

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const host = new VisualizerHostController({
      iframe,
      plugin: kind,
      theme,
    });
    hostRef.current = host;

    host.onEvent((event: VisualizerEvent) => {
      if (event.type === 'viz.partClick') {
        setActivePart(event.label || event.partId);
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
      }
    });

    const bytes = base64ToArrayBuffer(payloadBase64);
    host.load({ bytes, mimeType });

    return () => {
      host.dispose();
      hostRef.current = null;
    };
  }, [kind, mimeType, payloadBase64, theme]);

  const handleToggleLabels = (): void => {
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

  return (
    <div className="apple-card rounded-2xl overflow-hidden my-5">
      {/* Minimal Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/[0.06] bg-[#FBFBFD] px-4 py-2.5">
        <div className="flex items-center gap-2 min-w-0">
          {kind === 'layered-svg' ? (
            <Layers className="h-3.5 w-3.5 text-[#0071E3] shrink-0" />
          ) : (
            <ListOrdered className="h-3.5 w-3.5 text-[#0071E3] shrink-0" />
          )}
          <span className="text-xs font-semibold text-[#1D1D1F] truncate">{title}</span>
          <span className="rounded-full bg-black/[0.05] px-2 py-0.5 text-[10px] font-medium text-[#6E6E73] shrink-0">
            {kind === 'layered-svg' ? 'Layered SVG' : 'Step Diagram'}
          </span>
          {activePart && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#0071E3]/10 px-2 py-0.5 text-[11px] font-medium text-[#0071E3]">
              <Sparkles className="h-2.5 w-2.5" />
              <span>{activePart}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {kind === 'layered-svg' && (
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#6E6E73]">
              <span>Explode</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={explodeFactor}
                aria-label="Explode layers"
                onChange={(e) => handleExplodeChange(Number(e.target.value))}
                className="w-20 accent-[#0071E3]"
              />
            </label>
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

          <button
            type="button"
            aria-pressed={!labelsVisible}
            onClick={handleToggleLabels}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              !labelsVisible
                ? 'bg-[#0071E3] text-white'
                : 'border border-black/[0.1] bg-white text-[#1D1D1F] hover:bg-black/[0.03]'
            }`}
          >
            {labelsVisible ? (
              <EyeOff className="h-3 w-3" />
            ) : (
              <Eye className="h-3 w-3" />
            )}
            <span>{labelsVisible ? 'Strip Labels (Self-Test)' : 'Restore Labels (Self-Test)'}</span>
          </button>
        </div>
      </div>

      {/* Sandboxed Nonce-CSP Iframe */}
      <iframe
        ref={iframeRef}
        title={title}
        sandbox="allow-scripts"
        className="w-full h-[340px] border-0 bg-white block"
      />
    </div>
  );
};
