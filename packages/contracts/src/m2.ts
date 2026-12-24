import { z } from 'zod';

// ============================================================================
// M1.1 / M2 / M3 Contracts — Vertex AI, Live Voice, Presentation Defense,
// Phone-over-Paper, 3D/Blender, Two-Tier Code Lab, Film Director, LAN, Registry
// ============================================================================

export const VertexAuthModeSchema = z.enum(['express_api_key', 'adc_json']);
export type VertexAuthMode = z.infer<typeof VertexAuthModeSchema>;

// --- Metaphor Breakdown (M2 Cognitive Heuristic) ---
export const MetaphorBreakdownSchema = z.object({
  analogy: z.string().min(1),
  mapsTo: z.string().min(1),
  breaksDownWhere: z.string().min(1),
});
export type MetaphorBreakdown = z.infer<typeof MetaphorBreakdownSchema>;

// --- Live Multimodal Voice Tutor (Gemini Live Duplex 1) ---
export const LiveVoiceTurnSchema = z.object({
  id: z.string(),
  role: z.enum(['learner', 'tutor']),
  transcript: z.string(),
  timestamp: z.string(),
  metaphorBreakdown: MetaphorBreakdownSchema.nullable().optional(),
});
export type LiveVoiceTurn = z.infer<typeof LiveVoiceTurnSchema>;

export const LiveVoiceSessionStateSchema = z.object({
  sessionId: z.string(),
  courseId: z.string().nullable(),
  conceptId: z.string().nullable(),
  status: z.enum(['active', 'ended', 'auto_disconnected_silence', 'budget_capped']),
  startedAt: z.string(),
  lastSpeechAt: z.string(),
  elapsedSeconds: z.number().nonnegative(),
  silenceSeconds: z.number().nonnegative(),
  maxSilenceSeconds: z.number().int().positive().default(600),
  estimatedCents: z.number().nonnegative(),
  spentMtdUsd: z.number().nonnegative(),
  monthlyCapUsd: z.number().positive(),
  heartbeatCount: z.number().int().nonnegative(),
  autoDisconnectedReason: z.string().nullable(),
  turns: z.array(LiveVoiceTurnSchema),
});
export type LiveVoiceSessionState = z.infer<typeof LiveVoiceSessionStateSchema>;

// --- Presentation / Feynman Defense Mode ---
export const PresentationDefenseStateSchema = z.object({
  sessionId: z.string(),
  courseId: z.string(),
  lessonUuid: z.string().nullable(),
  visualizerId: z.string().nullable(),
  labelsStripped: z.boolean(),
  phase: z.enum(['presenting', 'socratic_qa', 'completed']),
  rubricPoints: z.array(z.string()),
  coveredPoints: z.array(z.string()),
  missingPoints: z.array(z.string()),
  learnerPresentation: z.string(),
  currentQuestion: z.string().nullable(),
  qaTurns: z.array(
    z.object({
      question: z.string(),
      answer: z.string().nullable(),
      verdict: z.enum(['pass', 'partial', 'miss']).nullable(),
      feedback: z.string().nullable(),
    }),
  ),
  scorePercent: z.number().min(0).max(100),
});
export type PresentationDefenseState = z.infer<typeof PresentationDefenseStateSchema>;

// --- Post-Session Graph Extractor (Verbatim Unprompted Recall Required) ---
export const ExtractedMasteryProposalSchema = z.object({
  proposalId: z.string(),
  sessionId: z.string(),
  conceptId: z.string(),
  conceptTitle: z.string(),
  propositionId: z.string().nullable(),
  proposedMasteryLevel: z.number().int().min(0).max(5),
  verbatimQuote: z.string().min(1),
  rationale: z.string(),
  status: z.enum(['awaiting_user_approval', 'approved', 'rejected']),
  createdAt: z.string(),
});
export type ExtractedMasteryProposal = z.infer<typeof ExtractedMasteryProposalSchema>;

