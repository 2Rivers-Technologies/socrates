import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SttDownloadState, SttEngineId } from '@socrates/contracts';

export interface SttEngineMetadata {
  engine: SttEngineId;
  displayName: string;
  requiresDownload: boolean;
  defaultFileName: string;
  defaultDownloadUrl: string;
  /** Mandatory known-good SHA-256 (64 lowercase hex chars) for downloaded models. */
  sha256?: string;
  languagesSummary: string;
  costPerMinuteUsd: number;
}

// HuggingFace model URLs are pinned to immutable 40-char commit SHAs and
// verified against the pinned SHA-256 of the exact LFS object.
export const STT_ENGINE_CATALOG: Record<SttEngineId, SttEngineMetadata> = {
  'parakeet-tdt-0.6b-v3': {
    engine: 'parakeet-tdt-0.6b-v3',
    displayName: 'Parakeet TDT 0.6B v3 (Local ONNX)',
    requiresDownload: true,
    defaultFileName: 'parakeet-tdt-0.6b-v3.onnx',
    defaultDownloadUrl:
      'https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/14bad591109f9512ad41f964d38c55b3c5d4a67e/encoder-model.int8.onnx',
    sha256:
      '9aae7296cc0207f48dab8f983a8a359ec21cf7bdc224d0e70af1a817681cc441',
    languagesSummary: '25 European languages',
    costPerMinuteUsd: 0,
  },
  'whisper.cpp': {
    engine: 'whisper.cpp',
    displayName: 'Whisper.cpp (Local GGML)',
    requiresDownload: true,
    defaultFileName: 'ggml-base.bin',
    defaultDownloadUrl:
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin',
    sha256:
      '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
    languagesSummary: 'Catalan + 99 languages',
    costPerMinuteUsd: 0,
  },
  cloud_stt: {
    engine: 'cloud_stt',
    displayName: 'Cloud STT (Whisper Large v3)',
    requiresDownload: false,
    defaultFileName: '',
    defaultDownloadUrl: '',
    languagesSummary: '99+ languages (cloud API)',
    costPerMinuteUsd: 0.006,
  },
};

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const PINNED_COMMIT_RE = /^[0-9a-f]{40}$/i;

/**
 * Ensure HuggingFace download URLs are pinned to an immutable 40-char commit
 * SHA rather than a mutable branch ref like "main" or "master".
 */
export function validatePinnedModelUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const isHuggingFace = host === 'huggingface.co' || host.endsWith('.huggingface.co');
  if (!isHuggingFace) {
    return true;
  }
  const match = parsed.pathname.match(/\/resolve\/([^/]+)\//);
  if (!match) {
    return false;
  }
  return PINNED_COMMIT_RE.test(match[1]);
}

export interface SttDownloadStreamResponse {
  totalBytes?: number;
  stream: AsyncIterable<Uint8Array>;
}

export type SttDownloadFetcher = (
  url: string,
  signal: AbortSignal,
) => Promise<Response | SttDownloadStreamResponse>;

export class SttIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SttIntegrityError';
  }
}

export class SttChecksumError extends SttIntegrityError {
  readonly expectedSha256: string;
  readonly actualSha256: string;

  constructor(expectedSha256: string, actualSha256: string) {
    super(
      `STT model SHA-256 mismatch: expected ${expectedSha256}, got ${actualSha256}`,
    );
    this.name = 'SttChecksumError';
    this.expectedSha256 = expectedSha256;
    this.actualSha256 = actualSha256;
  }
}

export interface SttManagerOptions {
  dataDir: string;
  downloadFetcher?: SttDownloadFetcher;
}

export interface SttDownloadOptions {
  url?: string;
  fileName?: string;
  expectedSha256?: string;
  onProgress?: (state: SttDownloadState) => void;
}

function isWebResponse(
  res: Response | SttDownloadStreamResponse,
): res is Response {
  return typeof (res as Response).ok === 'boolean' && 'body' in res;
}

