import { contextBridge, ipcRenderer } from 'electron';
import type { ProviderId, VaultStatus } from '@socrates/contracts';

export interface AppMeta {
  version: string;
  platform: string;
  dataDir: string;
}

export interface Visualizer3dBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Visualizer3dMountOptions {
  id: string;
  plugin: 'three-cad' | 'code-lab';
  theme?: 'light' | 'dark';
  bounds: Visualizer3dBounds;
}

export interface Visualizer3dMountResult {
  id: string;
  plugin: 'three-cad' | 'code-lab';
  theme: 'light' | 'dark';
  bounds: Visualizer3dBounds;
}

export interface Visualizer3dRecoveryStats {
  activeCount: number;
  activeIds: string[];
  gpuRecoveryCount: number;
  recoveredViewsCount: number;
  lastGpuRecoveryAt: string | null;
  lastGpuGoneReason: string | null;
}

export interface SocratesDesktopApi {
  requestCorePort(): Promise<void>;
  getVaultStatus(): Promise<VaultStatus>;
  createPassphraseVault(passphrase: string): Promise<VaultStatus>;
  unlockPassphraseVault(passphrase: string): Promise<VaultStatus>;
  saveProviderKey(providerId: ProviderId, apiKey: string): Promise<VaultStatus>;
  clearProviderKey(providerId: ProviderId): Promise<VaultStatus>;
  getAppMeta(): Promise<AppMeta>;
  mountVisualizer3d(options: Visualizer3dMountOptions): Promise<Visualizer3dMountResult>;
  updateVisualizer3dBounds(id: string, bounds: Visualizer3dBounds): Promise<{ ok: boolean }>;
  unmountVisualizer3d(id: string): Promise<{ ok: boolean }>;
  getVisualizer3dStats(): Promise<Visualizer3dRecoveryStats>;
  shellSetOptIn(params: { enabled: boolean }): Promise<Record<string, unknown>>;
  shellExecCommand(params: {
    courseId: string;
    command: string;
    cwd?: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>>;
  pickDirectory(title?: string): Promise<{ cancelled: boolean; path?: string }>;
  importCourseFolder(params: {
    sourceDir?: string;
    overwrite?: boolean;
  }): Promise<Record<string, unknown>>;
  exportCourseFolder(params: {
    courseId: string;
    targetDir?: string;
  }): Promise<Record<string, unknown>>;
  runBackupNow(params?: {
    targetDir?: string;
    targetCloudDir?: string;
  }): Promise<Record<string, unknown>>;
  lintCourseDir(params: { courseDir?: string }): Promise<Record<string, unknown>>;
}

// LOW-02: Enforce top-level window + one-shot guard so core port cannot be re-delivered
let corePortDelivered = false;

ipcRenderer.on('socrates:core-port', (event) => {
  if (corePortDelivered || window.top !== window) {
    return;
  }
  if (!event.ports || event.ports.length === 0) {
    return;
  }
  corePortDelivered = true;
  window.postMessage({ type: 'socrates:core-port' }, '*', event.ports);
});

ipcRenderer.on('socrates:viz3d-port', (event, payload: unknown) => {
  if (window.top !== window) {
    return;
  }
  window.postMessage({ type: 'socrates:viz3d-port', payload }, '*', event.ports);
});

const api: SocratesDesktopApi = {
  requestCorePort: () => ipcRenderer.invoke('socrates:request-core-port'),
  getVaultStatus: () => ipcRenderer.invoke('socrates:vault:status'),
  createPassphraseVault: (passphrase: string) =>
    ipcRenderer.invoke('socrates:vault:create', passphrase),
  unlockPassphraseVault: (passphrase: string) =>
    ipcRenderer.invoke('socrates:vault:unlock', passphrase),
  saveProviderKey: (providerId: ProviderId, apiKey: string) =>
    ipcRenderer.invoke('socrates:vault:save-key', providerId, apiKey),
  clearProviderKey: (providerId: ProviderId) =>
    ipcRenderer.invoke('socrates:vault:clear-key', providerId),
  getAppMeta: () => ipcRenderer.invoke('socrates:app:meta'),
  mountVisualizer3d: (options: Visualizer3dMountOptions) =>
    ipcRenderer.invoke('socrates:viz3d:mount', options),
  updateVisualizer3dBounds: (id: string, bounds: Visualizer3dBounds) =>
    ipcRenderer.invoke('socrates:viz3d:bounds', id, bounds),
  unmountVisualizer3d: (id: string) => ipcRenderer.invoke('socrates:viz3d:unmount', id),
  getVisualizer3dStats: () => ipcRenderer.invoke('socrates:viz3d:stats'),
  shellSetOptIn: (params: { enabled: boolean }) =>
    ipcRenderer.invoke('socrates:shell:setOptIn', params),
  shellExecCommand: (params: {
    courseId: string;
    command: string;
    cwd?: string;
    timeoutMs?: number;
  }) => ipcRenderer.invoke('socrates:shell:execCommand', params),
  pickDirectory: (title?: string) =>
    ipcRenderer.invoke('socrates:dialog:pickDirectory', { title }),
  importCourseFolder: (params: {
    sourceDir?: string;
    sourceDirs?: string[];
    overwrite?: boolean;
  }) => ipcRenderer.invoke('socrates:courses:importFolder', params),
  exportCourseFolder: (params: { courseId: string; targetDir?: string }) =>
    ipcRenderer.invoke('socrates:courses:exportFolder', params),
  runBackupNow: (params?: { targetDir?: string; targetCloudDir?: string }) =>
    ipcRenderer.invoke('socrates:backup:runNow', params ?? {}),
  lintCourseDir: (params: { courseDir?: string }) =>
    ipcRenderer.invoke('socrates:registry:lintCourseDir', params),
};

contextBridge.exposeInMainWorld('socratesDesktop', api);
