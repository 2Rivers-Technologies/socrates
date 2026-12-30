import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { LiveVoiceSessionStateSchema } from '@socrates/contracts';
import {
  AnthropicAdapter,
  BudgetCapExceededError,
  createDefaultAdapters,
  createOpenRouterAdapter,
  DEFAULT_ROLE_SLOTS,
  detectCaptchaOrBlock,
  GeminiAdapter,
  getDefaultSystemPrompt,
  getEffectiveSystemPrompt,
  LiveDuplexManager,
  LiveSessionInactiveError,
  MAX_LIVE_SILENCE_SECONDS,
  MODEL_CATALOG,
  ProviderAuthError,
  ProviderBadRequestError,
  ProviderNetworkError,
  ProviderRouter,
  QuotaExhaustedError,
  resolveRoleSlots,
  runGroundedSearch,
  SILENCE_AUTO_DISCONNECT_REASON,
  SpendBudgetGate,
  SttChecksumError,
  SttManager,
  VertexAiAdapter,
  type LlmAdapter,
  type LlmRequest,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'socrates-providers-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('defaults & 7 role slots', () => {
  it('defines all 7 role slots with burn tiers, tooltips, and default prompts', () => {
    expect(DEFAULT_ROLE_SLOTS).toHaveLength(7);
    const slotIds = DEFAULT_ROLE_SLOTS.map((s) => s.slot);
    expect(slotIds).toEqual([
      'tutor_reasoning',
      'fast_inline',
      'course_builder',
      'image_gen',
      'video_gen',
      'live_voice',
      'stt',
    ]);

    for (const slot of DEFAULT_ROLE_SLOTS) {
      expect(['green', 'amber', 'red']).toContain(slot.burnTier);
      expect(slot.tooltip.length).toBeGreaterThan(10);
      expect(slot.defaultSystemPrompt).toBe(getDefaultSystemPrompt(slot.slot));
    }

    expect(MODEL_CATALOG.some((m) => m.providerId === 'opencode_go')).toBe(true);
    expect(MODEL_CATALOG.some((m) => m.providerId === 'openrouter')).toBe(true);
    expect(MODEL_CATALOG.some((m) => m.providerId === 'gemini')).toBe(true);
    expect(MODEL_CATALOG.some((m) => m.providerId === 'anthropic')).toBe(true);
    expect(MODEL_CATALOG.some((m) => m.providerId === 'local_openai_compat')).toBe(
      true,
    );
  });

  it('merges custom overrides and resets customSystemPrompt when set to null', () => {
    const customized = resolveRoleSlots({
      tutor_reasoning: {
        providerId: 'openrouter',
        modelId: 'anthropic/claude-opus-5.5',
        customSystemPrompt: 'Be extra strict.',
      },
    });

    const tutor = customized.find((s) => s.slot === 'tutor_reasoning')!;
    expect(tutor.providerId).toBe('openrouter');
    expect(tutor.burnTier).toBe('red');
    expect(getEffectiveSystemPrompt(tutor)).toBe('Be extra strict.');

    const reset = resolveRoleSlots({
      tutor_reasoning: {
        customSystemPrompt: null,
      },
    });
    const resetTutor = reset.find((s) => s.slot === 'tutor_reasoning')!;
    expect(resetTutor.customSystemPrompt).toBeNull();
    expect(getEffectiveSystemPrompt(resetTutor)).toBe(
      getDefaultSystemPrompt('tutor_reasoning'),
    );
  });
});

