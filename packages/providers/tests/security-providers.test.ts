import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderModelRef } from '@socrates/contracts';
import {
  AnthropicAdapter,
  GeminiAdapter,
  ProviderAuthError,
  ProviderNetworkError,
  ProviderRouter,
  redactSecrets,
  SpendBudgetGate,
  STT_ENGINE_CATALOG,
  SttChecksumError,
  SttIntegrityError,
  SttManager,
  validatePinnedModelUrl,
  VertexAiAdapter,
  type LlmAdapter,
} from '../src/index.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'socrates-providers-sec-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('SEC-D MED-03 secret redaction', () => {
  it('redacts API key patterns, query keys, bearer tokens, and x-goog-api-key headers', () => {
    const secretSk = 'sk-abcdefghijklmnop123456';
    const secretGoogle = 'AIzaSyA1234567890abcdefghijk';
    const secretClient = 'GOCSPX-abcdefgh12345678';
    const secretAq = 'AQ.Ab8RN6abcdefghijklmnop123456789';
    const secretBearer = 'abcdefghijklmnop123456';
    const text = [
      `sk=${secretSk}`,
      `google=${secretGoogle}`,
      `client=${secretClient}`,
      `aq=${secretAq}`,
      'https://example.test/api?key=super-secret&other=1',
      `Authorization: Bearer ${secretBearer}`,
      `x-goog-api-key: ${secretBearer}`,
      `'x-goog-api-key': '${secretBearer}'`,
    ].join('\n');

    const redacted = redactSecrets(text);
    expect(redacted).not.toContain(secretSk);
    expect(redacted).not.toContain(secretGoogle);
    expect(redacted).not.toContain(secretClient);
    expect(redacted).not.toContain(secretAq);
    expect(redacted).not.toContain(secretBearer);
    expect(redacted).not.toContain('super-secret');
    expect(redacted).toContain('[REDACTED_KEY]');
    expect(redacted).toContain('?key=[REDACTED]&other=1');
    expect(redacted).toContain('Bearer [REDACTED]');
    expect(redacted).toContain('x-goog-api-key: [REDACTED]');
  });

  it('sends Gemini API key only in x-goog-api-key header and redacts error bodies', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    const gemini = new GeminiAdapter({
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedHeaders = (init?.headers as Record<string, string>) ?? {};
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'ok' }] } }],
          }),
          { status: 200 },
        );
      },
    });

    const apiKey = 'AIzaSyA1234567890abcdefghijk';
    const res = await gemini.complete(
      { modelId: 'gemini-4-neon', messages: [{ role: 'user', content: 'hi' }] },
      apiKey,
    );
    expect(res.text).toBe('ok');
    expect(capturedUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent',
    );
    expect(capturedUrl).not.toContain('key=');
    expect(capturedHeaders['x-goog-api-key']).toBe(apiKey);

    const failing = new GeminiAdapter({
      fetchImpl: async () =>
        new Response(
          `{"error":"invalid key AIzaSyA1234567890abcdefghijk at ?key=leaked-value and sk-abcdefghijklmnop"}`,
          { status: 401 },
        ),
    });
    let caught: unknown;
    try {
      await failing.complete(
        { modelId: 'gemini-4-neon', messages: [{ role: 'user', content: 'hi' }] },
        apiKey,
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ProviderAuthError);
    const message = (caught as Error).message;
    expect(message).not.toContain(apiKey);
    expect(message).not.toContain('leaked-value');
    expect(message).not.toContain('sk-abcdefghijklmnop');
    expect(message).toContain('[REDACTED_KEY]');
    expect(message).toContain('[REDACTED]');
  });

  it('sends Vertex Express API key in x-goog-api-key header, not the URL', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    const vertex = new VertexAiAdapter({
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedHeaders = (init?.headers as Record<string, string>) ?? {};
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'vertex ok' }] } }],
          }),
          { status: 200 },
        );
      },
    });

    const apiKey = 'AQ.express-api-key-1234567890';
    const res = await vertex.complete(
      { modelId: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }] },
      apiKey,
    );
    expect(res.text).toBe('vertex ok');
    expect(capturedUrl).toBe(
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent',
    );
    expect(capturedUrl).not.toContain('key=');
    expect(capturedHeaders['x-goog-api-key']).toBe(apiKey);
    expect(capturedHeaders.authorization).toBeUndefined();
  });

  it('redacts secrets thrown by fetch and in ProviderRouter fallbackTrail', async () => {
    const leakingAdapter = new GeminiAdapter({
      fetchImpl: async () => {
        throw new Error(
          'network failed Bearer abcdefghijklmnop123456 GOCSPX-abcdefgh12345678',
        );
      },
    });
    await expect(
      leakingAdapter.complete(
        { modelId: 'gemini-4-neon', messages: [{ role: 'user', content: 'hi' }] },
        'AIzaSyA1234567890abcdefghijk',
      ),
    ).rejects.toMatchObject({
      message: expect.not.stringContaining('GOCSPX-abcdefgh12345678'),
    });

    const failingAdapter: LlmAdapter = {
      providerId: 'opencode_go',
      async complete() {
        throw new ProviderNetworkError(
          'opencode_go',
          'upstream failed with sk-abcdefghijklmnop Bearer abcdefghijklmnop123456',
          502,
        );
      },
    };
    const router = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 10 }),
      getApiKey: () => 'test-key',
      adapters: { opencode_go: failingAdapter },
    });
    const primaryModel: ProviderModelRef = {
      providerId: 'opencode_go',
      modelId: 'deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash',
      burnTier: 'green',
    };
    const result = await router.completeText({
      primaryModel,
      secondaryModel: primaryModel,
      messages: [{ role: 'user', content: 'hi' }],
    });
    const failedReasons = result.fallbackTrail
      .filter((e) => e.status === 'failed')
      .map((e) => e.reason ?? '');
    expect(failedReasons.length).toBeGreaterThan(0);
    for (const reason of failedReasons) {
      expect(reason).not.toContain('sk-abcdefghijklmnop');
      expect(reason).not.toContain('abcdefghijklmnop123456');
      expect(reason).toContain('[REDACTED_KEY]');
      expect(reason).toContain('Bearer [REDACTED]');
    }
  });

  it('updates local LLM base URL and Vertex project/location at runtime without restart', async () => {
    const requestedUrls: string[] = [];
    const fetchImpl = async (
      input: string | URL | Request,
    ): Promise<Response> => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(
          JSON.stringify({ access_token: 'ya29.runtime-token', expires_in: 3600 }),
          { status: 200 },
        );
      }
      if (url.includes('chat/completions')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'local reply' } }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'vertex reply' }] } }],
        }),
        { status: 200 },
      );
    };

    const failingCloud: LlmAdapter = {
      providerId: 'opencode_go',
      async complete() {
        throw new ProviderNetworkError('opencode_go', 'cloud offline', 503);
      },
    };
    const router = new ProviderRouter({
      budgetGate: new SpendBudgetGate({ monthlyCapUsd: 10 }),
      getApiKey: (providerId) =>
        providerId === 'vertex_ai'
          ? JSON.stringify({
              client_id: 'cid',
              client_secret: 'csecret',
              refresh_token: 'rtoken',
            })
          : 'test-key',
      adapters: { opencode_go: failingCloud },
      fetchImpl: fetchImpl as typeof fetch,
      localLlmConfig: { baseUrl: 'http://127.0.0.1:1111/v1', modelId: 'qwen3:8b' },
      vertexProjectId: 'project-a',
      vertexLocation: 'global',
    });

    const cloudModel: ProviderModelRef = {
      providerId: 'opencode_go',
      modelId: 'deepseek-v4.1-flash',
      displayName: 'Cloud',
      burnTier: 'green',
    };
    await router.completeText({
      primaryModel: cloudModel,
      secondaryModel: cloudModel,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(
      requestedUrls.some((u) => u === 'http://127.0.0.1:1111/v1/chat/completions'),
    ).toBe(true);

    router.updateRuntimeConfig({
      localLlmBaseUrl: 'http://127.0.0.1:2222/v1/',
    });
    await router.completeText({
      primaryModel: cloudModel,
      secondaryModel: cloudModel,
      messages: [{ role: 'user', content: 'hi again' }],
    });
    expect(
      requestedUrls.some((u) => u === 'http://127.0.0.1:2222/v1/chat/completions'),
    ).toBe(true);

    const vertexModel: ProviderModelRef = {
      providerId: 'vertex_ai',
      modelId: 'gemini-2.5-flash',
      displayName: 'Vertex',
      burnTier: 'green',
    };
    await router.completeText({
      primaryModel: vertexModel,
      messages: [{ role: 'user', content: 'hi vertex' }],
    });
    expect(
      requestedUrls.some(
        (u) =>
          u ===
          'https://aiplatform.googleapis.com/v1/projects/project-a/locations/global/publishers/google/models/gemini-2.5-flash:generateContent',
      ),
    ).toBe(true);

    router.updateRuntimeConfig({
      vertexProjectId: 'project-b',
      vertexLocation: 'europe-west4',
    });
    await router.completeText({
      primaryModel: vertexModel,
      messages: [{ role: 'user', content: 'hi vertex again' }],
    });
    expect(
      requestedUrls.some(
        (u) =>
          u ===
          'https://europe-west4-aiplatform.googleapis.com/v1/projects/project-b/locations/europe-west4/publishers/google/models/gemini-2.5-flash:generateContent',
      ),
    ).toBe(true);
  });
});

