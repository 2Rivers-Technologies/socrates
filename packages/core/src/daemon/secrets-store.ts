export interface SecretsInjectResult {
  configuredProviders: string[];
  hasAnyKey: boolean;
}

export interface SecretsStatusResult {
  hasAnyKey: boolean;
  configuredProviders: string[];
  mode: 'online' | 'zero_ai_offline';
}

export class SecretsStore {
  readonly #secrets = new Map<string, string>();

  inject(secrets: Record<string, string>): SecretsInjectResult {
    // Authoritative snapshot replacement so keys cleared in Main vanish immediately from Core RAM.
    this.#secrets.clear();
    for (const [providerId, rawValue] of Object.entries(secrets)) {
      const trimmed = rawValue.trim();
      if (trimmed.length > 0) {
        this.#secrets.set(providerId, trimmed);
      }
    }
    const configuredProviders = this.#getConfiguredProviders();
    return {
      configuredProviders,
      hasAnyKey: configuredProviders.length > 0,
    };
  }

  clear(): void {
    this.#secrets.clear();
  }

  getStatus(): SecretsStatusResult {
    const configuredProviders = this.#getConfiguredProviders();
    const hasAnyKey = configuredProviders.length > 0;
    return {
      hasAnyKey,
      configuredProviders,
      mode: hasAnyKey ? 'online' : 'zero_ai_offline',
    };
  }

  /** Internal Core use only — never exposed over RPC. */
  getSecret(providerId: string): string | undefined {
    return this.#secrets.get(providerId);
  }

  toJSON(): SecretsStatusResult {
    return this.getStatus();
  }

  [Symbol.for('nodejs.util.inspect.custom')](): SecretsStatusResult {
    return this.getStatus();
  }

  #getConfiguredProviders(): string[] {
    return Array.from(this.#secrets.keys()).sort();
  }
}
