import path from 'node:path';
import {
  app,
  BrowserWindow,
  ipcMain,
  MessageChannelMain,
  safeStorage,
  type WebContents,
} from 'electron';
import { ProviderIdSchema, type ProviderId } from '@socrates/contracts';
import { CoreRendererBridge } from './bridge.js';
import { CoreSupervisor } from './core-supervisor.js';
import { VaultService } from './vault.js';

const isSmokeTest = process.env.SOCRATES_SMOKE_TEST === '1';
const explicitDataDir = process.env.SOCRATES_DATA_DIR;
const explicitSocketPath = process.env.SOCRATES_SOCKET_PATH;

// Carbon #10: Single-instance lock (skipped only for isolated smoke-test temp data dirs)
let hasSingleInstanceLock = true;
if (!(isSmokeTest && explicitDataDir)) {
  hasSingleInstanceLock = app.requestSingleInstanceLock();
  if (!hasSingleInstanceLock) {
    app.quit();
  }
}

let mainWindow: BrowserWindow | null = null;
let coreSupervisor: CoreSupervisor | null = null;
let vaultService: VaultService | null = null;
const activeBridges = new Set<CoreRendererBridge>();
let isShuttingDown = false;

function resolveDataDir(): string {
  if (explicitDataDir && explicitDataDir.trim().length > 0) {
    return path.resolve(explicitDataDir);
  }
  return app.getPath('userData');
}

function getRendererEntryUrl(): string | null {
  return process.env.ELECTRON_RENDERER_URL ?? null;
}

function isAllowedNavigation(url: string): boolean {
  const devUrl = getRendererEntryUrl();
  if (devUrl && url.startsWith(devUrl)) {
    return true;
  }
  if (url.startsWith('file://')) {
    return true;
  }
  return false;
}

async function syncUnlockedSecretsToCore(): Promise<void> {
  if (!vaultService || !coreSupervisor) {
    return;
  }
  const status = vaultService.getStatus();
  if (status.unlocked) {
    await coreSupervisor.injectSecrets(vaultService.getUnlockedSecretsForCore());
  }
}

function attachBridgeForWebContents(sender: WebContents): void {
  if (!coreSupervisor) {
    throw new Error('Core Engine is not running.');
  }
  const { port1, port2 } = new MessageChannelMain();
  const bridge = new CoreRendererBridge(port2, coreSupervisor);
  activeBridges.add(bridge);

  sender.once('destroyed', () => {
    bridge.dispose();
    activeBridges.delete(bridge);
  });

  sender.postMessage('socrates:core-port', null, [port1]);
}

function registerIpcHandlers(dataDir: string): void {
  ipcMain.handle('socrates:request-core-port', (event) => {
    attachBridgeForWebContents(event.sender);
  });

  ipcMain.handle('socrates:vault:status', () => {
    if (!vaultService) {
      throw new Error('VaultService not initialized.');
    }
    return vaultService.getStatus();
  });

  ipcMain.handle('socrates:vault:create', async (_event, passphrase: unknown) => {
    if (!vaultService) {
      throw new Error('VaultService not initialized.');
    }
    if (typeof passphrase !== 'string') {
      throw new Error('Passphrase must be a string.');
    }
    const status = vaultService.createPassphraseVault(passphrase);
    await syncUnlockedSecretsToCore();
    return status;
  });

  ipcMain.handle('socrates:vault:unlock', async (_event, passphrase: unknown) => {
    if (!vaultService) {
      throw new Error('VaultService not initialized.');
    }
    if (typeof passphrase !== 'string') {
      throw new Error('Passphrase must be a string.');
    }
    const status = vaultService.unlockPassphraseVault(passphrase);
    await syncUnlockedSecretsToCore();
    return status;
  });

  ipcMain.handle(
    'socrates:vault:save-key',
    async (_event, providerId: unknown, apiKey: unknown) => {
      if (!vaultService) {
        throw new Error('VaultService not initialized.');
      }
      const parsedProvider = ProviderIdSchema.parse(providerId) as ProviderId;
      if (typeof apiKey !== 'string') {
        throw new Error('API key must be a string.');
      }
      const status = vaultService.setProviderKey(parsedProvider, apiKey);
      await syncUnlockedSecretsToCore();
      return status;
    },
  );

  ipcMain.handle('socrates:vault:clear-key', async (_event, providerId: unknown) => {
    if (!vaultService) {
      throw new Error('VaultService not initialized.');
    }
    const parsedProvider = ProviderIdSchema.parse(providerId) as ProviderId;
    const status = vaultService.clearProviderKey(parsedProvider);
    await syncUnlockedSecretsToCore();
    return status;
  });

  ipcMain.handle('socrates:app:meta', () => ({
    version: app.getVersion(),
    platform: process.platform,
    dataDir,
  }));
}

