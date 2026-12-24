/**
 * MIT Starter Template — Custom Socrates `LlmAdapter`.
 *
 * Demonstrates typed error classification so the Provider Router can
 * automatically fall back across tiers (Primary -> Secondary -> Local -> Offline)
 * without corrupting active study sessions or course builds.
 */
import {
  ProviderAuthError,
  ProviderBadRequestError,
  ProviderNetworkError,
  QuotaExhaustedError,
  type FetchImpl,
  type LlmAdapter,
  type LlmRequest,
  type LlmResponse,
} from '@socrates/providers';

export interface CustomProviderOptions {
  providerId: string;
  baseUrl: string;
  fetchImpl?: FetchImpl;
}

export class CustomOpenAiCompatAdapter implements LlmAdapter {
  readonly providerId: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchImpl;

  constructor(options: CustomProviderOptions) {
    this.providerId = options.providerId;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: LlmRequest, apiKey?: string): Promise<LlmResponse> {
    if (!apiKey || apiKey.trim().length === 0) {
      throw new ProviderAuthError(
        this.providerId,
        `Missing API key for provider "${this.providerId}".`,
      );
    }

    const messages = request.systemPrompt
      ? [{ role: 'system' as const, content: request.systemPrompt }, ...request.messages]
      : request.messages;

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
        },
        body: JSON.stringify({
          model: request.modelId,
          messages,
          temperature: request.temperature,
          max_tokens: request.maxTokens,
          response_format:
            request.responseFormat === 'json' ? { type: 'json_object' } : undefined,
        }),
        signal: request.signal,
      });
    } catch (err) {
      throw new ProviderNetworkError(
        this.providerId,
        `Network failure calling ${this.providerId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const bodyText = await res.text();
    if (!res.ok) {
      const summary = `${this.providerId} HTTP ${res.status}: ${bodyText.slice(0, 300)}`;
      if (res.status === 429 || res.status === 402) {
        throw new QuotaExhaustedError(this.providerId, summary, res.status);
      }
      if (res.status === 401 || res.status === 403) {
        throw new ProviderAuthError(this.providerId, summary, res.status);
      }
      if (res.status === 400) {
        throw new ProviderBadRequestError(this.providerId, summary, res.status);
      }
      throw new ProviderNetworkError(this.providerId, summary, res.status);
    }

    const parsed = JSON.parse(bodyText) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const text = parsed.choices?.[0]?.message?.content ?? '';

    return {
      text,
      providerId: this.providerId,
      modelId: request.modelId,
      usage: parsed.usage
        ? {
            inputTokens: parsed.usage.prompt_tokens ?? 0,
            outputTokens: parsed.usage.completion_tokens ?? 0,
            totalTokens: parsed.usage.total_tokens,
          }
        : undefined,
      raw: parsed,
    };
  }
}
