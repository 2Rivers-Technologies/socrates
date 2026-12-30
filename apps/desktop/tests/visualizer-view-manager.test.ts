import { describe, expect, it, vi } from 'vitest';
import {
  VisualizerViewManager,
  type BoundsRect,
  type MessageChannelPair,
  type MessagePortMainLike,
  type ParentViewContainerLike,
  type WebContentsLike,
  type WebContentsViewFactoryOptions,
  type WebContentsViewLike,
} from '../src/main/visualizer-view-manager.js';

interface MockPort extends MessagePortMainLike {
  close: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
}

interface MockWebContents extends WebContentsLike {
  loadURL: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  isDestroyed: ReturnType<typeof vi.fn>;
}

interface MockWebContentsView extends WebContentsViewLike {
  webContents: MockWebContents;
  setBounds: ReturnType<typeof vi.fn>;
  factoryOptions: WebContentsViewFactoryOptions;
}

function createHarness() {
  const createdViews: MockWebContentsView[] = [];
  const createdChannels: Array<{ port1: MockPort; port2: MockPort }> = [];

  const parentContainer: ParentViewContainerLike & {
    addChildView: ReturnType<typeof vi.fn>;
    removeChildView: ReturnType<typeof vi.fn>;
  } = {
    addChildView: vi.fn(),
    removeChildView: vi.fn(),
  };

  const viewFactory = vi.fn((options: WebContentsViewFactoryOptions): WebContentsViewLike => {
    let destroyed = false;
    const webContents: MockWebContents = {
      loadURL: vi.fn(async () => {}),
      postMessage: vi.fn(),
      close: vi.fn(() => {
        destroyed = true;
      }),
      isDestroyed: vi.fn(() => destroyed),
    };
    const view: MockWebContentsView = {
      webContents,
      setBounds: vi.fn(),
      factoryOptions: options,
    };
    createdViews.push(view);
    return view;
  });

  const messageChannelFactory = vi.fn((): MessageChannelPair => {
    const port1: MockPort = {
      close: vi.fn(),
      start: vi.fn(),
      postMessage: vi.fn(),
    };
    const port2: MockPort = {
      close: vi.fn(),
      start: vi.fn(),
      postMessage: vi.fn(),
    };
    const pair = { port1, port2 };
    createdChannels.push(pair);
    return pair;
  });

  const hostSender: MockWebContents = {
    loadURL: vi.fn(),
    postMessage: vi.fn(),
    close: vi.fn(),
    isDestroyed: vi.fn(() => false),
  };

  const manager = new VisualizerViewManager({
    viewFactory,
    messageChannelFactory,
    parentContainer,
  });

  return {
    manager,
    viewFactory,
    messageChannelFactory,
    parentContainer,
    createdViews,
    createdChannels,
    hostSender,
  };
}

