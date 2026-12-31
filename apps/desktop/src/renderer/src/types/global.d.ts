import type { ProviderId, VaultStatus } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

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
  }): Promise<Record<string, unknown>>;
  pickDirectory(title?: string): Promise<{ cancelled: boolean; path?: string }>;
  importCourseFolder(params: {
    sourceDir?: string;
    sourceDirs?: string[];
    overwrite?: boolean;
  }): Promise<Record<string, unknown>>;
  exportCourseFolder(params: {
    courseId: string;
    targetDir?: string;
  }): Promise<Record<string, unknown>>;
  runBackupNow(params?: {
    targetCloudDir?: string;
    targetDir?: string;
  }): Promise<Record<string, unknown>>;
  lintCourseDir(params: { courseDir?: string }): Promise<Record<string, unknown>>;
}

declare global {
  interface Window {
    socratesDesktop?: SocratesDesktopApi;
    __SOCRATES_CORE_CLIENT__?: CoreRpcClientLike;
  }
}

export {};