describe('SpendBudgetGate (Carbon #12)', () => {
  it('enforces atomic concurrent reservation against $1.00 cap (6 succeed, 4 fail)', async () => {
    const gate = new SpendBudgetGate({ monthlyCapUsd: 1.0 });

    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, async () => {
        const { reservationId } = gate.reserve(0.15);
        await new Promise((r) => setTimeout(r, 5));
        return reservationId;
      }),
    );

    const succeeded = attempts.filter((a) => a.status === 'fulfilled');
    const failed = attempts.filter((a) => a.status === 'rejected');

    expect(succeeded).toHaveLength(6);
    expect(failed).toHaveLength(4);
    for (const f of failed) {
      expect(f.status === 'rejected' && f.reason).toBeInstanceOf(
        BudgetCapExceededError,
      );
    }

    const snap = gate.getSnapshot();
    expect(snap.reservedInFlightUsd).toBeCloseTo(0.9, 6);
    expect(snap.remainingUsd).toBeCloseTo(0.1, 6);
  });

  it('settles 15s live_voice heartbeats idempotently and releases aborted reservations', () => {
    const recorded: number[] = [];
    const gate = new SpendBudgetGate({
      monthlyCapUsd: 5.0,
      onRecordSpend: (e) => {
        recorded.push(e.actualUsd);
      },
    });

    const r1 = gate.reserve(0.25);
    const first = gate.settle(r1.reservationId, 0.12, 'voice-hb-001');
    const dup = gate.settle(r1.reservationId, 0.12, 'voice-hb-001');

    expect(first.settled).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(dup.settled).toBe(false);
    expect(dup.duplicate).toBe(true);
    expect(recorded).toEqual([0.12]);
    expect(gate.getSnapshot().spentMtdUsd).toBeCloseTo(0.12, 6);

    const r2 = gate.reserve(0.5);
    expect(gate.getSnapshot().reservedInFlightUsd).toBeCloseTo(0.5, 6);
    gate.release(r2.reservationId);
    expect(gate.getSnapshot().reservedInFlightUsd).toBe(0);
  });
});

describe('Provider adapters', () => {
  it('appends :online on OpenRouter when webGrounding is true and classifies 429 as QuotaExhaustedError', async () => {
    let capturedUrl = '';
    let capturedModel = '';

    const openRouter = createOpenRouterAdapter(async (input, init) => {
      capturedUrl = String(input);
      const body = JSON.parse(String(init?.body)) as { model: string };
      capturedModel = body.model;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Grounded answer' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
        { status: 200 },
      );
    });

    const ok = await openRouter.complete(
      {
        modelId: 'deepseek/deepseek-v4.1-flash',
        messages: [{ role: 'user', content: 'Explain preload' }],
        webGrounding: true,
      },
      'or-key',
    );
    expect(capturedUrl).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(capturedModel).toBe('deepseek/deepseek-v4.1-flash:online');
    expect(ok.text).toBe('Grounded answer');

    const rateLimited = createOpenRouterAdapter(async () => {
      return new Response('{"error":"rate_limit_exceeded"}', { status: 429 });
    });

    await expect(
      rateLimited.complete(
        {
          modelId: 'deepseek/deepseek-v4.1-flash',
          messages: [{ role: 'user', content: 'hi' }],
        },
        'or-key',
      ),
    ).rejects.toBeInstanceOf(QuotaExhaustedError);
  });

  it('supports Gemini google_search grounding and Anthropic Messages API', async () => {
    const gemini = new GeminiAdapter({
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body.tools).toEqual([{ google_search: {} }]);
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: 'Gemini grounded' }] },
                groundingMetadata: {
                  groundingChunks: [
                    { web: { uri: 'https://example.org', title: 'Example' } },
                  ],
                },
              },
            ],
            usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10 },
          }),
          { status: 200 },
        );
      },
    });

    const gRes = await gemini.complete(
      {
        modelId: 'gemini-4-neon',
        messages: [{ role: 'user', content: 'What is Starling law?' }],
        webGrounding: true,
      },
      'gem-key',
    );
    expect(gRes.text).toBe('Gemini grounded');
    expect(gRes.citations?.[0]?.url).toBe('https://example.org');

    const anthropic = new AnthropicAdapter({
      fetchImpl: async (_url, init) => {
        const headers = init?.headers as Record<string, string>;
        expect(headers['x-api-key']).toBe('ant-key');
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'Claude reply' }],
            usage: { input_tokens: 15, output_tokens: 8 },
          }),
          { status: 200 },
        );
      },
    });

    const aRes = await anthropic.complete(
      {
        modelId: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'Hi' }],
      },
      'ant-key',
    );
    expect(aRes.text).toBe('Claude reply');
  });
});

