import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VaultAuthError,
  VaultService,
  type SafeStorageAdapter,
} from '../src/main/vault.js';

const FAST_ARGON2 = { t: 1, m: 1024, p: 1, dkLen: 32 };

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'socrates-vault-test-'));
}

describe('VaultService (Carbon #7)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('hard-rejects basic_text backend and never calls safeStorage.encryptString', () => {
    const dataDir = makeTempDir();
    tempDirs.push(dataDir);

    const encryptSpy = vi.fn(() => Buffer.from('should-not-happen'));
    const adapter: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'basic_text',
      encryptString: encryptSpy,
      decryptString: () => '',
    };

    const vault = new VaultService({
      dataDir,
      safeStorage: adapter,
      argon2Params: FAST_ARGON2,
    });

    const status = vault.getStatus();
    expect(status.rejectedBasicText).toBe(true);
    expect(status.mode).toBe('uninitialized');
    expect(status.unlocked).toBe(false);

    vault.createPassphraseVault('correct-horse-battery');
    vault.setProviderKey('opencode_go', 'sk-test-secret-12345');

    expect(encryptSpy).not.toHaveBeenCalled();
    expect(vault.getStatus().mode).toBe('argon2id_passphrase');
    expect(fs.existsSync(path.join(dataDir, 'private', 'secrets.vault.enc'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'private', 'secrets.keychain.enc'))).toBe(false);
  });

  it('creates, persists with 0600 perms, reloads, unlocks, and rejects wrong passphrase or tampering', () => {
    const dataDir = makeTempDir();
    tempDirs.push(dataDir);

    const adapter: SafeStorageAdapter = {
      isEncryptionAvailable: () => false,
      getSelectedStorageBackend: () => 'unknown',
      encryptString: () => Buffer.alloc(0),
      decryptString: () => '',
    };

    const vault1 = new VaultService({
      dataDir,
      safeStorage: adapter,
      argon2Params: FAST_ARGON2,
    });

    expect(() => vault1.createPassphraseVault('short')).toThrow(VaultAuthError);

    vault1.createPassphraseVault('my-strong-passphrase');
    vault1.setProviderKey('openrouter', 'or-secret-key-999');

    const vaultPath = path.join(dataDir, 'private', 'secrets.vault.enc');
    const stat = fs.statSync(vaultPath);
    if (process.platform !== 'win32') {
      expect(stat.mode & 0o777).toBe(0o600);
    }

    // Reload from disk in a fresh VaultService instance
    const vault2 = new VaultService({
      dataDir,
      safeStorage: adapter,
      argon2Params: FAST_ARGON2,
    });

    expect(vault2.getStatus().mode).toBe('locked_passphrase_required');
    expect(vault2.getStatus().unlocked).toBe(false);
    expect(vault2.getUnlockedSecretsForCore()).toEqual({});

    expect(() => vault2.unlockPassphraseVault('wrong-passphrase')).toThrow(VaultAuthError);

    const unlockedStatus = vault2.unlockPassphraseVault('my-strong-passphrase');
    expect(unlockedStatus.unlocked).toBe(true);
    expect(unlockedStatus.mode).toBe('argon2id_passphrase');
    expect(unlockedStatus.configuredProviders).toEqual(['openrouter']);
    expect(vault2.getUnlockedSecretsForCore()).toEqual({
      openrouter: 'or-secret-key-999',
    });

    // Tamper with ciphertext on disk -> must fail GCM authentication
    const envelope = JSON.parse(fs.readFileSync(vaultPath, 'utf8')) as {
      ciphertextB64: string;
    };
    const buf = Buffer.from(envelope.ciphertextB64, 'base64');
    buf[0] = buf[0] ^ 0xff;
    envelope.ciphertextB64 = buf.toString('base64');
    fs.writeFileSync(vaultPath, JSON.stringify(envelope), { mode: 0o600 });

    const vault3 = new VaultService({
      dataDir,
      safeStorage: adapter,
      argon2Params: FAST_ARGON2,
    });
    expect(() => vault3.unlockPassphraseVault('my-strong-passphrase')).toThrow(VaultAuthError);
  });

  it('uses OS keychain for allowed backends and never exposes secrets in getStatus()', () => {
    const dataDir = makeTempDir();
    tempDirs.push(dataDir);

    const adapter: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptString: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
      decryptString: (enc) => enc.toString('utf8').replace(/^ENC:/, ''),
    };

    const vault = new VaultService({
      dataDir,
      safeStorage: adapter,
      argon2Params: FAST_ARGON2,
    });

    expect(vault.getStatus().mode).toBe('os_keychain');
    expect(vault.getStatus().rejectedBasicText).toBe(false);
    expect(vault.getStatus().unlocked).toBe(true);

    const secretValue = 'AIzaSy-super-secret-key';
    vault.setProviderKey('gemini', secretValue);

    const status = vault.getStatus();
    expect(status.configuredProviders).toEqual(['gemini']);
    expect(JSON.stringify(status)).not.toContain(secretValue);

    // Reload from disk with same OS keychain adapter
    const reloaded = new VaultService({
      dataDir,
      safeStorage: adapter,
      argon2Params: FAST_ARGON2,
    });
    expect(reloaded.getUnlockedSecretsForCore()).toEqual({ gemini: secretValue });
  });

  it('supports macOS Keychain when getSelectedStorageBackend is undefined (Linux-only API)', () => {
    const dataDir = makeTempDir();
    const adapter: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`mac-kc:${plain}`, 'utf8'),
      decryptString: (buf) => buf.toString('utf8').replace(/^mac-kc:/, ''),
    };

    const vault = new VaultService({
      dataDir,
      safeStorage: adapter,
      argon2Params: FAST_ARGON2,
      platform: 'darwin',
    });
    const status = vault.getStatus();
    expect(status.mode).toBe('os_keychain');
    expect(status.backend).toBe('keychain');
    expect(status.rejectedBasicText).toBe(false);
    expect(status.unlocked).toBe(true);
  });

  it('stores and retrieves vertex_ai Express keys and multi-line ADC JSON (up to 16 KB) across both vault modes', () => {
    const multiLineAdcJson = JSON.stringify(
      {
        type: 'authorized_user',
        client_id: '1234567890-example.apps.googleusercontent.com',
        client_secret: 'GOCSPX-example-secret-token',
        refresh_token: '1//0g-example-refresh-token-value',
        quota_project_id: 'socrates-demo-vertex-project',
        universe_domain: 'googleapis.com',
      },
      null,
      2,
    );

    // 1. Argon2id passphrase vault mode
    const passphraseDir = makeTempDir();
    tempDirs.push(passphraseDir);

    const noKeychainAdapter: SafeStorageAdapter = {
      isEncryptionAvailable: () => false,
      getSelectedStorageBackend: () => 'unknown',
      encryptString: () => Buffer.alloc(0),
      decryptString: () => '',
    };

    const passVault1 = new VaultService({
      dataDir: passphraseDir,
      safeStorage: noKeychainAdapter,
      argon2Params: FAST_ARGON2,
    });
    passVault1.createPassphraseVault('vertex-vault-passphrase');
    const passStatus = passVault1.setProviderKey('vertex_ai', multiLineAdcJson);

    expect(passStatus.configuredProviders).toContain('vertex_ai');
    expect(JSON.stringify(passStatus)).not.toContain('GOCSPX-example-secret-token');

    // Reload from disk and unlock
    const passVault2 = new VaultService({
      dataDir: passphraseDir,
      safeStorage: noKeychainAdapter,
      argon2Params: FAST_ARGON2,
    });
    passVault2.unlockPassphraseVault('vertex-vault-passphrase');
    expect(passVault2.getUnlockedSecretsForCore().vertex_ai).toBe(multiLineAdcJson);
    expect(JSON.parse(passVault2.getUnlockedSecretsForCore().vertex_ai)).toMatchObject({
      type: 'authorized_user',
      quota_project_id: 'socrates-demo-vertex-project',
    });

    // 2. OS Keychain mode with Express API key and then multi-line ADC JSON up to 16 KB
    const keychainDir = makeTempDir();
    tempDirs.push(keychainDir);

    const keychainAdapter: SafeStorageAdapter = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptString: (plain) => Buffer.from(`KC:${plain}`, 'utf8'),
      decryptString: (buf) => buf.toString('utf8').replace(/^KC:/, ''),
    };

    const kcVault1 = new VaultService({
      dataDir: keychainDir,
      safeStorage: keychainAdapter,
      argon2Params: FAST_ARGON2,
    });
    kcVault1.setProviderKey('vertex_ai', 'AQ.Ab8RN6-vertex-express-key');
    expect(kcVault1.getUnlockedSecretsForCore().vertex_ai).toBe('AQ.Ab8RN6-vertex-express-key');

    // Replace with large multi-line ADC JSON near 16 KB limit
    const paddedAdcJson = JSON.stringify(
      {
        type: 'authorized_user',
        client_id: '1234567890-example.apps.googleusercontent.com',
        client_secret: 'GOCSPX-large-adc-secret',
        refresh_token: 'r'.repeat(8192),
        quota_project_id: 'socrates-demo-vertex-project',
      },
      null,
      2,
    );
    expect(Buffer.byteLength(paddedAdcJson, 'utf8')).toBeLessThanOrEqual(16 * 1024);
    kcVault1.setProviderKey('vertex_ai', paddedAdcJson);

    const kcVault2 = new VaultService({
      dataDir: keychainDir,
      safeStorage: keychainAdapter,
      argon2Params: FAST_ARGON2,
    });
    expect(kcVault2.getStatus().configuredProviders).toEqual(['vertex_ai']);
    expect(kcVault2.getUnlockedSecretsForCore().vertex_ai).toBe(paddedAdcJson);

    // Reject oversized (> 16 KB) credentials cleanly
    expect(() => kcVault2.setProviderKey('vertex_ai', 'x'.repeat(16 * 1024 + 1))).toThrow(
      /maximum allowed size/i,
    );
  });
});
