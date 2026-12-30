import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { argon2id } from '@noble/hashes/argon2.js';
import {
  ProviderIdSchema,
  type ProviderId,
  type VaultMode,
  type VaultStatus,
} from '@socrates/contracts';

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  /** Linux-only in Electron; undefined on macOS (Keychain) and Windows (DPAPI). */
  getSelectedStorageBackend?: () => string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export const ALLOWED_SAFE_STORAGE_BACKENDS: ReadonlySet<string> = new Set([
  'keychain',
  'dpapi',
  'gnome_libsecret',
  'kwallet',
  'kwallet5',
  'kwallet6',
]);

export interface Argon2Params {
  t: number;
  m: number;
  p: number;
  dkLen: number;
}

export const DEFAULT_ARGON2_PARAMS: Argon2Params = {
  t: 3,
  m: 65536,
  p: 1,
  dkLen: 32,
};

const VAULT_AAD = Buffer.from('socrates-vault-v1', 'utf8');
const MIN_PASSPHRASE_LENGTH = 8;
export const MAX_SECRET_BYTES = 16 * 1024;

interface PassphraseVaultEnvelope {
  version: 1;
  kdf: 'argon2id';
  params: Argon2Params;
  saltB64: string;
  ivB64: string;
  authTagB64: string;
  ciphertextB64: string;
}

export const VAULT_ARGON2_BOUNDS = {
  minSaltBytes: 16,
  maxSaltBytes: 64,
  ivBytes: 12,
  authTagBytes: 16,
  dkLenBytes: 32,
  minTimeCost: 1,
  maxTimeCost: 16,
  minMemoryKiB: 8192,
  maxMemoryKiB: 524288,
  minParallelism: 1,
  maxParallelism: 8,
} as const;

export class VaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultError';
  }
}

export class VaultAuthError extends VaultError {
  constructor(message: string) {
    super(message);
    this.name = 'VaultAuthError';
  }
}

export class VaultLockedError extends VaultError {
  constructor(message: string) {
    super(message);
    this.name = 'VaultLockedError';
  }
}

export interface VaultServiceOptions {
  dataDir: string;
  safeStorage: SafeStorageAdapter;
  argon2Params?: Argon2Params;
  platform?: NodeJS.Platform;
}

function atomicWriteFile0600(targetPath: string, data: Buffer | string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, data, { mode: 0o600 });
  try {
    fs.chmodSync(tmpPath, 0o600);
  } catch {
    // Best-effort on platforms with limited POSIX permissions
  }
  fs.renameSync(tmpPath, targetPath);
  try {
    fs.chmodSync(targetPath, 0o600);
  } catch {
    // Best-effort on platforms with limited POSIX permissions
  }
}

export class VaultService {
  private readonly privateDir: string;
  private readonly keychainFilePath: string;
  private readonly passphraseFilePath: string;
  private readonly safeStorage: SafeStorageAdapter;
  private readonly argon2Params: Argon2Params;

  private readonly backend: string;
  private readonly rejectedBasicText: boolean;
  private readonly useOsKeychain: boolean;

  private unlocked = false;
  private secrets: Record<string, string> = {};
  private derivedKey: Uint8Array | null = null;
  private activeSalt: Buffer | null = null;
  private activeParams: Argon2Params;

  constructor(options: VaultServiceOptions) {
    this.privateDir = path.join(options.dataDir, 'private');
    this.keychainFilePath = path.join(this.privateDir, 'secrets.keychain.enc');
    this.passphraseFilePath = path.join(this.privateDir, 'secrets.vault.enc');
    this.safeStorage = options.safeStorage;
    this.argon2Params = options.argon2Params ?? DEFAULT_ARGON2_PARAMS;
    this.activeParams = this.argon2Params;

    const platform = options.platform ?? process.platform;
    const available = this.safeStorage.isEncryptionAvailable();
    const rawBackend =
      typeof this.safeStorage.getSelectedStorageBackend === 'function'
        ? this.safeStorage.getSelectedStorageBackend()
        : available && platform === 'darwin'
          ? 'keychain'
          : available && platform === 'win32'
            ? 'dpapi'
            : 'unknown';
    this.backend = rawBackend || 'unknown';
    this.rejectedBasicText = this.backend === 'basic_text';

    // Carbon #7: Hard-reject 'basic_text' (Chromium "peanuts" fallback) and 'unknown'
    this.useOsKeychain =
      available &&
      !this.rejectedBasicText &&
      ALLOWED_SAFE_STORAGE_BACKENDS.has(this.backend);

    if (this.useOsKeychain) {
      this.unlocked = true;
      this.loadKeychainSecrets();
    }
  }