describe('ProviderRouter (2x Zod repair + 4-Tier fallback)', () => {
  it('runs up to 2x Zod schema-repair retries on Tier 1 without escalating', async () => {
    const gate = new SpendBudgetGate({ monthlyCapUsd: 10.0 });
    const capturedRequests: LlmRequest[] = [];
    let callCount = 0;

    const mockPrimary: LlmAdapter = {
      providerId: 'opencode_go',
      async complete(req) {
        capturedRequests.push(req);
        callCount++;
        if (callCount === 1) {
          return {
            text: '{not valid json',
            providerId: 'opencode_go',
            modelId: req.modelId,
          };
        }
        if (callCount === 2) {
          return {
            text: JSON.stringify({ question: 'Why?', score: 'not-a-number' }),
            providerId: 'opencode_go',
            modelId: req.modelId,
          };
        }
        return {
          text: JSON.stringify({ question: 'Why does preload matter?', score: 5 }),
          providerId: 'opencode_go',
          modelId: req.modelId,
        };
      },
    };

    const router = new ProviderRouter({
      budgetGate: gate,
      getApiKey: () => 'test-key',
      adapters: { opencode_go: mockPrimary },
    });

    const schema = z.object({
      question: z.string(),
      score: z.number().int(),
    });

    const result = await router.completeStructured({
      primaryModel: {
        providerId: 'opencode_go',
        modelId: 'deepseek-v4.1-flash',
        displayName: 'DeepSeek V4.1 Flash',
        burnTier: 'green',
      },
      messages: [{ role: 'user', content: 'Generate a Socratic check' }],
      schema,
    });

    expect(callCount).toBe(3);
    expect(result.tierUsed).toBe('primary_cloud');
    expect(result.repairAttempts).toBe(2);
    expect(result.data).toEqual({
      question: 'Why does preload matter?',
      score: 5,
    });
    expect(capturedRequests[2].messages.at(-1)?.content).toContain(
      'failed JSON/schema validation',
    );
  });

  it('cascades Tier 1 (429) -> Tier 2 (NetworkError) -> Tier 3 (Local Ollama) with handoffSummary, and degrades to Tier 4 offline', async () => {
    const gate = new SpendBudgetGate({ monthlyCapUsd: 10.0 });
    let localReceivedHandoff = false;

    const tier1Adapter: LlmAdapter = {
      providerId: 'opencode_go',
      async complete() {
        throw new QuotaExhaustedError('opencode_go', 'HTTP 429 quota exceeded', 429);
      },
    };

    const tier2Adapter: LlmAdapter = {
      providerId: 'openrouter',
      async complete() {
        throw new ProviderNetworkError('openrouter', 'Connection timeout', 504);
      },
    };

    const tier3LocalAdapter: LlmAdapter = {
      providerId: 'local_openai_compat',
      async complete(req) {
        localReceivedHandoff = req.messages.some((m) =>
          m.content.includes('Learner mastered preload basics'),
        );
        return {
          text: 'Local Ollama response',
          providerId: 'local_openai_compat',
          modelId: req.modelId,
        };
      },
    };

    const routerWithLocal = new ProviderRouter({
      budgetGate: gate,
      getApiKey: () => 'test-key',
      adapters: {
        opencode_go: tier1Adapter,
        openrouter: tier2Adapter,
        local_openai_compat: tier3LocalAdapter,
      },
      localLlmConfig: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        modelId: 'qwen3:8b',
      },
    });

    const res3 = await routerWithLocal.completeText({
      primaryModel: {
        providerId: 'opencode_go',
        modelId: 'deepseek-v4.1-flash',
        displayName: 'DeepSeek V4.1 Flash',
        burnTier: 'green',
      },
      messages: [{ role: 'user', content: 'Continue probing' }],
      handoffSummary: 'Learner mastered preload basics; next is afterload.',
    });

    expect(res3.tierUsed).toBe('opt_in_local_llm');
    expect(res3.offlineFallback).toBe(false);
    expect(res3.text).toBe('Local Ollama response');
    expect(localReceivedHandoff).toBe(true);
    expect(res3.fallbackTrail.map((e) => `${e.tier}:${e.status}`)).toEqual([
      'primary_cloud:failed',
      'secondary_cheap_api:failed',
      'opt_in_local_llm:succeeded',
    ]);

    // Without local LLM configured -> cleanly degrades to Tier 4 zero_ai_offline
    const routerNoLocal = new ProviderRouter({
      budgetGate: gate,
      getApiKey: () => 'test-key',
      adapters: {
        opencode_go: tier1Adapter,
        openrouter: tier2Adapter,
      },
      localLlmConfig: null,
    });

    const res4 = await routerNoLocal.completeText({
      primaryModel: {
        providerId: 'opencode_go',
        modelId: 'deepseek-v4.1-flash',
        displayName: 'DeepSeek V4.1 Flash',
        burnTier: 'green',
      },
      messages: [{ role: 'user', content: 'Continue probing' }],
    });

    expect(res4.tierUsed).toBe('zero_ai_offline');
    expect(res4.offlineFallback).toBe(true);
    expect(res4.text).toBeNull();
    expect(res4.fallbackTrail.map((e) => `${e.tier}:${e.status}`)).toEqual([
      'primary_cloud:failed',
      'secondary_cheap_api:failed',
      'opt_in_local_llm:skipped',
      'zero_ai_offline:succeeded',
    ]);
  });
});

