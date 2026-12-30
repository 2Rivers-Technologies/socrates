import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import type { PaperBridgeStatus, PaperSnapshot } from '@socrates/contracts';

const MAX_SNAPSHOTS = 25;
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_MULTIPART_ENVELOPE_BYTES = MAX_SNAPSHOT_BYTES + 512 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export class PaperBridgeError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'PaperBridgeError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface StartPaperBridgeOptions {
  /**
   * Retained for backwards compatibility with callers/contracts.
   * Local HTTP transport uses a per-session 128-bit capability token (`/s/<token>`)
   * until real X.509 TLS certificate generation is implemented; no fake CA cert is served.
   */
  enableLocalHttpsCa?: boolean;
}

export interface SubmitPaperSnapshotInput {
  source: PaperSnapshot['source'];
  mimeType: string;
  bytesBase64: string;
  label?: string | null;
}

function resolveLanIpv4(): string {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        return entry.address;
      }
    }
  }
  return '127.0.0.1';
}

function timingSafeStringEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Validates actual image magic bytes on the decoded buffer regardless of
 * declared Content-Type:
 * - JPEG: FF D8 FF
 * - PNG:  89 50 4E 47 0D 0A 1A 0A
 * - WebP: RIFF at 0..4 and WEBP at 8..12
 */