  private loadKeychainSecrets(): void {
    if (!fs.existsSync(this.keychainFilePath)) {
      this.secrets = {};
      return;
    }
    const encrypted = fs.readFileSync(this.keychainFilePath);
    const decrypted = this.safeStorage.decryptString(encrypted);
    const parsed = JSON.parse(decrypted) as unknown;
    this.secrets = this.sanitizeSecretsMap(parsed);
  }

  private persistKeychainSecrets(): void {
    const json = JSON.stringify(this.secrets);
    const encrypted = this.safeStorage.encryptString(json);
    atomicWriteFile0600(this.keychainFilePath, encrypted);
  }

  private sanitizeSecretsMap(raw: unknown): Record<string, string> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {};
    }
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        clean[key] = value;
      }
    }
    return clean;
  }

  private hasPassphraseVaultOnDisk(): boolean {
    return fs.existsSync(this.passphraseFilePath);
  }

  private getConfiguredProviders(): ProviderId[] {
    if (!this.unlocked) {
      return [];
    }
    const result: ProviderId[] = [];
    for (const [key, value] of Object.entries(this.secrets)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = ProviderIdSchema.safeParse(key);
        if (parsed.success) {
          result.push(parsed.data);
        }
      }
    }
    return result;
  }

  getStatus(): VaultStatus {
    let mode: VaultMode;
    const hasPassphraseVault = this.hasPassphraseVaultOnDisk();

    if (this.useOsKeychain) {
      mode = 'os_keychain';
    } else if (this.unlocked) {
      mode = 'argon2id_passphrase';
    } else if (hasPassphraseVault) {
      mode = 'locked_passphrase_required';
    } else {
      mode = 'uninitialized';
    }

    return {
      mode,
      backend: this.backend,
      rejectedBasicText: this.rejectedBasicText,
      hasPassphraseVault,
      unlocked: this.unlocked,
      configuredProviders: this.getConfiguredProviders(),
    };
  }

  createPassphraseVault(passphrase: string): VaultStatus {
    if (this.useOsKeychain) {
      return this.getStatus();
    }
    if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
      throw new VaultAuthError(
        `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters long.`,
      );
    }

    const salt = crypto.randomBytes(16);
    const params = { ...this.argon2Params };
    const derived = argon2id(passphrase, salt, params);

    this.derivedKey = derived;
    this.activeSalt = salt;
    this.activeParams = params;
    this.secrets = {};
    this.unlocked = true;

    this.persistPassphraseVault();
    return this.getStatus();
  }

  private validateEnvelopeBeforeKdf(
    envelope: PassphraseVaultEnvelope,
    salt: Buffer,
    iv: Buffer,
    authTag: Buffer,
  ): void {
    const { t, m, p, dkLen } = envelope.params;
    const minMemoryKiB = Math.min(VAULT_ARGON2_BOUNDS.minMemoryKiB, this.argon2Params.m);

    if (
      salt.length < VAULT_ARGON2_BOUNDS.minSaltBytes ||
      salt.length > VAULT_ARGON2_BOUNDS.maxSaltBytes
    ) {
      throw new VaultError(
        `Invalid vault salt length: ${salt.length} bytes (expected ${VAULT_ARGON2_BOUNDS.minSaltBytes}-${VAULT_ARGON2_BOUNDS.maxSaltBytes}).`,
      );
    }
    if (iv.length !== VAULT_ARGON2_BOUNDS.ivBytes) {
      throw new VaultError(
        `Invalid vault IV length: ${iv.length} bytes (expected ${VAULT_ARGON2_BOUNDS.ivBytes}).`,
      );
    }
    if (authTag.length !== VAULT_ARGON2_BOUNDS.authTagBytes) {
      throw new VaultError(
        `Invalid vault GCM auth tag length: ${authTag.length} bytes (expected ${VAULT_ARGON2_BOUNDS.authTagBytes}).`,
      );
    }
    if (dkLen !== VAULT_ARGON2_BOUNDS.dkLenBytes) {
      throw new VaultError(
        `Invalid Argon2id dkLen: ${String(dkLen)} (expected ${VAULT_ARGON2_BOUNDS.dkLenBytes}).`,
      );
    }
    if (
      !Number.isInteger(t) ||
      t < VAULT_ARGON2_BOUNDS.minTimeCost ||
      t > VAULT_ARGON2_BOUNDS.maxTimeCost
    ) {
      throw new VaultError(
        `Invalid Argon2id time cost t=${String(t)} (expected integer ${VAULT_ARGON2_BOUNDS.minTimeCost}-${VAULT_ARGON2_BOUNDS.maxTimeCost}).`,
      );
    }
    if (!Number.isInteger(m) || m < minMemoryKiB || m > VAULT_ARGON2_BOUNDS.maxMemoryKiB) {
      throw new VaultError(
        `Invalid Argon2id memory cost m=${String(m)} (expected integer ${minMemoryKiB}-${VAULT_ARGON2_BOUNDS.maxMemoryKiB}).`,
      );
    }
    if (
      !Number.isInteger(p) ||
      p < VAULT_ARGON2_BOUNDS.minParallelism ||
      p > VAULT_ARGON2_BOUNDS.maxParallelism
    ) {
      throw new VaultError(
        `Invalid Argon2id parallelism p=${String(p)} (expected integer ${VAULT_ARGON2_BOUNDS.minParallelism}-${VAULT_ARGON2_BOUNDS.maxParallelism}).`,
      );
    }
  }

  unlockPassphraseVault(passphrase: string): VaultStatus {
    if (this.useOsKeychain) {
      return this.getStatus();
    }
    if (!this.hasPassphraseVaultOnDisk()) {
      throw new VaultAuthError('No passphrase vault exists yet.');
    }

    let envelope: PassphraseVaultEnvelope;
    try {
      const raw = fs.readFileSync(this.passphraseFilePath, 'utf8');
      envelope = JSON.parse(raw) as PassphraseVaultEnvelope;
    } catch {
      throw new VaultAuthError('Passphrase vault file is corrupted or unreadable.');
    }

    if (
      !envelope ||
      envelope.version !== 1 ||
      envelope.kdf !== 'argon2id' ||
      !envelope.params ||
      typeof envelope.saltB64 !== 'string' ||
      typeof envelope.ivB64 !== 'string' ||
      typeof envelope.authTagB64 !== 'string' ||
      typeof envelope.ciphertextB64 !== 'string'
    ) {
      throw new VaultAuthError('Invalid passphrase vault format.');
    }

    const salt = Buffer.from(envelope.saltB64, 'base64');
    const iv = Buffer.from(envelope.ivB64, 'base64');
    const authTag = Buffer.from(envelope.authTagB64, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertextB64, 'base64');

    // MED-06: Validate envelope parameters & buffer sizes BEFORE running argon2id
    this.validateEnvelopeBeforeKdf(envelope, salt, iv, authTag);

    const derived = argon2id(passphrase, salt, {
      t: envelope.params.t,
      m: envelope.params.m,
      p: envelope.params.p,
      dkLen: envelope.params.dkLen,
    });

    let plaintextBuf: Buffer | null = null;
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', derived, iv, {
        authTagLength: VAULT_ARGON2_BOUNDS.authTagBytes,
      });
      decipher.setAAD(VAULT_AAD);
      decipher.setAuthTag(authTag);
      plaintextBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const parsed = JSON.parse(plaintextBuf.toString('utf8')) as unknown;

      this.derivedKey?.fill(0);
      this.activeSalt?.fill(0);

      this.derivedKey = derived;
      this.activeSalt = salt;
      this.activeParams = { ...envelope.params };
      this.secrets = this.sanitizeSecretsMap(parsed);
      this.unlocked = true;
      return this.getStatus();
    } catch {
      derived.fill(0);
      throw new VaultAuthError('Incorrect passphrase or tampered vault.');
    } finally {
      plaintextBuf?.fill(0);
    }
  }

  private persistPassphraseVault(): void {
    if (!this.derivedKey || !this.activeSalt) {
      throw new VaultLockedError('Passphrase vault is locked.');
    }
    const iv = crypto.randomBytes(VAULT_ARGON2_BOUNDS.ivBytes);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.derivedKey, iv, {
      authTagLength: VAULT_ARGON2_BOUNDS.authTagBytes,
    });
    cipher.setAAD(VAULT_AAD);
    const plaintext = Buffer.from(JSON.stringify(this.secrets), 'utf8');
    let ciphertext: Buffer;
    let authTag: Buffer;
    try {
      ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      authTag = cipher.getAuthTag();
    } finally {
      plaintext.fill(0);
    }

    const envelope: PassphraseVaultEnvelope = {
      version: 1,
      kdf: 'argon2id',
      params: this.activeParams,
      saltB64: this.activeSalt.toString('base64'),
      ivB64: iv.toString('base64'),
      authTagB64: authTag.toString('base64'),
      ciphertextB64: ciphertext.toString('base64'),
    };

    atomicWriteFile0600(this.passphraseFilePath, JSON.stringify(envelope, null, 2));
  }

  setProviderKey(providerId: ProviderId, apiKey: string): VaultStatus {
    const validProvider = ProviderIdSchema.parse(providerId);
    if (!this.unlocked) {
      throw new VaultLockedError('Unlock or create the vault before saving an API key.');
    }
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new Error('API key cannot be empty.');
    }
    if (Buffer.byteLength(trimmed, 'utf8') > MAX_SECRET_BYTES) {
      throw new Error(
        `Credential exceeds maximum allowed size of ${MAX_SECRET_BYTES} bytes.`,
      );
    }

    this.secrets[validProvider] = trimmed;
    if (this.useOsKeychain) {
      this.persistKeychainSecrets();
    } else {
      this.persistPassphraseVault();
    }
    return this.getStatus();
  }

  clearProviderKey(providerId: ProviderId): VaultStatus {
    const validProvider = ProviderIdSchema.parse(providerId);
    if (!this.unlocked) {
      throw new VaultLockedError('Unlock the vault before clearing an API key.');
    }

    delete this.secrets[validProvider];
    if (this.useOsKeychain) {
      this.persistKeychainSecrets();
    } else {
      this.persistPassphraseVault();
    }
    return this.getStatus();
  }

  /**
   * MED-06: Zero derived key material in RAM and clear in-memory secrets.
   */
  lock(): void {
    if (this.derivedKey) {
      this.derivedKey.fill(0);
      this.derivedKey = null;
    }
    if (this.activeSalt) {
      this.activeSalt.fill(0);
      this.activeSalt = null;
    }
    for (const key of Object.keys(this.secrets)) {
      delete this.secrets[key];
    }
    this.secrets = {};
    if (!this.useOsKeychain) {
      this.unlocked = false;
    }
  }

  /**
   * MED-06: Permanently dispose vault state on application shutdown.
   */
  dispose(): void {
    if (this.derivedKey) {
      this.derivedKey.fill(0);
      this.derivedKey = null;
    }
    if (this.activeSalt) {
      this.activeSalt.fill(0);
      this.activeSalt = null;
    }
    for (const key of Object.keys(this.secrets)) {
      delete this.secrets[key];
    }
    this.secrets = {};
    this.unlocked = false;
  }

  /**
   * Main-process internal only — NEVER expose over Renderer IPC.
   */
  getUnlockedSecretsForCore(): Record<string, string> {
    if (!this.unlocked) {
      return {};
    }
    return { ...this.secrets };
  }
}
