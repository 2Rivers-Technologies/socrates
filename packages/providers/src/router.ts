import type { z } from 'zod';
import type {
  FallbackTier,
  ProviderModelRef,
  ProviderRoleSlot,
} from '@socrates/contracts';
import {
  createDefaultAdapters,
  createLocalOpenAiCompatAdapter,
  ProviderAuthError,
  ProviderNetworkError,
  QuotaExhaustedError,
  redactSecrets,
  VertexAiAdapter,
  type FetchImpl,
  type LlmAdapter,
  type LlmCitation,
  type LlmMessage,
  type LlmResponse,
} from './adapters.js';
import {
  BudgetCapExceededError,
  type SpendBudgetGate,
} from './budget-gate.js';
import { findCatalogModel } from './defaults.js';

export interface LocalLlmConfig {
  baseUrl: string;
  modelId: string;
  providerId?: string;
}

export interface ProviderRouterOptions {
  budgetGate: SpendBudgetGate;
  getApiKey: (
    providerId: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  adapters?: Record<string, LlmAdapter>;
  localLlmConfig?: LocalLlmConfig | null;
  offlineMode?: boolean;
  defaultSecondaryModel?: ProviderModelRef;
  fetchImpl?: FetchImpl;
  vertexProjectId?: string | null;
  vertexLocation?: string;
}

export interface RouterRequestOptions {
  slot?: ProviderRoleSlot;
  primaryModel: ProviderModelRef;
  secondaryModel?: ProviderModelRef;
  messages: LlmMessage[];
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  webGrounding?: boolean;
  estimatedUsd?: number;
  handoffSummary?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RouterStructuredOptions<T> extends RouterRequestOptions {
  schema: z.ZodType<T>;
  maxRepairRetries?: number;
}

export interface FallbackTrailEntry {
  tier: FallbackTier;
  providerId: string;
  modelId: string;
  status: 'succeeded' | 'failed' | 'skipped';
  reason?: string;
}

export interface RouterTextResult {
  tierUsed: FallbackTier;
  offlineFallback: boolean;
  text: string | null;
  providerId: string | null;
  modelId: string | null;
  citations: LlmCitation[];
  fallbackTrail: FallbackTrailEntry[];
  repairAttempts: number;
}

export interface RouterStructuredResult<T> {
  tierUsed: FallbackTier;
  offlineFallback: boolean;
  data: T | null;
  text: string | null;
  providerId: string | null;
  modelId: string | null;
  citations: LlmCitation[];
  fallbackTrail: FallbackTrailEntry[];
  repairAttempts: number;
}

const DEFAULT_SECONDARY_MODEL: ProviderModelRef = {
  providerId: 'openrouter',
  modelId: 'deepseek/deepseek-v4.1-flash',
  displayName: 'DeepSeek V4.1 Flash (OpenRouter)',
  burnTier: 'green',
  supportsWebGrounding: true,
  estimatedInputUsdPer1M: 0.15,
  estimatedOutputUsdPer1M: 0.30,
};

function stripMarkdownJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

function estimateCallUsd(
  model: ProviderModelRef,
  messages: LlmMessage[],
  overrideUsd?: number,
): number {
  if (overrideUsd !== undefined) {
    return overrideUsd;
  }
  const catalog = findCatalogModel(model.providerId, model.modelId);
  const inputRate =
    model.estimatedInputUsdPer1M ?? catalog?.estimatedInputUsdPer1M ?? 0.5;
  const outputRate =
    model.estimatedOutputUsdPer1M ?? catalog?.estimatedOutputUsdPer1M ?? 1.5;

  const charCount = messages.reduce((sum, m) => sum + m.content.length, 0);
  const approxInputTokens = Math.max(250, Math.ceil(charCount / 4));
  const approxOutputTokens = 500;

  return (
    (approxInputTokens / 1_000_000) * inputRate +
    (approxOutputTokens / 1_000_000) * outputRate
  );
}

function computeActualUsd(
  model: ProviderModelRef,
  response: LlmResponse,
  fallbackEstimatedUsd: number,
): number {
  if (!response.usage) {
    return fallbackEstimatedUsd;
  }
  const catalog = findCatalogModel(model.providerId, model.modelId);
  const inputRate =
    model.estimatedInputUsdPer1M ?? catalog?.estimatedInputUsdPer1M ?? 0.5;
  const outputRate =
    model.estimatedOutputUsdPer1M ?? catalog?.estimatedOutputUsdPer1M ?? 1.5;

  return (
    (response.usage.inputTokens / 1_000_000) * inputRate +
    (response.usage.outputTokens / 1_000_000) * outputRate
  );
}

function buildMessagesWithHandoff(
  messages: LlmMessage[],
  handoffSummary?: string,
): LlmMessage[] {
  if (!handoffSummary) {
    return messages;
  }
  return [
    {
      role: 'system',
      content: `Fallback Handoff Summary:\n${handoffSummary}`,
    },
    ...messages,
  ];
}

class SchemaRepairExhaustedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SchemaRepairExhaustedError';
  }
}

