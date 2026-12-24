import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  Download,
  HelpCircle,
  KeyRound,
  Lock,
  Mic,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AppSettingsSnapshot,
  CoreRpcResult,
  FilmStylePreset,
  LanEngineConfig,
  ProviderId,
  RoleSlotSettings,
  SttDownloadState,
  SttEngineId,
  VaultStatus,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import type { SocratesDesktopApi } from '../types/global';

export interface SettingsPanelProps {
  coreClient: CoreRpcClientLike;
  desktopApi?: SocratesDesktopApi;
  vaultStatus: VaultStatus | null;
  onVaultStatusChange: (status: VaultStatus) => void;
  appliedMigrations: string[];
  enginePid: number;
  onClose: () => void;
}

const PROVIDER_LABELS: Record<ProviderId, string> = {
  opencode_go: 'OpenCode Go ($10/mo)',
  openrouter: 'OpenRouter',
  gemini: 'Google Gemini',
  vertex_ai: 'Google Vertex AI ($300 Trial / ADC)',
  anthropic: 'Anthropic',
  openai_compatible: 'OpenAI-Compatible / Ollama',
};

const BURN_EMOJI: Record<RoleSlotSettings['burnTier'], string> = {
  green: '🟢',
  amber: '🟠',
  red: '🔴',
};

const BURN_LABEL: Record<RoleSlotSettings['burnTier'], string> = {
  green: 'Light / flat',
  amber: 'Moderate',
  red: 'Heavy / metered',
};

