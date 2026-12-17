import { contextBridge, ipcRenderer } from 'electron';
import type { ProviderId, VaultStatus } from '@socrates/contracts';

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

ipcRenderer.on('socrates:core-port', (event) => {
  window.postMessage({ type: 'socrates:core-port' }, '*', event.ports);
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
};

contextBridge.exposeInMainWorld('socratesDesktop', api);
