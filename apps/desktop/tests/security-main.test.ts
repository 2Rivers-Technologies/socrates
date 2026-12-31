import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreRpcMethod, RpcResponseEnvelope } from '@socrates/contracts';
import { startCoreDaemon } from '@socrates/core';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    setName: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => false),
    quit: vi.fn(),
    exit: vi.fn(),
    getVersion: vi.fn(() => '0.0.0'),
    getPath: vi.fn(() => os.tmpdir()),
    on: vi.fn(),
    whenReady: vi.fn(() => new Promise(() => {})),
    setAboutPanelOptions: vi.fn(),
  },
  BrowserWindow: vi.fn(),
  dialog: {
    showMessageBox: vi.fn(),
    showOpenDialog: vi.fn(),
  },
  ipcMain: {
    handle: vi.fn(),
    on: vi.fn(),
  },
  Menu: {
    buildFromTemplate: vi.fn(),
    setApplicationMenu: vi.fn(),
  },
  MessageChannelMain: vi.fn(),
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true })),
  },
  protocol: {
    handle: vi.fn(),
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => false),
    getSelectedStorageBackend: vi.fn(() => 'unknown'),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  },
  session: {
    fromPartition: vi.fn(() => ({
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
    })),
  },
  WebContentsView: vi.fn(),
}));

import { CoreRendererBridge, type CoreRpcCaller } from '../src/main/bridge.js';
import {
  CoreSupervisor,
  resolveCoreEntryPath,
  resolveCoreNodeExec,
} from '../src/main/core-supervisor.js';
import {
  assertTrustedSenderForWindow,
  discoverCoursePackDirs,
  isAllowedNavigation,
  resolveRuntimeEnv,
} from '../src/main/index.js';
import { UdsClient } from '../src/main/uds-client.js';
import {
  VaultError,
  VaultService,
  type SafeStorageAdapter,
} from '../src/main/vault.js';
import {
  VIZ_SANDBOX_PARTITION,
  VisualizerViewManager,
  type NavigationEventLike,
  type SessionLike,
  type WebContentsLike,
  type WebContentsViewFactoryOptions,
} from '../src/main/visualizer-view-manager.js';

const tempPaths: string[] = [];
const activeDaemons: Array<{ shutdown(): Promise<void> }> = [];
const activeClients: UdsClient[] = [];

function makeTempDir(prefix = 'soc-main-sec-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempPaths.push(dir);
  return dir;
}

function sendBridgeRpc(
  clientPort: MessageChannel['port1'],
  payload: unknown,
): Promise<RpcResponseEnvelope> {
  return new Promise((resolve) => {
    clientPort.once('message', (msg: RpcResponseEnvelope) => resolve(msg));
    clientPort.postMessage(payload);
  });
}

afterEach(async () => {
  while (activeClients.length > 0) {
    activeClients.pop()!.close();
  }
  while (activeDaemons.length > 0) {
    await activeDaemons.pop()!.shutdown().catch(() => undefined);
  }
  while (tempPaths.length > 0) {
    fs.rmSync(tempPaths.pop()!, { recursive: true, force: true });
  }
});

describe('CRIT-01: isAllowedNavigation strict origin & exact file URL enforcement', () => {
  const rendererIndexPath = path.resolve('/app/out/renderer/index.html');
  const exactFileUrl = pathToFileURL(rendererIndexPath).href;

  it('allows exact renderer index.html file URL with optional #hash and ?search', () => {
    expect(
      isAllowedNavigation({
        url: exactFileUrl,
        isPackaged: true,
        devUrl: null,
        rendererIndexPath,
      }),
    ).toBe(true);

    expect(
      isAllowedNavigation({
        url: `${exactFileUrl}?tab=review#course/123`,
        isPackaged: true,
        devUrl: null,
        rendererIndexPath,
      }),
    ).toBe(true);
  });

  it('rejects arbitrary file:// URLs and path traversal attempts', () => {
    expect(
      isAllowedNavigation({
        url: 'file:///etc/passwd',
        isPackaged: true,
        devUrl: null,
        rendererIndexPath,
      }),
    ).toBe(false);

    expect(
      isAllowedNavigation({
        url: pathToFileURL(path.resolve('/app/out/renderer/other.html')).href,
        isPackaged: false,
        devUrl: null,
        rendererIndexPath,
      }),
    ).toBe(false);

    expect(
      isAllowedNavigation({
        url: `${pathToFileURL(path.resolve('/app/out/renderer')).href}/../secret.html`,
        isPackaged: true,
        devUrl: null,
        rendererIndexPath,
      }),
    ).toBe(false);
  });

  it('allows exact dev origin only when unpackaged and rejects prefix/subdomain bypasses', () => {
    const devUrl = 'http://localhost:5173';

    expect(
      isAllowedNavigation({
        url: 'http://localhost:5173/lesson/1?x=2',
        isPackaged: false,
        devUrl,
        rendererIndexPath,
      }),
    ).toBe(true);

    // Prefix bypass attacks MUST fail
    expect(
      isAllowedNavigation({
        url: 'http://localhost:5173.evil.com/',
        isPackaged: false,
        devUrl,
        rendererIndexPath,
      }),
    ).toBe(false);

    expect(
      isAllowedNavigation({
        url: 'http://localhost:5173@evil.com/',
        isPackaged: false,
        devUrl,
        rendererIndexPath,
      }),
    ).toBe(false);

    // Dev URL MUST be ignored when packaged
    expect(
      isAllowedNavigation({
        url: 'http://localhost:5173/',
        isPackaged: true,
        devUrl,
        rendererIndexPath,
      }),
    ).toBe(false);

    // Other protocols rejected
    expect(
      isAllowedNavigation({
        url: 'https://evil.example.com/',
        isPackaged: false,
        devUrl,
        rendererIndexPath,
      }),
    ).toBe(false);
    expect(
      isAllowedNavigation({
        url: 'javascript:alert(1)',
        isPackaged: false,
        devUrl,
        rendererIndexPath,
      }),
    ).toBe(false);
  });
});

