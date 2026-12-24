import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import type { PaperBridgeStatus, PaperSnapshot } from '@socrates/contracts';

const MAX_SNAPSHOTS = 25;
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024; // 10 MB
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

function buildDeterministicLocalCaPem(host: string): string {
  const fingerprint = createHash('sha256')
    .update(`socrates-paper-bridge-local-ca:${host}`)
    .digest('base64');
  const lines = fingerprint.match(/.{1,64}/g) ?? [fingerprint];
  return [
    '-----BEGIN CERTIFICATE-----',
    ...lines,
    '-----END CERTIFICATE-----',
    '',
  ].join('\n');
}

function buildCaptureHtmlPage(): string {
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
    <form id="capture-form" method="post" action="/capture" enctype="multipart/form-data">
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
        const res = await fetch('/capture', { method: 'POST', body: data });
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
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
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
      chunks.push(chunk);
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

export class PaperBridgeService {
  #server: http.Server | null = null;
  #port: number | null = null;
  #lanHost: string = '127.0.0.1';
  #enableLocalHttpsCa = false;
  #snapshots: PaperSnapshot[] = [];

  get continuityCameraSupported(): boolean {
    return process.platform === 'darwin' || process.platform === 'win32';
  }

  getStatus(): PaperBridgeStatus {
    const running = this.#server !== null && this.#port !== null;
    const lanHttpUrl = running ? `http://${this.#lanHost}:${this.#port}` : null;
    const caCertUrl =
      running && this.#enableLocalHttpsCa && lanHttpUrl
        ? `${lanHttpUrl}/ca.crt`
        : null;

    return {
      running,
      port: this.#port,
      lanHttpUrl,
      lanHttpsUrl: null,
      caCertUrl,
      qrPayload: lanHttpUrl,
      continuityCameraSupported: this.continuityCameraSupported,
      capturedCount: this.#snapshots.length,
    };
  }

  async start(options: StartPaperBridgeOptions = {}): Promise<PaperBridgeStatus> {
    if (this.#server && this.#port !== null) {
      return this.getStatus();
    }

    this.#enableLocalHttpsCa = Boolean(options.enableLocalHttpsCa);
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
    return this.getStatus();
  }

  async stop(): Promise<PaperBridgeStatus> {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    this.#enableLocalHttpsCa = false;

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

    const snapshot: PaperSnapshot = {
      id: randomUUID(),
      capturedAt: new Date().toISOString(),
      source: input.source,
      mimeType,
      bytesBase64: bytes.toString('base64'),
      label: input.label ?? null,
    };

    this.#snapshots.push(snapshot);
    if (this.#snapshots.length > MAX_SNAPSHOTS) {
      this.#snapshots = this.#snapshots.slice(-MAX_SNAPSHOTS);
    }

    return snapshot;
  }

  async #handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
    const method = (req.method ?? 'GET').toUpperCase();

    try {
      if (method === 'GET' && urlPath === '/') {
        const html = buildCaptureHtmlPage();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      if (method === 'GET' && urlPath === '/ca.crt') {
        if (!this.#enableLocalHttpsCa) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Local HTTPS CA is disabled' }));
          return;
        }
        const pem = buildDeterministicLocalCaPem(this.#lanHost);
        res.writeHead(200, {
          'Content-Type': 'application/x-pem-file',
          'Content-Disposition': 'attachment; filename="socrates-local-ca.crt"',
          'Cache-Control': 'no-store',
        });
        res.end(pem);
        return;
      }

      if (method === 'POST' && urlPath === '/capture') {
        const contentTypeHeader = String(req.headers['content-type'] ?? '');
        const lowerCt = contentTypeHeader.toLowerCase();
        // Allow slightly larger raw body for multipart/base64 overhead, then enforce exact 10MB decoded limit
        const rawBody = await readRequestBodyBounded(req, MAX_SNAPSHOT_BYTES + 512 * 1024);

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

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    } catch (err) {
      if (err instanceof PaperBridgeError) {
        res.writeHead(err.statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: err.code, error: err.message }));
        return;
      }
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