describe('SEC-D MED-04 pinned STT checksums & URL sanitization', () => {
  it('pins every downloadable STT URL to a 40-hex commit and configures a SHA-256', () => {
    for (const meta of Object.values(STT_ENGINE_CATALOG)) {
      if (!meta.requiresDownload) continue;
      expect(meta.defaultDownloadUrl).not.toMatch(/\/resolve\/(main|master)\//);
      expect(meta.defaultDownloadUrl).toMatch(/\/resolve\/[0-9a-f]{40}\//);
      expect(meta.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(validatePinnedModelUrl(meta.defaultDownloadUrl)).toBe(true);
    }
  });

  it('rejects mutable main/master HuggingFace URLs and accepts pinned commits', () => {
    expect(
      validatePinnedModelUrl(
        'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
      ),
    ).toBe(false);
    expect(
      validatePinnedModelUrl(
        'https://huggingface.co/ggerganov/whisper.cpp/resolve/master/ggml-base.bin',
      ),
    ).toBe(false);
    expect(
      validatePinnedModelUrl(
        'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin',
      ),
    ).toBe(true);
  });

  it('fails closed when no SHA-256 is configured or explicitly empty', async () => {
    const dataDir = await makeTempDir();
    const fetcher = vi.fn(async () => {
      throw new Error('fetch must not be called without a checksum');
    });
    const manager = new SttManager({
      dataDir,
      downloadFetcher: fetcher as never,
    });

    await expect(
      manager.downloadModel('whisper.cpp', { expectedSha256: '' }),
    ).rejects.toBeInstanceOf(SttIntegrityError);
    expect(fetcher).not.toHaveBeenCalled();

    const originalSha = STT_ENGINE_CATALOG['whisper.cpp'].sha256;
    STT_ENGINE_CATALOG['whisper.cpp'].sha256 = undefined;
    try {
      await expect(manager.downloadModel('whisper.cpp')).rejects.toBeInstanceOf(
        SttIntegrityError,
      );
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      STT_ENGINE_CATALOG['whisper.cpp'].sha256 = originalSha;
    }
  });

  it('refuses to download from mutable /resolve/main/ URLs', async () => {
    const dataDir = await makeTempDir();
    const fetcher = vi.fn(async () => {
      throw new Error('fetch must not be called for unpinned URL');
    });
    const manager = new SttManager({
      dataDir,
      downloadFetcher: fetcher as never,
    });

    await expect(
      manager.downloadModel('whisper.cpp', {
        url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
        expectedSha256: 'a'.repeat(64),
      }),
    ).rejects.toBeInstanceOf(SttIntegrityError);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects mismatched SHA-256 as SttIntegrityError and deletes the .part temp file', async () => {
    const dataDir = await makeTempDir();
    const payload = Buffer.from('tampered-model-bytes');
    const manager = new SttManager({
      dataDir,
      downloadFetcher: async () => ({
        totalBytes: payload.byteLength,
        stream: (async function* () {
          yield payload;
        })(),
      }),
    });

    let caught: unknown;
    try {
      await manager.downloadModel('whisper.cpp', {
        expectedSha256: '0'.repeat(64),
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SttIntegrityError);
    expect(caught).toBeInstanceOf(SttChecksumError);
    expect(manager.getState('whisper.cpp').status).toBe('error');
    const files = await readdir(manager.getModelDir('whisper.cpp'));
    expect(files).toEqual([]);
  });

  it('accepts a matching custom checksum for a synthetic mock payload', async () => {
    const dataDir = await makeTempDir();
    const payload = Buffer.from('synthetic-model-payload');
    const sha = createHash('sha256').update(payload).digest('hex');
    const manager = new SttManager({
      dataDir,
      downloadFetcher: async () => ({
        totalBytes: payload.byteLength,
        stream: (async function* () {
          yield payload;
        })(),
      }),
    });

    const state = await manager.downloadModel('parakeet-tdt-0.6b-v3', {
      expectedSha256: sha.toUpperCase(),
    });
    expect(state.status).toBe('installed');
    expect((await readFile(state.localPath!)).equals(payload)).toBe(true);
  });

  it('sanitizes fileName via path.basename and rejects empty, dot, dot-dot', async () => {
    const dataDir = await makeTempDir();
    const manager = new SttManager({ dataDir });
    const modelDir = manager.getModelDir('whisper.cpp');

    expect(manager.getModelPath('whisper.cpp', '../../etc/passwd')).toBe(
      path.join(modelDir, 'passwd'),
    );
    expect(manager.getModelPath('whisper.cpp', '..\\..\\evil.bin')).toBe(
      path.join(modelDir, 'evil.bin'),
    );
    expect(() => manager.getModelPath('whisper.cpp', '..')).toThrow(
      SttIntegrityError,
    );
    expect(() => manager.getModelPath('whisper.cpp', '.')).toThrow(
      SttIntegrityError,
    );
    expect(() => manager.getModelPath('whisper.cpp', '')).toThrow(
      SttIntegrityError,
    );
    expect(() => manager.getModelPath('whisper.cpp', 'bad\0name')).toThrow(
      SttIntegrityError,
    );
  });
});
