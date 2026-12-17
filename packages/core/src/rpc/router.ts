import {
  CORE_PROTOCOL_VERSION,
  CoreRpcSchemas,
  RpcRequestEnvelopeSchema,
  type CoreRpcMethod,
  type RecoveryReport,
  type RpcResponseEnvelope,
} from '@socrates/contracts';
import type { SecretsStore } from '../daemon/secrets-store.js';
import type { SettingsStore } from '../daemon/settings-store.js';
import {
  CourseNotFoundError,
  getCourseOverview,
  listCoursesWithStats,
  seedStarterCourses,
} from '../db/demo-seeder.js';
import type { SingleWriterQueue } from '../db/writer-queue.js';

export interface CoreRouterDeps {
  dataDir: string;
  dbPath: string;
  appliedMigrations: string[];
  recovery: RecoveryReport;
  startedAtMs: number;
  writerQueue: SingleWriterQueue;
  secretsStore: SecretsStore;
  settingsStore: SettingsStore;
  onShutdownRequested: (reason?: string) => void;
}

export class CoreRpcRouter {
  readonly #deps: CoreRouterDeps;

  constructor(deps: CoreRouterDeps) {
    this.#deps = deps;
  }

  async handleRawMessage(rawMessage: unknown): Promise<RpcResponseEnvelope> {
    const fallbackId =
      rawMessage !== null &&
      typeof rawMessage === 'object' &&
      typeof (rawMessage as { id?: unknown }).id === 'string' &&
      (rawMessage as { id: string }).id.length > 0
        ? (rawMessage as { id: string }).id
        : 'unknown';

    const envelopeParsed = RpcRequestEnvelopeSchema.safeParse(rawMessage);
    if (!envelopeParsed.success) {
      return {
        id: fallbackId,
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Invalid RPC request envelope',
        },
      };
    }

    const { id, method, params } = envelopeParsed.data;
    if (!(method in CoreRpcSchemas)) {
      return {
        id,
        ok: false,
        error: {
          code: 'METHOD_NOT_FOUND',
          message: `Unknown RPC method: ${method}`,
        },
      };
    }

    const typedMethod = method as CoreRpcMethod;
    const schema = CoreRpcSchemas[typedMethod];
    const paramsParsed = schema.params.safeParse(params ?? {});
    if (!paramsParsed.success) {
      const issueSummary = paramsParsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`)
        .join('; ');
      return {
        id,
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          message: issueSummary || 'Invalid method parameters',
        },
      };
    }

    try {
      const result = await this.#dispatch(typedMethod, paramsParsed.data);
      return {
        id,
        ok: true,
        result,
      };
    } catch (err) {
      if (err instanceof CourseNotFoundError) {
        return {
          id,
          ok: false,
          error: {
            code: err.code,
            message: err.message,
          },
        };
      }
      return {
        id,
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : 'Internal server error',
        },
      };
    }
  }

  async #dispatch(method: CoreRpcMethod, params: unknown): Promise<unknown> {
    switch (method) {
      case 'engine.health': {
        return {
          status: 'ok' as const,
          pid: process.pid,
          protocolVersion: CORE_PROTOCOL_VERSION,
          dbPath: this.#deps.dbPath,
          dataDir: this.#deps.dataDir,
          appliedMigrations: this.#deps.appliedMigrations,
          uptimeMs: Math.max(0, Date.now() - this.#deps.startedAtMs),
          recovery: this.#deps.recovery,
        };
      }

      case 'engine.ping': {
        const { nonce } = params as { nonce?: string };
        return {
          pong: true as const,
          nonce,
          serverTime: new Date().toISOString(),
        };
      }

      case 'secrets.inject': {
        const { secrets } = params as { secrets: Record<string, string> };
        return this.#deps.secretsStore.inject(secrets);
      }

      case 'secrets.clear': {
        this.#deps.secretsStore.clear();
        return { cleared: true as const };
      }

      case 'secrets.status': {
        return this.#deps.secretsStore.getStatus();
      }

      case 'engine.shutdown': {
        const { reason } = params as { reason?: string };
        this.#deps.onShutdownRequested(reason);
        return { shuttingDown: true as const };
      }

      case 'app.getBootstrapState': {
        const settings = this.#deps.settingsStore.read();
        const secretsStatus = this.#deps.secretsStore.getStatus();
        const { courses, totalDueCards } = this.#deps.writerQueue.read((db) =>
          listCoursesWithStats(db),
        );
        return {
          onboardingComplete: settings.onboardingComplete,
          offlineMode: settings.offlineMode,
          hasAnyKey: secretsStatus.hasAnyKey,
          totalDueCards,
          courses,
          appliedMigrations: this.#deps.appliedMigrations,
          enginePid: process.pid,
        };
      }

      case 'onboarding.complete': {
        const { starterPackSlugs, offlineMode } = params as {
          starterPackSlugs: string[];
          offlineMode: boolean;
        };

        const seededCourses = await this.#deps.writerQueue.writeTransaction((db) =>
          seedStarterCourses(db, starterPackSlugs, this.#deps.dataDir),
        );

        this.#deps.settingsStore.write({
          onboardingComplete: true,
          offlineMode,
        });

        const { courses } = this.#deps.writerQueue.read((db) => listCoursesWithStats(db));
        return {
          onboardingComplete: true as const,
          seededCourses,
          courses,
        };
      }

      case 'courses.list': {
        return this.#deps.writerQueue.read((db) => listCoursesWithStats(db));
      }

      case 'courses.getOverview': {
        const { courseId } = params as { courseId: string };
        return this.#deps.writerQueue.read((db) => getCourseOverview(db, courseId));
      }

      case 'courses.seedDemo': {
        const { slugs } = params as { slugs?: string[] };
        const seededCourses = await this.#deps.writerQueue.writeTransaction((db) =>
          seedStarterCourses(db, slugs, this.#deps.dataDir),
        );
        const { courses } = this.#deps.writerQueue.read((db) => listCoursesWithStats(db));
        return {
          seededCourses,
          courses,
        };
      }
    }
  }
}