function configureRendererCsp(win: BrowserWindow): void {
  const devUrl = getRendererEntryUrl();
  const csp = devUrl
    ? "default-src 'self' http://localhost:* http://127.0.0.1:*; script-src 'self' 'unsafe-inline' http://localhost:* http://127.0.0.1:*; style-src 'self' 'unsafe-inline' http://localhost:* http://127.0.0.1:*; img-src 'self' data: blob:; frame-src 'self' data: blob:; connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*;"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self' data: blob:; connect-src 'none';";

  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 920,
    minHeight: 620,
    show: !isSmokeTest,
    title: 'Socrates',
    backgroundColor: '#FBFBFD',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, '../preload/index.cjs'),
    },
  });

  configureRendererCsp(win);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault();
    }
  });

  const devUrl = getRendererEntryUrl();
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  return win;
}

async function runSmokeCheck(win: BrowserWindow): Promise<void> {
  try {
    const result = await win.webContents.executeJavaScript(`
      (async () => {
        const waitFor = async (label, predicate, timeoutMs = 10000) => {
          const start = Date.now();
          while (Date.now() - start < timeoutMs) {
            const val = predicate();
            if (val) return val;
            await new Promise((r) => setTimeout(r, 50));
          }
          const snippet = (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 500);
          throw new Error('Timed out waiting for [' + label + ']. DOM: ' + snippet);
        };

        // 1. Wait for onboarding wizard CTA
        const startBtn = await waitFor('onboarding-cta', () =>
          Array.from(document.querySelectorAll('button')).find((b) =>
            b.textContent && b.textContent.includes('Start Offline Now (0 Keys)')
          )
        );

        // Verify Core Engine health & migrations via MessageChannelMain -> Main -> UDS -> Core
        const client = window.__SOCRATES_CORE_CLIENT__;
        if (!client) throw new Error('Missing __SOCRATES_CORE_CLIENT__');
        const health = await client.call('engine.health', {});
        const bootstrap = await client.call('app.getBootstrapState', {});

        // Carbon #4 live end-to-end check: privileged Main-only method must be forbidden from Renderer
        let forbiddenBlocked = false;
        try {
          await client.call('secrets.inject', { secrets: { gemini: 'should-fail' } });
        } catch (err) {
          forbiddenBlocked = err && err.code === 'FORBIDDEN_METHOD';
        }
        if (!forbiddenBlocked) {
          throw new Error('Expected secrets.inject from Renderer to fail with FORBIDDEN_METHOD');
        }

        // 2. Click "Start Offline Now (0 Keys)"
        startBtn.click();

        // 3. Wait for Dashboard shell with multi-tab strip and Course Cards
        await waitFor('dashboard', () => {
          const text = document.body.innerText || '';
          return (
            text.includes('Dashboard') &&
            text.includes('Continue Learning') &&
            text.includes('Review / Strengthen')
          );
        });

        // 4. Open a course workspace tab via Continue Learning -> Lesson Workspace
        const continueBtn = await waitFor('continue-btn', () =>
          Array.from(document.querySelectorAll('button')).find((b) =>
            b.textContent && b.textContent.includes('Continue Learning')
          )
        );
        continueBtn.click();

        await waitFor('lesson-workspace-and-visualizer', () => {
          const text = document.body.innerText || '';
          return text.includes('TREE') && document.querySelector('iframe[sandbox="allow-scripts"]');
        });

        // 5. Return to Dashboard -> Review / Strengthen -> reveal due card & submit FSRS rating
        const dashboardBtn = await waitFor('dashboard-tab-btn', () =>
          Array.from(document.querySelectorAll('button')).find((b) =>
            b.textContent && b.textContent.trim() === 'Dashboard'
          )
        );
        dashboardBtn.click();

        await waitFor('dashboard-returned', () =>
          (document.body.innerText || '').includes('Your Courses')
        );

        const reviewBtn = await waitFor('review-btn', () =>
          Array.from(document.querySelectorAll('button')).find((b) =>
            b.textContent && b.textContent.trim() === 'Review / Strengthen'
          )
        );
        reviewBtn.click();

        const revealBtn = await waitFor('reveal-btn', () =>
          Array.from(document.querySelectorAll('button')).find((b) =>
            b.textContent && b.textContent.includes('Reveal Options / Answer')
          )
        );
        revealBtn.click();

        const goodBtn = await waitFor('good-rating-btn', () =>
          Array.from(document.querySelectorAll('button')).find((b) =>
            b.textContent && b.textContent.includes('3 · Good')
          )
        );
        goodBtn.click();

        await waitFor('next-review-feedback', () => {
          const text = document.body.innerText || '';
          return text.includes('Next review in');
        });

        return {
          ok: true,
          healthStatus: health.status,
          enginePid: health.pid,
          appliedMigrations: bootstrap.appliedMigrations,
          forbiddenBlocked,
          renderedDashboard: true,
          openedCourseTab: true,
          verifiedSandboxedVisualizer: true,
          submittedFsrsReview: true,
        };
      })()
    `);

    process.stdout.write(`SOCRATES_SMOKE_RESULT:${JSON.stringify(result)}\n`);
    await shutdownCleanly();
    app.exit(0);
  } catch (err) {
    const message = err instanceof Error ? err.stack ?? err.message : String(err);
    process.stderr.write(`SOCRATES_SMOKE_ERROR:${message}\n`);
    await shutdownCleanly();
    app.exit(1);
  }
}

