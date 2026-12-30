import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { listCoursesWithStats } from '../db/demo-seeder.js';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import { getDueReviewQueue } from '../fsrs/scheduler.js';

const MAX_MCP_BODY_BYTES = 1024 * 1024; // 1 MiB

export interface McpServerOptions {
  writerQueue: SingleWriterQueue;
  port?: number;
}

export interface McpServerStatus {
  running: boolean;
  host: string | null;
  port: number | null;
  url: string | null;
  authToken: string | null;
}

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0').default('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const MCP_TOOLS = [
  {
    name: 'graph.search',
    description: 'Search concepts and propositions using SQLite FTS5 full-text search.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  {
    name: 'graph.get_concept',
    description: 'Retrieve a concept and its propositions by conceptId.',
    inputSchema: {
      type: 'object',
      properties: {
        conceptId: { type: 'string' },
      },
      required: ['conceptId'],
    },
  },
  {
    name: 'graph.upsert_mastery',
    description:
      'Stage a mastery level proposal in pending_sync_queue awaiting explicit user approval (server wall-clock timestamped).',
    inputSchema: {
      type: 'object',
      properties: {
        conceptId: { type: 'string' },
        proposedMasteryLevel: { type: 'number' },
        rationale: { type: 'string' },
      },
      required: ['conceptId', 'proposedMasteryLevel'],
    },
  },
  {
    name: 'review.get_due',
    description: 'Get due FSRS review cards ranked by exam-horizon priority.',
    inputSchema: {
      type: 'object',
      properties: {
        courseId: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'course.list',
    description: 'List installed courses with mastery and due-card statistics.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
] as const;

function sanitizeFts5Query(raw: string): string {
  const stripped = raw.replace(/[\u0000-\u001F\u007F]/g, ' ');
  const tokens = stripped
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["*^():]/g, ''))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return '""';
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

function timingSafeTokenEquals(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function isAllowedLoopbackHost(hostHeader: string | undefined, boundPort: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  return (
    normalized === `127.0.0.1:${boundPort}` ||
    normalized === `localhost:${boundPort}`
  );
}

function isJsonContentType(contentTypeHeader: string | undefined): boolean {
  if (!contentTypeHeader) return false;
  const lower = contentTypeHeader.trim().toLowerCase();
  return (
    lower === 'application/json' ||
    lower.startsWith('application/json;') ||
    lower.startsWith('application/json ')
  );
}

class PayloadTooLargeError extends Error {
  constructor() {
    super(`Request body exceeds maximum ${MAX_MCP_BODY_BYTES} bytes`);
    this.name = 'PayloadTooLargeError';
  }
}

async function readBodyBounded(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  const contentLengthHeader = req.headers['content-length'];
  if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim() !== '') {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.destroy();
      throw new PayloadTooLargeError();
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
        req.destroy();
        reject(new PayloadTooLargeError());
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

export class LocalMcpServer {
  readonly #writerQueue: SingleWriterQueue;
  readonly #requestedPort: number;
  #server: http.Server | null = null;
  #boundPort: number | null = null;
  #authToken: string | null = null;

  constructor(options: McpServerOptions) {
    this.#writerQueue = options.writerQueue;
    this.#requestedPort = options.port ?? 0;
  }

  get isRunning(): boolean {
    return this.#server !== null && this.#server.listening;
  }

  get port(): number | null {
    return this.#boundPort;
  }

  get url(): string | null {
    return this.#boundPort !== null ? `http://127.0.0.1:${this.#boundPort}` : null;
  }

  getAuthToken(): string | null {
    return this.#authToken;
  }

  status(): McpServerStatus {
    const running = this.isRunning;
    return {
      running,
      host: running ? '127.0.0.1' : null,
      port: running ? this.#boundPort : null,
      url: running ? this.url : null,
      authToken: running ? this.#authToken : null,
    };
  }

  async start(): Promise<{
    host: string;
    port: number;
    url: string;
    authToken: string;
  }> {
    if (
      this.#server &&
      this.#server.listening &&
      this.#boundPort !== null &&
      this.#authToken !== null
    ) {
      return {
        host: '127.0.0.1',
        port: this.#boundPort,
        url: `http://127.0.0.1:${this.#boundPort}`,
        authToken: this.#authToken,
      };
    }

    const authToken = randomBytes(32).toString('hex');
    const server = http.createServer((req, res) => {
      void this.#handleHttpRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#requestedPort, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    this.#server = server;
    this.#boundPort = address.port;
    this.#authToken = authToken;

    return {
      host: '127.0.0.1',
      port: address.port,
      url: `http://127.0.0.1:${address.port}`,
      authToken,
    };
  }

  async stop(): Promise<void> {
    if (!this.#server) {
      this.#authToken = null;
      return;
    }
    const srv = this.#server;
    this.#server = null;
    this.#boundPort = null;
    this.#authToken = null;
    await new Promise<void>((resolve, reject) => {
      srv.close((err) => {
        if (err) reject(err);
        else resolve();
      });
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
    });
  }

  async #handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    // 1. Prevent DNS rebinding: require exact loopback Host header matching bound port
    if (
      this.#boundPort === null ||
      !isAllowedLoopbackHost(req.headers.host, this.#boundPort)
    ) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: invalid Host header' }));
      return;
    }

    // 2. Reject ANY request with an Origin header (blocks cross-origin browser tabs/CSRF)
    if (req.headers.origin !== undefined) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden: Origin header not permitted' }));
      return;
    }

    // 3. Require constant-time verified Bearer token
    const authHeader = req.headers.authorization;
    const expectedToken = this.#authToken;
    const bearerMatch =
      typeof authHeader === 'string' ? authHeader.match(/^Bearer\s+(.+)$/i) : null;
    if (
      !expectedToken ||
      !bearerMatch ||
      !timingSafeTokenEquals(bearerMatch[1]!.trim(), expectedToken)
    ) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    // 4. Require POST method
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    // 5. Require application/json Content-Type (kills no-preflight text/plain CSRF)
    if (!isJsonContentType(req.headers['content-type'])) {
      res.writeHead(415, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'Unsupported Media Type: Content-Type must be application/json',
        }),
      );
      return;
    }

    // 6. Enforce strict 1 MiB body size cap
    let bodyBuf: Buffer;
    try {
      bodyBuf = await readBodyBounded(req, MAX_MCP_BODY_BYTES);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        if (!res.headersSent) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Payload Too Large' }));
        }
        return;
      }
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Failed to read request body' }));
      }
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(bodyBuf.toString('utf8'));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        }),
      );
      return;
    }

    const parsed = JsonRpcRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid Request' },
        }),
      );
      return;
    }

    const rpcReq = parsed.data;
    const responseId = rpcReq.id ?? null;

    try {
      const result = await this.#dispatchRpc(rpcReq.method, rpcReq.params ?? {});
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: responseId,
          result,
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: responseId,
          error: { code: -32603, message },
        }),
      );
    }
  }

  async #dispatchRpc(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'initialize') {
      return {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'socrates-core-mcp', version: '0.1.0' },
        capabilities: { tools: {} },
      };
    }

    if (method === 'tools/list') {
      return { tools: MCP_TOOLS };
    }

    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      const args =
        params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};
      const toolResult = await this.#callTool(name, args);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(toolResult),
          },
        ],
      };
    }

    throw new Error(`Method not found: ${method}`);
  }

  async #callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case 'graph.search': {
        const query = z.string().min(1).parse(args.query);
        const limit = z.number().int().positive().max(50).default(20).parse(args.limit ?? 20);
        const ftsQuery = sanitizeFts5Query(query);

        return this.#writerQueue.read((db) => {
          const concepts = db
            .prepare(
              `SELECT c.id, c.title, c.domain, c.mastery_level AS masteryLevel
               FROM concepts_fts fts
               JOIN concepts c ON c.rowid = fts.rowid
               WHERE concepts_fts MATCH ? AND c.deprecated_at IS NULL
               LIMIT ?`,
            )
            .all(ftsQuery, limit);

          const propositions = db
            .prepare(
              `SELECT p.id, p.concept_id AS conceptId, p.statement, p.verification_status AS verificationStatus
               FROM propositions_fts fts
               JOIN propositions p ON p.rowid = fts.rowid
               WHERE propositions_fts MATCH ? AND p.deprecated_at IS NULL
               LIMIT ?`,
            )
            .all(ftsQuery, limit);

          return { concepts, propositions };
        });
      }

      case 'graph.get_concept': {
        const conceptId = z.string().min(1).parse(args.conceptId);
        return this.#writerQueue.read((db) => {
          const concept = db
            .prepare(
              `SELECT id, canonical_key AS canonicalKey, title, domain, mastery_level AS masteryLevel,
                      independent_checks AS independentChecks, last_tested_at AS lastTestedAt, deprecated_at AS deprecatedAt
               FROM concepts
               WHERE id = ?`,
            )
            .get(conceptId);

          if (!concept) {
            return { concept: null, propositions: [] };
          }

          const propositions = db
            .prepare(
              `SELECT id, kind, statement, correction, verification_status AS verificationStatus
               FROM propositions
               WHERE concept_id = ? AND deprecated_at IS NULL`,
            )
            .all(conceptId);

          return { concept, propositions };
        });
      }

      case 'graph.upsert_mastery': {
        const conceptId = z.string().min(1).parse(args.conceptId);
        const proposedMasteryLevel = z
          .number()
          .int()
          .min(0)
          .max(5)
          .parse(args.proposedMasteryLevel);
        const rationaleArg =
          typeof args.rationale === 'string' && args.rationale.trim().length > 0
            ? args.rationale.trim()
            : null;

        // Always overwrite createdAt with server wall-clock — never trust caller-supplied timestamps.
        const serverCreatedAt = new Date().toISOString();
        const proposalId = randomUUID();

        return this.#writerQueue.writeTransaction((db) => {
          const conceptRow = db
            .prepare('SELECT id, title FROM concepts WHERE id = ?')
            .get(conceptId) as { id: string; title: string } | undefined;

          if (!conceptRow) {
            return {
              staged: false,
              applied: false,
              proposalId: null,
              conceptId,
              proposedMasteryLevel,
              status: 'rejected' as const,
              reason: 'concept_not_found',
              createdAt: serverCreatedAt,
            };
          }

          const payload = {
            proposalId,
            sessionId: 'mcp-external',
            conceptId: conceptRow.id,
            conceptTitle: conceptRow.title,
            propositionId: null,
            proposedMasteryLevel,
            verbatimQuote:
              rationaleArg ??
              `External MCP mastery proposal for ${conceptRow.title}`,
            rationale:
              rationaleArg ??
              'Submitted via local MCP graph.upsert_mastery (awaiting user approval)',
            status: 'awaiting_user_approval' as const,
            createdAt: serverCreatedAt,
          };

          db.prepare(
            `INSERT INTO pending_sync_queue (
               id, idempotency_key, kind, payload_json, status, attempt_count, created_at
             ) VALUES (?, ?, 'mastery_staging_proposal', ?, 'awaiting_user_approval', 0, ?)`,
          ).run(
            proposalId,
            `mcp-mastery:${proposalId}`,
            JSON.stringify(payload),
            serverCreatedAt,
          );

          return {
            staged: true,
            applied: false,
            proposalId,
            conceptId: conceptRow.id,
            proposedMasteryLevel,
            status: 'awaiting_user_approval' as const,
            createdAt: serverCreatedAt,
          };
        });
      }

      case 'review.get_due': {
        const courseId = typeof args.courseId === 'string' ? args.courseId : undefined;
        const limit = z.number().int().positive().max(100).default(25).parse(args.limit ?? 25);
        return this.#writerQueue.read((db) => getDueReviewQueue(db, { courseId, limit }));
      }

      case 'course.list': {
        return this.#writerQueue.read((db) => listCoursesWithStats(db));
      }

      default:
        throw new Error(`Unknown MCP tool: ${name}`);
    }
  }
}
