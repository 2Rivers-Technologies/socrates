import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeImage,
  protocol,
  safeStorage,
  session,
  WebContentsView,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type NativeImage,
  type WebContents,
} from 'electron';
import { z } from 'zod';
import { ProviderIdSchema, type ProviderId } from '@socrates/contracts';
import {
  buildVisualizerCsp,
  createCodeLabSrcdoc,
  createInteractiveSchemaSrcdoc,
  createLayeredSvgSrcdoc,
  createStepDiagramSrcdoc,
  createThreeCadSrcdoc,
  generateCspNonce,
} from '@socrates/visualizers-sdk';
import { CoreRendererBridge } from './bridge.js';
import { CoreSupervisor } from './core-supervisor.js';
import { VaultService } from './vault.js';
import {
  VisualizerViewManager,
  type WebContentsLike,
  type WebContentsViewLike,
} from './visualizer-view-manager.js';

export interface RuntimeEnvConfig {
  isSmokeTest: boolean;
  explicitDataDir: string | undefined;
  explicitSocketPath: string | undefined;
  rendererEntryUrl: string | null;
}

/**
 * HIGH-01: Gate ALL dev/test environment overrides behind `!isPackaged`.
 */
export function resolveRuntimeEnv(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): RuntimeEnvConfig {
  if (isPackaged) {
    return {
      isSmokeTest: false,
      explicitDataDir: undefined,
      explicitSocketPath: undefined,
      rendererEntryUrl: null,
    };
  }
  return {
    isSmokeTest: env.SOCRATES_SMOKE_TEST === '1',
    explicitDataDir: env.SOCRATES_DATA_DIR?.trim() || undefined,
    explicitSocketPath: env.SOCRATES_SOCKET_PATH?.trim() || undefined,
    rendererEntryUrl: env.ELECTRON_RENDERER_URL?.trim() || null,
  };
}

export interface AllowedNavigationParams {
  url: string;
  isPackaged: boolean;
  devUrl: string | null | undefined;
  rendererIndexPath: string;
}

/**
 * CRIT-01: Strict navigation allowlist.
 * - In dev mode (`!isPackaged && devUrl`): requires exact parsed URL origin match.
 * - For `file:` URLs: ONLY exact match to `pathToFileURL(rendererIndexPath).href`
 *   after stripping `#hash` and `?search`.
 */
export function isAllowedNavigation(params: AllowedNavigationParams): boolean {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(params.url);
  } catch {
    return false;
  }

  if (!params.isPackaged && params.devUrl) {
    try {
      const parsedDev = new URL(params.devUrl);
      if (
        (parsedDev.protocol === 'http:' || parsedDev.protocol === 'https:') &&
        parsedUrl.origin === parsedDev.origin
      ) {
        return true;
      }
    } catch {
      // Ignore malformed devUrl
    }
  }

  if (parsedUrl.protocol === 'file:') {
    const expectedFileUrl = pathToFileURL(path.resolve(params.rendererIndexPath)).href;
    const normalized = new URL(parsedUrl.href);
    normalized.hash = '';
    normalized.search = '';
    return normalized.href === expectedFileUrl;
  }

  return false;
}

export interface TrustedSenderEventLike {
  sender: unknown;
  senderFrame: unknown;
}

export interface TrustedWindowLike {
  isDestroyed(): boolean;
  webContents: {
    mainFrame: unknown;
  };
}

/**
 * MED-07: Pure testable sender verification helper.
 */
export function assertTrustedSenderForWindow(
  event: TrustedSenderEventLike,
  win: TrustedWindowLike | null,
): void {
  if (
    win === null ||
    win.isDestroyed() ||
    event.sender !== win.webContents ||
    event.senderFrame !== win.webContents.mainFrame
  ) {
    throw new Error('Untrusted IPC sender.');
  }
}

const runtimeEnv = resolveRuntimeEnv(app.isPackaged);
const isSmokeTest = runtimeEnv.isSmokeTest;
const explicitDataDir = runtimeEnv.explicitDataDir;
const explicitSocketPath = runtimeEnv.explicitSocketPath;

app.setName('Socrates');

function resolveAppIcon(): NativeImage | undefined {
  const candidates = [
    ...(app.isPackaged && typeof process.resourcesPath === 'string'
      ? [path.join(process.resourcesPath, 'icon.png')]
      : []),
    path.resolve(__dirname, '../../build/icon.png'),
    path.resolve(process.cwd(), 'apps/desktop/build/icon.png'),
    path.resolve(process.cwd(), 'build/icon.png'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const img = nativeImage.createFromPath(candidate);
      if (!img.isEmpty()) {
        return img;
      }
    }
  }
  return undefined;
}