describe('HIGH-01: Packaged builds ignore ALL dev/test environment overrides', () => {
  it('ignores dev/test env vars when isPackaged=true and honors them when isPackaged=false', () => {
    const env: NodeJS.ProcessEnv = {
      ELECTRON_RENDERER_URL: 'http://evil.local:5173',
      SOCRATES_SMOKE_TEST: '1',
      SOCRATES_DATA_DIR: '/tmp/injected-data',
      SOCRATES_SOCKET_PATH: '/tmp/injected.sock',
      SOCRATES_CORE_ENTRY: '/tmp/malicious-core.js',
      SOCRATES_CORE_NODE: '/tmp/malicious-node',
    };

    const packaged = resolveRuntimeEnv(true, env);
    expect(packaged).toEqual({
      isSmokeTest: false,
      explicitDataDir: undefined,
      explicitSocketPath: undefined,
      rendererEntryUrl: null,
    });
    expect(resolveCoreNodeExec(true, env)).toBe(process.execPath);

    const prevEntry = process.env.SOCRATES_CORE_ENTRY;
    try {
      process.env.SOCRATES_CORE_ENTRY = '/tmp/malicious-core.js';
      // In packaged mode, SOCRATES_CORE_ENTRY MUST be ignored (throws because resourcesPath isn't populated)
      expect(() => resolveCoreEntryPath(true)).toThrow(/Could not locate Core Engine entry/);
      // In dev mode, SOCRATES_CORE_ENTRY is respected
      expect(resolveCoreEntryPath(false)).toBe(path.resolve('/tmp/malicious-core.js'));
    } finally {
      if (prevEntry === undefined) {
        delete process.env.SOCRATES_CORE_ENTRY;
      } else {
        process.env.SOCRATES_CORE_ENTRY = prevEntry;
      }
    }

    const dev = resolveRuntimeEnv(false, env);
    expect(dev).toEqual({
      isSmokeTest: true,
      explicitDataDir: '/tmp/injected-data',
      explicitSocketPath: '/tmp/injected.sock',
      rendererEntryUrl: 'http://evil.local:5173',
    });
    expect(resolveCoreNodeExec(false, env)).toBe('/tmp/malicious-node');
  });
});