export function detectImageMimeFromMagicBytes(
  bytes: Buffer,
): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function buildCaptureHtmlPage(sessionToken: string): string {
  const captureAction = `/s/${sessionToken}/capture`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Socrates — Phone-over-Paper Bridge</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 24px; background: #0f1115; color: #f4f5f7; }
    .card { max-width: 440px; margin: 0 auto; background: #181c23; border: 1px solid #2a313d; border-radius: 14px; padding: 20px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; color: #a7b0be; line-height: 1.45; }
    input[type="file"] { display: block; width: 100%; margin: 16px 0; padding: 12px; background: #101318; border: 1px dashed #3b4658; border-radius: 10px; color: #f4f5f7; }
    button { width: 100%; padding: 12px 16px; border: 0; border-radius: 10px; background: #2d7ff9; color: #fff; font-weight: 600; font-size: 15px; cursor: pointer; }
    #status { margin-top: 12px; font-size: 13px; color: #8be28b; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Phone-over-Paper Capture</h1>
    <p>Take a photo of your handwritten notes, derivation, or diagram. It streams directly to Socrates on your local network.</p>
    <form id="capture-form" method="post" action="${captureAction}" enctype="multipart/form-data">
      <input id="photo-input" type="file" name="snapshot" accept="image/*" capture="environment" required />
      <button type="submit">Send Snapshot to Socrates</button>
    </form>
    <div id="status"></div>
  </div>
  <script>
    const form = document.getElementById('capture-form');
    const statusEl = document.getElementById('status');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const data = new FormData(form);
      statusEl.textContent = 'Uploading...';
      try {
        const res = await fetch(${JSON.stringify(captureAction)}, { method: 'POST', body: data });
        if (!res.ok) throw new Error('Upload failed (' + res.status + ')');
        statusEl.textContent = 'Captured and sent to Socrates.';
        form.reset();
      } catch (err) {
        statusEl.textContent = String(err);
      }
    });
  </script>
</body>
</html>`;
}

function normalizeMimeType(raw: string | undefined | null): string {
  if (!raw) return '';
  return raw.split(';')[0]!.trim().toLowerCase();
}

function parseMultipartSingleFile(
  body: Buffer,
  contentTypeHeader: string,
): { mimeType: string; bytes: Buffer; label: string | null } {
  const boundaryMatch = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) {
    throw new PaperBridgeError('INVALID_MULTIPART', 'Missing multipart boundary', 400);
  }
  const boundary = boundaryMatch[1] ?? boundaryMatch[2]!;
  const delimiter = Buffer.from(`--${boundary}`);
  const headerSep = Buffer.from('\r\n\r\n');

  let pos = body.indexOf(delimiter);
  while (pos !== -1) {
    const afterDelimiter = pos + delimiter.length;
    if (
      body[afterDelimiter] === 0x2d &&
      body[afterDelimiter + 1] === 0x2d
    ) {
      break; // closing --boundary--
    }
    const partStart =
      body[afterDelimiter] === 0x0d && body[afterDelimiter + 1] === 0x0a
        ? afterDelimiter + 2
        : afterDelimiter;
    const nextBoundary = body.indexOf(delimiter, partStart);
    if (nextBoundary === -1) break;

    const part = body.subarray(partStart, nextBoundary);
    const headerEnd = part.indexOf(headerSep);
    if (headerEnd !== -1) {
      const headersText = part.subarray(0, headerEnd).toString('utf8');
      const ctMatch = headersText.match(/content-type:\s*([^\r\n]+)/i);
      const filenameMatch = headersText.match(/filename="([^"]*)"/i);
      const mime = normalizeMimeType(ctMatch?.[1]);

      if (mime) {
        let payloadEnd = part.length;
        if (
          payloadEnd >= 2 &&
          part[payloadEnd - 2] === 0x0d &&
          part[payloadEnd - 1] === 0x0a
        ) {
          payloadEnd -= 2;
        }
        const bytes = part.subarray(headerEnd + 4, payloadEnd);
        return {
          mimeType: mime,
          bytes,
          label: filenameMatch?.[1] ? filenameMatch[1] : null,
        };
      }
    }
    pos = nextBoundary;
  }

  throw new PaperBridgeError(
    'MISSING_IMAGE_PART',
    'No image file part found in multipart upload',
    400,
  );
}

async function readRequestBodyBounded(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim() !== '') {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.destroy();
      throw new PaperBridgeError(
        'SNAPSHOT_TOO_LARGE',
        `Snapshot exceeds maximum ${MAX_SNAPSHOT_BYTES} bytes`,
        413,
      );
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        reject(
          new PaperBridgeError(
            'SNAPSHOT_TOO_LARGE',
            `Snapshot exceeds maximum ${MAX_SNAPSHOT_BYTES} bytes`,
            413,
          ),
        );
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function isOriginAllowed(req: http.IncomingMessage): boolean {
  const originHeader = req.headers.origin;
  if (originHeader === undefined) {
    return true;
  }
  const hostHeader = req.headers.host?.trim().toLowerCase();
  if (!hostHeader) {
    return false;
  }
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.host.toLowerCase() === hostHeader;
  } catch {
    return false;
  }
}

export class PaperBridgeService {
  #server: http.Server | null = null;
  #port: number | null = null;
  #lanHost: string = '127.0.0.1';
  #sessionToken: string | null = null;
  #snapshots: PaperSnapshot[] = [];

  get continuityCameraSupported(): boolean {
    return process.platform === 'darwin' || process.platform === 'win32';
  }

  getSessionToken(): string | null {
    return this.#sessionToken;
  }

  getStatus(): PaperBridgeStatus {
    const running =
      this.#server !== null && this.#port !== null && this.#sessionToken !== null;
    const lanHttpUrl = running
      ? `http://${this.#lanHost}:${this.#port}/s/${this.#sessionToken}`
      : null;

    return {
      running,
      port: this.#port,
      lanHttpUrl,
      lanHttpsUrl: null,
      // Fake deterministic /ca.crt removed; local HTTP uses per-session 128-bit capability tokens
      // until real X.509 TLS certificate generation is implemented.
      caCertUrl: null,
      qrPayload: lanHttpUrl,
      continuityCameraSupported: this.continuityCameraSupported,
      capturedCount: this.#snapshots.length,
    };
  }

  async start(_options: StartPaperBridgeOptions = {}): Promise<PaperBridgeStatus> {
    if (this.#server && this.#port !== null && this.#sessionToken !== null) {
      return this.getStatus();
    }

    const sessionToken = randomBytes(16).toString('hex');
    this.#lanHost = resolveLanIpv4();

    const server = http.createServer((req, res) => {
      void this.#handleHttpRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '0.0.0.0', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      throw new PaperBridgeError('BRIDGE_BIND_FAILED', 'Failed to resolve ephemeral port', 500);
    }

    this.#server = server;
    this.#port = address.port;
    this.#sessionToken = sessionToken;
    return this.getStatus();
  }

  async stop(): Promise<PaperBridgeStatus> {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    this.#sessionToken = null;

    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    }

    return this.getStatus();
  }

  listSnapshots(): PaperSnapshot[] {
    return [...this.#snapshots];
  }

  submitSnapshot(input: SubmitPaperSnapshotInput): PaperSnapshot {
    const mimeType = normalizeMimeType(input.mimeType);
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new PaperBridgeError(
        'UNSUPPORTED_MIME_TYPE',
        `Unsupported snapshot MIME type: ${input.mimeType}`,
        415,
      );
    }

    const bytes = Buffer.from(input.bytesBase64, 'base64');
    if (bytes.length === 0) {
      throw new PaperBridgeError('EMPTY_SNAPSHOT', 'Snapshot payload is empty', 400);
    }
    if (bytes.length > MAX_SNAPSHOT_BYTES) {
      throw new PaperBridgeError(
        'SNAPSHOT_TOO_LARGE',
        `Snapshot exceeds maximum ${MAX_SNAPSHOT_BYTES} bytes`,
        413,
      );
    }

    // Enforce actual image magic bytes regardless of declared Content-Type
    const detectedMime = detectImageMimeFromMagicBytes(bytes);
    if (!detectedMime || detectedMime !== mimeType) {
      throw new PaperBridgeError(
        'INVALID_IMAGE_MAGIC_BYTES',
        detectedMime
          ? `Declared MIME type "${mimeType}" does not match image magic bytes ("${detectedMime}")`
          : 'Payload magic bytes do not match a valid JPEG, PNG, or WebP image',
        415,
      );
    }

    const snapshot: PaperSnapshot = {
      id: randomUUID(),
      capturedAt: new Date().toISOString(),
      source: input.source,
      mimeType: detectedMime,
      bytesBase64: bytes.toString('base64'),
      label: input.label ?? null,
    };

    this.#snapshots.push(snapshot);
    if (this.#snapshots.length > MAX_SNAPSHOTS) {
      this.#snapshots = this.#snapshots.slice(-MAX_SNAPSHOTS);
    }

    return snapshot;
  }

  #matchSessionPath(urlPath: string, suffix: '' | '/capture'): boolean {
    const expectedToken = this.#sessionToken;
    if (!expectedToken) return false;
    if (!urlPath.startsWith('/s/')) return false;

    const rest = urlPath.slice('/s/'.length);
    if (suffix === '') {
      if (rest.includes('/')) return false;
      return timingSafeStringEquals(rest, expectedToken);
    }

    if (!rest.endsWith(suffix)) return false;
    const candidate = rest.slice(0, rest.length - suffix.length);
    if (candidate.includes('/')) return false;
    return timingSafeStringEquals(candidate, expectedToken);
  }

  async #handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
    const method = (req.method ?? 'GET').toUpperCase();

    try {
      // Reject cross-origin requests whose Origin does not match this server's Host
      if (!isOriginAllowed(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: false,
            code: 'FORBIDDEN_ORIGIN',
            error: 'Cross-origin request rejected',
          }),
        );
        return;
      }

      if (method === 'GET' && this.#matchSessionPath(urlPath, '')) {
        const html = buildCaptureHtmlPage(this.#sessionToken!);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (method === 'POST' && this.#matchSessionPath(urlPath, '/capture')) {
        const contentTypeHeader = String(req.headers['content-type'] ?? '');
        const lowerCt = contentTypeHeader.toLowerCase();
        const isEnvelope =
          lowerCt.includes('multipart/form-data') ||
          lowerCt.includes('application/json');
        const maxBody = isEnvelope
          ? MAX_MULTIPART_ENVELOPE_BYTES
          : MAX_SNAPSHOT_BYTES;
        const rawBody = await readRequestBodyBounded(req, maxBody);

        let snapshot: PaperSnapshot;
        if (lowerCt.includes('multipart/form-data')) {
          const parsed = parseMultipartSingleFile(rawBody, contentTypeHeader);
          snapshot = this.submitSnapshot({
            source: 'lan_qr_http',
            mimeType: parsed.mimeType,
            bytesBase64: parsed.bytes.toString('base64'),
            label: parsed.label,
          });
        } else if (lowerCt.includes('application/json')) {
          let payload: { mimeType?: string; bytesBase64?: string; label?: string };
          try {
            payload = JSON.parse(rawBody.toString('utf8')) as {
              mimeType?: string;
              bytesBase64?: string;
              label?: string;
            };
          } catch {
            throw new PaperBridgeError('INVALID_JSON', 'Invalid JSON body', 400);
          }
          snapshot = this.submitSnapshot({
            source: 'lan_qr_http',
            mimeType: payload.mimeType ?? '',
            bytesBase64: payload.bytesBase64 ?? '',
            label: payload.label ?? null,
          });
        } else {
          const mimeType = normalizeMimeType(contentTypeHeader);
          snapshot = this.submitSnapshot({
            source: 'lan_qr_http',
            mimeType,
            bytesBase64: rawBody.toString('base64'),
            label: null,
          });
        }

        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            snapshot: {
              id: snapshot.id,
              capturedAt: snapshot.capturedAt,
              source: snapshot.source,
              mimeType: snapshot.mimeType,
              label: snapshot.label,
            },
          }),
        );
        return;
      }

      // Reject unauthorized /capture or wrong-token /s/... paths with 401; others (including / and /ca.crt) with 404
      if (urlPath === '/capture' || urlPath.startsWith('/s/')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: false,
            code: 'UNAUTHORIZED_SESSION_TOKEN',
            error: 'Valid session capability token required',
          }),
        );
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    } catch (err) {
      if (err instanceof PaperBridgeError) {
        if (!res.headersSent) {
          res.writeHead(err.statusCode, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, code: err.code, error: err.message }));
        }
        return;
      }
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: false,
            code: 'INTERNAL_ERROR',
            error: err instanceof Error ? err.message : 'Internal server error',
          }),
        );
      }
    }
  }
}
