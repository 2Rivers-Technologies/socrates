import { z } from 'zod';
import { FilmStylePresetSchema, LanEngineConfigSchema, MetaphorBreakdownSchema } from './m2.js';

// ============================================================================
// Grounding Gate, Course Packages, FSRS & Backups (M1 Slice 2)
// ============================================================================

export const ExcerptVerifyRequestSchema = z.object({
  excerpt: z.string().min(1),
  sourceText: z.string().min(1),
  minScore: z.number().min(0).max(1).default(0.85),
});
export type ExcerptVerifyRequest = z.infer<typeof ExcerptVerifyRequestSchema>;

export const ExcerptVerifyResultSchema = z.object({
  verified: z.boolean(),
  matchScore: z.number().min(0).max(1),
  strategy: z.enum(['exact_normalized', 'token_ngram', 'rejected_ellipsis', 'no_match']),
  matchedRange: z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    })
    .nullable(),
  reason: z.string().optional(),
});
export type ExcerptVerifyResult = z.infer<typeof ExcerptVerifyResultSchema>;

export const CourseLessonFrontmatterSchema = z.object({
  lesson_uuid: z.string().min(1),
  title: z.string().min(1),
  order: z.number().int().nonnegative().optional(),
  concept_ids: z.array(z.string()).default([]),
  reading_minutes: z.number().int().positive().default(6),
});
export type CourseLessonFrontmatter = z.infer<typeof CourseLessonFrontmatterSchema>;

export const CourseLessonViewSchema = z.object({
  lessonUuid: z.string(),
  order: z.number().int().nonnegative(),
  title: z.string(),
  relativePath: z.string(),
  readingMinutes: z.number().int().positive(),
  conceptIds: z.array(z.string()),
  completed: z.boolean(),
  markdown: z.string(),
  visuals: z.array(
    z.object({
      id: z.string(),
      kind: z.enum([
        'layered-svg',
        'step-diagram',
        'three-cad',
        'code-lab',
        'interactive-schema',
      ]),
      title: z.string(),
      mimeType: z.string(),
      payloadBase64: z.string(),
    }),
  ),
  citations: z.array(
    z.object({
      sourceId: z.string(),
      locator: z.string(),
      title: z.string(),
      excerpt: z.string(),
      matchScore: z.number(),
    }),
  ),
});
export type CourseLessonView = z.infer<typeof CourseLessonViewSchema>;

export const FsrsRatingSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
export type FsrsRating = z.infer<typeof FsrsRatingSchema>;

export const DueReviewCardSchema = z.object({
  cardId: z.string(),
  courseId: z.string().nullable(),
  courseTitle: z.string().nullable(),
  conceptId: z.string(),
  conceptTitle: z.string(),
  propositionId: z.string().nullable(),
  questionId: z.string().nullable(),
  cardType: z.enum(['dynamic_recall', 'mcq', 'anki_import', 'socratic_prompt']),
  state: z.number().int().min(0).max(3),
  dueAt: z.string(),
  stability: z.number(),
  difficulty: z.number(),
  reps: z.number().int().nonnegative(),
  lapses: z.number().int().nonnegative(),
  priorityScore: z.number(),
  examDaysRemaining: z.number().int().nullable(),
  stem: z.string(),
  options: z.array(z.string()).nullable(),
  correctAnswer: z.string(),
  explanation: z.string(),
  verificationStatus: z.enum(['verified_source', 'human_confirmed', 'unverified']),
  sourceLocator: z.string().nullable(),
  sourceExcerpt: z.string().nullable(),
  questionKind: z.string().nullable(),
});
export type DueReviewCard = z.infer<typeof DueReviewCardSchema>;

export const BackupResultSchema = z.object({
  snapshotPath: z.string(),
  bytes: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  prunedCount: z.number().int().nonnegative(),
  mirroredNotesCount: z.number().int().nonnegative(),
  createdAt: z.string(),
});
export type BackupResult = z.infer<typeof BackupResultSchema>;

// ============================================================================
// Riddled Margin Threads & Notes (M1 Slice 3/4)
// ============================================================================

export const MarginMessageSchema = z.object({
  id: z.string(),
  threadId: z.string(),
  role: z.enum(['user', 'assistant']),
  contentMd: z.string(),
  visualizerJson: z.string().nullable().optional(),
  citations: z
    .array(
      z.object({
        sourceId: z.string(),
        locator: z.string(),
        excerpt: z.string(),
      }),
    )
    .default([]),
  createdAt: z.string(),
});
export type MarginMessage = z.infer<typeof MarginMessageSchema>;

