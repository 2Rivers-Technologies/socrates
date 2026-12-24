import { z } from 'zod';
import {
  AppSettingsSnapshotSchema,
  BackupResultSchema,
  CourseLessonViewSchema,
  DueReviewCardSchema,
  FsrsRatingSchema,
  MarginThreadSchema,
  ProviderRoleSlotSchema,
  SttDownloadStateSchema,
  SttEngineIdSchema,
  StudyModeSchema,
  StudyTurnResponseSchema,
} from './m1.js';
import {
  ExtractedMasteryProposalSchema,
  FilmStoryboardSchema,
  FilmStylePresetSchema,
  LanEngineConfigSchema,
  LiveVoiceSessionStateSchema,
  PaperBridgeStatusSchema,
  PaperSnapshotSchema,
  PdfCalibrationResultSchema,
  PostVideoGateResultSchema,
  PresentationDefenseStateSchema,
  RegistryCourseEntrySchema,
  RegistryLintReportSchema,
  ShellExecResultSchema,
  ShellPolicySchema,
} from './m2.js';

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
  'vertex_ai',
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

  // --- M1 Slice 2: Course Lessons, Packages, FSRS, Importers, Backups ---
  'courses.listLessons': {
    params: z.object({ courseId: z.string().min(1) }),
    result: z.object({
      courseId: z.string(),
      lessons: z.array(
        z.object({
          lessonUuid: z.string(),
          order: z.number().int().nonnegative(),
          title: z.string(),
          relativePath: z.string(),
          readingMinutes: z.number().int().positive(),
          conceptIds: z.array(z.string()),
          completed: z.boolean(),
        }),
      ),
    }),
  },
  'courses.getLesson': {
    params: z.object({
      courseId: z.string().min(1),
      lessonUuid: z.string().min(1),
    }),
    result: CourseLessonViewSchema,
  },
  'courses.importFolder': {
    params: z.object({ sourceDir: z.string().min(1) }),
    result: z.object({
      courseId: z.string(),
      slug: z.string(),
      contentVersion: z.string(),
      importedLessons: z.number().int().nonnegative(),
      importedConcepts: z.number().int().nonnegative(),
      importedQuestions: z.number().int().nonnegative(),
      deprecatedCount: z.number().int().nonnegative(),
    }),
  },
  'courses.exportFolder': {
    params: z.object({
      courseId: z.string().min(1),
      targetDir: z.string().min(1),
    }),
    result: z.object({
      exportedPath: z.string(),
      fileCount: z.number().int().nonnegative(),
    }),
  },
  'fsrs.getDueQueue': {
    params: z
      .object({
        courseId: z.string().optional(),
        limit: z.number().int().positive().max(100).default(25),
      })
      .default({ limit: 25 }),
    result: z.object({
      cards: z.array(DueReviewCardSchema),
      totalDue: z.number().int().nonnegative(),
    }),
  },
  'fsrs.submitReview': {
    params: z.object({
      cardId: z.string().min(1),
      rating: FsrsRatingSchema,
      wasCorrect: z.boolean(),
      statedConfidence: z.number().min(0).max(1).optional(),
      responseMs: z.number().int().nonnegative().optional(),
      thinkingFieldText: z.string().optional(),
      sessionId: z.string().optional(),
      sourceEvent: z
        .enum(['fsrs_review', 'alvar_check', 'socratic_synthetic_again', 'offline_drill'])
        .default('fsrs_review'),
    }),
    result: z.object({
      cardId: z.string(),
      newState: z.number().int().min(0).max(3),
      newDueAt: z.string(),
      newStability: z.number(),
      newDifficulty: z.number(),
      scheduledDays: z.number().int().nonnegative(),
      sleepGateHeld: z.boolean(),
      knowledgeCollapseProtected: z.boolean(),
    }),
  },
  'importers.importMirJsonl': {
    params: z.object({
      courseId: z.string().optional(),
      jsonlText: z.string().min(1),
      confirmOfficialKey: z.boolean().default(false),
    }),
    result: z.object({
      importedCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
      createdCardsCount: z.number().int().nonnegative(),
    }),
  },
  'importers.importAnkiJson': {
    params: z.object({
      deckName: z.string().min(1),
      courseId: z.string().optional(),
      notes: z.array(
        z.object({
          guid: z.string().min(1),
          frontHtml: z.string().min(1),
          backHtml: z.string().min(1),
          tags: z.array(z.string()).default([]),
        }),
      ),
      humanConfirmed: z.boolean().default(false),
    }),
    result: z.object({
      stagedCount: z.number().int().nonnegative(),
      promotedCount: z.number().int().nonnegative(),
      deckConceptId: z.string(),
    }),
  },
  'backup.runNow': {
    params: z.object({ targetCloudDir: z.string().min(1) }),
    result: BackupResultSchema,
  },

  // --- M1 Slice 3/4: Study Sessions, Riddled Margins, Graph FTS5, Settings, STT, MCP ---
  'study.startSession': {
    params: z.object({
      courseId: z.string().optional(),
      conceptId: z.string().optional(),
      mode: StudyModeSchema,
    }),
    result: z.object({
      sessionId: z.string(),
      mode: StudyModeSchema,
      initialPrompt: z.string(),
      targetConceptTitle: z.string().nullable(),
      targetPropositionId: z.string().nullable(),
      tierUsed: z.enum([
        'primary_cloud',
        'secondary_cheap_api',
        'opt_in_local_llm',
        'zero_ai_offline',
      ]),
    }),
  },
  'study.submitTurn': {
    params: z.object({
      sessionId: z.string().min(1),
      learnerInput: z.string().min(1),
      statedConfidence: z.number().min(0).max(1).optional(),
      action: z.enum(['answer', 'park_and_return', 'idk']).default('answer'),
    }),
    result: StudyTurnResponseSchema,
  },
  'margins.list': {
    params: z.object({
      targetType: z.enum(['course_lesson', 'riddled_note']),
      targetId: z.string().min(1),
    }),
    result: z.object({
      threads: z.array(MarginThreadSchema),
      orphanedCount: z.number().int().nonnegative(),
    }),
  },
  'margins.createThread': {
    params: z.object({
      targetType: z.enum(['course_lesson', 'riddled_note']),
      targetId: z.string().min(1),
      anchorQuote: z.string().min(1),
      anchorPrefix: z.string().optional(),
      anchorSuffix: z.string().optional(),
      mode: z.enum(['when_you_ask', 'think_with_you', 'visualize']).default('when_you_ask'),
      userPrompt: z.string().min(1),
      surroundingContext: z.string().optional(),
    }),
    result: MarginThreadSchema,
  },
  'margins.replyThread': {
    params: z.object({
      threadId: z.string().min(1),
      userPrompt: z.string().min(1),
    }),
    result: MarginThreadSchema,
  },
  'notes.list': {
    params: z.object({}).default({}),
    result: z.object({
      notes: z.array(
        z.object({
          noteId: z.string(),
          title: z.string(),
          updatedAt: z.string(),
        }),
      ),
    }),
  },
  'notes.read': {
    params: z.object({ noteId: z.string().min(1) }),
    result: z.object({
      noteId: z.string(),
      title: z.string(),
      contentMd: z.string(),
      updatedAt: z.string(),
    }),
  },
  'notes.save': {
    params: z.object({
      noteId: z.string().optional(),
      title: z.string().min(1),
      contentMd: z.string(),
    }),
    result: z.object({
      noteId: z.string(),
      title: z.string(),
      updatedAt: z.string(),
    }),
  },
  'graph.search': {
    params: z.object({
      query: z.string().min(1),
      limit: z.number().int().positive().max(50).default(20),
    }),
    result: z.object({
      concepts: z.array(ConceptSummarySchema),
      propositions: z.array(
        z.object({
          id: z.string(),
          conceptId: z.string(),
          statement: z.string(),
          verificationStatus: z.enum(['verified_source', 'human_confirmed', 'unverified']),
        }),
      ),
    }),
  },
  'settings.get': {
    params: z.object({}).default({}),
    result: AppSettingsSnapshotSchema,
  },
  'settings.update': {
    params: z.object({
      offlineMode: z.boolean().optional(),
      monthlyBudgetCapUsd: z.number().positive().optional(),
      cloudBackupDir: z.string().nullable().optional(),
      localLlmBaseUrl: z.string().nullable().optional(),
      localLlmModel: z.string().nullable().optional(),
      sttEngine: SttEngineIdSchema.optional(),
      mcpEnabled: z.boolean().optional(),
      filmStylePreset: FilmStylePresetSchema.optional(),
      codeShellOptIn: z.boolean().optional(),
      vertexProjectId: z.string().nullable().optional(),
      vertexLocation: z.string().optional(),
      lanEngine: LanEngineConfigSchema.optional(),
      slotOverride: z
        .object({
          slot: ProviderRoleSlotSchema,
          providerId: z.string().optional(),
          modelId: z.string().optional(),
          customSystemPrompt: z.string().nullable().optional(),
        })
        .optional(),
    }),
    result: AppSettingsSnapshotSchema,
  },
  'stt.getStatus': {
    params: z.object({}).default({}),
    result: SttDownloadStateSchema,
  },
  'stt.startDownload': {
    params: z.object({ engine: SttEngineIdSchema }),
    result: SttDownloadStateSchema,
  },
  'stt.cancelDownload': {
    params: z.object({}).default({}),
    result: SttDownloadStateSchema,
  },

  // --- M2: Live Voice Tutor, Presentation Defense, Post-Call Graph Extractor ---
  'live.startSession': {
    params: z.object({
      courseId: z.string().optional(),
      conceptId: z.string().optional(),
      maxSilenceSeconds: z.number().int().positive().max(600).default(600),
    }),
    result: LiveVoiceSessionStateSchema,
  },
  'live.sendUtterance': {
    params: z.object({
      sessionId: z.string().min(1),
      transcript: z.string().min(1),
      includeAnalogyCheck: z.boolean().default(true),
    }),
    result: LiveVoiceSessionStateSchema,
  },
  'live.tickHeartbeat': {
    params: z.object({
      sessionId: z.string().min(1),
      silenceDeltaSeconds: z.number().nonnegative().default(15),
    }),
    result: LiveVoiceSessionStateSchema,
  },
  'live.endSession': {
    params: z.object({
      sessionId: z.string().min(1),
      reason: z.string().optional(),
    }),
    result: LiveVoiceSessionStateSchema,
  },
  'live.getSession': {
    params: z.object({ sessionId: z.string().min(1) }),
    result: LiveVoiceSessionStateSchema,
  },
  'defense.start': {
    params: z.object({
      courseId: z.string().min(1),
      lessonUuid: z.string().optional(),
      visualizerId: z.string().optional(),
      rubricPoints: z.array(z.string().min(1)).optional(),
    }),
    result: PresentationDefenseStateSchema,
  },
  'defense.submitPresentation': {
    params: z.object({
      sessionId: z.string().min(1),
      transcript: z.string().min(1),
    }),
    result: PresentationDefenseStateSchema,
  },
  'defense.submitAnswer': {
    params: z.object({
      sessionId: z.string().min(1),
      answer: z.string().min(1),
    }),
    result: PresentationDefenseStateSchema,
  },
  'extractor.extractFromTranscript': {
    params: z.object({
      sessionId: z.string().min(1),
      courseId: z.string().optional(),
      transcript: z.string().min(1),
    }),
    result: z.object({
      proposals: z.array(ExtractedMasteryProposalSchema),
    }),
  },
  'extractor.listPending': {
    params: z.object({}).default({}),
    result: z.object({
      proposals: z.array(ExtractedMasteryProposalSchema),
    }),
  },
  'extractor.resolveProposal': {
    params: z.object({
      proposalId: z.string().min(1),
      decision: z.enum(['approve', 'reject']),
    }),
    result: ExtractedMasteryProposalSchema,
  },

  // --- M2: Phone-over-Paper Bridge (Carbon #6) ---
  'paper.getStatus': {
    params: z.object({}).default({}),
    result: PaperBridgeStatusSchema,
  },
  'paper.startBridge': {
    params: z.object({ enableLocalHttpsCa: z.boolean().default(false) }).default({ enableLocalHttpsCa: false }),
    result: PaperBridgeStatusSchema,
  },
  'paper.stopBridge': {
    params: z.object({}).default({}),
    result: PaperBridgeStatusSchema,
  },
  'paper.listSnapshots': {
    params: z.object({}).default({}),
    result: z.object({
      snapshots: z.array(PaperSnapshotSchema),
    }),
  },
  'paper.submitSnapshot': {
    params: z.object({
      source: z.enum(['continuity_camera', 'lan_qr_http', 'lan_webrtc']),
      mimeType: z.string().min(1),
      bytesBase64: z.string().min(1),
      label: z.string().optional(),
    }),
    result: PaperSnapshotSchema,
  },

  // --- M2: Two-Tier Code Lab (Tier 2 Opt-In Native PTY Shell) ---
  'shell.getPolicy': {
    params: z.object({}).default({}),
    result: ShellPolicySchema,
  },
  'shell.setOptIn': {
    params: z.object({ enabled: z.boolean() }),
    result: ShellPolicySchema,
  },
  'shell.execCommand': {
    params: z.object({
      courseId: z.string().min(1),
      command: z.string().min(1),
      timeoutMs: z.number().int().positive().max(30_000).default(10_000),
      userConfirmed: z.boolean(),
    }),
    result: ShellExecResultSchema,
  },
  'shell.resetWorkspace': {
    params: z.object({ courseId: z.string().min(1) }),
    result: z.object({ reset: z.literal(true), cwd: z.string() }),
  },

  // --- M2: AI Film Director & Cross-Edition PDF Calibration & LAN Engine ---
  'media.listStoryboards': {
    params: z.object({ courseId: z.string().min(1) }),
    result: z.object({
      storyboards: z.array(FilmStoryboardSchema),
    }),
  },
  'media.compileStoryboard': {
    params: z.object({
      courseId: z.string().min(1),
      lessonUuid: z.string().optional(),
      stylePreset: FilmStylePresetSchema.optional(),
      includeCinematicHook: z.boolean().default(false),
    }),
    result: FilmStoryboardSchema,
  },
  'media.submitGateAnswers': {
    params: z.object({
      storyboardId: z.string().min(1),
      answers: z.array(z.number().int().nonnegative()).min(1),
    }),
    result: PostVideoGateResultSchema,
  },
  'importers.calibratePdfEdition': {
    params: z.object({
      courseId: z.string().min(1),
      editionLabel: z.string().min(1),
      pages: z.array(
        z.object({
          pageNumber: z.number().int().positive(),
          text: z.string(),
        }),
      ),
    }),
    result: PdfCalibrationResultSchema,
  },
  'lan.getConfig': {
    params: z.object({}).default({}),
    result: LanEngineConfigSchema,
  },
  'lan.validateEndpoint': {
    params: LanEngineConfigSchema,
    result: z.object({
      valid: z.boolean(),
      reason: z.string(),
      normalizedUrl: z.string().nullable(),
    }),
  },

  // --- M3: Git-Based Community Course Sharing Registry ---
  'registry.listCatalog': {
    params: z.object({ query: z.string().optional() }).default({}),
    result: z.object({
      entries: z.array(RegistryCourseEntrySchema),
    }),
  },
  'registry.lintCourseDir': {
    params: z.object({ courseDir: z.string().min(1) }),
    result: RegistryLintReportSchema,
  },
  'registry.installCourse': {
    params: z.object({ slug: z.string().min(1) }),
    result: z.object({
      courseId: z.string(),
      slug: z.string(),
      contentVersion: z.string(),
      installedFrom: z.string(),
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
  'courses.listLessons',
  'courses.getLesson',
  'courses.importFolder',
  'courses.exportFolder',
  'fsrs.getDueQueue',
  'fsrs.submitReview',
  'importers.importMirJsonl',
  'importers.importAnkiJson',
  'backup.runNow',
  'study.startSession',
  'study.submitTurn',
  'margins.list',
  'margins.createThread',
  'margins.replyThread',
  'notes.list',
  'notes.read',
  'notes.save',
  'graph.search',
  'settings.get',
  'settings.update',
  'stt.getStatus',
  'stt.startDownload',
  'stt.cancelDownload',
  'live.startSession',
  'live.sendUtterance',
  'live.tickHeartbeat',
  'live.endSession',
  'live.getSession',
  'defense.start',
  'defense.submitPresentation',
  'defense.submitAnswer',
  'extractor.extractFromTranscript',
  'extractor.listPending',
  'extractor.resolveProposal',
  'paper.getStatus',
  'paper.startBridge',
  'paper.stopBridge',
  'paper.listSnapshots',
  'paper.submitSnapshot',
  'shell.getPolicy',
  'shell.setOptIn',
  'shell.execCommand',
  'shell.resetWorkspace',
  'media.listStoryboards',
  'media.compileStoryboard',
  'media.submitGateAnswers',
  'importers.calibratePdfEdition',
  'lan.getConfig',
  'lan.validateEndpoint',
  'registry.listCatalog',
  'registry.lintCourseDir',
  'registry.installCourse',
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
