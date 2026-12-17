import fs from 'node:fs';
import path from 'node:path';

export interface CoreSettings {
  onboardingComplete: boolean;
  offlineMode: boolean;
}

const DEFAULT_SETTINGS: CoreSettings = {
  onboardingComplete: false,
  offlineMode: true,
};

export class SettingsStore {
  readonly settingsPath: string;
  readonly #tmpPath: string;

  constructor(dataDir: string) {
    const privateDir = path.join(dataDir, 'private');
    this.settingsPath = path.join(privateDir, 'settings.json');
    this.#tmpPath = path.join(privateDir, 'settings.json.tmp');
  }

  read(): CoreSettings {
    if (!fs.existsSync(this.settingsPath)) {
      return { ...DEFAULT_SETTINGS };
    }
    try {
      const raw = fs.readFileSync(this.settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CoreSettings>;
      return {
        onboardingComplete:
          typeof parsed.onboardingComplete === 'boolean'
            ? parsed.onboardingComplete
            : DEFAULT_SETTINGS.onboardingComplete,
        offlineMode:
          typeof parsed.offlineMode === 'boolean'
            ? parsed.offlineMode
            : DEFAULT_SETTINGS.offlineMode,
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  write(settings: CoreSettings): CoreSettings {
    const normalized: CoreSettings = {
      onboardingComplete: Boolean(settings.onboardingComplete),
      offlineMode: Boolean(settings.offlineMode),
    };

    const privateDir = path.dirname(this.settingsPath);
    fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });

    fs.writeFileSync(this.#tmpPath, JSON.stringify(normalized, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    if (process.platform !== 'win32') {
      fs.chmodSync(this.#tmpPath, 0o600);
    }
    fs.renameSync(this.#tmpPath, this.settingsPath);
    return normalized;
  }

  update(patch: Partial<CoreSettings>): CoreSettings {
    const current = this.read();
    return this.write({
      onboardingComplete: patch.onboardingComplete ?? current.onboardingComplete,
      offlineMode: patch.offlineMode ?? current.offlineMode,
    });
  }
}
