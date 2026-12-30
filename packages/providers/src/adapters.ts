export type LlmRole = 'system' | 'user' | 'assistant';

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

export interface LlmCitation {
  title?: string;
  url: string;
  snippet?: string;
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens?: number;
}

export interface LlmRequest {
  modelId: string;
  messages: LlmMessage[];
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  webGrounding?: boolean;
  responseFormat?: 'text' | 'json';
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LlmResponse {
  text: string;
  providerId: string;
  modelId: string;
  usage?: LlmUsage;
  citations?: LlmCitation[];
  raw?: unknown;
}

export interface LlmAdapter {
  readonly providerId: string;
  complete(request: LlmRequest, apiKey?: string): Promise<LlmResponse>;
}

export class QuotaExhaustedError extends Error {
  readonly providerId: string;
  readonly statusCode?: number;

  constructor(providerId: string, message: string, statusCode?: number) {
    super(message);
    this.name = 'QuotaExhaustedError';
    this.providerId = providerId;
    this.statusCode = statusCode;
  }
}

export class ProviderNetworkError extends Error {
  readonly providerId: string;
  readonly statusCode?: number;

  constructor(providerId: string, message: string, statusCode?: number) {
    super(message);
    this.name = 'ProviderNetworkError';
    this.providerId = providerId;
    this.statusCode = statusCode;
  }
}

export class ProviderAuthError extends Error {
  readonly providerId: string;
  readonly statusCode?: number;

  constructor(providerId: string, message: string, statusCode?: number) {
    super(message);
    this.name = 'ProviderAuthError';
    this.providerId = providerId;
    this.statusCode = statusCode;
  }
}

export class ProviderBadRequestError extends Error {
  readonly providerId: string;
  readonly statusCode?: number;

