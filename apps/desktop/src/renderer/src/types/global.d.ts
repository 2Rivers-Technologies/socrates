import type { ProviderId, VaultStatus } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

export interface AppMeta {
  version: string;
  platform: string;
  dataDir: string;
}

export interface SocratesDesktopApi {
  requestCorePort(): Promise<void>;
  getVaultStatus(): Promise<VaultStatus>;
  createPassphraseVault(passphrase: string): Promise<VaultStatus>;
  unlockPassphraseVault(passphrase: string): Promise<VaultStatus>;
  saveProviderKey(providerId: ProviderId, apiKey: string): Promise<VaultStatus>;
  clearProviderKey(providerId: ProviderId): Promise<VaultStatus>;
  getAppMeta(): Promise<AppMeta>;
}

declare global {
  interface Window {
    socratesDesktop?: SocratesDesktopApi;
    __SOCRATES_CORE_CLIENT__?: CoreRpcClientLike;
  }
}

export {};