// --- Phone-over-Paper Bridge (Carbon #6) ---
export const PaperSnapshotSchema = z.object({
  id: z.string(),
  capturedAt: z.string(),
  source: z.enum(['continuity_camera', 'lan_qr_http', 'lan_webrtc']),
  mimeType: z.string(),
  bytesBase64: z.string(),
  label: z.string().nullable().optional(),
});
export type PaperSnapshot = z.infer<typeof PaperSnapshotSchema>;

export const PaperBridgeStatusSchema = z.object({
  running: z.boolean(),
  port: z.number().int().nonnegative().nullable(),
  lanHttpUrl: z.string().nullable(),
  lanHttpsUrl: z.string().nullable(),
  caCertUrl: z.string().nullable(),
  qrPayload: z.string().nullable(),
  continuityCameraSupported: z.boolean(),
  capturedCount: z.number().int().nonnegative(),
});
export type PaperBridgeStatus = z.infer<typeof PaperBridgeStatusSchema>;

// --- Two-Tier Interactive Code Lab (Tier 1 WASM + Tier 2 Opt-In Native PTY Shell) ---
export const CodeLanguageSchema = z.enum(['python', 'c', 'cpp', 'sql', 'javascript']);
export type CodeLanguage = z.infer<typeof CodeLanguageSchema>;

export const CodeTestCaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: z.string().default(''),
  expectedStdout: z.string(),
  hidden: z.boolean().default(false),
});
export type CodeTestCase = z.infer<typeof CodeTestCaseSchema>;

export const CodeRunResultSchema = z.object({
  language: CodeLanguageSchema,
  runtime: z.enum(['pyodide_wasm', 'clang_wasm', 'sql_wasm', 'js_worker', 'offline_eval', 'native_pty']),
  ok: z.boolean(),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().nonnegative(),
  timedOut: z.boolean().default(false),
  predictionMatched: z.boolean().nullable().optional(),
  testResults: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        passed: z.boolean(),
        expected: z.string(),
        actual: z.string(),
      }),
    )
    .default([]),
  socraticHint: z.string().nullable().optional(),
});
export type CodeRunResult = z.infer<typeof CodeRunResultSchema>;

export const ShellPolicySchema = z.object({
  optInEnabled: z.boolean(),
  autoExecuteImportedCourses: z.literal(false),
  workspaceRoot: z.string(),
  allowedCommandsPreview: z.array(z.string()),
});
export type ShellPolicy = z.infer<typeof ShellPolicySchema>;

export const ShellExecResultSchema = z.object({
  courseId: z.string(),
  cwd: z.string(),
  command: z.string(),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number().nonnegative(),
  timedOut: z.boolean(),
});
export type ShellExecResult = z.infer<typeof ShellExecResultSchema>;

// --- 3D / CAD / Blender Asset Pipeline ---
export const BlenderAssetSpecSchema = z.object({
  assetId: z.string().min(1),
  title: z.string().min(1),
  domain: z.enum(['anatomy', 'cad_engineering', 'physics', 'chemistry', 'general']),
  sourceProvenance: z.enum(['verified_open_atlas', 'user_cad_import', 'procedural_blender']),
  sourceCitationId: z.string().nullable().default(null),
  baseMeshPath: z.string().nullable().default(null),
  outputGlbRelativePath: z.string().min(1),
  parts: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      colorHex: z.string().default('#c84b4b'),
      description: z.string().default(''),
    }),
  ),
  cutawayEnabled: z.boolean().default(true),
  animationPreset: z.enum(['none', 'cardiac_cycle', 'exploded_assembly', 'orbit_flow']).default('none'),
});
export type BlenderAssetSpec = z.infer<typeof BlenderAssetSpecSchema>;

// --- AI Film Director (packages/media-director) ---
export const FilmStylePresetSchema = z.enum([
  'vox_editorial',
  '3blue1brown',
  'medical_atlas',
]);
export type FilmStylePreset = z.infer<typeof FilmStylePresetSchema>;

export const StoryboardLayerKindSchema = z.enum([
  'layered-svg-walkthrough',
  'png-25d-parallax',
  'manim-math',
  'threejs-flythrough',
  'vox-map',
  'cinematic-hook',
]);
export type StoryboardLayerKind = z.infer<typeof StoryboardLayerKindSchema>;