export class ProviderRouter {
  private readonly budgetGate: SpendBudgetGate;
  private readonly getApiKey: ProviderRouterOptions['getApiKey'];
  private readonly adapters: Record<string, LlmAdapter>;
  private readonly locallyCreatedAdapterIds = new Set<string>();
  private localLlmConfig: LocalLlmConfig | null;
  private offlineMode: boolean;
  private readonly defaultSecondaryModel: ProviderModelRef;
  private readonly fetchImpl?: FetchImpl;

  constructor(options: ProviderRouterOptions) {
    this.budgetGate = options.budgetGate;
    this.getApiKey = options.getApiKey;
    this.fetchImpl = options.fetchImpl;
    this.adapters = {
      ...createDefaultAdapters({
        fetchImpl: options.fetchImpl,
        vertexProjectId: options.vertexProjectId,
        vertexLocation: options.vertexLocation,
      }),
      ...(options.adapters ?? {}),
    };
    this.localLlmConfig = options.localLlmConfig ?? null;
    this.offlineMode = options.offlineMode ?? false;
    this.defaultSecondaryModel =
      options.defaultSecondaryModel ?? DEFAULT_SECONDARY_MODEL;
  }

  setOfflineMode(offline: boolean): void {
    this.offlineMode = offline;
  }

  /**
   * Update live endpoints/settings without restarting the daemon.
   * Used by Core's settings.update RPC (MED-01 runtime sync hook).
   */
  updateRuntimeConfig(patch: {
    localLlmBaseUrl?: string;
    vertexProjectId?: string;
    vertexLocation?: string;
  }): void {
    if (patch.localLlmBaseUrl !== undefined) {
      const normalized = patch.localLlmBaseUrl.trim().replace(/\/+$/, '');
      if (this.localLlmConfig) {
        this.localLlmConfig = {
          ...this.localLlmConfig,
          baseUrl: normalized,
        };
      } else if (normalized) {
        this.localLlmConfig = {
          baseUrl: normalized,
          modelId: '',
        };
      }
      for (const providerId of this.locallyCreatedAdapterIds) {
        delete this.adapters[providerId];
      }
      this.locallyCreatedAdapterIds.clear();
    }

    if (
      patch.vertexProjectId !== undefined ||
      patch.vertexLocation !== undefined
    ) {
      const vertexAdapter = this.adapters.vertex_ai;
      if (vertexAdapter instanceof VertexAiAdapter) {
        vertexAdapter.setConfig({
          ...(patch.vertexProjectId !== undefined
            ? { projectId: patch.vertexProjectId }
            : {}),
          ...(patch.vertexLocation !== undefined
            ? { location: patch.vertexLocation }
            : {}),
        });
      }
    }
  }

