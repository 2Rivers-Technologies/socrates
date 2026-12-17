import fs from 'node:fs';
import path from 'node:path';
import type { SttEngineId } from '@socrates/contracts';

export interface SlotOverrideEntry {
  providerId?: string;
  modelId?: string;
  customSystemPrompt?: string | null;
}

export interface CoreSettings {
  onboardingComplete: boolean;
  offlineMode: boolean;
  monthlyBudgetCapUsd: number;
  cloudBackupDir: string | null;
  localLlmBaseUrl: string | null;
  localLlmModel: string | null;
  sttEngine: SttEngineId;
  mcpEnabled: boolean;
  slotOverrides: Record<string, SlotOverrideEntry>;
}

const VALID_STT_ENGINES = new Set<SttEngineId>([
  'parakeet-tdt-0.6b-v3',
  'whisper.cpp',
  'cloud_stt',
]);

const DEFAULT_SETTINGS: CoreSettings = {
  onboardingComplete: false,
  offlineMode: true,
  monthlyBudgetCapUsd: 15,
  cloudBackupDir: null,
  localLlmBaseUrl: null,
  localLlmModel: null,
  sttEngine: 'parakeet-tdt-0.6b-v3',
  mcpEnabled: false,
  slotOverrides: {},
};

function sanitizeSlotOverrides(
  raw: unknown,
): Record<string, SlotOverrideEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, SlotOverrideEntry> = {};
  for (const [slot, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const entry = val as Record<string, unknown>;
    const normalized: SlotOverrideEntry = {};
    if (typeof entry.providerId === 'string' && entry.providerId.length > 0) {
      normalized.providerId = entry.providerId;
    }
    if (typeof entry.modelId === 'string' && entry.modelId.length > 0) {
      normalized.modelId = entry.modelId;
    }
    if (entry.customSystemPrompt === null) {
      normalized.customSystemPrompt = null;
    } else if (typeof entry.customSystemPrompt === 'string') {
      normalized.customSystemPrompt = entry.customSystemPrompt;
    }
    out[slot] = normalized;
  }
  return out;
}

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
      return { ...DEFAULT_SETTINGS, slotOverrides: {} };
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
        monthlyBudgetCapUsd:
          typeof parsed.monthlyBudgetCapUsd === 'number' &&
          Number.isFinite(parsed.monthlyBudgetCapUsd) &&
          parsed.monthlyBudgetCapUsd > 0
            ? parsed.monthlyBudgetCapUsd
            : DEFAULT_SETTINGS.monthlyBudgetCapUsd,
        cloudBackupDir:
          typeof parsed.cloudBackupDir === 'string' && parsed.cloudBackupDir.length > 0
            ? parsed.cloudBackupDir
            : null,
        localLlmBaseUrl:
          typeof parsed.localLlmBaseUrl === 'string' && parsed.localLlmBaseUrl.length > 0
            ? parsed.localLlmBaseUrl
            : null,
        localLlmModel:
          typeof parsed.localLlmModel === 'string' && parsed.localLlmModel.length > 0
            ? parsed.localLlmModel
            : null,
        sttEngine:
          typeof parsed.sttEngine === 'string' &&
          VALID_STT_ENGINES.has(parsed.sttEngine as SttEngineId)
            ? (parsed.sttEngine as SttEngineId)
            : DEFAULT_SETTINGS.sttEngine,
        mcpEnabled:
          typeof parsed.mcpEnabled === 'boolean'
            ? parsed.mcpEnabled
            : DEFAULT_SETTINGS.mcpEnabled,
        slotOverrides: sanitizeSlotOverrides(parsed.slotOverrides),
      };
    } catch {
      return { ...DEFAULT_SETTINGS, slotOverrides: {} };
    }
  }

  write(settings: CoreSettings): CoreSettings {
    const normalized: CoreSettings = {
      onboardingComplete: Boolean(settings.onboardingComplete),
      offlineMode: Boolean(settings.offlineMode),
      monthlyBudgetCapUsd:
        typeof settings.monthlyBudgetCapUsd === 'number' &&
        Number.isFinite(settings.monthlyBudgetCapUsd) &&
        settings.monthlyBudgetCapUsd > 0
          ? settings.monthlyBudgetCapUsd
          : DEFAULT_SETTINGS.monthlyBudgetCapUsd,
      cloudBackupDir:
        typeof settings.cloudBackupDir === 'string' && settings.cloudBackupDir.length > 0
          ? settings.cloudBackupDir
          : null,
      localLlmBaseUrl:
        typeof settings.localLlmBaseUrl === 'string' && settings.localLlmBaseUrl.length > 0
          ? settings.localLlmBaseUrl
          : null,
      localLlmModel:
        typeof settings.localLlmModel === 'string' && settings.localLlmModel.length > 0
          ? settings.localLlmModel
          : null,
      sttEngine: VALID_STT_ENGINES.has(settings.sttEngine)
        ? settings.sttEngine
        : DEFAULT_SETTINGS.sttEngine,
      mcpEnabled: Boolean(settings.mcpEnabled),
      slotOverrides: sanitizeSlotOverrides(settings.slotOverrides),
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
      monthlyBudgetCapUsd: patch.monthlyBudgetCapUsd ?? current.monthlyBudgetCapUsd,
      cloudBackupDir:
        patch.cloudBackupDir !== undefined ? patch.cloudBackupDir : current.cloudBackupDir,
      localLlmBaseUrl:
        patch.localLlmBaseUrl !== undefined ? patch.localLlmBaseUrl : current.localLlmBaseUrl,
      localLlmModel:
        patch.localLlmModel !== undefined ? patch.localLlmModel : current.localLlmModel,
      sttEngine: patch.sttEngine ?? current.sttEngine,
      mcpEnabled: patch.mcpEnabled ?? current.mcpEnabled,
      slotOverrides: patch.slotOverrides ?? current.slotOverrides,
    });
  }
}
