/**
 * Carbon #10: Killable Electron `WebContentsView` host for heavy 3D/CAD/WASM
 * visualizers (`three-cad` and `code-lab`).
 *
 * Uses strict dependency injection (`WebContentsViewFactory`,
 * `MessageChannelFactory`, `ParentViewContainerLike`) so the exact same
 * lifecycle & GPU-recovery logic runs inside real Electron Main AND in
 * deterministic headless Vitest unit tests.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createCodeLabSrcdoc,
  createThreeCadSrcdoc,
  generateCspNonce,
} from '@socrates/visualizers-sdk';

export const VIZ_SANDBOX_PARTITION = 'viz-sandbox';

const CURRENT_DIR =
  typeof __dirname === 'string' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_VIZ_PRELOAD_PATH = path.join(CURRENT_DIR, '../preload/viz-sandbox.cjs');

export type Visualizer3dPlugin = 'three-cad' | 'code-lab';
export type Visualizer3dTheme = 'light' | 'dark';

export interface BoundsRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MessagePortMainLike {
  close(): void;
  start?(): void;
  postMessage?(message: unknown, transfer?: unknown[]): void;
}

export interface MessageChannelPair {
  port1: MessagePortMainLike;
  port2: MessagePortMainLike;
}

export type MessageChannelFactory = () => MessageChannelPair;

export interface NavigationEventLike {
  preventDefault(): void;
}

export interface SessionLike {
  setPermissionRequestHandler(
    handler:
      | ((
          webContents: unknown,
          permission: string,
          callback: (permissionGranted: boolean) => void,
        ) => void)
      | null,
  ): void;
  setPermissionCheckHandler(handler: (() => boolean) | null): void;
}

export interface WebContentsLike {
  loadURL(url: string): Promise<void> | void;
  postMessage(channel: string, message: unknown, transfer?: unknown[]): void;
  close(): void;
  isDestroyed?(): boolean;
  setWindowOpenHandler?(handler: () => { action: 'deny' | 'allow' }): void;
  on?(event: string, listener: (event: NavigationEventLike, ...args: unknown[]) => void): unknown;
}

export interface WebContentsViewLike {
  readonly webContents: WebContentsLike;
  setBounds(bounds: BoundsRect): void;
  setBackgroundColor?(color: string): void;
}

export interface ParentViewContainerLike {
  addChildView(view: WebContentsViewLike): void;
  removeChildView(view: WebContentsViewLike): void;
}

export interface WebContentsViewFactoryOptions {
  webPreferences: {
    contextIsolation: true;
    nodeIntegration: false;
    sandbox: true;
    webSecurity: true;
    partition: string;
    preload: string;
  };
}

export type WebContentsViewFactory = (
  options: WebContentsViewFactoryOptions,
) => WebContentsViewLike;

export interface MountVisualizerViewOptions {
  id: string;
  plugin: Visualizer3dPlugin;
  theme?: Visualizer3dTheme;
  bounds: BoundsRect;
  hostSender?: WebContentsLike;
}

export interface MountedVisualizerViewHandle {
  id: string;
  plugin: Visualizer3dPlugin;
  theme: Visualizer3dTheme;
  bounds: BoundsRect;
  nonce: string;
  srcdoc: string;
  port1: MessagePortMainLike;
}

export interface VisualizerViewRecoveryStats {
  activeCount: number;
  activeIds: string[];
  gpuRecoveryCount: number;
  recoveredViewsCount: number;
  lastGpuRecoveryAt: string | null;
  lastGpuGoneReason: string | null;
}

export interface GpuProcessGoneDetails {
  type: string;
  reason: string;
}

export interface GpuRecoveryResult {
  handled: boolean;
  recoveredCount: number;
  recoveredIds: string[];
}

export interface VisualizerViewManagerOptions {
  viewFactory: WebContentsViewFactory;
  messageChannelFactory: MessageChannelFactory;
  parentContainer?: ParentViewContainerLike | null;
  nonceGenerator?: () => string;
  sessionFromPartition?: (partition: string) => SessionLike;
  partition?: string;
  preloadPath?: string;
}

interface ActiveViewRecord {
  id: string;
  plugin: Visualizer3dPlugin;
  theme: Visualizer3dTheme;
  bounds: BoundsRect;
  hostSender?: WebContentsLike;
  view: WebContentsViewLike;
  port1: MessagePortMainLike;
  port2: MessagePortMainLike;
  disposed: boolean;
}

function normalizeBounds(bounds: BoundsRect): BoundsRect {
  const x = Number.isFinite(bounds.x) ? Math.round(bounds.x) : 0;
  const y = Number.isFinite(bounds.y) ? Math.round(bounds.y) : 0;
  const width = Number.isFinite(bounds.width) ? Math.max(0, Math.round(bounds.width)) : 0;
  const height = Number.isFinite(bounds.height) ? Math.max(0, Math.round(bounds.height)) : 0;
  return { x, y, width, height };
}

function buildPluginSrcdoc(
  plugin: Visualizer3dPlugin,
  nonce: string,
  theme: Visualizer3dTheme,
): string {
  if (plugin === 'three-cad') {
    return createThreeCadSrcdoc(nonce, theme);
  }
  if (plugin === 'code-lab') {
    return createCodeLabSrcdoc(nonce, theme);
  }
  throw new Error(`Unsupported 3D/WASM visualizer plugin: ${String(plugin)}`);
}

export class VisualizerViewManager {
  private readonly viewFactory: WebContentsViewFactory;
  private readonly messageChannelFactory: MessageChannelFactory;
  private readonly nonceGenerator: () => string;
  private readonly partition: string;
  private readonly preloadPath: string;
  private parentContainer: ParentViewContainerLike | null;

  private readonly activeViews = new Map<string, ActiveViewRecord>();
  private gpuRecoveryCount = 0;
  private recoveredViewsCount = 0;
  private lastGpuRecoveryAt: string | null = null;
  private lastGpuGoneReason: string | null = null;

  constructor(options: VisualizerViewManagerOptions) {
    this.viewFactory = options.viewFactory;
    this.messageChannelFactory = options.messageChannelFactory;
    this.parentContainer = options.parentContainer ?? null;
    this.nonceGenerator = options.nonceGenerator ?? generateCspNonce;
    this.partition = options.partition ?? VIZ_SANDBOX_PARTITION;
    this.preloadPath = options.preloadPath ?? DEFAULT_VIZ_PRELOAD_PATH;

    if (this.partition.startsWith('persist:')) {
      throw new Error(
        `Visualizer sandbox partition must be ephemeral (non-persistent): ${this.partition}`,
      );
    }

    // HIGH-05: Lock down the isolated ephemeral viz-sandbox session partition
    if (options.sessionFromPartition) {
      const vizSession = options.sessionFromPartition(this.partition);
      vizSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
      vizSession.setPermissionCheckHandler(() => false);
    }
  }

  setParentContainer(parentContainer: ParentViewContainerLike | null): void {
    this.parentContainer = parentContainer;
  }

  hasView(id: string): boolean {
    return this.activeViews.has(id);
  }

  mountView(options: MountVisualizerViewOptions): MountedVisualizerViewHandle {
    const id = options.id.trim();
    if (!id) {
      throw new Error('Visualizer view id must be a non-empty string.');
    }

    // Re-mounting with an existing id must cleanly dispose the previous view first
    if (this.activeViews.has(id)) {
      this.unmountView(id);
    }

    const theme: Visualizer3dTheme = options.theme ?? 'dark';
    const bounds = normalizeBounds(options.bounds);
    const nonce = this.nonceGenerator();
    const srcdoc = buildPluginSrcdoc(options.plugin, nonce, theme);

    const { port1, port2 } = this.messageChannelFactory();
    const view = this.viewFactory({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        partition: this.partition,
        preload: this.preloadPath,
      },
    });

    // HIGH-05: Immediately deny popups, navigations, and redirects on visualizer WebContentsView
    view.webContents.setWindowOpenHandler?.(() => ({ action: 'deny' }));
    view.webContents.on?.('will-navigate', (event) => {
      event.preventDefault();
    });
    view.webContents.on?.('will-redirect', (event) => {
      event.preventDefault();
    });

    const record: ActiveViewRecord = {
      id,
      plugin: options.plugin,
      theme,
      bounds,
      hostSender: options.hostSender,
      view,
      port1,
      port2,
      disposed: false,
    };

    this.activeViews.set(id, record);

    if (this.parentContainer) {
      this.parentContainer.addChildView(view);
    }
    view.setBounds(bounds);

    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(srcdoc)}`;
    const loadResult = view.webContents.loadURL(dataUrl);

    const deliverChildPort = () => {
      if (record.disposed || view.webContents.isDestroyed?.()) {
        return;
      }
      try {
        view.webContents.postMessage('socrates:viz-port', { id, plugin: options.plugin }, [port2]);
      } catch {
        // View may have been closed concurrently
      }
    };

    if (loadResult && typeof (loadResult as Promise<void>).then === 'function') {
      void (loadResult as Promise<void>).then(deliverChildPort).catch(() => {
        // Swallow load cancellation if unmounted during navigation
      });
    } else {
      deliverChildPort();
    }

    if (options.hostSender && !options.hostSender.isDestroyed?.()) {
      try {
        options.hostSender.postMessage(
          'socrates:viz3d-port',
          { id, plugin: options.plugin },
          [port1],
        );
      } catch {
        // Host renderer may have been destroyed
      }
    }

    return {
      id,
      plugin: options.plugin,
      theme,
      bounds,
      nonce,
      srcdoc,
      port1,
    };
  }

  updateBounds(id: string, bounds: BoundsRect): boolean {
    const record = this.activeViews.get(id);
    if (!record || record.disposed) {
      return false;
    }
    const normalized = normalizeBounds(bounds);
    record.bounds = normalized;
    record.view.setBounds(normalized);
    return true;
  }

  /**
   * Carbon #10: ALWAYS calls `port1.close()`, `port2.close()`, removes the view
   * from the parent container, AND calls `view.webContents.close()`.
   */
  unmountView(id: string): boolean {
    const record = this.activeViews.get(id);
    if (!record) {
      return false;
    }

    this.activeViews.delete(id);
    record.disposed = true;

    try {
      record.port1.close();
    } catch {
      // Ignore already-closed port
    }

    try {
      record.port2.close();
    } catch {
      // Ignore already-closed port
    }

    if (this.parentContainer) {
      try {
        this.parentContainer.removeChildView(record.view);
      } catch {
        // Parent window may already be torn down
      }
    }

    try {
      if (!record.view.webContents.isDestroyed?.()) {
        record.view.webContents.close();
      }
    } catch {
      // Ignore already-closed webContents
    }

    return true;
  }

  /**
   * Carbon #10: When the GPU process crashes (`type === 'gpu'` / `'GPU'`),
   * tear down all corrupted GPU views cleanly (`port.close()` +
   * `webContents.close()`) and re-mount them cleanly.
   */
  handleGpuProcessGone(details: GpuProcessGoneDetails): GpuRecoveryResult {
    if (!details || details.type.toLowerCase() !== 'gpu') {
      return {
        handled: false,
        recoveredCount: 0,
        recoveredIds: [],
      };
    }

    const snapshots: MountVisualizerViewOptions[] = [];
    for (const record of this.activeViews.values()) {
      snapshots.push({
        id: record.id,
        plugin: record.plugin,
        theme: record.theme,
        bounds: { ...record.bounds },
        hostSender: record.hostSender,
      });
    }

    // Tear down every active view cleanly first
    for (const snap of snapshots) {
      this.unmountView(snap.id);
    }

    // Re-mount each view cleanly with a fresh WebContentsView + MessageChannelMain
    const recoveredIds: string[] = [];
    for (const snap of snapshots) {
      this.mountView(snap);
      recoveredIds.push(snap.id);
    }

    this.gpuRecoveryCount += 1;
    this.recoveredViewsCount += recoveredIds.length;
    this.lastGpuRecoveryAt = new Date().toISOString();
    this.lastGpuGoneReason = details.reason;

    return {
      handled: true,
      recoveredCount: recoveredIds.length,
      recoveredIds,
    };
  }

  disposeAll(): number {
    const ids = Array.from(this.activeViews.keys());
    let count = 0;
    for (const id of ids) {
      if (this.unmountView(id)) {
        count += 1;
      }
    }
    return count;
  }

  getRecoveryStats(): VisualizerViewRecoveryStats {
    const activeIds = Array.from(this.activeViews.keys());
    return {
      activeCount: activeIds.length,
      activeIds,
      gpuRecoveryCount: this.gpuRecoveryCount,
      recoveredViewsCount: this.recoveredViewsCount,
      lastGpuRecoveryAt: this.lastGpuRecoveryAt,
      lastGpuGoneReason: this.lastGpuGoneReason,
    };
  }
}