function installApplicationMenu(): void {
  if (process.platform !== 'darwin') {
    return;
  }
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Socrates',
      submenu: [
        { role: 'about', label: 'About Socrates' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Socrates' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Socrates' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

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
let visualizerViewManager: VisualizerViewManager | null = null;
const activeBridges = new Set<CoreRendererBridge>();
const approvedHostDirs = new Set<string>();
let isShuttingDown = false;

const BoundsRectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
});

const MountViz3dSchema = z.object({
  id: z.string().min(1),
  plugin: z.enum(['three-cad', 'code-lab']),
  theme: z.enum(['light', 'dark']).optional(),
  bounds: BoundsRectSchema,
});

const ShellSetOptInSchema = z.object({
  enabled: z.boolean(),
});

const ShellExecCommandSchema = z.object({
  courseId: z.string().min(1),
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeoutMs: z.number().int().positive().max(30_000).optional(),
});

const PickDirectorySchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
  })
  .default({});

const ImportCourseFolderSchema = z
  .object({
    sourceDir: z.string().optional(),
    sourceDirs: z.array(z.string().min(1)).optional(),
    overwrite: z.boolean().optional(),
  })
  .default({});

const ExportCourseFolderSchema = z.object({
  courseId: z.string().min(1),
  targetDir: z.string().optional(),
});

const RunBackupNowSchema = z
  .object({
    targetDir: z.string().optional(),
    targetCloudDir: z.string().optional(),
  })
  .default({});

const LintCourseDirSchema = z
  .object({
    courseDir: z.string().optional(),
  })
  .default({});

function assertTrustedMainSender(event: IpcMainInvokeEvent): void {
  assertTrustedSenderForWindow(event, mainWindow);
}

function createVisualizerViewManager(): VisualizerViewManager {
  return new VisualizerViewManager({
    viewFactory: (options) => new WebContentsView(options) as unknown as WebContentsViewLike,
    messageChannelFactory: () => new MessageChannelMain(),
    sessionFromPartition: (partition) => session.fromPartition(partition),
  });
}

function resolveDataDir(): string {
  if (!app.isPackaged && explicitDataDir && explicitDataDir.trim().length > 0) {
    return path.resolve(explicitDataDir);
  }
  return app.getPath('userData');
}

function getRendererEntryUrl(): string | null {
  return resolveRuntimeEnv(app.isPackaged).rendererEntryUrl;
}

function getRendererIndexPath(): string {
  return path.join(__dirname, '../renderer/index.html');
}

/**
 * Discovers all valid Socrates Course Pack folders (directories containing
 * `course.json`) from one or more user-selected folders:
 * - If a selected directory directly contains `course.json`, it is included as-is.
 * - Otherwise, direct and depth-2 subdirectories are scanned (skipping symlinks,
 *   hidden folders, `node_modules`, and `private`) so selecting a parent folder
 *   like `mir-cardio-courses/` imports every course inside automatically.
 */
export function discoverCoursePackDirs(selectedDirs: string[], maxDepth = 2): string[] {
  const discovered: string[] = [];
  const seen = new Set<string>();
  const SKIP_DIRS = new Set(['node_modules', 'private', '.git', '__MACOSX']);

  const hasCourseManifest = (dir: string): boolean => {
    try {
      const manifestPath = path.join(dir, 'course.json');
      const st = fs.lstatSync(manifestPath);
      return st.isFile() && !st.isSymbolicLink();
    } catch {
      return false;
    }
  };

  const scan = (dir: string, depth: number): void => {
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) return;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(resolved);
    } catch {
      return;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) return;

    if (hasCourseManifest(resolved)) {
      seen.add(resolved);
      discovered.push(resolved);
      return;
    }
    if (depth >= maxDepth) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(resolved, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      scan(path.join(resolved, entry.name), depth + 1);
    }
  };

  for (const rawDir of selectedDirs) {
    const trimmed = rawDir.trim();
    if (!trimmed) continue;
    scan(trimmed, 0);
  }
  return discovered;
}

async function pickAndApproveDirectory(title: string): Promise<string | null> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Main window is not available.');
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths[0]) {
    return null;
  }
  const resolved = path.resolve(result.filePaths[0]);
  approvedHostDirs.add(resolved);
  return resolved;
}