describe('VisualizerViewManager (Carbon #10)', () => {
  it('mounts three-cad and code-lab views with nonce-CSP HTML, sandboxed webPreferences, and MessageChannelMain', async () => {
    const h = createHarness();
    const bounds3d: BoundsRect = { x: 10, y: 20, width: 640, height: 480 };
    const boundsCode: BoundsRect = { x: 20, y: 40, width: 720, height: 520 };

    const cadHandle = h.manager.mountView({
      id: 'heart-3d',
      plugin: 'three-cad',
      theme: 'dark',
      bounds: bounds3d,
      hostSender: h.hostSender,
    });

    const codeHandle = h.manager.mountView({
      id: 'py-lab',
      plugin: 'code-lab',
      theme: 'light',
      bounds: boundsCode,
      hostSender: h.hostSender,
    });

    // Wait for async loadURL promise microtasks to deliver port2 to child WebContentsViews
    await Promise.resolve();

    // Fresh per-mount 128-bit cryptographic nonces
    expect(cadHandle.nonce).not.toBe(codeHandle.nonce);
    expect(cadHandle.srcdoc).toContain(`script-src 'nonce-${cadHandle.nonce}' 'wasm-unsafe-eval'`);
    expect(cadHandle.srcdoc).toContain("connect-src 'none'");
    expect(codeHandle.srcdoc).toContain(`script-src 'nonce-${codeHandle.nonce}' 'wasm-unsafe-eval'`);
    expect(codeHandle.srcdoc).toContain("connect-src 'none'");

    // Strict Electron sandboxed webPreferences
    expect(h.createdViews).toHaveLength(2);
    for (const view of h.createdViews) {
      expect(view.factoryOptions.webPreferences).toEqual({
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        partition: 'viz-sandbox',
        preload: expect.stringMatching(/viz-sandbox\.cjs$/),
      });
    }

    // Attached to parent window & bounds applied
    expect(h.parentContainer.addChildView).toHaveBeenCalledTimes(2);
    expect(h.createdViews[0].setBounds).toHaveBeenCalledWith(bounds3d);
    expect(h.createdViews[1].setBounds).toHaveBeenCalledWith(boundsCode);

    // Loaded via data:text/html URL containing encoded nonce-CSP HTML
    expect(h.createdViews[0].webContents.loadURL).toHaveBeenCalledWith(
      expect.stringMatching(/^data:text\/html;charset=utf-8,/),
    );
    expect(h.createdViews[1].webContents.loadURL).toHaveBeenCalledWith(
      expect.stringMatching(/^data:text\/html;charset=utf-8,/),
    );

    // Zero-copy MessageChannelMain ports delivered to hostSender (port1) and child view (port2)
    expect(h.hostSender.postMessage).toHaveBeenCalledWith(
      'socrates:viz3d-port',
      { id: 'heart-3d', plugin: 'three-cad' },
      [h.createdChannels[0].port1],
    );
    expect(h.hostSender.postMessage).toHaveBeenCalledWith(
      'socrates:viz3d-port',
      { id: 'py-lab', plugin: 'code-lab' },
      [h.createdChannels[1].port1],
    );
    expect(h.createdViews[0].webContents.postMessage).toHaveBeenCalledWith(
      'socrates:viz-port',
      { id: 'heart-3d', plugin: 'three-cad' },
      [h.createdChannels[0].port2],
    );
    expect(h.createdViews[1].webContents.postMessage).toHaveBeenCalledWith(
      'socrates:viz-port',
      { id: 'py-lab', plugin: 'code-lab' },
      [h.createdChannels[1].port2],
    );

    // Bounds update works
    expect(
      h.manager.updateBounds('heart-3d', { x: 0, y: 0, width: 800, height: 600 }),
    ).toBe(true);
    expect(h.createdViews[0].setBounds).toHaveBeenLastCalledWith({
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    });
    expect(
      h.manager.updateBounds('missing-view', { x: 0, y: 0, width: 100, height: 100 }),
    ).toBe(false);
  });

  it('strictly closes port1, port2, removes child view, and calls webContents.close() on unmountView, re-mount, and disposeAll', () => {
    const h = createHarness();
    const bounds: BoundsRect = { x: 0, y: 0, width: 500, height: 400 };

    h.manager.mountView({ id: 'v1', plugin: 'three-cad', bounds });
    const firstView = h.createdViews[0];
    const firstChannel = h.createdChannels[0];

    // Re-mounting with same id must dispose previous view first
    h.manager.mountView({ id: 'v1', plugin: 'three-cad', bounds });
    expect(firstChannel.port1.close).toHaveBeenCalledTimes(1);
    expect(firstChannel.port2.close).toHaveBeenCalledTimes(1);
    expect(h.parentContainer.removeChildView).toHaveBeenCalledWith(firstView);
    expect(firstView.webContents.close).toHaveBeenCalledTimes(1);

    // Mount a second view and unmount v1 explicitly
    h.manager.mountView({ id: 'v2', plugin: 'code-lab', bounds });
    const secondView = h.createdViews[1];
    const secondChannel = h.createdChannels[1];
    const thirdView = h.createdViews[2];
    const thirdChannel = h.createdChannels[2];

    expect(h.manager.unmountView('v1')).toBe(true);
    expect(h.manager.unmountView('v1')).toBe(false);
    expect(secondChannel.port1.close).toHaveBeenCalledTimes(1);
    expect(secondChannel.port2.close).toHaveBeenCalledTimes(1);
    expect(h.parentContainer.removeChildView).toHaveBeenCalledWith(secondView);
    expect(secondView.webContents.close).toHaveBeenCalledTimes(1);

    // disposeAll cleans up all remaining views
    expect(h.manager.disposeAll()).toBe(1);
    expect(thirdChannel.port1.close).toHaveBeenCalledTimes(1);
    expect(thirdChannel.port2.close).toHaveBeenCalledTimes(1);
    expect(h.parentContainer.removeChildView).toHaveBeenCalledWith(thirdView);
    expect(thirdView.webContents.close).toHaveBeenCalledTimes(1);
    expect(h.manager.getRecoveryStats().activeCount).toBe(0);
  });

  it('tears down corrupted views and remounts cleanly on GPU child-process-gone while recording recovery stats', () => {
    const h = createHarness();
    const boundsA: BoundsRect = { x: 10, y: 10, width: 400, height: 300 };
    const boundsB: BoundsRect = { x: 420, y: 10, width: 400, height: 300 };

    h.manager.mountView({
      id: 'cad-1',
      plugin: 'three-cad',
      theme: 'dark',
      bounds: boundsA,
      hostSender: h.hostSender,
    });
    h.manager.mountView({
      id: 'lab-1',
      plugin: 'code-lab',
      theme: 'light',
      bounds: boundsB,
      hostSender: h.hostSender,
    });

    // Non-GPU process crash is ignored
    const ignored = h.manager.handleGpuProcessGone({ type: 'Utility', reason: 'killed' });
    expect(ignored.handled).toBe(false);
    expect(h.manager.getRecoveryStats().gpuRecoveryCount).toBe(0);

    // GPU crash tears down old views + ports and remounts cleanly
    const recovered = h.manager.handleGpuProcessGone({ type: 'gpu', reason: 'crashed' });
    expect(recovered.handled).toBe(true);
    expect(recovered.recoveredCount).toBe(2);
    expect(recovered.recoveredIds).toEqual(['cad-1', 'lab-1']);

    // Old views (indices 0 & 1) and their ports were strictly closed
    for (const idx of [0, 1]) {
      expect(h.createdChannels[idx].port1.close).toHaveBeenCalledTimes(1);
      expect(h.createdChannels[idx].port2.close).toHaveBeenCalledTimes(1);
      expect(h.parentContainer.removeChildView).toHaveBeenCalledWith(h.createdViews[idx]);
      expect(h.createdViews[idx].webContents.close).toHaveBeenCalledTimes(1);
    }

    // Two fresh views (indices 2 & 3) were mounted with the preserved bounds
    expect(h.createdViews).toHaveLength(4);
    expect(h.createdViews[2].setBounds).toHaveBeenCalledWith(boundsA);
    expect(h.createdViews[3].setBounds).toHaveBeenCalledWith(boundsB);
    expect(h.createdViews[2].webContents.close).not.toHaveBeenCalled();
    expect(h.createdViews[3].webContents.close).not.toHaveBeenCalled();

    const stats = h.manager.getRecoveryStats();
    expect(stats.activeCount).toBe(2);
    expect(stats.activeIds).toEqual(['cad-1', 'lab-1']);
    expect(stats.gpuRecoveryCount).toBe(1);
    expect(stats.recoveredViewsCount).toBe(2);
    expect(stats.lastGpuGoneReason).toBe('crashed');
    expect(stats.lastGpuRecoveryAt).toBeTruthy();
  });
});