export const StoryboardBeatSchema = z.object({
  beatId: z.string(),
  title: z.string(),
  durationSec: z.number().positive(),
  layerKind: StoryboardLayerKindSchema,
  narration: z.string(),
  visualDirective: z.string(),
  pauseForCheck: z.boolean().default(false),
  citationSourceId: z.string().nullable().optional(),
  estimatedCostUsd: z.number().nonnegative().default(0),
});
export type StoryboardBeat = z.infer<typeof StoryboardBeatSchema>;

export const PostVideoGateQuestionSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  options: z.array(z.string()).min(2),
  correctIndex: z.number().int().nonnegative(),
  explanation: z.string(),
});
export type PostVideoGateQuestion = z.infer<typeof PostVideoGateQuestionSchema>;

export const FilmStoryboardSchema = z.object({
  storyboardId: z.string(),
  courseId: z.string(),
  lessonUuid: z.string().nullable().optional(),
  title: z.string(),
  stylePreset: FilmStylePresetSchema.default('vox_editorial'),
  totalDurationSec: z.number().positive(),
  beats: z.array(StoryboardBeatSchema).min(1),
  verificationGate: z.array(PostVideoGateQuestionSchema).min(3),
  estimatedCloudCostUsd: z.number().nonnegative().default(0),
  requiresCostConfirmation: z.boolean().default(false),
});
export type FilmStoryboard = z.infer<typeof FilmStoryboardSchema>;

export const PostVideoGateResultSchema = z.object({
  storyboardId: z.string(),
  passed: z.boolean(),
  correctCount: z.number().int().nonnegative(),
  totalQuestions: z.number().int().positive(),
  masteryUnlocked: z.boolean(),
  feedback: z.array(
    z.object({
      questionId: z.string(),
      correct: z.boolean(),
      explanation: z.string(),
    }),
  ),
});
export type PostVideoGateResult = z.infer<typeof PostVideoGateResultSchema>;

// --- Cross-Edition PDF Calibration ---
export const PdfCalibrationResultSchema = z.object({
  courseId: z.string(),
  editionLabel: z.string(),
  medianPageOffset: z.number().int(),
  matchedAnchors: z.number().int().nonnegative(),
  totalAnchors: z.number().int().nonnegative(),
  confidence: z.number().min(0).max(1),
  anchorRemap: z.array(
    z.object({
      sourceId: z.string(),
      originalPage: z.number().int(),
      calibratedPage: z.number().int(),
      matchScore: z.number().min(0).max(1),
    }),
  ),
});
export type PdfCalibrationResult = z.infer<typeof PdfCalibrationResultSchema>;

// --- mTLS / Tailscale LAN Engine Config ---
export const LanEngineConfigSchema = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(['disabled', 'tailscale', 'mtls']).default('disabled'),
  endpointUrl: z.string().nullable().default(null),
  clientCertPath: z.string().nullable().default(null),
  clientKeyPath: z.string().nullable().default(null),
  caCertPath: z.string().nullable().default(null),
  rejectPlaintext: z.literal(true).default(true),
});
export type LanEngineConfig = z.infer<typeof LanEngineConfigSchema>;

// --- M3 Community Course Sharing Registry ---
export const RegistryCourseEntrySchema = z.object({
  slug: z.string(),
  title: z.string(),
  domain: z.string(),
  contentVersion: z.string(),
  licence: z.string(),
  authors: z.array(z.string()),
  gitUrl: z.string(),
  sha256: z.string(),
  summary: z.string(),
  localPath: z.string().nullable().optional(),
});
export type RegistryCourseEntry = z.infer<typeof RegistryCourseEntrySchema>;

export const RegistryLintReportSchema = z.object({
  passed: z.boolean(),
  violations: z.array(z.string()),
  checkedFiles: z.number().int().nonnegative(),
});
export type RegistryLintReport = z.infer<typeof RegistryLintReportSchema>;
