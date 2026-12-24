import React, { useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import type { CourseCardSummary, ProviderId, VaultStatus } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import type { SocratesDesktopApi } from '../types/global';

interface StarterPackOption {
  slug: string;
  title: string;
  subtitle: string;
  badge: string;
}

const STARTER_PACKS: StarterPackOption[] = [
  {
    slug: 'socrates-feature-showcase',
    title: 'Socrates Feature Showcase — All Modes',
    subtitle: 'Interactive 3D Heart, 3D CAD Drone, Python & C Code Labs, Film Director & Defense tour',
    badge: 'All-Features Tour',
  },
  {
    slug: 'mir-cardiology',
    title: 'MIR Cardiology — Starter Pack',
    subtitle: 'Cardiac cycle, ECG reasoning & verified clinical vignettes',
    badge: 'Medical Board',
  },
  {
    slug: 'stanford-cs336',
    title: 'Stanford CS336 — LLM from Scratch',
    subtitle: 'Transformers, attention math, tokenization & scaling laws',
    badge: 'CS / Systems',
  },
];

const PROVIDER_OPTIONS: { id: ProviderId; label: string; hint: string }[] = [
  {
    id: 'opencode_go',
    label: 'OpenCode Go ($10/mo)',
    hint: 'Best value flat-rate key for everyday tutoring & course building.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    hint: 'Pay-as-you-go access to DeepSeek V4.1 Flash, Claude, and more.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini (AI Studio)',
    hint: 'Great for multimodal diagrams & live voice; works with Developer credits.',
  },
  {
    id: 'vertex_ai',
    label: 'Google Vertex AI ($300 Trial / ADC)',
    hint: 'Supports Vertex Express API Key or pasted User ADC JSON (adc.json).',
  },
];

export interface OnboardingWizardProps {
  coreClient: CoreRpcClientLike;
  desktopApi?: SocratesDesktopApi;
  vaultStatus: VaultStatus | null;
  onVaultStatusChange: (status: VaultStatus) => void;
  onComplete: (courses: CourseCardSummary[]) => void;
}

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({
  coreClient,
  desktopApi,
  vaultStatus,
  onVaultStatusChange,
  onComplete,
}) => {
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([
    'socrates-feature-showcase',
    'mir-cardiology',
    'stanford-cs336',
  ]);
  const [showKeyPanel, setShowKeyPanel] = useState(false);
  const [showGuideTooltip, setShowGuideTooltip] = useState(false);
  const [providerId, setProviderId] = useState<ProviderId>('opencode_go');
  const [passphrase, setPassphrase] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [vertexProjectId, setVertexProjectId] = useState('');
  const [vertexLocation, setVertexLocation] = useState('global');
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const hasSavedKey = (vaultStatus?.configuredProviders.length ?? 0) > 0;
  const needsPassphraseCreate =
    vaultStatus !== null && !vaultStatus.unlocked && !vaultStatus.hasPassphraseVault;
  const needsPassphraseUnlock =
    vaultStatus !== null && !vaultStatus.unlocked && vaultStatus.hasPassphraseVault;

  const togglePack = (slug: string): void => {
    setSelectedSlugs((prev) =>
      prev.includes(slug) ? prev.filter((item) => item !== slug) : [...prev, slug],
    );
  };

  const handleSaveKey = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!desktopApi) return;
    setVaultError(null);
    setSavingKey(true);
    try {
      let currentStatus = vaultStatus;
      if (needsPassphraseCreate) {
        currentStatus = await desktopApi.createPassphraseVault(passphrase);
        onVaultStatusChange(currentStatus);
      } else if (needsPassphraseUnlock) {
        currentStatus = await desktopApi.unlockPassphraseVault(passphrase);
        onVaultStatusChange(currentStatus);
      }

      if (apiKey.trim().length > 0) {
        const updated = await desktopApi.saveProviderKey(providerId, apiKey.trim());
        onVaultStatusChange(updated);
        setApiKey('');
      }
      if (providerId === 'vertex_ai') {
        await coreClient.call('settings.update', {
          vertexProjectId: vertexProjectId.trim() || null,
          vertexLocation: vertexLocation.trim() || 'global',
        });
      }
      setPassphrase('');
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingKey(false);
    }
  };

  const handleStart = async (): Promise<void> => {
    setSubmitError(null);
    setSubmitting(true);
    try {
      const result = await coreClient.call('onboarding.complete', {
        starterPackSlugs: selectedSlugs,
        offlineMode: !hasSavedKey,
      });
      onComplete(result.courses);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FBFBFD] flex items-center justify-center px-6 py-12">
      <div className="w-full max-w-[600px] space-y-6">
        {/* Header */}
        <div className="text-center space-y-2.5">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.04] px-3 py-1 text-xs font-medium text-[#6E6E73]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#0071E3]" />
            <span>Local-First · Private · Works Offline</span>
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#1D1D1F]">
            Welcome to Socrates
          </h1>
          <p className="text-[15px] leading-relaxed text-[#6E6E73] max-w-md mx-auto">
            Active recall, source-grounded mastery, and frictionless review. Start immediately with
            zero API keys, or connect one whenever you are ready.
          </p>
        </div>

        {/* Starter Course Packs */}
        <div className="apple-card rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[#0071E3]" />
              <h2 className="text-sm font-semibold text-[#1D1D1F]">Starter Course Packs</h2>
            </div>
            <span className="text-xs text-[#6E6E73]">Pre-verified for offline study</span>
          </div>

          <div className="space-y-2.5">
            {STARTER_PACKS.map((pack) => {
              const checked = selectedSlugs.includes(pack.slug);
              return (
                <label
                  key={pack.slug}
                  className={`flex items-start gap-3.5 rounded-xl border p-3.5 cursor-pointer transition-colors ${
                    checked
                      ? 'border-[#0071E3]/40 bg-[#0071E3]/[0.03]'
                      : 'border-black/[0.07] bg-white hover:bg-black/[0.015]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => togglePack(pack.slug)}
                    className="mt-1 h-4 w-4 rounded border-black/20 text-[#0071E3] focus:ring-[#0071E3]"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-[#1D1D1F]">{pack.title}</span>
                      <span className="shrink-0 rounded-full bg-black/[0.05] px-2 py-0.5 text-[11px] font-medium text-[#6E6E73]">
                        {pack.badge}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-[#6E6E73]">{pack.subtitle}</p>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        {/* Optional 1-Key Setup Accordion */}
        <div className="apple-card rounded-2xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowKeyPanel((prev) => !prev)}
            className="w-full flex items-center justify-between px-6 py-4 text-left hover:bg-black/[0.015] transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <KeyRound className="h-4 w-4 text-[#6E6E73]" />
              <div>
                <div className="text-sm font-medium text-[#1D1D1F]">
                  Optional: Connect 1 AI Key
                </div>
                <div className="text-xs text-[#6E6E73]">
                  {hasSavedKey
                    ? `Connected: ${vaultStatus?.configuredProviders.join(', ')}`
                    : 'Not required — you can study offline now and add a key later'}
                </div>
              </div>
            </div>
            {showKeyPanel ? (
              <ChevronUp className="h-4 w-4 text-[#6E6E73]" />
            ) : (
              <ChevronDown className="h-4 w-4 text-[#6E6E73]" />
            )}
          </button>

          {showKeyPanel && (
            <form onSubmit={handleSaveKey} className="border-t border-black/[0.06] px-6 py-5 space-y-4">
              {vaultStatus?.rejectedBasicText && !vaultStatus.unlocked && (
                <div className="rounded-xl border border-amber-500/25 bg-amber-50/70 p-3.5 text-xs text-amber-950 space-y-1">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Lock className="h-3.5 w-3.5 text-amber-700" />
                    <span>Insecure Linux/Wayland basic_text Keychain Rejected</span>
                  </div>
                  <p className="leading-relaxed text-amber-900/90">
                    Your desktop environment lacks an encrypted OS secret service. Create an
                    Argon2id + AES-256-GCM passphrase below to protect your API keys locally.
                  </p>
                </div>
              )}

              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-[#1D1D1F]">Provider</label>
                <button
                  type="button"
                  onClick={() => setShowGuideTooltip((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs text-[#0071E3] hover:underline"
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                  <span>Which key should I pick?</span>
                </button>
              </div>

              {showGuideTooltip && (
                <div className="rounded-xl bg-black/[0.03] p-3 text-xs text-[#424245] leading-relaxed space-y-1">
                  <p>
                    <strong>OpenCode Go ($10/mo):</strong> Easiest flat-rate option with predictable
                    monthly cost.
                  </p>
                  <p>
                    <strong>OpenRouter:</strong> Pay-as-you-go pennies per session using DeepSeek
                    V4.1 Flash.
                  </p>
                  <p>
                    <strong>Gemini:</strong> Paste a Google AI Studio key for multimodal explanations.
                  </p>
                </div>
              )}

              <select
                value={providerId}
                onChange={(e) => setProviderId(e.target.value as ProviderId)}
                className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
              >
                {PROVIDER_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>

              {(needsPassphraseCreate || needsPassphraseUnlock) && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[#1D1D1F]">
                    {needsPassphraseCreate
                      ? 'Create Local Vault Passphrase (min 8 characters)'
                      : 'Unlock Local Vault Passphrase'}
                  </label>
                  <input
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="Enter vault passphrase"
                    className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                    required
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#1D1D1F]">API Key</label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    providerId === 'vertex_ai'
                      ? 'Paste Vertex Express API Key OR User ADC JSON (adc.json)'
                      : 'Paste API key (stored encrypted on your device)'
                  }
                  className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-sm text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                />
              </div>

              {providerId === 'vertex_ai' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    aria-label="Vertex Project ID"
                    value={vertexProjectId}
                    onChange={(e) => setVertexProjectId(e.target.value)}
                    placeholder="Vertex Project ID (optional)"
                    className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                  />
                  <input
                    type="text"
                    aria-label="Vertex Location"
                    value={vertexLocation}
                    onChange={(e) => setVertexLocation(e.target.value)}
                    placeholder="Location (default: global)"
                    className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs text-[#1D1D1F] focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
              )}

              {vaultError && (
                <p className="text-xs text-red-600 font-medium">{vaultError}</p>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingKey || (!apiKey.trim() && !passphrase.trim())}
                  className="rounded-xl bg-[#1D1D1F] px-4 py-2 text-xs font-medium text-white hover:bg-black disabled:opacity-40 transition-colors"
                >
                  {savingKey ? 'Encrypting...' : 'Save Key to Local Vault'}
                </button>
              </div>
            </form>
          )}
        </div>

        {submitError && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
            {submitError}
          </div>
        )}

        {/* Primary CTA */}
        <div className="flex flex-col items-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleStart()}
            className="w-full rounded-2xl bg-[#0071E3] px-6 py-3.5 text-sm font-semibold text-white shadow-sm hover:bg-[#0077ED] disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <Sparkles className="h-4 w-4" />
            <span>
              {submitting
                ? 'Preparing Workspace...'
                : hasSavedKey
                  ? 'Start Learning'
                  : 'Start Offline Now (0 Keys)'}
            </span>
          </button>
          <p className="text-[11px] text-[#86868B]">
            Your Knowledge Graph, notes, and keys never leave your device.
          </p>
        </div>
      </div>
    </div>
  );
};