async function shutdownCleanly(): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  for (const bridge of activeBridges) {
    bridge.dispose();
  }
  activeBridges.clear();

  if (coreSupervisor) {
    await coreSupervisor.stop();
  }
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  }
});

// Carbon #10: GPU crash logging and recovery reload
app.on('child-process-gone', (_event, details) => {
  if (details.type === 'GPU') {
    console.error('[Socrates] GPU child process gone:', details.reason, details.exitCode);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.reload();
    }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (!isShuttingDown) {
    event.preventDefault();
    void shutdownCleanly().finally(() => {
      app.quit();
    });
  }
});

if (hasSingleInstanceLock) {
  void app.whenReady().then(async () => {
    try {
      const dataDir = resolveDataDir();
      vaultService = new VaultService({
        dataDir,
        safeStorage,
      });

      coreSupervisor = new CoreSupervisor({
        dataDir,
        socketPath: explicitSocketPath && explicitSocketPath.trim().length > 0 ? explicitSocketPath : undefined,
        isPackaged: app.isPackaged,
      });
      await coreSupervisor.start();
      await syncUnlockedSecretsToCore();

      registerIpcHandlers(dataDir);
      mainWindow = createMainWindow();

      if (isSmokeTest) {
        mainWindow.webContents.once('did-finish-load', () => {
          if (mainWindow) {
            void runSmokeCheck(mainWindow);
          }
        });
      }

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          mainWindow = createMainWindow();
        }
      });
    } catch (err) {
      console.error('[Socrates] Fatal startup error:', err);
      await shutdownCleanly();
      app.exit(1);
    }
  });
}