async function* readableStreamToAsyncIterable(
  stream: ReadableStream<Uint8Array>,
): AsyncIterable<Uint8Array> {
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        yield value;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export class SttManager {
  private readonly dataDir: string;
  private readonly downloadFetcher: SttDownloadFetcher;
  private readonly states = new Map<SttEngineId, SttDownloadState>();
  private readonly activeControllers = new Map<SttEngineId, AbortController>();
  private readonly activePartPaths = new Map<SttEngineId, string>();

  constructor(options: SttManagerOptions) {
    this.dataDir = options.dataDir;
    this.downloadFetcher =
      options.downloadFetcher ??
      (async (url, signal) => globalThis.fetch(url, { signal }));

    for (const engine of Object.keys(STT_ENGINE_CATALOG) as SttEngineId[]) {
      const meta = STT_ENGINE_CATALOG[engine];
      this.states.set(engine, {
        engine,
        status: meta.requiresDownload ? 'not_installed' : 'installed',
        bytesDownloaded: 0,
        totalBytes: 0,
        percent: meta.requiresDownload ? 0 : 100,
        localPath: null,
        error: null,
      });
    }
  }

  getModelDir(engine: SttEngineId): string {
    return path.join(this.dataDir, 'private', 'models', 'stt', engine);
  }

  getModelPath(engine: SttEngineId, fileName?: string): string {
    const meta = STT_ENGINE_CATALOG[engine];
    const raw = fileName ?? meta.defaultFileName;
    if (raw.includes('\0')) {
      throw new SttIntegrityError('Invalid STT model fileName');
    }
    const safeName = path.basename(raw.replace(/\\/g, '/'));
    if (!safeName || safeName === '.' || safeName === '..') {
      throw new SttIntegrityError(
        `Invalid STT model fileName: "${raw}"`,
      );
    }
    const modelDir = path.resolve(this.getModelDir(engine));
    const resolved = path.resolve(modelDir, safeName);
    if (path.dirname(resolved) !== modelDir) {
      throw new SttIntegrityError(
        `STT model fileName escapes model directory: "${raw}"`,
      );
    }
    return path.join(this.getModelDir(engine), safeName);
  }

  getState(engine: SttEngineId): SttDownloadState {
    const state = this.states.get(engine);
    if (!state) {
      throw new Error(`Unknown STT engine: ${engine}`);
    }
    return { ...state };
  }

  async isInstalled(engine: SttEngineId): Promise<boolean> {
    const meta = STT_ENGINE_CATALOG[engine];
    if (!meta.requiresDownload) {
      return true;
    }
    const modelPath = this.getModelPath(engine);
    try {
      const info = await stat(modelPath);
      return info.isFile() && info.size > 0;
    } catch {
      return false;
    }
  }

  async downloadModel(
    engine: SttEngineId,
    options: SttDownloadOptions = {},
  ): Promise<SttDownloadState> {
    const meta = STT_ENGINE_CATALOG[engine];
    if (!meta.requiresDownload) {
      const ready: SttDownloadState = {
        engine,
        status: 'installed',
        bytesDownloaded: 0,
        totalBytes: 0,
        percent: 100,
        localPath: null,
        error: null,
      };
      this.states.set(engine, ready);
      options.onProgress?.({ ...ready });
      return { ...ready };
    }

    if (this.activeControllers.has(engine)) {
      throw new Error(`Download already in progress for "${engine}"`);
    }

    const modelDir = this.getModelDir(engine);
    const finalPath = this.getModelPath(engine, options.fileName);
    const partPath = `${finalPath}.part`;
    const url = options.url ?? meta.defaultDownloadUrl;

    const failIntegrity = (message: string): never => {
      const next: SttDownloadState = {
        ...this.getState(engine),
        status: 'error',
        bytesDownloaded: 0,
        percent: 0,
        localPath: null,
        error: message,
      };
      this.states.set(engine, next);
      options.onProgress?.({ ...next });
      throw new SttIntegrityError(message);
    };

    if (!validatePinnedModelUrl(url)) {
      failIntegrity(
        `Refusing to download ${engine} from unpinned model URL: ${url}`,
      );
    }

    const expectedSha256Raw =
      options.expectedSha256 !== undefined
        ? options.expectedSha256
        : meta.sha256;
    const expectedSha256 = (expectedSha256Raw ?? '').trim().toLowerCase();
    if (!SHA256_HEX_RE.test(expectedSha256)) {
      failIntegrity(
        `Refusing to download ${engine}: no valid pinned SHA-256 checksum configured`,
      );
    }

    await mkdir(modelDir, { recursive: true });

    const controller = new AbortController();
    this.activeControllers.set(engine, controller);
    this.activePartPaths.set(engine, partPath);

    const updateState = (patch: Partial<SttDownloadState>): SttDownloadState => {
      const next: SttDownloadState = {
        ...this.getState(engine),
        ...patch,
      };
      this.states.set(engine, next);
      options.onProgress?.({ ...next });
      return next;
    };

    updateState({
      status: 'downloading',
      bytesDownloaded: 0,
      totalBytes: 0,
      percent: 0,
      localPath: null,
      error: null,
    });

    const writeStream = createWriteStream(partPath);
    const hash = createHash('sha256');
    let bytesDownloaded = 0;

    try {
      const response = await this.downloadFetcher(url, controller.signal);

      let totalBytes = 0;
      let chunkIterable: AsyncIterable<Uint8Array>;

      if (isWebResponse(response)) {
        if (!response.ok) {
          throw new Error(
            `Failed to download ${engine}: HTTP ${response.status}`,
          );
        }
        const contentLength = response.headers.get('content-length');
        totalBytes = contentLength ? Number(contentLength) : 0;
        if (!response.body) {
          throw new Error(`Response body is empty for ${engine}`);
        }
        chunkIterable = readableStreamToAsyncIterable(response.body);
      } else {
        totalBytes = response.totalBytes ?? 0;
        chunkIterable = response.stream;
      }

      updateState({ totalBytes });

      for await (const chunk of chunkIterable) {
        if (controller.signal.aborted) {
          throw new DOMException('Download cancelled', 'AbortError');
        }

        hash.update(chunk);
        await new Promise<void>((resolve, reject) => {
          writeStream.write(chunk, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });

        bytesDownloaded += chunk.byteLength;
        const percent =
          totalBytes > 0
            ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100))
            : 0;

        updateState({
          status: 'downloading',
          bytesDownloaded,
          totalBytes,
          percent,
        });
      }

      if (controller.signal.aborted) {
        throw new DOMException('Download cancelled', 'AbortError');
      }

      await new Promise<void>((resolve, reject) => {
        writeStream.end((err?: Error | null) => {
          if (err) reject(err);
          else resolve();
        });
      });

      const actualSha256 = hash.digest('hex').toLowerCase();
      if (actualSha256 !== expectedSha256) {
        throw new SttChecksumError(expectedSha256, actualSha256);
      }

      await rename(partPath, finalPath);

      return updateState({
        status: 'installed',
        bytesDownloaded,
        totalBytes: totalBytes > 0 ? totalBytes : bytesDownloaded,
        percent: 100,
        localPath: finalPath,
        error: null,
      });
    } catch (err) {
      writeStream.destroy();
      await rm(partPath, { force: true }).catch(() => {});

      const isAbort =
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError');

      if (isAbort) {
        return updateState({
          status: 'cancelled',
          bytesDownloaded: 0,
          percent: 0,
          localPath: null,
          error: null,
        });
      }

      const errorMessage = err instanceof Error ? err.message : String(err);
      updateState({
        status: 'error',
        bytesDownloaded: 0,
        percent: 0,
        localPath: null,
        error: errorMessage,
      });
      throw err;
    } finally {
      this.activeControllers.delete(engine);
      this.activePartPaths.delete(engine);
    }
  }

  async cancelDownload(engine?: SttEngineId): Promise<void> {
    const targets: SttEngineId[] = engine
      ? [engine]
      : Array.from(this.activeControllers.keys());

    for (const target of targets) {
      const controller = this.activeControllers.get(target);
      if (controller) {
        controller.abort();
      }
      const partPath =
        this.activePartPaths.get(target) ?? `${this.getModelPath(target)}.part`;
      await rm(partPath, { force: true }).catch(() => {});

      const current = this.states.get(target);
      if (current && current.status === 'downloading') {
        this.states.set(target, {
          ...current,
          status: 'cancelled',
          bytesDownloaded: 0,
          percent: 0,
          localPath: null,
          error: null,
        });
      }
    }
  }
}
