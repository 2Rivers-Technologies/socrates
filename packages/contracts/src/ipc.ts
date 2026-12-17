import { z } from 'zod';

/**
 * Shared IPC & RPC protocol contracts between:
 *  - Electron Main <-> Local Core Engine (NDJSON over 0600 UDS / Windows Named Pipe)
 *  - Electron Main <-> Sandboxed Renderer (MessageChannelMain zero-copy MessagePort)
 */

export const CORE_PROTOCOL_VERSION = 1 as const;
/** macOS sun_path is 104 bytes; Carbon #10 mandates strictly < 80 bytes */
export const MAX_UDS_PATH_BYTES = 80 as const;
export const CORE_MAX_FRAME_BYTES = 16 * 1024 * 1024;

export const ProviderIdSchema = z.enum([
  'opencode_go',
  'openrouter',
  'gemini',
  'anthropic',
  'openai_compatible',
]);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const VaultModeSchema = z.enum([
  'os_keychain',
  'argon2id_passphrase',
  'locked_passphrase_required',
  'uninitialized',
]);
export type VaultMode = z.infer<typeof VaultModeSchema>;

export const VaultStatusSchema = z.object({
  mode: VaultModeSchema,
  backend: z.string(),
  rejectedBasicText: z.boolean(),
  hasPassphraseVault: z.boolean(),
  unlocked: z.boolean(),
  configuredProviders: z.array(ProviderIdSchema),
});
export type VaultStatus = z.infer<typeof VaultStatusSchema>;

export const ExamTargetSummarySchema = z.object({
  title: z.string(),
  examDate: z.string(),
  daysRemaining: z.number().int(),
});
export type ExamTargetSummary = z.infer<typeof ExamTargetSummarySchema>;

export const CourseCardSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  domain: z.string(),
  contentVersion: z.string(),
  conceptCount: z.number().int().nonnegative(),
  masteredConceptCount: z.number().int().nonnegative(),
  dueCardCount: z.number().int().nonnegative(),
  totalCardCount: z.number().int().nonnegative(),
  examTarget: ExamTargetSummarySchema.nullable().optional(),
  updatedAt: z.string(),
});
export type CourseCardSummary = z.infer<typeof CourseCardSummarySchema>;

export const ConceptSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  domain: z.string(),
  masteryLevel: z.number().int().min(0).max(5),
  dueCardCount: z.number().int().nonnegative(),
});
export type ConceptSummary = z.infer<typeof ConceptSummarySchema>;

export const RecoveryReportSchema = z.object({
  resetSyncRows: z.number().int().nonnegative(),
  resetBuildJobs: z.number().int().nonnegative(),
  cleanedStagingDirs: z.number().int().nonnegative(),
});
export type RecoveryReport = z.infer<typeof RecoveryReportSchema>;

// ============================================================================
// Method-level parameter & result schemas
// ============================================================================

