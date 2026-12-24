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
}

ipcRenderer.on('socrates:core-port', (event) => {
  window.postMessage({ type: 'socrates:core-port' }, '*', event.ports);
});

ipcRenderer.on('socrates:viz3d-port', (event, payload: unknown) => {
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
};

contextBridge.exposeInMainWorld('socratesDesktop', api);