describe('Grounded Search (CAPTCHA-safe)', () => {
  it('returns local_only_banner without hanging when web search hits Cloudflare/CAPTCHA 403', async () => {
    expect(detectCaptchaOrBlock('Attention Required! Cloudflare', 403)).toBe(true);

    const webClient = vi.fn(async () => ({
      status: 403,
      rawText: '<html>Attention Required! | Cloudflare CAPTCHA</html>',
    }));

    const out = await runGroundedSearch({
      query: 'cardiac preload starling',
      localSources: [
        {
          id: 'src-1',
          title: 'Cardiac Cycle Lesson',
          excerpt: 'Preload is governed by Frank-Starling mechanism.',
          locator: 'p. 14',
        },
      ],
      providerWebSearch: webClient,
    });

    expect(webClient).toHaveBeenCalledTimes(1);
    expect(out.status).toBe('local_only_banner');
    expect(out.bannerMessage).toContain('CAPTCHA/rate limit');
    expect(out.results).toHaveLength(1);
    expect(out.results[0].kind).toBe('local');
  });

  it('combines local and web results when web search succeeds', async () => {
    const out = await runGroundedSearch({
      query: 'frank starling',
      localSources: [
        {
          id: 'src-1',
          title: 'Local Notes',
          excerpt: 'Frank Starling curve',
        },
      ],
      searchApi: async () => ({
        status: 200,
        results: [
          {
            title: 'Physiology Ref',
            url: 'https://example.edu/starling',
            snippet: 'Stroke volume increases with EDV.',
          },
        ],
      }),
    });

    expect(out.status).toBe('grounded');
    expect(out.bannerMessage).toBeNull();
    expect(out.localResults).toHaveLength(1);
    expect(out.webResults).toHaveLength(1);
    expect(out.results).toHaveLength(2);
  });
});