describe('MED-07: Sender verification & CoreRendererBridge defense-in-depth', () => {
  it('assertTrustedSenderForWindow allows only mainWindow mainFrame and rejects all others', () => {
    const mainFrame = { id: 'main-frame' };
    const subFrame = { id: 'sub-frame' };
    const webContents = { mainFrame };
    const win = { isDestroyed: () => false, webContents };

    expect(() =>
      assertTrustedSenderForWindow({ sender: webContents, senderFrame: mainFrame }, win),
    ).not.toThrow();

    expect(() =>
      assertTrustedSenderForWindow({ sender: webContents, senderFrame: subFrame }, win),
    ).toThrow(/Untrusted IPC sender/);

    expect(() =>
      assertTrustedSenderForWindow({ sender: { other: true }, senderFrame: mainFrame }, win),
    ).toThrow(/Untrusted IPC sender/);

    expect(() =>
      assertTrustedSenderForWindow({ sender: webContents, senderFrame: mainFrame }, null),
    ).toThrow(/Untrusted IPC sender/);

    expect(() =>
      assertTrustedSenderForWindow(
        { sender: webContents, senderFrame: mainFrame },
        { isDestroyed: () => true, webContents },
      ),
    ).toThrow(/Untrusted IPC sender/);
  });

  it('CoreRendererBridge hard-rejects shell and host-filesystem RPC methods', async () => {
    const { port1, port2 } = new MessageChannel();
    const callMock = vi.fn();
    const bridge = new CoreRendererBridge(port2, {
      call: callMock as CoreRpcCaller['call'],
    });

    const forbiddenMethods = [
      'shell.setOptIn',
      'shell.execCommand',
      'courses.importFolder',
      'courses.exportFolder',
      'backup.runNow',
      'registry.lintCourseDir',
    ];

    for (const method of forbiddenMethods) {
      const res = await sendBridgeRpc(port1, {
        id: `deny-${method}`,
        method,
        params: {},
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe('FORBIDDEN_METHOD');
      }
    }

    expect(callMock).not.toHaveBeenCalled();

    const approved = bridge.approveHostPath('/tmp/socrates-test-dir/..');
    expect(approved).toBe(path.resolve('/tmp'));
    expect(bridge.isHostPathApproved('/tmp')).toBe(true);
    expect(bridge.isHostPathApproved('/etc')).toBe(false);

    bridge.dispose();
    port1.close();
  });
});

describe('MED-06: VaultService Argon2id bounds, 16-byte GCM tag, and key zeroing', () => {
  const noKeychainAdapter: SafeStorageAdapter = {
    isEncryptionAvailable: () => false,
    getSelectedStorageBackend: () => 'unknown',
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  };

  function writeVaultEnvelope(dataDir: string, envelope: Record<string, unknown>): void {
    const privateDir = path.join(dataDir, 'private');
    fs.mkdirSync(privateDir, { recursive: true });
    fs.writeFileSync(
      path.join(privateDir, 'secrets.vault.enc'),
      JSON.stringify(envelope, null, 2),
      { mode: 0o600 },
    );
  }

  function makeValidBaseEnvelope(): Record<string, unknown> {
    return {
      version: 1,
      kdf: 'argon2id',
      params: { t: 2, m: 16384, p: 1, dkLen: 32 },
      saltB64: crypto.randomBytes(16).toString('base64'),
      ivB64: crypto.randomBytes(12).toString('base64'),
      authTagB64: crypto.randomBytes(16).toString('base64'),
      ciphertextB64: crypto.randomBytes(32).toString('base64'),
    };
  }

  it('rejects out-of-bounds Argon2id params and invalid buffer lengths BEFORE running KDF', () => {
    const cases: Array<{ label: string; mutate: (env: Record<string, unknown>) => void }> = [
      {
        label: 'm too huge (DoS)',
        mutate: (e) => {
          (e.params as Record<string, unknown>).m = 2_000_000;
        },
      },
      {
        label: 'm too small (<8192)',
        mutate: (e) => {
          (e.params as Record<string, unknown>).m = 4096;
        },
      },
      {
        label: 't too large (>16)',
        mutate: (e) => {
          (e.params as Record<string, unknown>).t = 64;
        },
      },
      {
        label: 't non-integer',
        mutate: (e) => {
          (e.params as Record<string, unknown>).t = 2.5;
        },
      },
      {
        label: 'p out of range (>8)',
        mutate: (e) => {
          (e.params as Record<string, unknown>).p = 16;
        },
      },
      {
        label: 'dkLen !== 32',
        mutate: (e) => {
          (e.params as Record<string, unknown>).dkLen = 16;
        },
      },
      {
        label: 'salt too short (<16B)',
        mutate: (e) => {
          e.saltB64 = crypto.randomBytes(8).toString('base64');
        },
      },
      {
        label: 'salt too long (>64B)',
        mutate: (e) => {
          e.saltB64 = crypto.randomBytes(128).toString('base64');
        },
      },
      {
        label: 'iv !== 12B',
        mutate: (e) => {
          e.ivB64 = crypto.randomBytes(16).toString('base64');
        },
      },
      {
        label: 'truncated GCM authTag (12B instead of 16B)',
        mutate: (e) => {
          e.authTagB64 = crypto.randomBytes(12).toString('base64');
        },
      },
    ];

    for (const tc of cases) {
      const dataDir = makeTempDir();
      const env = makeValidBaseEnvelope();
      tc.mutate(env);
      writeVaultEnvelope(dataDir, env);

      const vault = new VaultService({ dataDir, safeStorage: noKeychainAdapter });
      const start = Date.now();
      expect(() => vault.unlockPassphraseVault('any-passphrase'), tc.label).toThrow(VaultError);
      // Validation happened BEFORE Argon2id (especially important for m = 2_000_000 DoS case)
      expect(Date.now() - start).toBeLessThan(1000);
    }
  });

  it('zeroes derivedKey buffer and clears in-memory secrets on lock() and dispose()', () => {
    const dataDir = makeTempDir();
    const vault = new VaultService({
      dataDir,
      safeStorage: noKeychainAdapter,
      argon2Params: { t: 1, m: 8192, p: 1, dkLen: 32 },
    });

    vault.createPassphraseVault('strong-test-passphrase');
    vault.setProviderKey('gemini', 'secret-gemini-key');

    const internalBefore = (vault as unknown as { derivedKey: Uint8Array | null }).derivedKey;
    expect(internalBefore).toBeInstanceOf(Uint8Array);
    expect(internalBefore!.some((b) => b !== 0)).toBe(true);

    vault.lock();
    expect(internalBefore!.every((b) => b === 0)).toBe(true);
    expect((vault as unknown as { derivedKey: Uint8Array | null }).derivedKey).toBeNull();
    expect(vault.getStatus().unlocked).toBe(false);
    expect(vault.getUnlockedSecretsForCore()).toEqual({});

    // Re-unlock and verify dispose() zeroes derivedKey too
    vault.unlockPassphraseVault('strong-test-passphrase');
    const internalAfterUnlock = (vault as unknown as { derivedKey: Uint8Array | null }).derivedKey;
    expect(internalAfterUnlock).toBeInstanceOf(Uint8Array);
    expect(internalAfterUnlock!.some((b) => b !== 0)).toBe(true);

    vault.dispose();
    expect(internalAfterUnlock!.every((b) => b === 0)).toBe(true);
    expect((vault as unknown as { derivedKey: Uint8Array | null }).derivedKey).toBeNull();
    expect(vault.getStatus().unlocked).toBe(false);
    expect(vault.getUnlockedSecretsForCore()).toEqual({});
  });
});

describe('HIGH-05: VisualizerViewManager isolated partition, preload & navigation lockdown', () => {
  it('configures ephemeral viz-sandbox partition, denies all permissions, attaches viz-sandbox preload, and blocks popups/navigations/redirects', () => {
    let permReqHandler:
      | ((wc: unknown, perm: string, cb: (granted: boolean) => void) => void)
      | null = null;
    let permCheckHandler: (() => boolean) | null = null;

    const mockSession: SessionLike = {
      setPermissionRequestHandler: vi.fn((h) => {
        permReqHandler = h;
      }),
      setPermissionCheckHandler: vi.fn((h) => {
        permCheckHandler = h;
      }),
    };
    const sessionFromPartition = vi.fn(() => mockSession);

    const capturedOptions: WebContentsViewFactoryOptions[] = [];
    let windowOpenHandler: (() => { action: 'deny' | 'allow' }) | null = null;
    const listeners = new Map<string, (e: NavigationEventLike) => void>();

    const manager = new VisualizerViewManager({
      sessionFromPartition,
      viewFactory: (options) => {
        capturedOptions.push(options);
        const wc: WebContentsLike = {
          loadURL: vi.fn(async () => {}),
          postMessage: vi.fn(),
          close: vi.fn(),
          isDestroyed: () => false,
          setWindowOpenHandler: vi.fn((h) => {
            windowOpenHandler = h;
          }),
          on: vi.fn((evt, fn) => {
            listeners.set(evt, fn);
          }),
        };
        return { webContents: wc, setBounds: vi.fn() };
      },
      messageChannelFactory: () => ({
        port1: { close: vi.fn() },
        port2: { close: vi.fn() },
      }),
    });

    expect(sessionFromPartition).toHaveBeenCalledWith(VIZ_SANDBOX_PARTITION);
    expect(VIZ_SANDBOX_PARTITION.startsWith('persist:')).toBe(false);

    // Permission handlers deny everything
    const permCb = vi.fn();
    permReqHandler!(null, 'media', permCb);
    expect(permCb).toHaveBeenCalledWith(false);
    expect(permCheckHandler!()).toBe(false);

    manager.mountView({
      id: 'sec-3d',
      plugin: 'three-cad',
      bounds: { x: 0, y: 0, width: 400, height: 300 },
    });

    expect(capturedOptions[0].webPreferences.partition).toBe('viz-sandbox');
    expect(capturedOptions[0].webPreferences.preload).toMatch(/viz-sandbox\.cjs$/);
    expect(windowOpenHandler!()).toEqual({ action: 'deny' });

    const navEvent = { preventDefault: vi.fn() };
    listeners.get('will-navigate')!(navEvent);
    expect(navEvent.preventDefault).toHaveBeenCalledTimes(1);

    const redirEvent = { preventDefault: vi.fn() };
    listeners.get('will-redirect')!(redirEvent);
    expect(redirEvent.preventDefault).toHaveBeenCalledTimes(1);

    // Persistent partition MUST be rejected
    expect(
      () =>
        new VisualizerViewManager({
          partition: 'persist:viz-sandbox',
          viewFactory: vi.fn(),
          messageChannelFactory: vi.fn(),
        }),
    ).toThrow(/ephemeral/i);
  });
});

describe('HIGH-06: UdsClient IPC auth token handshake against authenticated Core daemon', () => {
  it('authenticates on connect with valid token and rejects wrong token', async () => {
    const dataDir = makeTempDir();
    const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc-'));
    tempPaths.push(sockDir);
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\socrates-uc-${Math.random().toString(36).slice(2, 10)}`
        : path.join(sockDir, 'c.sock');

    const token = crypto.randomBytes(32).toString('hex');
    const daemon = await startCoreDaemon({ dataDir, socketPath, ipcAuthToken: token });
    activeDaemons.push(daemon);

    const goodClient = new UdsClient({ socketPath, ipcAuthToken: token });
    activeClients.push(goodClient);
    await goodClient.connect();
    const ping = await goodClient.call('engine.ping', { nonce: 'uds-auth' });
    expect(ping.pong).toBe(true);
    expect(ping.nonce).toBe('uds-auth');

    const badClient = new UdsClient({
      socketPath,
      ipcAuthToken: crypto.randomBytes(32).toString('hex'),
    });
    activeClients.push(badClient);
    await expect(badClient.connect()).rejects.toThrow(/IPC authentication required|closed/i);
  });

  it('CoreSupervisor spawns Core daemon with stdin-delivered 256-bit ipcAuthToken and authenticates UdsClient', async () => {
    const dataDir = makeTempDir();
    const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
    tempPaths.push(sockDir);
    const socketPath =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\socrates-cs-${Math.random().toString(36).slice(2, 10)}`
        : path.join(sockDir, 'c.sock');

    const supervisor = new CoreSupervisor({
      dataDir,
      socketPath,
      isPackaged: false,
    });

    try {
      const started = await supervisor.start();
      expect(started.socketPath).toBe(socketPath);
      const token = supervisor.getIpcAuthToken();
      expect(token).toMatch(/^[0-9a-f]{64}$/);

      const health = await supervisor.call('engine.health', {});
      expect(health.status).toBe('ok');

      // An unauthorized client without the token must fail
      const unauthClient = new UdsClient({
        socketPath,
        ipcAuthToken: crypto.randomBytes(32).toString('hex'),
      });
      activeClients.push(unauthClient);
      await expect(unauthClient.connect()).rejects.toThrow(/IPC authentication required|closed/i);
    } finally {
      await supervisor.stop();
    }
  });
});

describe('Batch & Parent-Folder Course Pack Discovery', () => {
  it('discovers single course folders, multi-selected folders, and parent folders while skipping hidden/symlink dirs', () => {
    const parent = makeTempDir();
    const courseA = path.join(parent, 'course-01');
    const courseB = path.join(parent, 'course-02');
    const nestedGroup = path.join(parent, 'bundle');
    const courseC = path.join(nestedGroup, 'course-03');
    const hiddenCourse = path.join(parent, '.hidden-course');
    const standalone = makeTempDir();

    for (const dir of [courseA, courseB, courseC, hiddenCourse, standalone]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'course.json'), '{}', 'utf8');
    }

    if (process.platform !== 'win32') {
      fs.symlinkSync(standalone, path.join(parent, 'symlinked-course'), 'dir');
    }

    // Selecting the parent folder auto-discovers course-01, course-02, and nested course-03,
    // skipping .hidden-course and symlinked-course
    const fromParent = discoverCoursePackDirs([parent]);
    expect(fromParent).toEqual([courseC, courseA, courseB].sort((a, b) => a.localeCompare(b)));

    // Multi-selecting individual courses + a parent folder deduplicates cleanly
    const fromMulti = discoverCoursePackDirs([standalone, courseA, parent]);
    expect(fromMulti).toContain(standalone);
    expect(fromMulti).toContain(courseA);
    expect(fromMulti).toContain(courseB);
    expect(fromMulti).toContain(courseC);
    expect(fromMulti.filter((d) => d === courseA)).toHaveLength(1);
  });
});