async function pickAndApproveDirectories(title: string): Promise<string[] | null> {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('Main window is not available.');
  }
  const result = await dialog.showOpenDialog(mainWindow, {
    title,
    properties: ['openDirectory', 'multiSelections'],
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  const resolved = result.filePaths.map((p) => path.resolve(p));
  for (const dir of resolved) {
    approvedHostDirs.add(dir);
  }
  return resolved;
}

async function resolveApprovedDirectory(
  suppliedPath: string | undefined,
  dialogTitle: string,
): Promise<{ cancelled: true } | { cancelled: false; dir: string }> {
  const trimmed = suppliedPath?.trim();
  if (trimmed && trimmed.length > 0) {
    const resolved = path.resolve(trimmed);
    if (!approvedHostDirs.has(resolved)) {
      throw new Error(
        `Directory "${resolved}" was not approved via the native directory picker.`,
      );
    }
    return { cancelled: false, dir: resolved };
  }

  const picked = await pickAndApproveDirectory(dialogTitle);
  if (!picked) {
    return { cancelled: true };
  }
  return { cancelled: false, dir: picked };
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
  const bridge = new CoreRendererBridge(port2, coreSupervisor, { approvedHostDirs });
  activeBridges.add(bridge);

  sender.once('destroyed', () => {
    bridge.dispose();
    activeBridges.delete(bridge);
  });

  sender.postMessage('socrates:core-port', null, [port1]);
}

function registerIpcHandlers(dataDir: string): void {
  ipcMain.handle('socrates:request-core-port', (event) => {
    assertTrustedMainSender(event);
    attachBridgeForWebContents(event.sender);
  });

  ipcMain.handle('socrates:vault:status', (event) => {
    assertTrustedMainSender(event);
    if (!vaultService) {
      throw new Error('VaultService not initialized.');
    }
    return vaultService.getStatus();
  });

  ipcMain.handle('socrates:vault:create', async (event, passphrase: unknown) => {
    assertTrustedMainSender(event);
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

  ipcMain.handle('socrates:vault:unlock', async (event, passphrase: unknown) => {
    assertTrustedMainSender(event);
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
    async (event, providerId: unknown, apiKey: unknown) => {
      assertTrustedMainSender(event);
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

  ipcMain.handle('socrates:vault:clear-key', async (event, providerId: unknown) => {
    assertTrustedMainSender(event);
    if (!vaultService) {
      throw new Error('VaultService not initialized.');
    }
    const parsedProvider = ProviderIdSchema.parse(providerId) as ProviderId;
    const status = vaultService.clearProviderKey(parsedProvider);
    await syncUnlockedSecretsToCore();
    return status;
  });

  ipcMain.handle('socrates:app:meta', (event) => {
    assertTrustedMainSender(event);
    return {
      version: app.getVersion(),
      platform: process.platform,
      dataDir,
    };
  });

  // CRIT-01: Native Main-process OS confirmation for Tier-2 shell opt-in & execution
  ipcMain.handle('socrates:shell:setOptIn', async (event, rawParams: unknown) => {
    assertTrustedMainSender(event);
    if (!coreSupervisor) {
      throw new Error('Core Engine is not running.');
    }
    const parsed = ShellSetOptInSchema.parse(rawParams);
    const choice = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      buttons: ['Cancel', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      title: parsed.enabled
        ? 'Enable Native Shell Execution'
        : 'Disable Native Shell Execution',
      message: parsed.enabled
        ? 'Allow Socrates to enable Tier-2 native shell command execution?'
        : 'Disable Tier-2 native shell command execution?',
      detail: parsed.enabled
        ? 'Native shell commands execute on your local machine inside the course workspace. Every command still requires individual confirmation.'
        : 'Disabling native shell execution prevents local command execution until re-enabled.',
    });
    if (choice.response !== 1) {
      throw new Error('User cancelled shell opt-in change.');
    }
    return coreSupervisor.call('shell.setOptIn', { enabled: parsed.enabled });
  });

  ipcMain.handle('socrates:shell:execCommand', async (event, rawParams: unknown) => {
    assertTrustedMainSender(event);
    if (!coreSupervisor) {
      throw new Error('Core Engine is not running.');
    }
    const parsed = ShellExecCommandSchema.parse(rawParams);
    const detailLines = [
      `Course: ${parsed.courseId}`,
      `Command: ${parsed.command}`,
      ...(parsed.cwd ? [`Working directory: ${parsed.cwd}`] : []),
    ];
    const choice = await dialog.showMessageBox(mainWindow!, {
      type: 'warning',
      buttons: ['Cancel', 'Allow'],
      defaultId: 0,
      cancelId: 0,
      title: 'Confirm Native Shell Command',
      message: 'Allow Socrates to execute this command on your machine?',
      detail: detailLines.join('\n'),
    });
    if (choice.response !== 1) {
      throw new Error('User cancelled shell command execution.');
    }
    return coreSupervisor.call('shell.execCommand', {
      courseId: parsed.courseId,
      command: parsed.command,
      timeoutMs: parsed.timeoutMs ?? 10_000,
      userConfirmed: true,
    });
  });

  // MED-07: Native directory picker & approved-path gated host filesystem operations
  ipcMain.handle('socrates:dialog:pickDirectory', async (event, rawParams?: unknown) => {
    assertTrustedMainSender(event);
    const parsed = PickDirectorySchema.parse(rawParams ?? {});
    const picked = await pickAndApproveDirectory(parsed.title ?? 'Select Directory');
    if (!picked) {
      return { cancelled: true };
    }
    return { cancelled: false, path: picked };
  });

  ipcMain.handle('socrates:courses:importFolder', async (event, rawParams?: unknown) => {
    assertTrustedMainSender(event);
    if (!coreSupervisor) {
      throw new Error('Core Engine is not running.');
    }
    const parsed = ImportCourseFolderSchema.parse(rawParams ?? {});

    let selectedDirs: string[];
    const suppliedList =
      parsed.sourceDirs && parsed.sourceDirs.length > 0
        ? parsed.sourceDirs
        : parsed.sourceDir?.trim()
          ? [parsed.sourceDir.trim()]
          : [];

    if (suppliedList.length > 0) {
      selectedDirs = suppliedList.map((raw) => {
        const resolved = path.resolve(raw);
        if (!approvedHostDirs.has(resolved)) {
          throw new Error(
            `Directory "${resolved}" was not approved via the native directory picker.`,
          );
        }
        return resolved;
      });
    } else {
      const picked = await pickAndApproveDirectories(
        'Select Course Folder(s) or a Parent Folder',
      );
      if (!picked || picked.length === 0) {
        return { cancelled: true };
      }
      selectedDirs = picked;
    }

    const courseDirs = discoverCoursePackDirs(selectedDirs);
    if (courseDirs.length === 0) {
      throw new Error(
        'No Socrates Course Packs (folders containing course.json) were found in the selected folder(s).',
      );
    }

    for (const dir of courseDirs) {
      approvedHostDirs.add(dir);
    }

    const imported: Array<{
      slug: string;
      sourceDir: string;
      importedLessons: number;
      importedConcepts: number;
      importedQuestions: number;
    }> = [];
    const errors: Array<{ sourceDir: string; folderName: string; message: string }> = [];

    for (const courseDir of courseDirs) {
      try {
        const res = await coreSupervisor.call('courses.importFolder', { sourceDir: courseDir });
        imported.push({
          slug: res.slug,
          sourceDir: courseDir,
          importedLessons: res.importedLessons,
          importedConcepts: res.importedConcepts,
          importedQuestions: res.importedQuestions,
        });
      } catch (err) {
        errors.push({
          sourceDir: courseDir,
          folderName: path.basename(courseDir),
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (imported.length === 0 && errors.length > 0) {
      throw new Error(
        `Failed to import ${errors.length} course(s): ${errors
          .map((e) => `${e.folderName}: ${e.message}`)
          .join('; ')}`,
      );
    }

    const totalLessons = imported.reduce((acc, item) => acc + item.importedLessons, 0);
    const totalConcepts = imported.reduce((acc, item) => acc + item.importedConcepts, 0);
    const totalQuestions = imported.reduce((acc, item) => acc + item.importedQuestions, 0);

    return {
      cancelled: false,
      slug: imported[0]?.slug ?? '',
      importedLessons: totalLessons,
      importedConcepts: totalConcepts,
      importedQuestions: totalQuestions,
      totalCourses: imported.length,
      imported,
      errors,
    };
  });

  ipcMain.handle('socrates:courses:exportFolder', async (event, rawParams: unknown) => {
    assertTrustedMainSender(event);
    if (!coreSupervisor) {
      throw new Error('Core Engine is not running.');
    }
    const parsed = ExportCourseFolderSchema.parse(rawParams);
    const target = await resolveApprovedDirectory(
      parsed.targetDir,
      'Select Destination Folder for Course Export',
    );
    if (target.cancelled) {
      return { cancelled: true };
    }
    return coreSupervisor.call('courses.exportFolder', {
      courseId: parsed.courseId,
      targetDir: target.dir,
    });
  });

  ipcMain.handle('socrates:backup:runNow', async (event, rawParams?: unknown) => {
    assertTrustedMainSender(event);
    if (!coreSupervisor) {
      throw new Error('Core Engine is not running.');
    }
    const parsed = RunBackupNowSchema.parse(rawParams ?? {});
    const supplied = parsed.targetDir?.trim() || parsed.targetCloudDir?.trim() || undefined;
    let backupDir: string;
    if (supplied) {
      const resolved = path.resolve(supplied);
      if (!approvedHostDirs.has(resolved)) {
        throw new Error(
          `Backup directory "${resolved}" was not approved via the native directory picker.`,
        );
      }
      backupDir = resolved;
    } else {
      backupDir = path.join(dataDir, 'private', 'backups');
    }
    return coreSupervisor.call('backup.runNow', { targetCloudDir: backupDir });
  });

  ipcMain.handle('socrates:registry:lintCourseDir', async (event, rawParams?: unknown) => {
    assertTrustedMainSender(event);
    if (!coreSupervisor) {
      throw new Error('Core Engine is not running.');
    }
    const parsed = LintCourseDirSchema.parse(rawParams ?? {});
    const target = await resolveApprovedDirectory(
      parsed.courseDir,
      'Select Course Directory to Lint',
    );
    if (target.cancelled) {
      return { cancelled: true };
    }
    return coreSupervisor.call('registry.lintCourseDir', { courseDir: target.dir });
  });

  // Carbon #10: Killable WebContentsView 3D/WASM visualizer host IPC
  ipcMain.handle('socrates:viz3d:mount', (event, rawOptions: unknown) => {
    assertTrustedMainSender(event);
    if (!visualizerViewManager) {
      throw new Error('VisualizerViewManager not initialized.');
    }
    const parsed = MountViz3dSchema.parse(rawOptions);
    const handle = visualizerViewManager.mountView({
      id: parsed.id,
      plugin: parsed.plugin,
      theme: parsed.theme,
      bounds: parsed.bounds,
      hostSender: event.sender as unknown as WebContentsLike,
    });
    return {
      id: handle.id,
      plugin: handle.plugin,
      theme: handle.theme,
      bounds: handle.bounds,
    };
  });

  ipcMain.handle('socrates:viz3d:bounds', (event, id: unknown, rawBounds: unknown) => {
    assertTrustedMainSender(event);
    if (!visualizerViewManager) {
      throw new Error('VisualizerViewManager not initialized.');
    }
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Visualizer view id must be a non-empty string.');
    }
    const bounds = BoundsRectSchema.parse(rawBounds);
    return { ok: visualizerViewManager.updateBounds(id, bounds) };
  });

  ipcMain.handle('socrates:viz3d:unmount', (event, id: unknown) => {
    assertTrustedMainSender(event);
    if (!visualizerViewManager) {
      throw new Error('VisualizerViewManager not initialized.');
    }
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new Error('Visualizer view id must be a non-empty string.');
    }
    return { ok: visualizerViewManager.unmountView(id) };
  });

  ipcMain.handle('socrates:viz3d:stats', (event) => {
    assertTrustedMainSender(event);
    if (!visualizerViewManager) {
      throw new Error('VisualizerViewManager not initialized.');
    }
    return visualizerViewManager.getRecoveryStats();
  });
}

function buildVisualizerProtocolResponse(requestUrl: string): Response {
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
  if (parsed.protocol !== 'socrates-viz:' || parsed.hostname !== 'mount') {
    return new Response('Not Found', { status: 404 });
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  const plugin = segments[0];
  const theme = segments[1] === 'dark' ? 'dark' : 'light';
  const nonce = generateCspNonce();

  let html: string;
  switch (plugin) {
    case 'layered-svg':
      html = createLayeredSvgSrcdoc(nonce, theme);
      break;
    case 'step-diagram':
      html = createStepDiagramSrcdoc(nonce, theme);
      break;
    case 'three-cad':
      html = createThreeCadSrcdoc(nonce, theme);
      break;
    case 'code-lab':
      html = createCodeLabSrcdoc(nonce, theme);
      break;
    case 'interactive-schema':
      html = createInteractiveSchemaSrcdoc(nonce, theme);
      break;
    default:
      return new Response('Unknown visualizer plugin', { status: 404 });
  }

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': buildVisualizerCsp(nonce),
      'Cache-Control': 'no-store',
    },
  });
}

function registerVisualizerProtocol(): void {
  protocol.handle('socrates-viz', (request) => buildVisualizerProtocolResponse(request.url));
}

function configureRendererCsp(win: BrowserWindow): void {
  const devUrl = getRendererEntryUrl();
  const csp = devUrl
    ? "default-src 'self' http://localhost:* http://127.0.0.1:*; script-src 'self' 'unsafe-inline' http://localhost:* http://127.0.0.1:*; style-src 'self' 'unsafe-inline' http://localhost:* http://127.0.0.1:*; img-src 'self' data: blob:; frame-src 'self' data: blob: socrates-viz:; connect-src 'self' http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*;"
    : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'self' data: blob: socrates-viz:; connect-src 'none';";

  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    // Preserve the per-mount 128-bit nonce CSP served by `socrates-viz://`
    if (details.url.startsWith('socrates-viz://')) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function createMainWindow(appIcon?: NativeImage): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 920,
    minHeight: 620,
    show: !isSmokeTest,
    title: 'Socrates',
    ...(appIcon ? { icon: appIcon } : {}),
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

  const devUrl = getRendererEntryUrl();
  const rendererIndexPath = getRendererIndexPath();

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (
      !isAllowedNavigation({
        url,
        isPackaged: app.isPackaged,
        devUrl,
        rendererIndexPath,
      })
    ) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (
      !isAllowedNavigation({
        url,
        isPackaged: app.isPackaged,
        devUrl,
        rendererIndexPath,
      })
    ) {
      event.preventDefault();
    }
  });

  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(rendererIndexPath);
  }

  visualizerViewManager?.setParentContainer({
    addChildView: (view) =>
      win.contentView.addChildView(view as unknown as Electron.View),
    removeChildView: (view) =>
      win.contentView.removeChildView(view as unknown as Electron.View),
  });

  win.on('closed', () => {
    visualizerViewManager?.disposeAll();
    visualizerViewManager?.setParentContainer(null);
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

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

  visualizerViewManager?.disposeAll();
  vaultService?.dispose();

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

// Carbon #10: GPU crash logging, WebContentsView teardown/remount, and recovery reload
app.on('child-process-gone', (_event, details) => {
  if (details.type.toLowerCase() === 'gpu') {
    console.error('[Socrates] GPU child process gone:', details.reason, details.exitCode);
    visualizerViewManager?.handleGpuProcessGone(details);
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
      const appIcon = resolveAppIcon();
      if (process.platform === 'darwin' && appIcon) {
        app.dock?.setIcon(appIcon);
      }
      app.setAboutPanelOptions({
        applicationName: 'Socrates',
        applicationVersion: app.getVersion(),
        copyright: 'Copyright © 2026 TwoRivers Technologies (MIT + NO CLAUDE / MITNC-1.0)',
      });
      installApplicationMenu();
      registerVisualizerProtocol();

      const dataDir = resolveDataDir();
      vaultService = new VaultService({
        dataDir,
        safeStorage,
      });
      visualizerViewManager = createVisualizerViewManager();

      coreSupervisor = new CoreSupervisor({
        dataDir,
        socketPath: explicitSocketPath && explicitSocketPath.trim().length > 0 ? explicitSocketPath : undefined,
        isPackaged: app.isPackaged,
      });
      await coreSupervisor.start();
      await syncUnlockedSecretsToCore();

      registerIpcHandlers(dataDir);
      mainWindow = createMainWindow(appIcon);

      if (isSmokeTest) {
        mainWindow.webContents.once('did-finish-load', () => {
          if (mainWindow) {
            void runSmokeCheck(mainWindow);
          }
        });
      }

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          mainWindow = createMainWindow(appIcon);
        }
      });
    } catch (err) {
      const detail = err instanceof Error ? err.stack ?? err.message : String(err);
      console.error('[Socrates] Fatal startup error:', detail);
      if (!isSmokeTest) {
        try {
          dialog.showErrorBox(
            'Socrates Failed to Start',
            `Socrates encountered a fatal startup error:\n\n${detail}`,
          );
        } catch {
          // Ignore if dialog cannot be shown during early boot
        }
      }
      await shutdownCleanly();
      app.exit(1);
    }
  });
}