describe('SttManager (Lazy Local STT)', () => {
  it('streams download with progress events, verifies SHA-256, and renames atomically', async () => {
    const dataDir = await makeTempDir();
    const payload = Buffer.from('onnx-model-binary-chunks-for-parakeet');
    const expectedSha256 = createHash('sha256').update(payload).digest('hex');

    const progressPercents: number[] = [];
    const manager = new SttManager({
      dataDir,
      downloadFetcher: async () => ({
        totalBytes: payload.byteLength,
        stream: (async function* () {
          yield payload.subarray(0, 12);
          yield payload.subarray(12, 24);
          yield payload.subarray(24);
        })(),
      }),
    });

    const finalState = await manager.downloadModel('parakeet-tdt-0.6b-v3', {
      expectedSha256,
      onProgress: (s) => progressPercents.push(s.percent),
    });

    expect(finalState.status).toBe('installed');
    expect(finalState.percent).toBe(100);
    expect(finalState.localPath).toBeTruthy();
    expect(progressPercents[progressPercents.length - 1]).toBe(100);

    const saved = await readFile(finalState.localPath!);
    expect(saved.equals(payload)).toBe(true);
    expect(await manager.isInstalled('parakeet-tdt-0.6b-v3')).toBe(true);
  });

  it('rejects checksum mismatch and cleans up .part file', async () => {
    const dataDir = await makeTempDir();
    const payload = Buffer.from('corrupted-bytes');

    const manager = new SttManager({
      dataDir,
      downloadFetcher: async () => ({
        totalBytes: payload.byteLength,
        stream: (async function* () {
          yield payload;
        })(),
      }),
    });

    await expect(
      manager.downloadModel('parakeet-tdt-0.6b-v3', {
        expectedSha256: '0'.repeat(64),
      }),
    ).rejects.toBeInstanceOf(SttChecksumError);

    expect(manager.getState('parakeet-tdt-0.6b-v3').status).toBe('error');
    const files = await readdir(manager.getModelDir('parakeet-tdt-0.6b-v3'));
    expect(files).toEqual([]);
  });

  it('cancels mid-download via AbortController and deletes partial .part file', async () => {
    const dataDir = await makeTempDir();

    let manager!: SttManager;
    manager = new SttManager({
      dataDir,
      downloadFetcher: async (_url, signal) => ({
        totalBytes: 1000,
        stream: (async function* () {
          yield Buffer.alloc(100, 1);
          await manager.cancelDownload('whisper.cpp');
          if (signal.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          yield Buffer.alloc(900, 2);
        })(),
      }),
    });

    const result = await manager.downloadModel('whisper.cpp');
    expect(result.status).toBe('cancelled');
    expect(manager.getState('whisper.cpp').status).toBe('cancelled');

    const files = await readdir(manager.getModelDir('whisper.cpp'));
    expect(files).toEqual([]);
  });
});

describe('VertexAiAdapter (Express API Key + User ADC JSON)', () => {
  it('registers vertex_ai in createDefaultAdapters and exposes vertex_ai models in MODEL_CATALOG', () => {
    const adapters = createDefaultAdapters({
      vertexProjectId: 'my-gcp-project',
      vertexLocation: 'us-central1',
    });
    expect(adapters.vertex_ai).toBeInstanceOf(VertexAiAdapter);

    const vertexModels = MODEL_CATALOG.filter((m) => m.providerId === 'vertex_ai');
    expect(vertexModels.length).toBeGreaterThanOrEqual(4);
    expect(vertexModels.some((m) => m.modelId === 'gemini-2.5-flash')).toBe(true);
    expect(vertexModels.some((m) => m.modelId === 'gemini-2.5-pro')).toBe(true);
    expect(vertexModels.some((m) => m.modelId === 'gemini-4-neon')).toBe(true);
    expect(vertexModels.some((m) => m.modelId === 'gemini-4-hydrogen')).toBe(true);
  });

  it('supports Vertex Express API Key with Google Search grounding, JSON mode, systemInstruction, and usage', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};
    let capturedHeaders: Record<string, string> = {};

    const vertex = new VertexAiAdapter({
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        capturedHeaders = (init?.headers as Record<string, string>) ?? {};
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: { parts: [{ text: '{"answer":"Frank-Starling"}' }] },
                groundingMetadata: {
                  groundingChunks: [
                    {
                      web: {
                        uri: 'https://physio.example.edu/starling',
                        title: 'Starling Mechanism',
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 42,
              candidatesTokenCount: 18,
              totalTokenCount: 60,
            },
          }),
          { status: 200 },
        );
      },
    });

    const res = await vertex.complete(
      {
        modelId: 'gemini-2.5-flash',
        systemPrompt: 'You are a concise tutor.',
        messages: [{ role: 'user', content: 'Explain preload in JSON.' }],
        webGrounding: true,
        responseFormat: 'json',
        temperature: 0.2,
        maxTokens: 256,
      },
      'AQ.express-api-key-123',
    );

    expect(capturedUrl).toBe(
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent',
    );
    expect(capturedUrl).not.toContain('key=');
    expect(capturedHeaders['x-goog-api-key']).toBe('AQ.express-api-key-123');
    expect(capturedHeaders.authorization).toBeUndefined();
    expect(capturedBody.tools).toEqual([{ google_search: {} }]);
    expect(capturedBody.systemInstruction).toEqual({
      parts: [{ text: 'You are a concise tutor.' }],
    });
    expect(capturedBody.generationConfig).toEqual({
      temperature: 0.2,
      maxOutputTokens: 256,
      responseMimeType: 'application/json',
    });
    expect(res.providerId).toBe('vertex_ai');
    expect(res.modelId).toBe('gemini-2.5-flash');
    expect(res.text).toBe('{"answer":"Frank-Starling"}');
    expect(res.usage).toEqual({
      inputTokens: 42,
      outputTokens: 18,
      totalTokens: 60,
    });
    expect(res.citations).toEqual([
      {
        url: 'https://physio.example.edu/starling',
        title: 'Starling Mechanism',
      },
    ]);
  });

  it('supports User ADC JSON: OAuth2 refresh exchange, in-memory token caching, x-goog-user-project, and global vs regional endpoints', async () => {
    let now = 1_700_000_000_000;
    let tokenExchangeCalls = 0;
    const apiUrls: string[] = [];
    const apiHeadersList: Array<Record<string, string>> = [];

    const mockFetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        tokenExchangeCalls++;
        const form = new URLSearchParams(String(init?.body ?? ''));
        expect(form.get('grant_type')).toBe('refresh_token');
        expect(form.get('client_id')).toBe('test-client-id');
        expect(form.get('client_secret')).toBe('test-client-secret');
        expect(form.get('refresh_token')).toBe('test-refresh-token');
        return new Response(
          JSON.stringify({
            access_token: `ya29.token-${tokenExchangeCalls}`,
            expires_in: 3600,
          }),
          { status: 200 },
        );
      }

      apiUrls.push(url);
      apiHeadersList.push((init?.headers as Record<string, string>) ?? {});
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Vertex ADC reply' }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
        }),
        { status: 200 },
      );
    };

    const adcJson = JSON.stringify({
      client_id: 'test-client-id',
      client_secret: 'test-client-secret',
      refresh_token: 'test-refresh-token',
      quota_project_id: 'socrates-quota-proj',
    });

    // Global endpoint (default location = 'global')
    const globalAdapter = new VertexAiAdapter({
      fetchImpl: mockFetch as typeof fetch,
      nowMs: () => now,
    });

    const r1 = await globalAdapter.complete(
      { modelId: 'gemini-4-neon', messages: [{ role: 'user', content: 'Call 1' }] },
      adcJson,
    );
    expect(r1.text).toBe('Vertex ADC reply');
    expect(tokenExchangeCalls).toBe(1);
    expect(apiUrls[0]).toBe(
      'https://aiplatform.googleapis.com/v1/projects/socrates-quota-proj/locations/global/publishers/google/models/gemini-4-neon:generateContent',
    );
    expect(apiHeadersList[0].authorization).toBe('Bearer ya29.token-1');
    expect(apiHeadersList[0]['x-goog-user-project']).toBe('socrates-quota-proj');

    // Second call 100s later -> cached token reused (no second OAuth2 exchange)
    now += 100_000;
    await globalAdapter.complete(
      { modelId: 'gemini-4-neon', messages: [{ role: 'user', content: 'Call 2' }] },
      adcJson,
    );
    expect(tokenExchangeCalls).toBe(1);
    expect(apiHeadersList[1].authorization).toBe('Bearer ya29.token-1');

    // Advance within 60s of expiry -> refreshes token
    now += 3_450_000; // total elapsed = 3,550s (> 3,540s)
    await globalAdapter.complete(
      { modelId: 'gemini-4-neon', messages: [{ role: 'user', content: 'Call 3' }] },
      adcJson,
    );
    expect(tokenExchangeCalls).toBe(2);
    expect(apiHeadersList[2].authorization).toBe('Bearer ya29.token-2');

    // Regional endpoint when location !== 'global'
    const regionalAdapter = new VertexAiAdapter({
      projectId: 'explicit-proj-99',
      location: 'europe-west4',
      fetchImpl: mockFetch as typeof fetch,
      nowMs: () => now,
    });

    await regionalAdapter.complete(
      { modelId: 'gemini-2.5-pro', messages: [{ role: 'user', content: 'Regional' }] },
      adcJson,
    );
    expect(apiUrls[3]).toBe(
      'https://europe-west4-aiplatform.googleapis.com/v1/projects/explicit-proj-99/locations/europe-west4/publishers/google/models/gemini-2.5-pro:generateContent',
    );

    // Fallback to publishers endpoint when no projectId is configured or in ADC JSON
    const adcNoProject = JSON.stringify({
      client_id: 'test-client-id',
      client_secret: 'test-client-secret',
      refresh_token: 'test-refresh-token',
    });
    const noProjAdapter = new VertexAiAdapter({
      fetchImpl: mockFetch as typeof fetch,
      nowMs: () => now,
    });
    await noProjAdapter.complete(
      { modelId: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'No project' }] },
      adcNoProject,
    );
    expect(apiUrls[4]).toBe(
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent',
    );
    expect(apiHeadersList[4]['x-goog-user-project']).toBeUndefined();
  });

  it('classifies Vertex AI HTTP errors properly (429, 401, 503, 400)', async () => {
    const makeAdapter = (status: number, body: string) =>
      new VertexAiAdapter({
        fetchImpl: async () => new Response(body, { status }),
      });

    const req: LlmRequest = {
      modelId: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'test' }],
    };

    await expect(
      makeAdapter(429, '{"error":"RESOURCE_EXHAUSTED"}').complete(req, 'key'),
    ).rejects.toBeInstanceOf(QuotaExhaustedError);
    await expect(
      makeAdapter(401, '{"error":"UNAUTHENTICATED"}').complete(req, 'key'),
    ).rejects.toBeInstanceOf(ProviderAuthError);
    await expect(
      makeAdapter(503, '{"error":"UNAVAILABLE"}').complete(req, 'key'),
    ).rejects.toBeInstanceOf(ProviderNetworkError);
    await expect(
      makeAdapter(400, '{"error":"INVALID_ARGUMENT"}').complete(req, 'key'),
    ).rejects.toBeInstanceOf(ProviderBadRequestError);
  });
});

