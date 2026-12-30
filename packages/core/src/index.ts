export {
  MigrationChecksumError,
  applyStandardPragmas,
  ensureDataDirectories,
  runMigrations,
  type MigrationResult,
  type RunMigrationsOptions,
} from './db/migrator.js';

export { SingleWriterQueue } from './db/writer-queue.js';

export { runBootCrashRecovery } from './db/crash-recovery.js';

export {
  AVAILABLE_STARTER_SLUGS,
  CourseNotFoundError,
  getCourseOverview,
  listCoursesWithStats,
  seedStarterCourses,
  seedStarterCoursesFromPacks,
} from './db/demo-seeder.js';

export { CoreAlreadyRunningError, ProcessLock } from './daemon/process-lock.js';

export {
  SecretsStore,
  type SecretsInjectResult,
  type SecretsStatusResult,
} from './daemon/secrets-store.js';

export {
  SettingsStore,
  type CoreSettings,
  type SlotOverrideEntry,
} from './daemon/settings-store.js';

export {
  CoreTransport,
  resolveDefaultSocketPath,
  validateSocketPath,
} from './daemon/transport.js';

export { CoreRpcError, CoreRpcRouter, type CoreRouterDeps } from './rpc/router.js';

export {
  startCoreDaemon,
  type CoreDaemonHandle,
  type StartCoreDaemonOptions,
} from './daemon/server.js';

export {
  runCloudBackup,
  type RunCloudBackupOptions,
} from './backup/backup-service.js';

export {
  exportCoursePackage,
  type ExportCourseResult,
} from './courses/exporter.js';

export {
  assertShareableCoursePrivacy,
  CourseManifestLessonSchema,
  CourseManifestSchema,
  CoursePackageValidationError,
  FORBIDDEN_PRIVATE_PATTERNS,
  installCoursePackage,
  listCourseLessons,
  parseLessonMarkdown,
  PrivacyBoundaryViolationError,
  readCourseLesson,
  type CourseManifest,
  type InstallCourseResult,
} from './courses/package-loader.js';

export {
  applyStagedMasteryProposal,
  buildElaboratedRetrievalPrompt,
  computeExamHorizonPriority,
  deleteLessonVisualOverlay,
  evaluateDailyReviewLoadWarning,
  evaluateDelayedExamAdaptation,
  generateSpecificSessionPraise,
  getCalibrationSummary,
  getDelayedUnassistedAccuracy,
  getDueReviewQueue,
  getWeeklyMilestoneProgress,
  listLessonVisualOverlays,
  recordDelayedJol,
  saveLessonVisualOverlay,
  selectDelayedExamQuestions,
  setCourseDailyReviewTarget,
  submitFsrsReview,
  upsertWeeklyMilestone,
  type ApplyStagedMasteryResult,
  type BuildElaboratedRetrievalPromptInput,
  type CalibrationSummary,
  type CardPriorityInput,
  type DelayedAccuracyBucket,
  type DelayedExamQuestionItem,
  type DelayedExamTier,
  type DelayedUnassistedAccuracy,
  type ElaboratedRetrievalPrompt,
  type EvaluateDelayedExamAdaptationInput,
  type EvaluateDelayedExamAdaptationResult,
  type ExamTargetInput,
  type GetDueQueueOptions,
  type GetWeeklyMilestoneProgressOptions,
  type LessonVisualKind,
  type LessonVisualLayoutAlign,
  type LessonVisualOverlayRecord,
  type ListLessonVisualOverlaysOptions,
  type RecordDelayedJolInput,
  type RecordDelayedJolResult,
  type ReviewLoadWarning,
  type SaveLessonVisualOverlayInput,
  type SelectDelayedExamQuestionsOptions,
  type SelectDelayedExamQuestionsResult,
  type SpecificSessionPraiseResult,
  type StagedMasteryProposal,
  type SubmitFsrsReviewInput,
  type SubmitFsrsReviewResult,
  type UpsertWeeklyMilestoneInput,
  type WeeklyMilestoneProgress,
  type WeeklyMilestoneRecord,
} from './fsrs/scheduler.js';

export * from './graph/kg-reinforcement.js';
export * from './dkt/index.js';
export * from './authoring/ttm-builder.js';
export * from './importers/syllabus-importer.js';
export * from './files/course-files.js';
export * from './analytics/learning-patterns.js';
export * from './analytics/cognitive-profile.js';

export {
  containsEllipsisConcatenation,
  normalizeForGrounding,
  verifyExcerptAgainstSource,
  verifyMultipleSpans,
  type MultiSpanVerifyResult,
  type SpanVerificationInput,
  type SpanVerificationItem,
} from './grounding/verifier.js';

export {
  importAnkiDeck,
  type AnkiNoteInput,
  type ImportAnkiDeckInput,
  type ImportAnkiDeckResult,
} from './importers/anki-importer.js';

export {
  importMirJsonl,
  type ImportMirJsonlInput,
  type ImportMirJsonlResult,
} from './importers/mir-jsonl-importer.js';

export {
  extractHeadingAnchors,
  ingestTextSource,
  type HeadingAnchor,
  type IngestTextSourceInput,
  type IngestTextSourceResult,
} from './importers/text-source-importer.js';

export { LocalMcpServer, type McpServerOptions } from './mcp/mcp-server.js';

export {
  PaperBridgeError,
  PaperBridgeService,
  type StartPaperBridgeOptions,
  type SubmitPaperSnapshotInput,
} from './camera/paper-bridge.js';

export {
  NativeShellService,
  ShellServiceError,
  type ExecShellCommandInput,
  type NativeShellServiceOptions,
} from './shell/pty-service.js';

export {
  calibratePdfEdition,
  type CalibratePdfEditionInput,
  type PdfCalibrationAnchorInput,
  type PdfCalibrationPageInput,
} from './importers/pdf-calibrator.js';

export {
  isValidTailscaleHost,
  validateLanEngineConfig,
  type LanValidationResult,
} from './daemon/lan-transport.js';

export {
  CourseRegistryService,
  RegistryError,
} from './registry/course-registry.js';

export {
  gradeConceptualRubric,
  gradeLearnerTurnDeterministically,
  verifyCodeAnswer,
  verifyCodeAnswerAsync,
  verifyMathExpression,
  type AsyncRunCodeHook,
  type CodeLanguageHint,
  type CodeRunExecutionResult,
  type CodeTestAssertion,
  type CodeVerificationResult,
  type ConceptualRubricResult,
  type DeterministicVerdict,
  type GradeLearnerTurnInput,
  type GradingStrategy,
  type MathVerificationResult,
  type NeuroSymbolicGradeResult,
  type RunCodeHook,
  type VerifyCodeAsyncInput,
  type VerifyCodeInput,
} from './grading/neuro-symbolic-grader.js';