  private getAdapter(providerId: string, isLocal = false): LlmAdapter | null {
    if (this.adapters[providerId]) {
      return this.adapters[providerId];
    }
    if (isLocal && this.localLlmConfig?.baseUrl) {
      const localAdapter = createLocalOpenAiCompatAdapter(
        this.localLlmConfig.baseUrl,
        this.fetchImpl,
        providerId,
      );
      this.adapters[providerId] = localAdapter;
      this.locallyCreatedAdapterIds.add(providerId);
      return localAdapter;
    }
    return null;
  }

  private async invokeSingleCall(params: {
    adapter: LlmAdapter;
    model: ProviderModelRef;
    apiKey?: string;
    messages: LlmMessage[];
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    webGrounding?: boolean;
    responseFormat: 'text' | 'json';
    estimatedUsd: number;
    isFreeLocal: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<LlmResponse> {
    let reservationId: string | null = null;
    if (!params.isFreeLocal) {
      const reserved = this.budgetGate.reserve(params.estimatedUsd);
      reservationId = reserved.reservationId;
    }

    let settled = false;
    try {
      const response = await params.adapter.complete(
        {
          modelId: params.model.modelId,
          messages: params.messages,
          systemPrompt: params.systemPrompt,
          temperature: params.temperature,
          maxTokens: params.maxTokens,
          webGrounding: params.webGrounding,
          responseFormat: params.responseFormat,
          timeoutMs: params.timeoutMs,
          signal: params.signal,
        },
        params.apiKey,
      );

      if (reservationId !== null) {
        const actualUsd = computeActualUsd(
          params.model,
          response,
          params.estimatedUsd,
        );
        this.budgetGate.settle(reservationId, actualUsd);
        settled = true;
      }

      return response;
    } finally {
      if (reservationId !== null && !settled) {
        this.budgetGate.release(reservationId);
      }
    }
  }

  private async executeStructuredOnTier<T>(params: {
    adapter: LlmAdapter;
    model: ProviderModelRef;
    apiKey?: string;
    messages: LlmMessage[];
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    webGrounding?: boolean;
    estimatedUsd: number;
    isFreeLocal: boolean;
    schema: z.ZodType<T>;
    maxRepairRetries: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{ data: T; response: LlmResponse; repairAttempts: number }> {
    const conversation: LlmMessage[] = [...params.messages];
    let lastErrorReason = 'Unknown validation error';

    for (let attempt = 0; attempt <= params.maxRepairRetries; attempt++) {
      const response = await this.invokeSingleCall({
        adapter: params.adapter,
        model: params.model,
        apiKey: params.apiKey,
        messages: conversation,
        systemPrompt: params.systemPrompt,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        webGrounding: params.webGrounding,
        responseFormat: 'json',
        estimatedUsd: params.estimatedUsd,
        isFreeLocal: params.isFreeLocal,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
      });

      const cleaned = stripMarkdownJsonFence(response.text);
      let parsedJson: unknown;
      let jsonError: string | null = null;
      try {
        parsedJson = JSON.parse(cleaned);
      } catch (err) {
        jsonError = err instanceof Error ? err.message : String(err);
      }

      if (jsonError === null) {
        const validation = params.schema.safeParse(parsedJson);
        if (validation.success) {
          return {
            data: validation.data,
            response,
            repairAttempts: attempt,
          };
        }
        lastErrorReason = validation.error.issues
          .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
          .join('; ');
      } else {
        lastErrorReason = `Invalid JSON: ${jsonError}`;
      }

      if (attempt < params.maxRepairRetries) {
        conversation.push(
          { role: 'assistant', content: response.text },
          {
            role: 'user',
            content: `Your previous response failed JSON/schema validation (${lastErrorReason}). Return ONLY valid JSON matching the required schema.`,
          },
        );
      }
    }

    throw new SchemaRepairExhaustedError(
      `Schema repair exhausted after ${params.maxRepairRetries} retries: ${lastErrorReason}`,
    );
  }

  async completeText(options: RouterRequestOptions): Promise<RouterTextResult> {
    const fallbackTrail: FallbackTrailEntry[] = [];

    if (this.offlineMode) {
      fallbackTrail.push({
        tier: 'zero_ai_offline',
        providerId: 'offline',
        modelId: 'zero_ai_offline',
        status: 'succeeded',
        reason: 'Offline mode enabled',
      });
      return {
        tierUsed: 'zero_ai_offline',
        offlineFallback: true,
        text: null,
        providerId: null,
        modelId: null,
        citations: [],
        fallbackTrail,
        repairAttempts: 0,
      };
    }

    // Tier 1: Primary Cloud
    const tier1Result = await this.tryTextTier({
      tier: 'primary_cloud',
      model: options.primaryModel,
      messages: options.messages,
      options,
      isFreeLocal: options.primaryModel.providerId === 'local_openai_compat',
      fallbackTrail,
    });
    if (tier1Result) {
      return tier1Result;
    }

    // Tier 2: Secondary Cheap API
    const secondary = options.secondaryModel ?? this.defaultSecondaryModel;
    const sameAsPrimary =
      secondary.providerId === options.primaryModel.providerId &&
      secondary.modelId === options.primaryModel.modelId;

    if (!sameAsPrimary) {
      const tier2Result = await this.tryTextTier({
        tier: 'secondary_cheap_api',
        model: secondary,
        messages: buildMessagesWithHandoff(
          options.messages,
          options.handoffSummary,
        ),
        options,
        isFreeLocal: secondary.providerId === 'local_openai_compat',
        fallbackTrail,
      });
      if (tier2Result) {
        return tier2Result;
      }
    } else {
      fallbackTrail.push({
        tier: 'secondary_cheap_api',
        providerId: secondary.providerId,
        modelId: secondary.modelId,
        status: 'skipped',
        reason: 'Secondary model identical to failed primary model',
      });
    }

    // Tier 3: Opt-In Local LLM
    if (this.localLlmConfig?.baseUrl && this.localLlmConfig?.modelId) {
      const localProviderId =
        this.localLlmConfig.providerId ?? 'local_openai_compat';
      const localModel: ProviderModelRef = {
        providerId: localProviderId,
        modelId: this.localLlmConfig.modelId,
        displayName: `Local (${this.localLlmConfig.modelId})`,
        burnTier: 'green',
        estimatedInputUsdPer1M: 0,
        estimatedOutputUsdPer1M: 0,
      };
      const tier3Result = await this.tryTextTier({
        tier: 'opt_in_local_llm',
        model: localModel,
        messages: buildMessagesWithHandoff(
          options.messages,
          options.handoffSummary,
        ),
        options,
        isFreeLocal: true,
        fallbackTrail,
      });
      if (tier3Result) {
        return tier3Result;
      }
    } else {
      fallbackTrail.push({
        tier: 'opt_in_local_llm',
        providerId: 'local_openai_compat',
        modelId: 'unconfigured',
        status: 'skipped',
        reason: 'Local LLM not configured',
      });
    }

    // Tier 4: Zero-AI Offline Mode
    fallbackTrail.push({
      tier: 'zero_ai_offline',
      providerId: 'offline',
      modelId: 'zero_ai_offline',
      status: 'succeeded',
      reason: 'All AI tiers unavailable or exhausted',
    });

    return {
      tierUsed: 'zero_ai_offline',
      offlineFallback: true,
      text: null,
      providerId: null,
      modelId: null,
      citations: [],
      fallbackTrail,
      repairAttempts: 0,
    };
  }

  async completeStructured<T>(
    options: RouterStructuredOptions<T>,
  ): Promise<RouterStructuredResult<T>> {
    const fallbackTrail: FallbackTrailEntry[] = [];
    const maxRepairRetries = options.maxRepairRetries ?? 2;

    if (this.offlineMode) {
      fallbackTrail.push({
        tier: 'zero_ai_offline',
        providerId: 'offline',
        modelId: 'zero_ai_offline',
        status: 'succeeded',
        reason: 'Offline mode enabled',
      });
      return {
        tierUsed: 'zero_ai_offline',
        offlineFallback: true,
        data: null,
        text: null,
        providerId: null,
        modelId: null,
        citations: [],
        fallbackTrail,
        repairAttempts: 0,
      };
    }

    // Tier 1: Primary Cloud (with 2x Zod schema-repair)
    const tier1Result = await this.tryStructuredTier({
      tier: 'primary_cloud',
      model: options.primaryModel,
      messages: options.messages,
      options,
      maxRepairRetries,
      isFreeLocal: options.primaryModel.providerId === 'local_openai_compat',
      fallbackTrail,
    });
    if (tier1Result) {
      return tier1Result;
    }

    // Tier 2: Secondary Cheap API
    const secondary = options.secondaryModel ?? this.defaultSecondaryModel;
    const sameAsPrimary =
      secondary.providerId === options.primaryModel.providerId &&
      secondary.modelId === options.primaryModel.modelId;

    if (!sameAsPrimary) {
      const tier2Result = await this.tryStructuredTier({
        tier: 'secondary_cheap_api',
        model: secondary,
        messages: buildMessagesWithHandoff(
          options.messages,
          options.handoffSummary,
        ),
        options,
        maxRepairRetries,
        isFreeLocal: secondary.providerId === 'local_openai_compat',
        fallbackTrail,
      });
      if (tier2Result) {
        return tier2Result;
      }
    } else {
      fallbackTrail.push({
        tier: 'secondary_cheap_api',
        providerId: secondary.providerId,
        modelId: secondary.modelId,
        status: 'skipped',
        reason: 'Secondary model identical to failed primary model',
      });
    }

    // Tier 3: Opt-In Local LLM
    if (this.localLlmConfig?.baseUrl && this.localLlmConfig?.modelId) {
      const localProviderId =
        this.localLlmConfig.providerId ?? 'local_openai_compat';
      const localModel: ProviderModelRef = {
        providerId: localProviderId,
        modelId: this.localLlmConfig.modelId,
        displayName: `Local (${this.localLlmConfig.modelId})`,
        burnTier: 'green',
        estimatedInputUsdPer1M: 0,
        estimatedOutputUsdPer1M: 0,
      };
      const tier3Result = await this.tryStructuredTier({
        tier: 'opt_in_local_llm',
        model: localModel,
        messages: buildMessagesWithHandoff(
          options.messages,
          options.handoffSummary,
        ),
        options,
        maxRepairRetries,
        isFreeLocal: true,
        fallbackTrail,
      });
      if (tier3Result) {
        return tier3Result;
      }
    } else {
      fallbackTrail.push({
        tier: 'opt_in_local_llm',
        providerId: 'local_openai_compat',
        modelId: 'unconfigured',
        status: 'skipped',
        reason: 'Local LLM not configured',
      });
    }

    // Tier 4: Zero-AI Offline Mode
    fallbackTrail.push({
      tier: 'zero_ai_offline',
      providerId: 'offline',
      modelId: 'zero_ai_offline',
      status: 'succeeded',
      reason: 'All AI tiers unavailable or exhausted',
    });

    return {
      tierUsed: 'zero_ai_offline',
      offlineFallback: true,
      data: null,
      text: null,
      providerId: null,
      modelId: null,
      citations: [],
      fallbackTrail,
      repairAttempts: 0,
    };
  }

  private async tryTextTier(params: {
    tier: FallbackTier;
    model: ProviderModelRef;
    messages: LlmMessage[];
    options: RouterRequestOptions;
    isFreeLocal: boolean;
    fallbackTrail: FallbackTrailEntry[];
  }): Promise<RouterTextResult | null> {
    const adapter = this.getAdapter(
      params.model.providerId,
      params.tier === 'opt_in_local_llm',
    );
    if (!adapter) {
      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'skipped',
        reason: `No adapter registered for ${params.model.providerId}`,
      });
      return null;
    }

    const apiKey = params.isFreeLocal
      ? undefined
      : (await this.getApiKey(params.model.providerId)) ?? undefined;

    if (!params.isFreeLocal && !apiKey) {
      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'skipped',
        reason: 'No API key configured',
      });
      return null;
    }

    const estimatedUsd = params.isFreeLocal
      ? 0
      : estimateCallUsd(
          params.model,
          params.messages,
          params.options.estimatedUsd,
        );

    try {
      const response = await this.invokeSingleCall({
        adapter,
        model: params.model,
        apiKey,
        messages: params.messages,
        systemPrompt: params.options.systemPrompt,
        temperature: params.options.temperature,
        maxTokens: params.options.maxTokens,
        webGrounding: params.options.webGrounding,
        responseFormat: 'text',
        estimatedUsd,
        isFreeLocal: params.isFreeLocal,
        timeoutMs: params.options.timeoutMs,
        signal: params.options.signal,
      });

      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'succeeded',
      });