export const CoreRpcSchemas = {
  // --- Privileged Main-only methods (NEVER callable from Renderer) ---
  'secrets.inject': {
    params: z.object({
      secrets: z.record(z.string(), z.string()),
    }),
    result: z.object({
      configuredProviders: z.array(z.string()),
      hasAnyKey: z.boolean(),
    }),
  },
  'secrets.clear': {
    params: z.object({}).default({}),
    result: z.object({
      cleared: z.literal(true),
    }),
  },
  'engine.shutdown': {
    params: z.object({ reason: z.string().optional() }).default({}),
    result: z.object({
      shuttingDown: z.literal(true),
    }),
  },

  // --- Renderer-whitelisted methods ---
  'engine.health': {
    params: z.object({}).default({}),
    result: z.object({
      status: z.literal('ok'),
      pid: z.number().int().positive(),
      protocolVersion: z.literal(CORE_PROTOCOL_VERSION),
      dbPath: z.string(),
      dataDir: z.string(),
      appliedMigrations: z.array(z.string()),
      uptimeMs: z.number().nonnegative(),
      recovery: RecoveryReportSchema,
    }),
  },
  'engine.ping': {
    params: z.object({ nonce: z.string().optional() }).default({}),
    result: z.object({
      pong: z.literal(true),
      nonce: z.string().optional(),
      serverTime: z.string(),
    }),
  },
  'secrets.status': {
    params: z.object({}).default({}),
    result: z.object({
      hasAnyKey: z.boolean(),
      configuredProviders: z.array(z.string()),
      mode: z.enum(['online', 'zero_ai_offline']),
    }),
  },
  'app.getBootstrapState': {
    params: z.object({}).default({}),
    result: z.object({
      onboardingComplete: z.boolean(),
      offlineMode: z.boolean(),
      hasAnyKey: z.boolean(),
      totalDueCards: z.number().int().nonnegative(),
      courses: z.array(CourseCardSummarySchema),
      appliedMigrations: z.array(z.string()),
      enginePid: z.number().int().positive(),
    }),
  },
  'onboarding.complete': {
    params: z.object({
      starterPackSlugs: z.array(z.string()).default([]),
      offlineMode: z.boolean().default(true),
    }),
    result: z.object({
      onboardingComplete: z.literal(true),
      seededCourses: z.number().int().nonnegative(),
      courses: z.array(CourseCardSummarySchema),
    }),
  },
  'courses.list': {
    params: z.object({}).default({}),
    result: z.object({
      courses: z.array(CourseCardSummarySchema),
      totalDueCards: z.number().int().nonnegative(),
    }),
  },
  'courses.getOverview': {
    params: z.object({ courseId: z.string().min(1) }),
    result: z.object({
      course: CourseCardSummarySchema,
      concepts: z.array(ConceptSummarySchema),
      verifiedPropositionsCount: z.number().int().nonnegative(),
      verifiedQuestionsCount: z.number().int().nonnegative(),
    }),
  },
  'courses.seedDemo': {
    params: z.object({ slugs: z.array(z.string()).optional() }).default({}),
    result: z.object({
      seededCourses: z.number().int().nonnegative(),
      courses: z.array(CourseCardSummarySchema),
    }),
  },
} as const;

export type CoreRpcMethod = keyof typeof CoreRpcSchemas;

export type CoreRpcParams<M extends CoreRpcMethod> = z.input<
  (typeof CoreRpcSchemas)[M]['params']
>;
export type CoreRpcResult<M extends CoreRpcMethod> = z.infer<
  (typeof CoreRpcSchemas)[M]['result']
>;

export const PRIVILEGED_MAIN_ONLY_METHODS: ReadonlySet<string> = new Set<CoreRpcMethod>([
  'secrets.inject',
  'secrets.clear',
  'engine.shutdown',
]);

export const RENDERER_ALLOWED_METHODS: ReadonlySet<string> = new Set<CoreRpcMethod>([
  'engine.health',
  'engine.ping',
  'secrets.status',
  'app.getBootstrapState',
  'onboarding.complete',
  'courses.list',
  'courses.getOverview',
  'courses.seedDemo',
]);

export const RpcRequestEnvelopeSchema = z.object({
  id: z.string().min(1),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type RpcRequestEnvelope = z.infer<typeof RpcRequestEnvelopeSchema>;

export const RpcErrorPayloadSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});
export type RpcErrorPayload = z.infer<typeof RpcErrorPayloadSchema>;

export const RpcResponseEnvelopeSchema = z.discriminatedUnion('ok', [
  z.object({
    id: z.string().min(1),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({
    id: z.string().min(1),
    ok: z.literal(false),
    error: RpcErrorPayloadSchema,
  }),
]);
export type RpcResponseEnvelope = z.infer<typeof RpcResponseEnvelopeSchema>;

export interface CorePortMessage {
  type: 'rpc.request' | 'rpc.response' | 'rpc.event';
  payload: unknown;
}