type GraphSearchResult = CoreRpcResult<'graph.search'>;

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  coreClient,
  desktopApi,
  vaultStatus,
  onVaultStatusChange,
  appliedMigrations,
  enginePid,
  onClose,
}) => {
  const [settings, setSettings] = useState<AppSettingsSnapshot | null>(null);
  const [sttStatus, setSttStatus] = useState<SttDownloadState | null>(null);
  const [showKeyGuide, setShowKeyGuide] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Vault form state
  const [selectedProvider, setSelectedProvider] = useState<ProviderId>('opencode_go');
  const [passphraseInput, setPassphraseInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [vertexProjectId, setVertexProjectId] = useState('');
  const [vertexLocation, setVertexLocation] = useState('global');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Advanced local state
  const [budgetInput, setBudgetInput] = useState('25');
  const [localLlmUrl, setLocalLlmUrl] = useState('');
  const [localLlmModel, setLocalLlmModel] = useState('');
  const [lanConfig, setLanConfig] = useState<LanEngineConfig>({
    enabled: false,
    mode: 'disabled',
    endpointUrl: null,
    clientCertPath: null,
    clientKeyPath: null,
    caCertPath: null,
    rejectPlaintext: true,
  });
  const [lanValidationMsg, setLanValidationMsg] = useState<string | null>(null);
  const [slotDrafts, setSlotDrafts] = useState<
    Record<string, { providerId: string; modelId: string; customSystemPrompt: string }>
  >({});

  // Graph Explorer (FTS5)
  const [graphQuery, setGraphQuery] = useState('');
  const [graphResults, setGraphResults] = useState<GraphSearchResult | null>(null);
  const [searchingGraph, setSearchingGraph] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      coreClient.call('settings.get', {}),
      coreClient.call('stt.getStatus', {}),
    ])
      .then(([s, stt]) => {
        if (cancelled) return;
        setSettings(s);
        setSttStatus(stt);
        setBudgetInput(String(s.monthlyBudgetCapUsd));
        setLocalLlmUrl(s.localLlmBaseUrl ?? '');
        setLocalLlmModel(s.localLlmModel ?? '');
        setVertexProjectId(s.vertexProjectId ?? '');
        setVertexLocation(s.vertexLocation ?? 'global');
        if (s.lanEngine) {
          setLanConfig(s.lanEngine);
        }
        const drafts: Record<
          string,
          { providerId: string; modelId: string; customSystemPrompt: string }
        > = {};
        for (const slot of s.roleSlots) {
          drafts[slot.slot] = {
            providerId: slot.providerId,
            modelId: slot.modelId,
            customSystemPrompt: slot.customSystemPrompt ?? slot.defaultSystemPrompt,
          };
        }
        setSlotDrafts(drafts);
      })
      .catch((err) => {
        if (!cancelled) {
          setSettingsError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [coreClient]);

  const handleSaveProviderKey = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!desktopApi) return;
    setSettingsError(null);
    setSavingSettings(true);
    try {
      if (vaultStatus && !vaultStatus.unlocked) {
        const nextStatus = vaultStatus.hasPassphraseVault
          ? await desktopApi.unlockPassphraseVault(passphraseInput)
          : await desktopApi.createPassphraseVault(passphraseInput);
        onVaultStatusChange(nextStatus);
        setPassphraseInput('');
      }
      if (apiKeyInput.trim().length > 0) {
        const updated = await desktopApi.saveProviderKey(selectedProvider, apiKeyInput.trim());
        onVaultStatusChange(updated);
        setApiKeyInput('');
      }
      if (selectedProvider === 'vertex_ai') {
        const updatedSettings = await coreClient.call('settings.update', {
          vertexProjectId: vertexProjectId.trim() || null,
          vertexLocation: vertexLocation.trim() || 'global',
        });
        setSettings(updatedSettings);
      }
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingSettings(false);
    }
  };

  const handleClearKey = async (providerId: ProviderId): Promise<void> => {
    if (!desktopApi) return;
    setSettingsError(null);
    try {
      const updated = await desktopApi.clearProviderKey(providerId);
      onVaultStatusChange(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSttEngineChange = async (engine: SttEngineId): Promise<void> => {
    try {
      const updated = await coreClient.call('settings.update', { sttEngine: engine });
      setSettings(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartSttDownload = async (): Promise<void> => {
    const engine = settings?.sttEngine ?? 'parakeet-tdt-0.6b-v3';
    try {
      const next = await coreClient.call('stt.startDownload', { engine });
      setSttStatus(next);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelSttDownload = async (): Promise<void> => {
    try {
      const next = await coreClient.call('stt.cancelDownload', {});
      setSttStatus(next);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleMcp = async (): Promise<void> => {
    if (!settings) return;
    try {
      const updated = await coreClient.call('settings.update', {
        mcpEnabled: !settings.mcpEnabled,
      });
      setSettings(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFilmStyleChange = async (preset: FilmStylePreset): Promise<void> => {
    try {
      const updated = await coreClient.call('settings.update', { filmStylePreset: preset });
      setSettings(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleCodeShell = async (): Promise<void> => {
    if (!settings) return;
    try {
      const updated = await coreClient.call('settings.update', {
        codeShellOptIn: !settings.codeShellOptIn,
      });
      setSettings(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleValidateLanEndpoint = async (): Promise<void> => {
    setLanValidationMsg(null);
    try {
      const res = await coreClient.call('lan.validateEndpoint', lanConfig);
      setLanValidationMsg(
        res.valid
          ? `Valid (${res.normalizedUrl ?? 'OK'}): ${res.reason}`
          : `Rejected: ${res.reason}`,
      );
      if (res.valid) {
        const updated = await coreClient.call('settings.update', { lanEngine: lanConfig });
        setSettings(updated);
      }
    } catch (err) {
      setLanValidationMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveBudgetAndLocalLlm = async (): Promise<void> => {
    const cap = Number(budgetInput);
    try {
      const updated = await coreClient.call('settings.update', {
        monthlyBudgetCapUsd: Number.isFinite(cap) && cap > 0 ? cap : undefined,
        localLlmBaseUrl: localLlmUrl.trim() || null,
        localLlmModel: localLlmModel.trim() || null,
      });
      setSettings(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveSlot = async (slot: RoleSlotSettings): Promise<void> => {
    const draft = slotDrafts[slot.slot];
    if (!draft) return;
    try {
      const updated = await coreClient.call('settings.update', {
        slotOverride: {
          slot: slot.slot,
          providerId: draft.providerId,
          modelId: draft.modelId,
          customSystemPrompt:
            draft.customSystemPrompt.trim() === slot.defaultSystemPrompt.trim()
              ? null
              : draft.customSystemPrompt,
        },
      });
      setSettings(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResetSlotPrompt = async (slot: RoleSlotSettings): Promise<void> => {
    setSlotDrafts((prev) => ({
      ...prev,
      [slot.slot]: {
        ...(prev[slot.slot] ?? {
          providerId: slot.providerId,
          modelId: slot.modelId,
          customSystemPrompt: slot.defaultSystemPrompt,
        }),
        customSystemPrompt: slot.defaultSystemPrompt,
      },
    }));
    try {
      const updated = await coreClient.call('settings.update', {
        slotOverride: {
          slot: slot.slot,
          customSystemPrompt: null,
        },
      });
      setSettings(updated);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleGraphSearch = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!graphQuery.trim()) return;
    setSearchingGraph(true);
    try {
      const res = await coreClient.call('graph.search', {
        query: graphQuery.trim(),
        limit: 20,
      });
      setGraphResults(res);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSearchingGraph(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-sm text-[#6E6E73]">
            Simple 1-key AI setup, local speech-to-text, and privacy-first controls.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-3 py-1.5 text-xs font-medium text-[#6E6E73] hover:bg-black/[0.05] cursor-pointer"
        >
          Done
        </button>
      </div>

      {/* Vault & 1-Key Setup Card */}
      <div className="apple-card rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-sm font-semibold">Vault &amp; 1-Key AI Setup</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowKeyGuide((prev) => !prev)}
              className="inline-flex items-center gap-1 text-xs text-[#0071E3] hover:underline cursor-pointer"
            >
              <HelpCircle className="h-3.5 w-3.5" />
              <span>? Which key should I pick?</span>
            </button>
            <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#424245]">
              {vaultStatus?.mode === 'os_keychain'
                ? `OS Keychain (${vaultStatus.backend})`
                : 'Argon2id + AES-256-GCM Vault'}
            </span>
          </div>
        </div>

        {showKeyGuide && (
          <div className="rounded-xl bg-[#F5F5F7] p-3.5 text-xs text-[#424245] space-y-1">
            <p className="font-semibold text-[#1D1D1F]">Plain-English Key Guide</p>
            <p>
              <strong>OpenCode Go ($10/mo):</strong> Best flat-rate choice for students — no
              per-token surprises.
            </p>
            <p>
              <strong>OpenRouter / Gemini:</strong> Pay-as-you-go; great if you already have a
              developer key. Zero keys still gives you full offline FSRS, lessons, and notes.
            </p>
          </div>
        )}

        {vaultStatus?.rejectedBasicText && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-50/70 p-3 text-xs text-amber-950 flex items-start gap-2">
            <Lock className="h-3.5 w-3.5 text-amber-700 shrink-0 mt-0.5" />
            <span>
              Chromium&apos;s plaintext <code>basic_text</code> backend was automatically rejected.
              Keys are protected by your local Argon2id + AES-256-GCM vault.
            </span>
          </div>
        )}

        {vaultStatus && vaultStatus.configuredProviders.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {vaultStatus.configuredProviders.map((pid) => (
              <div
                key={pid}
                className="inline-flex items-center gap-2 rounded-xl border border-black/[0.08] bg-[#FBFBFD] px-3 py-1.5 text-xs"
              >
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                <span className="font-medium">{PROVIDER_LABELS[pid] ?? pid}</span>
                <button
                  type="button"
                  onClick={() => void handleClearKey(pid)}
                  className="text-[#86868B] hover:text-red-600 ml-1 cursor-pointer"
                  title="Remove key"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleSaveProviderKey} className="space-y-3 pt-2 border-t border-black/[0.06]">
          <div className="flex items-center gap-2 text-xs font-medium text-[#1D1D1F]">
            <KeyRound className="h-3.5 w-3.5 text-[#6E6E73]" />
            <span>Add or Update API Key</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <select
              aria-label="AI Provider"
              value={selectedProvider}
              onChange={(e) => setSelectedProvider(e.target.value as ProviderId)}
              className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm focus:border-[#0071E3] focus:outline-none"
            >
              {(Object.keys(PROVIDER_LABELS) as ProviderId[]).map((pid) => (
                <option key={pid} value={pid}>
                  {PROVIDER_LABELS[pid]}
                </option>
              ))}
            </select>

            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                selectedProvider === 'vertex_ai'
                  ? 'Paste Vertex Express API Key OR User ADC JSON (adc.json)'
                  : 'Paste API key'
              }
              className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm focus:border-[#0071E3] focus:outline-none"
            />
          </div>

          {selectedProvider === 'vertex_ai' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                aria-label="Vertex Project ID"
                value={vertexProjectId}
                onChange={(e) => setVertexProjectId(e.target.value)}
                placeholder="Vertex Project ID (optional for Express key)"
                className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
              />
              <input
                type="text"
                aria-label="Vertex Location"
                value={vertexLocation}
                onChange={(e) => setVertexLocation(e.target.value)}
                placeholder="Vertex Location (default: global)"
                className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
              />
            </div>
          )}

          {vaultStatus && !vaultStatus.unlocked && (
            <input
              type="password"
              value={passphraseInput}
              onChange={(e) => setPassphraseInput(e.target.value)}
              placeholder={
                vaultStatus.hasPassphraseVault
                  ? 'Enter vault passphrase to unlock'
                  : 'Create vault passphrase (min 8 chars)'
              }
              className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm focus:border-[#0071E3] focus:outline-none"
              required
            />
          )}

          {settingsError && (
            <p className="text-xs text-red-600 font-medium">{settingsError}</p>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingSettings || (!apiKeyInput.trim() && !passphraseInput.trim())}
              className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
            >
              {savingSettings ? 'Saving...' : 'Save to Vault'}
            </button>
          </div>
        </form>
      </div>

      {/* Traffic-Light Burn Legend */}
      <div className="apple-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs font-semibold text-[#1D1D1F]">Subscription Burn Legend</div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-[#424245]">
          <span title="Fast, cheap, or flat-rate models ideal for daily tutoring">
            🟢 Green (light / flat)
          </span>
          <span title="Balanced reasoning or diagram generation">
            🟠 Amber (moderate)
          </span>
          <span title="Heavy multimodal/video/duplex models with metered burn">
            🔴 Red (heavy / metered)
          </span>
        </div>
      </div>

      {/* Local Speech-to-Text (STT) Card */}
      <div className="apple-card rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Mic className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-sm font-semibold">Local Speech-to-Text (STT)</h2>
          </div>
          <span className="text-[11px] text-[#6E6E73]">
            {sttStatus ? `Status: ${sttStatus.status}` : 'Loading...'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={settings?.sttEngine ?? 'parakeet-tdt-0.6b-v3'}
            onChange={(e) => void handleSttEngineChange(e.target.value as SttEngineId)}
            aria-label="Speech-to-text engine"
            className="flex-1 min-w-[240px] rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
          >
            <option value="parakeet-tdt-0.6b-v3">
              parakeet-tdt-0.6b-v3 ($0/min · 25 EU langs, default)
            </option>
            <option value="whisper.cpp">whisper.cpp (Catalan + 99 langs)</option>
            <option value="cloud_stt">cloud_stt (Cloud fallback)</option>
          </select>

          {sttStatus?.status === 'downloading' ? (
            <button
              type="button"
              onClick={() => void handleCancelSttDownload()}
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-100 cursor-pointer"
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleStartSttDownload()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1D1D1F] px-3.5 py-2 text-xs font-medium text-white hover:bg-black cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{sttStatus?.status === 'installed' ? 'Re-verify Model' : 'Download Model'}</span>
            </button>
          )}
        </div>

        {sttStatus && sttStatus.status === 'downloading' && (
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-black/[0.07] overflow-hidden">
              <div
                className="h-full bg-[#0071E3] transition-all"
                style={{ width: `${sttStatus.percent}%` }}
              />
            </div>
            <div className="text-[11px] text-[#6E6E73] text-right">
              {Math.round(sttStatus.percent)}%
            </div>
          </div>
        )}
      </div>

      {/* Collapsed Advanced Drawer (Closed by Default!) */}
      <div className="apple-card rounded-2xl overflow-hidden">
        <button
          type="button"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((prev) => !prev)}
          className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-black/[0.015] cursor-pointer"
        >
          <span className="text-sm font-medium text-[#1D1D1F]">Advanced</span>
          {showAdvanced ? (
            <ChevronDown className="h-4 w-4 text-[#6E6E73]" />
          ) : (
            <ChevronRight className="h-4 w-4 text-[#6E6E73]" />
          )}
        </button>

        {showAdvanced && (
          <div className="border-t border-black/[0.06] px-6 py-5 space-y-6">
            {/* 7 Swappable Role Slots + Editable System Prompts */}
            {settings && (
              <div className="space-y-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[#6E6E73]">
                  7 AI Role Slots &amp; Editable System Prompts
                </h3>
                <div className="space-y-3">
                  {settings.roleSlots.map((slot) => {
                    const draft = slotDrafts[slot.slot] ?? {
                      providerId: slot.providerId,
                      modelId: slot.modelId,
                      customSystemPrompt: slot.customSystemPrompt ?? slot.defaultSystemPrompt,
                    };
                    return (
                      <div
                        key={slot.slot}
                        className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span title={BURN_LABEL[slot.burnTier]}>
                              {BURN_EMOJI[slot.burnTier]}
                            </span>
                            <span className="text-xs font-semibold text-[#1D1D1F]">
                              {slot.label}
                            </span>
                            <span
                              title={slot.tooltip}
                              className="inline-flex items-center text-[#6E6E73] cursor-help"
                            >
                              <HelpCircle className="h-3.5 w-3.5" />
                            </span>
                          </div>
                          <span className="text-[11px] text-[#6E6E73]">
                            {BURN_LABEL[slot.burnTier]}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={draft.providerId}
                            onChange={(e) =>
                              setSlotDrafts((prev) => ({
                                ...prev,
                                [slot.slot]: { ...draft, providerId: e.target.value },
                              }))
                            }
                            aria-label={`${slot.label} provider`}
                            className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                          />
                          <input
                            type="text"
                            value={draft.modelId}
                            onChange={(e) =>
                              setSlotDrafts((prev) => ({
                                ...prev,
                                [slot.slot]: { ...draft, modelId: e.target.value },
                              }))
                            }
                            aria-label={`${slot.label} model`}
                            className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs font-mono"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <label className="text-[11px] font-medium text-[#6E6E73]">
                              System Prompt
                            </label>
                            <button
                              type="button"
                              onClick={() => void handleResetSlotPrompt(slot)}
                              className="inline-flex items-center gap-1 text-[11px] text-[#0071E3] hover:underline cursor-pointer"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Reset to Default</span>
                            </button>
                          </div>
                          <textarea
                            value={draft.customSystemPrompt}
                            onChange={(e) =>
                              setSlotDrafts((prev) => ({
                                ...prev,
                                [slot.slot]: { ...draft, customSystemPrompt: e.target.value },
                              }))
                            }
                            aria-label={`${slot.label} system prompt`}
                            rows={2}
                            className="w-full rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs focus:border-[#0071E3] focus:outline-none"
                          />
                        </div>

                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => void handleSaveSlot(slot)}
                            className="rounded-lg bg-[#1D1D1F] px-3 py-1 text-[11px] font-medium text-white hover:bg-black cursor-pointer"
                          >
                            Save Slot
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Monthly Spend Cap & Local LLM */}
            {settings && (
              <div className="rounded-xl border border-black/[0.08] p-4 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#1D1D1F]">
                    Monthly Spend Cap &amp; Local LLM (Ollama / llama.cpp / vLLM)
                  </span>
                  <span className="text-[#6E6E73]">
                    Spent MTD: ${settings.spentMtdUsd.toFixed(2)}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="number"
                    min={1}
                    value={budgetInput}
                    onChange={(e) => setBudgetInput(e.target.value)}
                    aria-label="Monthly spend cap USD"
                    placeholder="Cap ($)"
                    className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    value={localLlmUrl}
                    onChange={(e) => setLocalLlmUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434/v1"
                    aria-label="Local LLM Base URL"
                    className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    value={localLlmModel}
                    onChange={(e) => setLocalLlmModel(e.target.value)}
                    placeholder="Local model id"
                    aria-label="Local LLM Model"
                    className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleSaveBudgetAndLocalLlm()}
                    className="rounded-lg bg-[#0071E3] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0077ED] cursor-pointer"
                  >
                    Update Budget / Local LLM
                  </button>
                </div>
              </div>
            )}

            {/* Opt-In Local MCP Server Toggle */}
            {settings && (
              <div className="rounded-xl border border-black/[0.08] p-4 flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F]">
                    <Server className="h-3.5 w-3.5 text-[#0071E3]" />
                    <span>Opt-In Local MCP Server</span>
                  </div>
                  <p className="text-[11px] text-[#6E6E73]">
                    {settings.mcpEnabled && settings.mcpPort
                      ? `Listening on 127.0.0.1:${settings.mcpPort}`
                      : 'Disabled by default — allow external local agents to query your Knowledge Graph.'}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.mcpEnabled}
                  aria-label="Toggle Local MCP Server"
                  onClick={() => void handleToggleMcp()}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    settings.mcpEnabled
                      ? 'bg-[#0071E3] text-white'
                      : 'bg-black/[0.07] text-[#424245]'
                  }`}
                >
                  {settings.mcpEnabled ? 'Enabled' : 'Disabled'}
                </button>
              </div>
            )}

            {/* AI Film Director Style Preset & Tier 2 Code Shell Opt-In */}
            {settings && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-black/[0.08] p-4 space-y-2">
                  <label
                    htmlFor="film-style-select"
                    className="block text-xs font-semibold text-[#1D1D1F]"
                  >
                    AI Film Director Style Preset
                  </label>
                  <select
                    id="film-style-select"
                    aria-label="AI Film Director Style Preset"
                    value={settings.filmStylePreset ?? 'vox_editorial'}
                    onChange={(e) =>
                      void handleFilmStyleChange(e.target.value as FilmStylePreset)
                    }
                    className="w-full rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="vox_editorial">Vox Editorial</option>
                    <option value="3blue1brown">3Blue1Brown</option>
                    <option value="medical_atlas">Medical Atlas</option>
                  </select>
                </div>

                <div className="rounded-xl border border-black/[0.08] p-4 flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-[#1D1D1F]">
                      Tier 2 Local Code Shell
                    </div>
                    <p className="text-[11px] text-[#6E6E73]">
                      Opt-in isolated native PTY workspace.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(settings.codeShellOptIn)}
                    aria-label="Toggle Tier 2 Local Code Shell"
                    onClick={() => void handleToggleCodeShell()}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      settings.codeShellOptIn
                        ? 'bg-[#0071E3] text-white'
                        : 'bg-black/[0.07] text-[#424245]'
                    }`}
                  >
                    {settings.codeShellOptIn ? 'Enabled' : 'Disabled'}
                  </button>
                </div>
              </div>
            )}

            {/* LAN GPU-Rig Engine (mTLS / Tailscale) */}
            {settings && (
              <div className="rounded-xl border border-black/[0.08] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-[#1D1D1F]">
                    LAN GPU-Rig Engine (mTLS / Tailscale)
                  </div>
                  <span className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
                    Plaintext LAN tokens rejected
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    aria-label="LAN Engine Mode"
                    value={lanConfig.mode}
                    onChange={(e) => {
                      const mode = e.target.value as LanEngineConfig['mode'];
                      setLanConfig((prev) => ({
                        ...prev,
                        enabled: mode !== 'disabled',
                        mode,
                      }));
                    }}
                    className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="disabled">Disabled</option>
                    <option value="tailscale">Tailscale</option>
                    <option value="mtls">mTLS (Client Cert)</option>
                  </select>
                  <input
                    type="text"
                    aria-label="LAN Endpoint URL"
                    value={lanConfig.endpointUrl ?? ''}
                    onChange={(e) =>
                      setLanConfig((prev) => ({
                        ...prev,
                        endpointUrl: e.target.value || null,
                      }))
                    }
                    placeholder="https://gpu-rig.tailnet.ts.net:8443"
                    className="sm:col-span-2 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                {lanConfig.mode === 'mtls' && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={lanConfig.clientCertPath ?? ''}
                      onChange={(e) =>
                        setLanConfig((prev) => ({
                          ...prev,
                          clientCertPath: e.target.value || null,
                        }))
                      }
                      placeholder="Client cert path (.pem)"
                      className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={lanConfig.clientKeyPath ?? ''}
                      onChange={(e) =>
                        setLanConfig((prev) => ({
                          ...prev,
                          clientKeyPath: e.target.value || null,
                        }))
                      }
                      placeholder="Client key path (.pem)"
                      className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={lanConfig.caCertPath ?? ''}
                      onChange={(e) =>
                        setLanConfig((prev) => ({
                          ...prev,
                          caCertPath: e.target.value || null,
                        }))
                      }
                      placeholder="CA cert path (.pem)"
                      className="rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#6E6E73]">
                    {lanValidationMsg ?? 'Validate mTLS or Tailscale HTTPS endpoint.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleValidateLanEndpoint()}
                    className="rounded-lg bg-[#1D1D1F] px-3 py-1.5 text-xs font-medium text-white hover:bg-black cursor-pointer"
                  >
                    Validate LAN Endpoint
                  </button>
                </div>
              </div>
            )}

            {/* Knowledge Graph Explorer (FTS5 Search) */}
            <div className="rounded-xl border border-black/[0.08] p-4 space-y-3">
              <div className="text-xs font-semibold text-[#1D1D1F]">
                Knowledge Graph Explorer (FTS5 Search)
              </div>
              <form onSubmit={handleGraphSearch} className="flex gap-2">
                <input
                  type="text"
                  value={graphQuery}
                  onChange={(e) => setGraphQuery(e.target.value)}
                  placeholder="Search concepts or verified propositions..."
                  className="flex-1 rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-xs focus:border-[#0071E3] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={searchingGraph || !graphQuery.trim()}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#1D1D1F] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                >
                  <Search className="h-3 w-3" />
                  <span>Search</span>
                </button>
              </form>

              {graphResults && (
                <div className="space-y-2 text-xs">
                  {graphResults.concepts.map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between rounded-lg bg-[#FBFBFD] px-3 py-2 border border-black/[0.06]"
                    >
                      <span className="font-medium text-[#1D1D1F]">{c.title}</span>
                      <div className="flex items-center gap-1">
                        {[0, 1, 2, 3, 4].map((dot) => (
                          <span
                            key={dot}
                            className={`h-1.5 w-1.5 rounded-full ${
                              dot < c.masteryLevel ? 'bg-[#0071E3]' : 'bg-black/[0.12]'
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                  {graphResults.propositions.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-lg bg-[#FBFBFD] px-3 py-2 border border-black/[0.06] text-[#424245]"
                    >
                      {p.statement}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Engine Diagnostics */}
            <div className="space-y-2.5 text-xs text-[#424245] pt-2 border-t border-black/[0.06]">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[#6E6E73]">
                  <Cpu className="h-3.5 w-3.5" />
                  Core Engine PID
                </span>
                <span className="font-mono">{enginePid}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[#6E6E73]">
                  <Database className="h-3.5 w-3.5" />
                  Applied SQLite Migrations
                </span>
                <span className="font-mono">
                  {appliedMigrations.length > 0 ? appliedMigrations.join(', ') : 'none'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[#6E6E73]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Hard Privacy Boundary
                </span>
                <span className="text-emerald-700 font-medium">
                  Enforced (private/ isolated from courses/)
                </span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
