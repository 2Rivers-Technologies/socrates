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
import {
  AdaptiveLearningProfileSchema,
  CognitiveProfileDocumentSchema,
  CompletedCoursesStatusSchema,
  CourseFileEntrySchema,
  CrossConceptRecommendationsResultSchema,
  DelayedUnassistedAccuracySchema,
  LearnerProfileSummarySchema,
  LearningPatternsReportSchema,
  LessonVisualKindSchema,
  LessonVisualLayoutAlignSchema,
  LessonVisualOverlaySchema,
  MaintenanceExamQueueItemSchema,
  PredictVerticalMasteryResultSchema,
  QuestionFormatSchema,
  RetrievalModeSchema,
  SpecificSessionPraiseSchema,
  SyllabusEntrySchema,
  TrainVerticalDktResultSchema,
  WeeklyMilestoneProgressSchema,
  WeeklyMilestoneRecordSchema,
} from './wave2.js';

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
  completedAt: z.string().nullable().optional(),
  defaultQuestionFormat: QuestionFormatSchema.optional(),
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
      retrievalMode: RetrievalModeSchema.optional(),
      unassisted: z.boolean().optional(),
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
      consolidatedSessions: z.number().int().nonnegative().optional(),
      isConsolidated: z.boolean().optional(),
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

  // --- M3.5 Wave 2: Milestones, Verbal Praise, Delayed Exam, Completed Courses, DKT, TTM, Syllabus, Overlays, Course Files, Patterns & IQ ---
  'milestones.getProgress': {
    params: z.object({ courseId: z.string().optional() }).default({}),
    result: WeeklyMilestoneProgressSchema,
  },
  'milestones.upsert': {
    params: z.object({
      courseId: z.string().nullable().optional(),
      weekStartIso: z.string().optional(),
      targetReviews: z.number().int().min(1),
      targetSessions: z.number().int().min(1),
      targetConcepts: z.number().int().min(0).optional(),
      notes: z.string().nullable().optional(),
    }),
    result: WeeklyMilestoneRecordSchema,
  },
  'study.getSessionPraise': {
    params: z.object({ sessionId: z.string().min(1) }),
    result: SpecificSessionPraiseSchema,
  },
  'fsrs.getDelayedExamQueue': {
    params: z
      .object({
        courseId: z.string().optional(),
        conceptIds: z.array(z.string()).optional(),
        limit: z.number().int().positive().max(100).default(15),
      })
      .default({ limit: 15 }),
    result: z.object({
      items: z.array(z.unknown()),
      highestTier: z.enum(['standard', 'transfer_1w', 'transfer_1m', 'transfer_6m']),
      unassistedRequired: z.boolean(),
    }),
  },
  'fsrs.getDelayedAccuracy': {
    params: z.object({ courseId: z.string().optional() }).default({}),
    result: DelayedUnassistedAccuracySchema,
  },
  'courses.markCompleted': {
    params: z.object({
      courseId: z.string().min(1),
      completed: z.boolean().default(true),
    }),
    result: z.object({
      courseId: z.string(),
      completedAt: z.string().nullable(),
    }),
  },
  'courses.getCompletedStatus': {
    params: z.object({ fadingThreshold: z.number().min(0.1).max(0.99).optional() }).default({}),
    result: CompletedCoursesStatusSchema,
  },
  'courses.getMaintenanceExam': {
    params: z.object({
      courseId: z.string().min(1),
      limit: z.number().int().positive().max(50).optional(),
      fadingThreshold: z.number().min(0.1).max(0.99).optional(),
    }),
    result: z.object({
      courseId: z.string(),
      items: z.array(MaintenanceExamQueueItemSchema),
    }),
  },
  'courses.setQuestionFormat': {
    params: z.object({
      courseId: z.string().min(1),
      defaultQuestionFormat: QuestionFormatSchema,
    }),
    result: z.object({
      courseId: z.string(),
      defaultQuestionFormat: QuestionFormatSchema,
    }),
  },
  'dkt.trainVertical': {
    params: z.object({
      vertical: z.string().min(1),
      hiddenDim: z.number().int().min(8).max(128).optional(),
      epochs: z.number().int().min(1).max(100).optional(),
      learningRate: z.number().positive().optional(),
    }),
    result: TrainVerticalDktResultSchema,
  },
  'dkt.predictVertical': {
    params: z.object({ vertical: z.string().min(1) }),
    result: PredictVerticalMasteryResultSchema,
  },
  'dkt.getRecommendations': {
    params: z.object({
      vertical: z.string().min(1),
      limit: z.number().int().positive().max(50).optional(),
    }),
    result: CrossConceptRecommendationsResultSchema,
  },
  'authoring.compileDraft': {
    params: z.object({
      courseSlug: z.string().min(1),
      courseTitle: z.string().min(1),
      domain: z.string().min(1),
      defaultQuestionFormat: QuestionFormatSchema.optional(),
      sources: z
        .array(
          z.object({
            id: z.string().optional(),
            title: z.string().min(1),
            rawText: z.string().min(1),
            kind: z.enum(['pdf', 'course_lesson', 'user_note', 'official_key']).optional(),
          }),
        )
        .min(1),
    }),
    result: z.record(z.string(), z.unknown()),
  },
  'authoring.publishDraft': {
    params: z.object({
      draft: z.object({
        draftId: z.string().min(1),
        courseSlug: z
          .string()
          .min(1)
          .max(80)
          .regex(/^[a-z0-9][a-z0-9-_]*$/, 'Invalid courseSlug'),
        courseTitle: z.string().min(1),
        domain: z.string().min(1),
        defaultQuestionFormat: QuestionFormatSchema,
        generatedBy: z.enum(['llm_ttm', 'deterministic_ttm']),
        sources: z.array(
          z.object({
            id: z.string().min(1),
            title: z.string().min(1),
            kind: z.enum(['pdf', 'course_lesson', 'user_note', 'official_key']),
            sha256: z.string().min(1),
            rawText: z.string(),
            openLicensed: z.boolean().optional(),
          }),
        ),
        concepts: z.array(
          z.object({
            id: z.string().min(1),
            slug: z.string().min(1),
            title: z.string().min(1),
            targetLevel: z.number().int().min(1).max(5),
            summary: z.string(),
            workedExample: z.object({
              problem: z.string(),
              steps: z.array(z.string()),
              finalAnswer: z.string(),
              fadedPrompt: z.string(),
            }),
            propositions: z.array(
              z.object({
                id: z.string().min(1),
                kind: z.enum(['fact', 'mechanism', 'procedure', 'heuristic', 'misconception']),
                statement: z.string(),
                correction: z.string().nullable(),
                sourceId: z.string().min(1),
                locator: z.string(),
                excerpt: z.string(),
                matchScore: z.number().min(0).max(1),
                verified: z.boolean(),
              }),
            ),
          }),
        ),
        edges: z.array(
          z.object({
            fromConceptId: z.string().min(1),
            toConceptId: z.string().min(1),
            relation: z.enum(['requires', 'related', 'contrasts_with', 'part_of']),
            weight: z.number(),
          }),
        ),
        questions: z.array(
          z.object({
            id: z.string().min(1),
            conceptId: z.string().min(1),
            kind: z.enum(['mcq', 'clinical_vignette', 'short_answer', 'anki_cloze', 'anki_basic']),
            interactionType: z.string(),
            stem: z.string(),
            options: z.array(z.string()),
            correctAnswer: z.string(),
            explanation: z.string(),
            sourceId: z.string().min(1),
            sourceLocator: z.string(),
            sourceExcerpt: z.string(),
            matchScore: z.number().min(0).max(1),
            verified: z.boolean(),
          }),
        ),
        lessons: z.array(
          z.object({
            lessonUuid: z.string().min(1),
            order: z.number().int().nonnegative(),
            title: z.string().min(1),
            relativePath: z
              .string()
              .min(1)
              .refine(
                (p) =>
                  !p.includes('\0') &&
                  !p.includes('\\') &&
                  !p.startsWith('/') &&
                  !p.split('/').includes('..') &&
                  /^lessons\/[A-Za-z0-9._/-]+\.md$/.test(p),
                'lesson.relativePath must stay inside lessons/*.md without traversal',
              ),
            conceptIds: z.array(z.string()),
            markdown: z.string(),
          }),
        ),
        stats: z.object({
          totalPropositions: z.number().int().nonnegative(),
          verifiedPropositions: z.number().int().nonnegative(),
          totalQuestions: z.number().int().nonnegative(),
          verifiedQuestions: z.number().int().nonnegative(),
          rejectedUnverifiedCount: z.number().int().nonnegative(),
          dagCyclesRemoved: z.number().int().nonnegative(),
        }),
      }),
    }),
    result: z.object({
      courseId: z.string(),
      slug: z.string(),
      contentVersion: z.string(),
      installedPath: z.string(),
      importedLessons: z.number().int().nonnegative(),
      importedConcepts: z.number().int().nonnegative(),
      importedQuestions: z.number().int().nonnegative(),
    }),
  },
  'syllabus.getPromptAndTemplate': {
    params: z
      .object({
        courseTitle: z.string().optional(),
        examDate: z.string().optional(),
        extraContext: z.string().optional(),
      })
      .default({}),
    result: z.object({
      headers: z.array(z.string()),
      csvTemplate: z.string(),
      copyablePrompt: z.string(),
    }),
  },
  'syllabus.parseCsv': {
    params: z.object({ csvText: z.string() }),
    result: z.object({
      entries: z.array(SyllabusEntrySchema),
      errors: z.array(z.object({ line: z.number().int(), message: z.string() })),
      totalHours: z.number(),
      totalExamWeight: z.number(),
      detectedExamDate: z.string().nullable(),
    }),
  },
  'syllabus.importToCourse': {
    params: z.object({
      courseId: z.string().min(1),
      csvText: z.string().min(1),
      examTitle: z.string().optional(),
      examDate: z.string().optional(),
    }),
    result: z.object({
      sourceId: z.string(),
      sourceTitle: z.string(),
      entries: z.array(SyllabusEntrySchema),
      totalHours: z.number(),
      totalExamWeight: z.number(),
      detectedExamDate: z.string().nullable(),
      examDate: z.string().nullable(),
      examTargetId: z.string().nullable(),
    }),
  },
  'overlays.list': {
    params: z.object({
      courseId: z.string().min(1),
      lessonId: z.string().min(1),
    }),
    result: z.object({
      overlays: z.array(LessonVisualOverlaySchema),
    }),
  },
  'overlays.saveConfirmed': {
    params: z.object({
      courseId: z.string().min(1),
      lessonId: z.string().min(1),
      anchorParagraphHash: z.string().min(1),
      anchorQuote: z.string().min(1),
      visualKind: LessonVisualKindSchema,
      title: z.string().min(1),
      payloadJson: z.string().min(1),
      layoutAlign: LessonVisualLayoutAlignSchema.default('center'),
      userConfirmed: z.literal(true),
      estimatedUsd: z.number().nonnegative().default(0),
    }),
    result: LessonVisualOverlaySchema,
  },
  'overlays.delete': {
    params: z.object({ overlayId: z.string().min(1) }),
    result: z.object({ deleted: z.boolean() }),
  },
  'courseFiles.list': {
    params: z.object({ courseId: z.string().min(1) }),
    result: z.object({ files: z.array(CourseFileEntrySchema) }),
  },
  'courseFiles.add': {
    params: z.object({
      courseId: z.string().min(1),
      fileName: z.string().min(1),
      contentBase64: z.string(),
      subfolder: z.string().optional(),
    }),
    result: CourseFileEntrySchema,
  },
  'courseFiles.delete': {
    params: z.object({
      courseId: z.string().min(1),
      relativePath: z.string().min(1),
    }),
    result: z.object({ deleted: z.boolean() }),
  },
  'courseFiles.indexToSource': {
    params: z.object({
      courseId: z.string().min(1),
      relativePath: z.string().min(1),
      extractedTextOverride: z.string().optional(),
    }),
    result: z.object({
      sourceId: z.string(),
      sha256: z.string(),
      kind: z.enum(['pdf', 'user_note', 'course_lesson']),
      title: z.string(),
      uriOrPath: z.string(),
      relativePath: z.string(),
      alreadyIndexed: z.boolean(),
      excerpt: z.string().nullable(),
    }),
  },
  'analytics.getLearningPatterns': {
    params: z.object({ courseId: z.string().optional() }).default({}),
    result: LearningPatternsReportSchema,
  },
  'analytics.exportLearnerSummary': {
    params: z.object({ courseId: z.string().optional() }).default({}),
    result: z.object({
      summary: LearnerProfileSummarySchema,
      path: z.string(),
    }),
  },
  'cognitive.getProfile': {
    params: z.object({}).default({}),
    result: z.object({
      profile: CognitiveProfileDocumentSchema.nullable(),
      adaptive: AdaptiveLearningProfileSchema,
    }),
  },
  'cognitive.importIqReport': {
    params: z.object({
      rawText: z.string().optional(),
      structured: z.record(z.string(), z.unknown()).optional(),
    }),
    result: z.object({
      profile: CognitiveProfileDocumentSchema,
      adaptive: AdaptiveLearningProfileSchema,
      path: z.string(),
    }),
  },
  'cognitive.deleteProfile': {
    params: z.object({}).default({}),
    result: z.object({ deleted: z.boolean() }),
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
  'shell.setOptIn',
  'shell.execCommand',
  'courses.importFolder',
  'courses.exportFolder',
  'backup.runNow',
  'registry.lintCourseDir',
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
  'fsrs.getDueQueue',
  'fsrs.submitReview',
  'importers.importMirJsonl',
  'importers.importAnkiJson',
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
  'shell.resetWorkspace',
  'media.listStoryboards',
  'media.compileStoryboard',
  'media.submitGateAnswers',
  'importers.calibratePdfEdition',
  'lan.getConfig',
  'lan.validateEndpoint',
  'registry.listCatalog',
  'registry.installCourse',
  'milestones.getProgress',
  'milestones.upsert',
  'study.getSessionPraise',
  'fsrs.getDelayedExamQueue',
  'fsrs.getDelayedAccuracy',
  'courses.markCompleted',
  'courses.getCompletedStatus',
  'courses.getMaintenanceExam',
  'courses.setQuestionFormat',
  'dkt.trainVertical',
  'dkt.predictVertical',
  'dkt.getRecommendations',
  'authoring.compileDraft',
  'authoring.publishDraft',
  'syllabus.getPromptAndTemplate',
  'syllabus.parseCsv',
  'syllabus.importToCourse',
  'overlays.list',
  'overlays.saveConfirmed',
  'overlays.delete',
  'courseFiles.list',
  'courseFiles.add',
  'courseFiles.delete',
  'courseFiles.indexToSource',
  'analytics.getLearningPatterns',
  'analytics.exportLearnerSummary',
  'cognitive.getProfile',
  'cognitive.importIqReport',
  'cognitive.deleteProfile',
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
