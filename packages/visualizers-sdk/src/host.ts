/**
 * @socrates/visualizers-sdk — typed host controller for sandboxed visualizers.
 *
 * Mounts a `layered-svg` or `step-diagram` plugin into an `HTMLIFrameElement`
 * using a fresh per-mount 128-bit nonce CSP, a `sandbox="allow-scripts"`
 * attribute, and a dedicated `MessageChannel` so `viz.load` can transfer
 * `ArrayBuffer`s zero-copy.
 */
import type { VisualizerHostToPlugin, VisualizerPluginToHost } from '@socrates/contracts';
import { generateCspNonce, IFRAME_SANDBOX_ATTR } from './nonce-csp.js';
import { CODE_LAB_PLUGIN_ID, createCodeLabSrcdoc } from './plugins/code-lab.js';
import {
  createInteractiveSchemaSrcdoc,
  INTERACTIVE_SCHEMA_PLUGIN_ID,
} from './plugins/interactive-schema.js';
import { createLayeredSvgSrcdoc, LAYERED_SVG_PLUGIN_ID } from './plugins/layered-svg.js';
import { createStepDiagramSrcdoc, STEP_DIAGRAM_PLUGIN_ID } from './plugins/step-diagram.js';
import { createThreeCadSrcdoc, THREE_CAD_PLUGIN_ID } from './plugins/three-cad-viewer.js';

export type VisualizerPluginId =
  | typeof LAYERED_SVG_PLUGIN_ID
  | typeof STEP_DIAGRAM_PLUGIN_ID
  | typeof THREE_CAD_PLUGIN_ID
  | typeof CODE_LAB_PLUGIN_ID
  | typeof INTERACTIVE_SCHEMA_PLUGIN_ID;

export type VisualizerTheme = 'light' | 'dark';

/** Discriminated union of every plugin -> host event, keyed by `type`. */
export type VisualizerEvent = {
  [K in keyof VisualizerPluginToHost]: { type: K } & VisualizerPluginToHost[K];
}[keyof VisualizerPluginToHost];

export type VisualizerEventHandler = (event: VisualizerEvent) => void;

export interface VisualizerLoadPayload {
  mimeType?: string;
  bytes: ArrayBuffer | string;
  metadata?: Record<string, unknown>;
}

export interface VisualizerHostOptions {
  iframe: HTMLIFrameElement;
  plugin: VisualizerPluginId;
  theme?: VisualizerTheme;
  /**
   * Optional isolated protocol URL (e.g. `socrates-viz://mount/...`) served by
   * Electron Main with its own per-mount 128-bit nonce CSP header so strict
   * parent `script-src 'self'` CSP never blocks the sandboxed iframe script.
   */
  iframeSrc?: string;
}

function toArrayBuffer(bytes: ArrayBuffer | string): ArrayBuffer {
  if (typeof bytes === 'string') {
    return new TextEncoder().encode(bytes).buffer as ArrayBuffer;
  }
  return bytes;
}

/**
 * Mounts and drives a single sandboxed visualizer iframe.
 *
 * The host never opens the plugin's document directly; all RPC flows through a
 * dedicated `MessageChannel` (with a `window.postMessage` fallback inside the
 * plugin), and `dispose()` must always `port.close()` + clear `srcdoc`.
 */
export class VisualizerHostController {
  private readonly iframe: HTMLIFrameElement;
  private readonly plugin: VisualizerPluginId;
  private readonly theme: VisualizerTheme;
  private readonly iframeSrc?: string;
  private port: MessagePort | null = null;
  private eventHandler: VisualizerEventHandler | null = null;
  private loadListener: (() => void) | null = null;
  private pendingMessages: Array<{ message: unknown; transfer?: Transferable[] }> = [];
  private disposed = false;

  constructor(options: VisualizerHostOptions) {
    this.iframe = options.iframe;
    this.plugin = options.plugin;
    this.theme = options.theme ?? 'light';
    this.iframeSrc = options.iframeSrc;
    this.mount();
  }

  private defaultMimeType(): string {
    if (
      this.plugin === STEP_DIAGRAM_PLUGIN_ID ||
      this.plugin === THREE_CAD_PLUGIN_ID ||
      this.plugin === CODE_LAB_PLUGIN_ID ||
      this.plugin === INTERACTIVE_SCHEMA_PLUGIN_ID
    ) {
      return 'application/json';
    }
    return 'image/svg+xml';
  }