describe('LiveDuplexManager (Invariant #9 + Carbon #12)', () => {
  it('accrues live cents meter with 15s idempotent spend heartbeats and resets silence on utterance', async () => {
    const recordedKeys: string[] = [];
    const gate = new SpendBudgetGate({
      monthlyCapUsd: 5.0,
      onRecordSpend: (e) => {
        if (e.idempotencyKey) {
          recordedKeys.push(e.idempotencyKey);
        }
      },
    });

    const manager = new LiveDuplexManager({
      budgetGate: gate,
      usdPerMinute: 0.04, // $0.01 (1 cent) per 15s heartbeat
    });

    const started = manager.startSession({
      sessionId: 'sess-1',
      courseId: 'course-cardio',
      conceptId: 'preload',
      maxSilenceSeconds: 9999, // must be hard-capped to 600s
    });
    expect(LiveVoiceSessionStateSchema.parse(started)).toBeTruthy();
    expect(started.status).toBe('active');
    expect(started.maxSilenceSeconds).toBe(MAX_LIVE_SILENCE_SECONDS);
    expect(started.estimatedCents).toBe(0);

    // First 15s heartbeat
    const hb1 = manager.tickHeartbeat('sess-1', 15);
    expect(hb1.heartbeatCount).toBe(1);
    expect(hb1.elapsedSeconds).toBe(15);
    expect(hb1.silenceSeconds).toBe(15);
    expect(hb1.estimatedCents).toBeCloseTo(1.0, 4);
    expect(hb1.spentMtdUsd).toBeCloseTo(0.01, 6);
    expect(recordedKeys).toEqual(['live:sess-1:hb:1']);

    // Idempotent replay of heartbeat #1 must NOT double-charge
    const hb1Dup = manager.tickHeartbeat('sess-1', 15, 1);
    expect(hb1Dup.heartbeatCount).toBe(1);
    expect(hb1Dup.estimatedCents).toBeCloseTo(1.0, 4);
    expect(hb1Dup.spentMtdUsd).toBeCloseTo(0.01, 6);
    expect(recordedKeys).toEqual(['live:sess-1:hb:1']);

    // Learner speaks an analogy -> silenceSeconds resets to 0 & MetaphorBreakdown attached
    const afterSpeech = await manager.sendUtterance(
      'sess-1',
      'Think of the heart like a pump pushing water through pipes.',
    );
    expect(LiveVoiceSessionStateSchema.parse(afterSpeech)).toBeTruthy();
    expect(afterSpeech.silenceSeconds).toBe(0);
    expect(afterSpeech.turns).toHaveLength(2);
    expect(afterSpeech.turns[0].role).toBe('learner');
    expect(afterSpeech.turns[1].role).toBe('tutor');
    expect(afterSpeech.turns[1].metaphorBreakdown).toBeTruthy();
    expect(afterSpeech.turns[1].metaphorBreakdown?.breaksDownWhere.length).toBeGreaterThan(10);

    const ended = manager.endSession('sess-1', 'Learner finished');
    expect(ended.status).toBe('ended');
    expect(ended.autoDisconnectedReason).toBe('Learner finished');
  });

  it('hard auto-disconnects at 600s (10 minutes) of silence and refuses further utterances', async () => {
    const gate = new SpendBudgetGate({ monthlyCapUsd: 10.0 });
    const manager = new LiveDuplexManager({
      budgetGate: gate,
      usdPerMinute: 0.04,
    });

    const session = manager.startSession({ sessionId: 'sess-silence' });
    expect(session.maxSilenceSeconds).toBe(600);

    // 39 heartbeats * 15s = 585s -> still active
    let state = session;
    for (let i = 0; i < 39; i++) {
      state = manager.tickHeartbeat('sess-silence', 15);
    }
    expect(state.silenceSeconds).toBe(585);
    expect(state.status).toBe('active');

    // 40th heartbeat -> 600s silence -> hard auto-disconnect
    const disconnected = manager.tickHeartbeat('sess-silence', 15);
    expect(LiveVoiceSessionStateSchema.parse(disconnected)).toBeTruthy();
    expect(disconnected.silenceSeconds).toBe(600);
    expect(disconnected.status).toBe('auto_disconnected_silence');
    expect(disconnected.autoDisconnectedReason).toBe(SILENCE_AUTO_DISCONNECT_REASON);

    // Further utterances must be refused
    await expect(
      manager.sendUtterance('sess-silence', 'Are you still there?'),
    ).rejects.toBeInstanceOf(LiveSessionInactiveError);

    // Further heartbeats do not accrue additional spend
    const spendBefore = disconnected.spentMtdUsd;
    const afterExtraTick = manager.tickHeartbeat('sess-silence', 15);
    expect(afterExtraTick.spentMtdUsd).toBe(spendBefore);
    expect(afterExtraTick.heartbeatCount).toBe(40);
  });

  it('transitions to budget_capped and terminates cleanly when heartbeat exceeds monthlyCapUsd', async () => {
    const gate = new SpendBudgetGate({ monthlyCapUsd: 0.025 });
    const manager = new LiveDuplexManager({
      budgetGate: gate,
      usdPerMinute: 0.04, // $0.01 per 15s heartbeat
    });

    manager.startSession({ sessionId: 'sess-cap' });

    const hb1 = manager.tickHeartbeat('sess-cap', 15); // $0.01
    expect(hb1.status).toBe('active');
    expect(hb1.spentMtdUsd).toBeCloseTo(0.01, 6);

    const hb2 = manager.tickHeartbeat('sess-cap', 15); // $0.02
    expect(hb2.status).toBe('active');
    expect(hb2.spentMtdUsd).toBeCloseTo(0.02, 6);

    // 3rd heartbeat would need $0.03 > $0.025 cap -> budget_capped
    const hb3 = manager.tickHeartbeat('sess-cap', 15);
    expect(LiveVoiceSessionStateSchema.parse(hb3)).toBeTruthy();
    expect(hb3.status).toBe('budget_capped');
    expect(hb3.spentMtdUsd).toBeCloseTo(0.02, 6);
    expect(hb3.autoDisconnectedReason).toBeTruthy();

    await expect(
      manager.sendUtterance('sess-cap', 'One more question'),
    ).rejects.toBeInstanceOf(LiveSessionInactiveError);
  });
});
