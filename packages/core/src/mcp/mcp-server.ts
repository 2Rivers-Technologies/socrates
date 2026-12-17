import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { listCoursesWithStats } from '../db/demo-seeder.js';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import {
  applyStagedMasteryProposal,
  getDueReviewQueue,
} from '../fsrs/scheduler.js';

export interface McpServerOptions {
  writerQueue: SingleWriterQueue;
  port?: number;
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
    description: 'Propose a mastery level update (enforces Carbon #9 stale timestamp guard).',
    inputSchema: {
      type: 'object',
      properties: {
        conceptId: { type: 'string' },
        proposedMasteryLevel: { type: 'number' },
        createdAt: { type: 'string' },
      },
      required: ['conceptId', 'proposedMasteryLevel', 'createdAt'],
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
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["*^():]/g, ''))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return '""';
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

export class LocalMcpServer {
  readonly #writerQueue: SingleWriterQueue;
  readonly #requestedPort: number;
  #server: http.Server | null = null;
  #boundPort: number | null = null;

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

  async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.#server && this.#server.listening && this.#boundPort !== null) {
      return {
        host: '127.0.0.1',
        port: this.#boundPort,
        url: `http://127.0.0.1:${this.#boundPort}`,
      };
    }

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

    return {
      host: '127.0.0.1',
      port: address.port,
      url: `http://127.0.0.1:${address.port}`,
    };
  }

  async stop(): Promise<void> {
    if (!this.#server) return;
    const srv = this.#server;
    this.#server = null;
    this.#boundPort = null;
    await new Promise<void>((resolve, reject) => {
      srv.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  }

  async #handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
        const proposedMasteryLevel = z.number().int().min(0).max(5).parse(args.proposedMasteryLevel);
        const createdAt = z.string().min(1).parse(args.createdAt);

        return applyStagedMasteryProposal(this.#writerQueue, {
          conceptId,
          proposedMasteryLevel,
          createdAt,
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