  private buildSrcdoc(nonce: string): string {
    if (this.plugin === LAYERED_SVG_PLUGIN_ID) {
      return createLayeredSvgSrcdoc(nonce, this.theme);
    }
    if (this.plugin === STEP_DIAGRAM_PLUGIN_ID) {
      return createStepDiagramSrcdoc(nonce, this.theme);
    }
    if (this.plugin === THREE_CAD_PLUGIN_ID) {
      return createThreeCadSrcdoc(nonce, this.theme);
    }
    if (this.plugin === CODE_LAB_PLUGIN_ID) {
      return createCodeLabSrcdoc(nonce, this.theme);
    }
    if (this.plugin === INTERACTIVE_SCHEMA_PLUGIN_ID) {
      return createInteractiveSchemaSrcdoc(nonce, this.theme);
    }
    throw new Error(`Unknown visualizer plugin: ${String(this.plugin)}`);
  }

  private mount(): void {
    this.iframe.setAttribute('sandbox', IFRAME_SANDBOX_ATTR);
    this.loadListener = () => this.onLoad();
    this.iframe.addEventListener('load', this.loadListener);
    if (this.iframeSrc) {
      this.iframe.removeAttribute('srcdoc');
      this.iframe.src = this.iframeSrc;
    } else {
      const nonce = generateCspNonce();
      this.iframe.srcdoc = this.buildSrcdoc(nonce);
    }
  }

  private onLoad(): void {
    if (this.disposed) return;
    const channel = new MessageChannel();
    this.port = channel.port1;
    this.port.onmessage = (event: MessageEvent) => {
      const data = event.data;
      if (data && typeof data === 'object' && typeof data.type === 'string') {
        this.eventHandler?.(data as VisualizerEvent);
      }
    };
    this.port.start?.();
    const targetWindow = this.iframe.contentWindow;
    if (targetWindow) {
      targetWindow.postMessage({ type: 'viz.init' }, '*', [channel.port2]);
      const queued = this.pendingMessages;
      this.pendingMessages = [];
      for (const item of queued) {
        if (item.transfer && item.transfer.length > 0) {
          this.port.postMessage(item.message, item.transfer);
        } else {
          this.port.postMessage(item.message);
        }
      }
    } else {
      channel.port2.close();
    }
  }

  private post(message: unknown, transfer?: Transferable[]): void {
    if (this.disposed) {
      return;
    }
    if (!this.port) {
      this.pendingMessages.push({ message, transfer });
      return;
    }
    if (transfer && transfer.length > 0) {
      this.port.postMessage(message, transfer);
    } else {
      this.port.postMessage(message);
    }
  }

  /** Load the plugin payload, transferring `ArrayBuffer` bytes zero-copy. */
  load(payload: VisualizerLoadPayload): void {
    const bytes = toArrayBuffer(payload.bytes);
    this.post(
      {
        type: 'viz.load',
        mimeType: payload.mimeType ?? this.defaultMimeType(),
        bytes,
        metadata: payload.metadata ?? {},
        theme: this.theme,
      },
      [bytes],
    );
  }

  toggleLabels(visible: boolean, partIds?: string[]): void {
    this.post({ type: 'viz.toggleLabels', visible, partIds });
  }

  highlightPart(partId: string, color?: string, pulse?: boolean): void {
    this.post({ type: 'viz.highlightPart', partId, color, pulse });
  }

  explode(factor: number): void {
    this.post({ type: 'viz.explode', factor });
  }

  setStep(stepIndex: number): void {
    this.post({ type: 'viz.setStep', stepIndex });
  }

  setSlicePlane(axis: 'x' | 'y' | 'z', position: number, enabled: boolean): void {
    this.post({ type: 'viz.setSlicePlane', axis, position, enabled });
  }

  setAnimationPhase(phase: number, playing: boolean): void {
    this.post({ type: 'viz.setAnimationPhase', phase, playing });
  }

  focusCamera(targetPartId?: string, preset?: string): void {
    this.post({ type: 'viz.focusCamera', targetPartId, preset });
  }

  setRenderMode(mode: 'studio' | 'xray' | 'wireframe'): void {
    this.post({ type: 'viz.setRenderMode', mode });
  }

  setBackdrop(theme: 'dark' | 'light'): void {
    this.post({ type: 'viz.setBackdrop', theme });
  }

  isolatePart(partId: string | null): void {
    this.post({ type: 'viz.isolatePart', partId });
  }

  snapshot(width = 800, height = 600): void {
    this.post({ type: 'viz.snapshot', width, height });
  }

  runCode(payload: VisualizerHostToPlugin['code.run']): void {
    this.post({ type: 'code.run', ...payload });
  }

  onEvent(handler: VisualizerEventHandler): void {
    this.eventHandler = handler;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.loadListener) {
      this.iframe.removeEventListener('load', this.loadListener);
      this.loadListener = null;
    }
    if (this.port) {
      this.port.close();
      this.port = null;
    }
    if (this.iframeSrc) {
      this.iframe.src = 'about:blank';
    } else {
      this.iframe.srcdoc = '';
    }
  }
}