      return {
        tierUsed: params.tier,
        offlineFallback: false,
        text: response.text,
        providerId: response.providerId,
        modelId: response.modelId,
        citations: response.citations ?? [],
        fallbackTrail: params.fallbackTrail,
        repairAttempts: 0,
      };
    } catch (err) {
      if (
        err instanceof QuotaExhaustedError ||
        err instanceof ProviderNetworkError ||
        err instanceof ProviderAuthError ||
        err instanceof BudgetCapExceededError
      ) {
        params.fallbackTrail.push({
          tier: params.tier,
          providerId: params.model.providerId,
          modelId: params.model.modelId,
          status: 'failed',
          reason: redactSecrets(err.message),
        });
        return null;
      }
      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'failed',
        reason: redactSecrets(err instanceof Error ? err.message : String(err)),
      });
      return null;
    }
  }

  private async tryStructuredTier<T>(params: {
    tier: FallbackTier;
    model: ProviderModelRef;
    messages: LlmMessage[];
    options: RouterStructuredOptions<T>;
    maxRepairRetries: number;
    isFreeLocal: boolean;
    fallbackTrail: FallbackTrailEntry[];
  }): Promise<RouterStructuredResult<T> | null> {
    const adapter = this.getAdapter(
      params.model.providerId,
      params.tier === 'opt_in_local_llm',
    );
    if (!adapter) {
      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'skipped',
        reason: `No adapter registered for ${params.model.providerId}`,
      });
      return null;
    }

    const apiKey = params.isFreeLocal
      ? undefined
      : (await this.getApiKey(params.model.providerId)) ?? undefined;

    if (!params.isFreeLocal && !apiKey) {
      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'skipped',
        reason: 'No API key configured',
      });
      return null;
    }

    const estimatedUsd = params.isFreeLocal
      ? 0
      : estimateCallUsd(
          params.model,
          params.messages,
          params.options.estimatedUsd,
        );

    try {
      const result = await this.executeStructuredOnTier({
        adapter,
        model: params.model,
        apiKey,
        messages: params.messages,
        systemPrompt: params.options.systemPrompt,
        temperature: params.options.temperature,
        maxTokens: params.options.maxTokens,
        webGrounding: params.options.webGrounding,
        estimatedUsd,
        isFreeLocal: params.isFreeLocal,
        schema: params.options.schema,
        maxRepairRetries: params.maxRepairRetries,
        timeoutMs: params.options.timeoutMs,
        signal: params.options.signal,
      });

      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'succeeded',
      });

      return {
        tierUsed: params.tier,
        offlineFallback: false,
        data: result.data,
        text: result.response.text,
        providerId: result.response.providerId,
        modelId: result.response.modelId,
        citations: result.response.citations ?? [],
        fallbackTrail: params.fallbackTrail,
        repairAttempts: result.repairAttempts,
      };
    } catch (err) {
      const reason =
        err instanceof SchemaRepairExhaustedError ||
        err instanceof QuotaExhaustedError ||
        err instanceof ProviderNetworkError ||
        err instanceof ProviderAuthError ||
        err instanceof BudgetCapExceededError
          ? err.message
          : err instanceof Error
            ? err.message
            : String(err);

      params.fallbackTrail.push({
        tier: params.tier,
        providerId: params.model.providerId,
        modelId: params.model.modelId,
        status: 'failed',
        reason: redactSecrets(reason),
      });
      return null;
    }
  }
}