  constructor(providerId: string, message: string, statusCode?: number) {
    super(message);
    this.name = 'ProviderBadRequestError';
    this.providerId = providerId;
    this.statusCode = statusCode;
  }
}

export type FetchImpl = typeof fetch;

export const REDACTED_KEY = '[REDACTED_KEY]';
export const REDACTED_VALUE = '[REDACTED]';

/**
 * Redact API keys, bearer tokens, and key-bearing query/header fragments from
 * text that may be surfaced in errors, logs, or fallback trails.
 */
export function redactSecrets(text: string): string {
  return String(text)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, REDACTED_KEY)
    .replace(/AIza[A-Za-z0-9_-]{16,}/g, REDACTED_KEY)
    .replace(/GOCSPX-[A-Za-z0-9_-]{8,}/g, REDACTED_KEY)
    .replace(/AQ\.[A-Za-z0-9._-]{16,}/g, REDACTED_KEY)
    .replace(/([?&]key=)[^&\s"']+/gi, `$1${REDACTED_VALUE}`)
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, `$1${REDACTED_VALUE}`)
    .replace(
      /(x-goog-api-key["':\s=]+)[A-Za-z0-9._-]{12,}/gi,
      `$1${REDACTED_VALUE}`,
    );
}

function isQuotaBody(bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  return (
    lower.includes('insufficient_quota') ||
    lower.includes('quota') ||
    lower.includes('rate_limit') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('credit') ||
    lower.includes('billing')
  );
}

function classifyHttpError(
  providerId: string,
  status: number,
  bodyText: string,
): Error {
  const summary = `${providerId} HTTP ${status}: ${redactSecrets(bodyText).slice(0, 300)}`;
  if (status === 429 || status === 402 || isQuotaBody(bodyText)) {
    return new QuotaExhaustedError(providerId, summary, status);
  }
  if (status === 401 || status === 403) {
    return new ProviderAuthError(providerId, summary, status);
  }
  if (status >= 500) {
    return new ProviderNetworkError(providerId, summary, status);
  }
  return new ProviderBadRequestError(providerId, summary, status);
}

async function fetchWithTimeout(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  providerId: string,
  timeoutMs = 30_000,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new ProviderNetworkError(providerId, `${providerId} request aborted`);
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ProviderNetworkError(
      providerId,
      `${providerId} network error: ${redactSecrets(message)}`,
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export interface OpenAiCompatAdapterOptions {
  providerId: string;
  baseUrl: string;
  requiresApiKey?: boolean;
  supportsOnlineSuffix?: boolean;
  extraHeaders?: Record<string, string>;
  fetchImpl?: FetchImpl;
}

export class OpenAiCompatAdapter implements LlmAdapter {
  readonly providerId: string;
  private readonly baseUrl: string;
  private readonly requiresApiKey: boolean;
  private readonly supportsOnlineSuffix: boolean;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchImpl: FetchImpl;

  constructor(options: OpenAiCompatAdapterOptions) {
    this.providerId = options.providerId;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.requiresApiKey = options.requiresApiKey ?? true;
    this.supportsOnlineSuffix = options.supportsOnlineSuffix ?? false;
    this.extraHeaders = options.extraHeaders ?? {};
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async complete(request: LlmRequest, apiKey?: string): Promise<LlmResponse> {
    if (this.requiresApiKey && !apiKey) {
      throw new ProviderAuthError(
        this.providerId,
        `Missing API key for provider "${this.providerId}"`,
      );
    }

    const effectiveModelId =
      this.supportsOnlineSuffix &&
      request.webGrounding &&
      !request.modelId.endsWith(':online')
        ? `${request.modelId}:online`
        : request.modelId;

    const messages: LlmMessage[] = [];
    if (request.systemPrompt) {
      messages.push({ role: 'system', content: request.systemPrompt });
    }
    messages.push(...request.messages);

    const payload: Record<string, unknown> = {
      model: effectiveModelId,
      messages,
    };
    if (request.temperature !== undefined) {
      payload.temperature = request.temperature;
    }
    if (request.maxTokens !== undefined) {
      payload.max_tokens = request.maxTokens;
    }
    if (request.responseFormat === 'json') {
      payload.response_format = { type: 'json_object' };
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...this.extraHeaders,
    };
    if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }

    const res = await fetchWithTimeout(
      this.fetchImpl,
      `${this.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      this.providerId,
      request.timeoutMs,
      request.signal,
    );

    const bodyText = await res.text();
    if (!res.ok) {
      throw classifyHttpError(this.providerId, res.status, bodyText);
    }

    let json: Record<string, unknown>;
    try {
      json = JSON.parse(bodyText) as Record<string, unknown>;
    } catch {
      throw new ProviderNetworkError(
        this.providerId,
        `${this.providerId} returned non-JSON response`,
      );
    }

    const choices = Array.isArray(json.choices) ? json.choices : [];
    const firstChoice = choices[0] as Record<string, unknown> | undefined;
    const message = firstChoice?.message as Record<string, unknown> | undefined;
    const text = typeof message?.content === 'string' ? message.content : '';

    const rawUsage = json.usage as Record<string, unknown> | undefined;
    const usage: LlmUsage | undefined = rawUsage
      ? {
          inputTokens: Number(rawUsage.prompt_tokens ?? 0),
          outputTokens: Number(rawUsage.completion_tokens ?? 0),
          totalTokens:
            rawUsage.total_tokens !== undefined
              ? Number(rawUsage.total_tokens)
              : undefined,
        }
      : undefined;

    return {
      text,
      providerId: this.providerId,
      modelId: effectiveModelId,
      usage,
      raw: json,
    };
  }
}

export function createOpenCodeGoAdapter(fetchImpl?: FetchImpl): OpenAiCompatAdapter {
  return new OpenAiCompatAdapter({
    providerId: 'opencode_go',
    baseUrl: 'https://api.opencode.ai/v1',
    requiresApiKey: true,
    supportsOnlineSuffix: false,
    fetchImpl,
  });
}

export function createOpenRouterAdapter(fetchImpl?: FetchImpl): OpenAiCompatAdapter {
  return new OpenAiCompatAdapter({
    providerId: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    supportsOnlineSuffix: true,
    extraHeaders: {
      'x-title': 'Socrates',
    },
    fetchImpl,
  });
}

export function createLocalOpenAiCompatAdapter(
  baseUrl: string,
  fetchImpl?: FetchImpl,
  providerId = 'local_openai_compat',
): OpenAiCompatAdapter {
  return new OpenAiCompatAdapter({
    providerId,
    baseUrl,
    requiresApiKey: false,
    supportsOnlineSuffix: false,
    fetchImpl,
  });
}

function buildGeminiGenerateContentPayload(
  request: LlmRequest,
): Record<string, unknown> {
  const systemParts: string[] = [];
  if (request.systemPrompt) {
    systemParts.push(request.systemPrompt);
  }

  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> =
    [];
  for (const msg of request.messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
    } else {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      });
    }
  }

  const payload: Record<string, unknown> = { contents };
  if (systemParts.length > 0) {
    payload.systemInstruction = {
      parts: [{ text: systemParts.join('\n\n') }],
    };
  }

  const generationConfig: Record<string, unknown> = {};
  if (request.temperature !== undefined) {
    generationConfig.temperature = request.temperature;
  }
  if (request.maxTokens !== undefined) {
    generationConfig.maxOutputTokens = request.maxTokens;
  }
  if (request.responseFormat === 'json') {
    generationConfig.responseMimeType = 'application/json';
  }
  if (Object.keys(generationConfig).length > 0) {
    payload.generationConfig = generationConfig;
  }

  if (request.webGrounding) {
    payload.tools = [{ google_search: {} }];
  }

  return payload;
}

function parseGeminiGenerateContentResponse(
  providerId: string,
  modelId: string,
  json: Record<string, unknown>,
): LlmResponse {
  const candidates = Array.isArray(json.candidates) ? json.candidates : [];
  const firstCandidate = candidates[0] as Record<string, unknown> | undefined;
  const content = firstCandidate?.content as Record<string, unknown> | undefined;
  const parts = Array.isArray(content?.parts) ? content.parts : [];
  const text = parts
    .map((p) => {
      const part = p as Record<string, unknown>;
      return typeof part.text === 'string' ? part.text : '';
    })
    .join('');

  const groundingMetadata = firstCandidate?.groundingMetadata as
    | Record<string, unknown>
    | undefined;
  const groundingChunks = Array.isArray(groundingMetadata?.groundingChunks)
    ? groundingMetadata.groundingChunks
    : [];
  const citations: LlmCitation[] = [];
  for (const chunk of groundingChunks) {
    const web = (chunk as Record<string, unknown>).web as
      | Record<string, unknown>
      | undefined;
    if (web && typeof web.uri === 'string') {
      citations.push({
        url: web.uri,
        title: typeof web.title === 'string' ? web.title : undefined,
      });
    }
  }

  const usageMeta = json.usageMetadata as Record<string, unknown> | undefined;
  const usage: LlmUsage | undefined = usageMeta
    ? {
        inputTokens: Number(usageMeta.promptTokenCount ?? 0),
        outputTokens: Number(usageMeta.candidatesTokenCount ?? 0),
        totalTokens:
          usageMeta.totalTokenCount !== undefined
            ? Number(usageMeta.totalTokenCount)
            : undefined,
      }
    : undefined;

  return {
    text,
    providerId,
    modelId,
    usage,
    citations: citations.length > 0 ? citations : undefined,
    raw: json,
  };
}

export interface GeminiAdapterOptions {
  baseUrl?: string;
  fetchImpl?: FetchImpl;
}

export class GeminiAdapter implements LlmAdapter {
  readonly providerId = 'gemini';
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchImpl;

  constructor(options: GeminiAdapterOptions = {}) {
    this.baseUrl = (
      options.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta'
    ).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async complete(request: LlmRequest, apiKey?: string): Promise<LlmResponse> {
    if (!apiKey) {
      throw new ProviderAuthError(
        this.providerId,
        'Missing API key for provider "gemini"',
      );
    }

    const payload = buildGeminiGenerateContentPayload(request);
    const url = `${this.baseUrl}/models/${encodeURIComponent(request.modelId)}:generateContent`;
    const res = await fetchWithTimeout(
      this.fetchImpl,
      url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
      },
      this.providerId,
      request.timeoutMs,
      request.signal,
    );

    const bodyText = await res.text();
    if (!res.ok) {
      throw classifyHttpError(this.providerId, res.status, bodyText);
    }

    let json: Record<string, unknown>;
    try {
      json = JSON.parse(bodyText) as Record<string, unknown>;
    } catch {
      throw new ProviderNetworkError(
        this.providerId,
        'gemini returned non-JSON response',
      );
    }

    return parseGeminiGenerateContentResponse(
      this.providerId,
      request.modelId,
      json,
    );
  }
}

interface VertexAdcCredentials {
  client_id: string;
  client_secret: string;
  refresh_token: string;
  quota_project_id?: string;
  project_id?: string;
}

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
}

export interface VertexAiAdapterOptions {
  projectId?: string | null;
  location?: string;
  tokenEndpoint?: string;
  fetchImpl?: FetchImpl;
  nowMs?: () => number;
}

const VERTEX_TOKEN_REFRESH_BUFFER_MS = 60_000;

export class VertexAiAdapter implements LlmAdapter {
  readonly providerId = 'vertex_ai';
  private projectId: string | null;
  private location: string;
  private readonly tokenEndpoint: string;
  private readonly fetchImpl: FetchImpl;
  private readonly nowMs: () => number;
  private readonly tokenCache = new Map<string, CachedAccessToken>();

  constructor(options: VertexAiAdapterOptions = {}) {
    this.projectId = options.projectId?.trim() || null;
    this.location = options.location?.trim() || 'global';
    this.tokenEndpoint =
      options.tokenEndpoint ?? 'https://oauth2.googleapis.com/token';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  setConfig(config: { projectId?: string | null; location?: string }): void {
    if (config.projectId !== undefined) {
      this.projectId = config.projectId?.trim() || null;
    }
    if (config.location !== undefined) {
      this.location = config.location.trim() || 'global';
    }
  }

  private parseAdcJson(raw: string): VertexAdcCredentials {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new ProviderAuthError(
        this.providerId,
        'Invalid Vertex AI ADC JSON: failed to parse JSON',
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new ProviderAuthError(
        this.providerId,
        'Invalid Vertex AI ADC JSON: expected an object',
      );
    }

    const obj = parsed as Record<string, unknown>;
    const client_id =
      typeof obj.client_id === 'string' ? obj.client_id.trim() : '';
    const client_secret =
      typeof obj.client_secret === 'string' ? obj.client_secret.trim() : '';
    const refresh_token =
      typeof obj.refresh_token === 'string' ? obj.refresh_token.trim() : '';

    if (!client_id || !client_secret || !refresh_token) {
      throw new ProviderAuthError(
        this.providerId,
        'Invalid Vertex AI ADC JSON: requires client_id, client_secret, and refresh_token',
      );
    }

    return {
      client_id,
      client_secret,
      refresh_token,
      quota_project_id:
        typeof obj.quota_project_id === 'string' && obj.quota_project_id.trim()
          ? obj.quota_project_id.trim()
          : undefined,
      project_id:
        typeof obj.project_id === 'string' && obj.project_id.trim()
          ? obj.project_id.trim()
          : undefined,
    };
  }

  private async getAdcAccessToken(
    adc: VertexAdcCredentials,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<string> {
    const cacheKey = `${adc.client_id}:${adc.refresh_token}`;
    const now = this.nowMs();
    const cached = this.tokenCache.get(cacheKey);
    if (cached && now < cached.expiresAtMs - VERTEX_TOKEN_REFRESH_BUFFER_MS) {
      return cached.accessToken;
    }

    const formBody = new URLSearchParams({
      client_id: adc.client_id,
      client_secret: adc.client_secret,
      refresh_token: adc.refresh_token,
      grant_type: 'refresh_token',
    }).toString();

    const res = await fetchWithTimeout(
      this.fetchImpl,
      this.tokenEndpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: formBody,
      },
      this.providerId,
      timeoutMs,
      signal,
    );

    const bodyText = await res.text();
    if (!res.ok) {
      const lower = bodyText.toLowerCase();
      if (
        res.status === 400 &&
        (lower.includes('invalid_grant') ||
          lower.includes('unauthorized_client') ||
          lower.includes('invalid_client'))
      ) {
        throw new ProviderAuthError(
          this.providerId,
          `vertex_ai OAuth2 HTTP ${res.status}: ${redactSecrets(bodyText).slice(0, 300)}`,
          res.status,
        );
      }
      throw classifyHttpError(this.providerId, res.status, bodyText);
    }

    let json: Record<string, unknown>;
    try {
      json = JSON.parse(bodyText) as Record<string, unknown>;
    } catch {
      throw new ProviderNetworkError(
        this.providerId,
        'vertex_ai OAuth2 token endpoint returned non-JSON response',
      );
    }

    const accessToken =
      typeof json.access_token === 'string' ? json.access_token : '';
    if (!accessToken) {
      throw new ProviderAuthError(
        this.providerId,
        'vertex_ai OAuth2 token response missing access_token',
      );
    }

    const expiresInSec =
      typeof json.expires_in === 'number' && Number.isFinite(json.expires_in)
        ? json.expires_in
        : 3600;

    this.tokenCache.set(cacheKey, {
      accessToken,
      expiresAtMs: now + expiresInSec * 1000,
    });

    return accessToken;
  }

  private buildAdcEndpoint(
    modelId: string,
    projectId: string | null,
  ): string {
    const encodedModel = encodeURIComponent(modelId);
    if (!projectId) {
      return `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodedModel}:generateContent`;
    }

    const encodedProject = encodeURIComponent(projectId);
    const loc = this.location || 'global';
    if (loc === 'global') {
      return `https://aiplatform.googleapis.com/v1/projects/${encodedProject}/locations/global/publishers/google/models/${encodedModel}:generateContent`;
    }

    const encodedLoc = encodeURIComponent(loc);
    return `https://${encodedLoc}-aiplatform.googleapis.com/v1/projects/${encodedProject}/locations/${encodedLoc}/publishers/google/models/${encodedModel}:generateContent`;
  }

  async complete(request: LlmRequest, apiKey?: string): Promise<LlmResponse> {
    const trimmedKey = apiKey?.trim();
    if (!trimmedKey) {
      throw new ProviderAuthError(
        this.providerId,
        'Missing API key or ADC JSON for provider "vertex_ai"',
      );
    }

    const payload = buildGeminiGenerateContentPayload(request);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    let url: string;

    if (trimmedKey.startsWith('{')) {
      const adc = this.parseAdcJson(trimmedKey);
      const accessToken = await this.getAdcAccessToken(
        adc,
        request.timeoutMs,
        request.signal,
      );
      headers.authorization = `Bearer ${accessToken}`;

      const effectiveProjectId =
        this.projectId || adc.project_id || adc.quota_project_id || null;
      const userProject =
        adc.quota_project_id || this.projectId || adc.project_id || null;
      if (userProject) {
        headers['x-goog-user-project'] = userProject;
      }

      url = this.buildAdcEndpoint(request.modelId, effectiveProjectId);
    } else {
      url = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(request.modelId)}:generateContent`;
      headers['x-goog-api-key'] = trimmedKey;
    }

    const res = await fetchWithTimeout(
      this.fetchImpl,
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      this.providerId,
      request.timeoutMs,
      request.signal,
    );

    const bodyText = await res.text();
    if (!res.ok) {
      throw classifyHttpError(this.providerId, res.status, bodyText);
    }

    let json: Record<string, unknown>;
    try {
      json = JSON.parse(bodyText) as Record<string, unknown>;
    } catch {
      throw new ProviderNetworkError(
        this.providerId,
        'vertex_ai returned non-JSON response',
      );
    }

    return parseGeminiGenerateContentResponse(
      this.providerId,
      request.modelId,
      json,
    );
  }
}

export interface AnthropicAdapterOptions {
  baseUrl?: string;
  anthropicVersion?: string;
  fetchImpl?: FetchImpl;
}

export class AnthropicAdapter implements LlmAdapter {
  readonly providerId = 'anthropic';
  private readonly baseUrl: string;
  private readonly anthropicVersion: string;
  private readonly fetchImpl: FetchImpl;

  constructor(options: AnthropicAdapterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://api.anthropic.com/v1').replace(
      /\/+$/,
      '',
    );
    this.anthropicVersion = options.anthropicVersion ?? '2023-06-01';
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async complete(request: LlmRequest, apiKey?: string): Promise<LlmResponse> {
    if (!apiKey) {
      throw new ProviderAuthError(
        this.providerId,
        'Missing API key for provider "anthropic"',
      );
    }

    const systemParts: string[] = [];
    if (request.systemPrompt) {
      systemParts.push(request.systemPrompt);
    }

    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const msg of request.messages) {
      if (msg.role === 'system') {
        systemParts.push(msg.content);
      } else {
        messages.push({ role: msg.role, content: msg.content });
      }
    }

    const payload: Record<string, unknown> = {
      model: request.modelId,
      max_tokens: request.maxTokens ?? 2048,
      messages,
    };
    if (systemParts.length > 0) {
      payload.system = systemParts.join('\n\n');
    }
    if (request.temperature !== undefined) {
      payload.temperature = request.temperature;
    }

    const res = await fetchWithTimeout(
      this.fetchImpl,
      `${this.baseUrl}/messages`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': this.anthropicVersion,
        },
        body: JSON.stringify(payload),
      },
      this.providerId,
      request.timeoutMs,
      request.signal,
    );

    const bodyText = await res.text();
    if (!res.ok) {
      throw classifyHttpError(this.providerId, res.status, bodyText);
    }

    let json: Record<string, unknown>;
    try {
      json = JSON.parse(bodyText) as Record<string, unknown>;
    } catch {
      throw new ProviderNetworkError(
        this.providerId,
        'anthropic returned non-JSON response',
      );
    }

    const blocks = Array.isArray(json.content) ? json.content : [];
    const text = blocks
      .map((b) => {
        const block = b as Record<string, unknown>;
        return block.type === 'text' && typeof block.text === 'string'
          ? block.text
          : '';
      })
      .join('');

    const rawUsage = json.usage as Record<string, unknown> | undefined;
    const inputTokens = Number(rawUsage?.input_tokens ?? 0);
    const outputTokens = Number(rawUsage?.output_tokens ?? 0);
    const usage: LlmUsage | undefined = rawUsage
      ? {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
        }
      : undefined;

    return {
      text,
      providerId: this.providerId,
      modelId: request.modelId,
      usage,
      raw: json,
    };
  }
}

export interface DefaultAdaptersOptions {
  fetchImpl?: FetchImpl;
  vertexProjectId?: string | null;
  vertexLocation?: string;
}

export function createDefaultAdapters(
  fetchImplOrOptions?: FetchImpl | DefaultAdaptersOptions,
): Record<string, LlmAdapter> {
  const opts: DefaultAdaptersOptions =
    typeof fetchImplOrOptions === 'function'
      ? { fetchImpl: fetchImplOrOptions }
      : (fetchImplOrOptions ?? {});

  return {
    opencode_go: createOpenCodeGoAdapter(opts.fetchImpl),
    openrouter: createOpenRouterAdapter(opts.fetchImpl),
    gemini: new GeminiAdapter({ fetchImpl: opts.fetchImpl }),
    vertex_ai: new VertexAiAdapter({
      fetchImpl: opts.fetchImpl,
      projectId: opts.vertexProjectId,
      location: opts.vertexLocation,
    }),
    anthropic: new AnthropicAdapter({ fetchImpl: opts.fetchImpl }),
  };
}