export const MarginThreadSchema = z.object({
  id: z.string(),
  targetType: z.enum(['course_lesson', 'riddled_note']),
  targetId: z.string(),
  contentVersion: z.string().nullable(),
  anchorQuote: z.string(),
  anchorPrefix: z.string().nullable(),
  anchorSuffix: z.string().nullable(),
  anchorStatus: z.enum(['attached', 'fuzzy_matched', 'orphaned']),
  mode: z.enum(['when_you_ask', 'think_with_you', 'visualize']),
  resolved: z.boolean(),
  createdAt: z.string(),
  messages: z.array(MarginMessageSchema),
});
export type MarginThread = z.infer<typeof MarginThreadSchema>;

// ============================================================================
// AI Provider Settings, Burn Legend, STT & Opt-In MCP (M1 Slice 3/4)
// ============================================================================

export const ProviderRoleSlotSchema = z.enum([
  'tutor_reasoning',
  'fast_inline',
  'course_builder',
  'image_gen',
  'video_gen',
  'live_voice',
  'stt',
]);

export const BurnTierSchema = z.enum(['green', 'amber', 'red']);

export const SttEngineIdSchema = z.enum([
  'parakeet-tdt-0.6b-v3',
  'whisper.cpp',
  'cloud_stt',
]);
export type SttEngineId = z.infer<typeof SttEngineIdSchema>;

export const SttDownloadStateSchema = z.object({
  engine: SttEngineIdSchema,
  status: z.enum(['not_installed', 'downloading', 'installed', 'cancelled', 'error']),
  bytesDownloaded: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  percent: z.number().min(0).max(100),
  localPath: z.string().nullable(),
  error: z.string().nullable().optional(),
});
export type SttDownloadState = z.infer<typeof SttDownloadStateSchema>;

export const RoleSlotSettingsSchema = z.object({
  slot: ProviderRoleSlotSchema,
  label: z.string(),
  tooltip: z.string(),
  providerId: z.string(),
  modelId: z.string(),
  displayName: z.string(),
  burnTier: BurnTierSchema,
  customSystemPrompt: z.string().nullable(),
  defaultSystemPrompt: z.string(),
});
export type RoleSlotSettings = z.infer<typeof RoleSlotSettingsSchema>;

export const AppSettingsSnapshotSchema = z.object({
  onboardingComplete: z.boolean(),
  offlineMode: z.boolean(),
  monthlyBudgetCapUsd: z.number().positive(),
  spentMtdUsd: z.number().nonnegative(),
  cloudBackupDir: z.string().nullable(),
  localLlmBaseUrl: z.string().nullable(),
  localLlmModel: z.string().nullable(),
  sttEngine: SttEngineIdSchema,
  mcpEnabled: z.boolean(),
  mcpPort: z.number().int().positive().nullable(),
  filmStylePreset: FilmStylePresetSchema.default('vox_editorial'),
  codeShellOptIn: z.boolean().default(false),
  vertexProjectId: z.string().nullable().default(null),
  vertexLocation: z.string().default('global'),
  lanEngine: LanEngineConfigSchema.default({
    enabled: false,
    mode: 'disabled',
    endpointUrl: null,
    clientCertPath: null,
    clientKeyPath: null,
    caCertPath: null,
    rejectPlaintext: true,
  }),
  roleSlots: z.array(RoleSlotSettingsSchema),
});
export type AppSettingsSnapshot = z.infer<typeof AppSettingsSnapshotSchema>;

// ============================================================================
// Pedagogical Study Turn Contracts (Alvar, Strict Socratic, LHTL Heuristics)
// ============================================================================

export const StudyModeSchema = z.enum([
  'alvar_learn',
  'socratic_exam',
  'review_strengthen',
  'riddled_write',
]);
export type StudyMode = z.infer<typeof StudyModeSchema>;

export const StudyTurnResponseSchema = z.object({
  sessionId: z.string(),
  mode: StudyModeSchema,
  tierUsed: z.enum([
    'primary_cloud',
    'secondary_cheap_api',
    'opt_in_local_llm',
    'zero_ai_offline',
  ]),
  verdict: z.enum(['pass', 'partial', 'miss', 'parked', 'info']),
  feedbackMd: z.string(),
  nextQuestion: z.string().nullable(),
  hintGiven: z.boolean(),
  highConfidenceMisconception: z.boolean(),
  einstellungTriggered: z.boolean(),
  sleepGateHeld: z.boolean(),
  knowledgeCollapseProtected: z.boolean(),
  devilsAdvocateChallenge: z.boolean(),
  consecutiveMisses: z.number().int().nonnegative(),
  metaphorBreakdown: MetaphorBreakdownSchema.nullable().optional(),
  citations: z
    .array(
      z.object({
        sourceId: z.string(),
        locator: z.string(),
        excerpt: z.string(),
      }),
    )
    .default([]),
});
export type StudyTurnResponse = z.infer<typeof StudyTurnResponseSchema>;
