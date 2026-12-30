import { z } from 'zod';

// ============================================================================
// Wave 2 Contracts — Milestones, Verbal Praise, Delayed Exam, Completed Courses,
// KG Implicit Reinforcement, Per-Vertical DKT, TTM Authoring, Syllabus Import,
// Lesson Visual Overlays, Course Files, Learning Patterns, Cognitive/IQ Profile
// ============================================================================

export const QuestionFormatSchema = z.enum(['mcq_primary', 'mixed']);
export type QuestionFormat = z.infer<typeof QuestionFormatSchema>;

export const RetrievalModeSchema = z.enum([
  'standard',
  'elaborated_why_apply',
  'delayed_unassisted_exam',
  'maintenance_exam',
  'point_identify_3d',
  'curve_match',
]);
export type RetrievalMode = z.infer<typeof RetrievalModeSchema>;

// --- #5 Weekly Milestones & Specific Verbal Praise ---
export const WeeklyMilestoneRecordSchema = z.object({
  id: z.string(),
  courseId: z.string().nullable(),
  weekStartIso: z.string(),
  targetReviews: z.number().int().positive(),
  targetSessions: z.number().int().positive(),
  targetConcepts: z.number().int().nonnegative(),
  notes: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WeeklyMilestoneRecord = z.infer<typeof WeeklyMilestoneRecordSchema>;

export const WeeklyMilestoneProgressSchema = z.object({
  milestoneId: z.string().nullable(),
  courseId: z.string().nullable(),
  weekStartIso: z.string(),
  weekEndIso: z.string(),
  targetReviews: z.number().int().positive(),
  targetSessions: z.number().int().positive(),
  targetConcepts: z.number().int().nonnegative(),
  completedReviews: z.number().int().nonnegative(),
  completedSessions: z.number().int().nonnegative(),
  masteredConcepts: z.number().int().nonnegative(),
  reviewPct: z.number().min(0).max(100),
  sessionPct: z.number().min(0).max(100),
  conceptPct: z.number().min(0).max(100),
  overallPct: z.number().min(0).max(100),
  isMet: z.boolean(),
  notes: z.string().nullable(),
  hasExplicitContract: z.boolean(),
});
export type WeeklyMilestoneProgress = z.infer<typeof WeeklyMilestoneProgressSchema>;

export const SpecificSessionPraiseSchema = z.object({
  headline: z.string(),
  specificWins: z.array(z.string()),
  repairedConcepts: z.array(z.string()),
  nextFocus: z.string().nullable(),
});
export type SpecificSessionPraise = z.infer<typeof SpecificSessionPraiseSchema>;

// --- #15 Delayed Unassisted Exam ---
export const DelayedAccuracyBucketSchema = z.object({
  totalAttempts: z.number().int().nonnegative(),
  correctCount: z.number().int().nonnegative(),
  accuracyPct: z.number().min(0).max(100),
});

export const DelayedUnassistedAccuracySchema = z.object({
  totalAttempts: z.number().int().nonnegative(),
  correctCount: z.number().int().nonnegative(),
  accuracyPct: z.number().min(0).max(100),
  byHorizon: z.object({
    week1: DelayedAccuracyBucketSchema,
    month1: DelayedAccuracyBucketSchema,
    month6: DelayedAccuracyBucketSchema,
  }),
});
export type DelayedUnassistedAccuracy = z.infer<typeof DelayedUnassistedAccuracySchema>;

// --- #16 Completed Courses & Maintenance Exam ---
export const FadingConceptStatusSchema = z.object({
  conceptId: z.string(),
  title: z.string(),
  retrievability: z.number(),
  lastReinforcedAt: z.string().nullable(),
  implicitCreditCount: z.number().int().nonnegative(),
});

export const CompletedCourseStatusSchema = z.object({
  courseId: z.string(),
  slug: z.string(),
  title: z.string(),
  domain: z.string(),
  completedAt: z.string(),
  totalConcepts: z.number().int().nonnegative(),
  fadingConceptsCount: z.number().int().nonnegative(),
  fadingConcepts: z.array(FadingConceptStatusSchema),
  needsMaintenance: z.boolean(),
  averageRetrievability: z.number(),
});

export const CompletedCoursesStatusSchema = z.object({
  completedCourses: z.array(CompletedCourseStatusSchema),
  courses: z.array(CompletedCourseStatusSchema),
  totalCompletedCourses: z.number().int().nonnegative(),
  totalFadingConcepts: z.number().int().nonnegative(),
});
export type CompletedCoursesStatus = z.infer<typeof CompletedCoursesStatusSchema>;

export const MaintenanceExamQueueItemSchema = z.object({
  cardId: z.string().nullable(),
  conceptId: z.string(),
  conceptTitle: z.string(),
  questionId: z.string().nullable(),
  propositionId: z.string().nullable(),
  cardType: z.string().nullable(),
  state: z.number().nullable(),
  dueAt: z.string().nullable(),
  stability: z.number().nullable(),
  reps: z.number().nullable(),
  lapses: z.number().nullable(),
  retrievability: z.number(),
  conceptRetrievability: z.number(),
  stem: z.string(),
  options: z.array(z.string()).nullable(),
  correctAnswer: z.string(),
  explanation: z.string(),
});
export type MaintenanceExamQueueItem = z.infer<typeof MaintenanceExamQueueItemSchema>;

// --- #17 Per-Vertical DKT ---
export const TrainVerticalDktResultSchema = z.object({
  vertical: z.string(),
  conceptCount: z.number().int().nonnegative(),
  trainedSamples: z.number().int().nonnegative(),
  initialLoss: z.number(),
  finalLoss: z.number(),
  trainAuc: z.number().nullable(),
  validationAuc: z.number().nullable(),
  modelVersion: z.number().int().nonnegative(),
  persisted: z.boolean(),
});

export const ConceptMasteryPredictionSchema = z.object({
  conceptId: z.string(),
  title: z.string(),
  dktMasteryProb: z.number(),
  fsrsRetrievability: z.number().nullable(),
  combinedRisk: z.number(),
  isUntested: z.boolean(),
  reviewCount: z.number().int().nonnegative(),
  weakPrerequisites: z.array(z.string()),
  predictedFading: z.boolean(),
});

export const PredictVerticalMasteryResultSchema = z.object({
  vertical: z.string(),
  modelSource: z.enum(['persisted', 'on_the_fly', 'graph_prior_fallback']),
  modelVersion: z.number().int().nullable(),
  trainedSamples: z.number().int().nonnegative(),
  validationAuc: z.number().nullable(),
  predictions: z.array(ConceptMasteryPredictionSchema),
});

export const CrossConceptRecommendationSchema = ConceptMasteryPredictionSchema.extend({
  reason: z.enum([
    'untested_weak_prerequisites',
    'dkt_fading',
    'fsrs_fading',
    'low_mastery',
  ]),
  weakPrerequisiteTitles: z.array(z.string()),
});

export const CrossConceptRecommendationsResultSchema = z.object({
  vertical: z.string(),
  modelSource: z.enum(['persisted', 'on_the_fly', 'graph_prior_fallback']),
  recommendations: z.array(CrossConceptRecommendationSchema),
});

// --- New #8 Non-Destructive Lesson Visual Overlays ---
export const LessonVisualKindSchema = z.enum([
  'diagram',
  'interactive_schema',
  'layered_svg',
  'step_diagram',
  'explainer_clip',
  'three_cad',
]);

export const LessonVisualLayoutAlignSchema = z.enum(['center', 'right_sticky']);

export const LessonVisualOverlaySchema = z.object({
  id: z.string(),
  courseId: z.string(),
  lessonId: z.string(),
  anchorParagraphHash: z.string(),
  anchorQuote: z.string(),
  visualKind: LessonVisualKindSchema,
  title: z.string(),
  payloadJson: z.string(),
  layoutAlign: LessonVisualLayoutAlignSchema,
  userConfirmed: z.literal(true),
  estimatedUsd: z.number().nonnegative(),
  createdAt: z.string(),
  deletedAt: z.string().nullable(),
});
export type LessonVisualOverlay = z.infer<typeof LessonVisualOverlaySchema>;

// --- New #5 Course Files ---
export const CourseFileCategorySchema = z.enum([
  'pdf',
  'image',
  'slides',
  'notes',
  'model_3d',
  'other',
]);

export const CourseFileEntrySchema = z.object({
  relativePath: z.string(),
  fileName: z.string(),
  extension: z.string(),
  category: CourseFileCategorySchema,
  sizeBytes: z.number().int().nonnegative(),
  modifiedAt: z.string(),
  sha256: z.string(),
  indexedSourceId: z.string().nullable(),
});
export type CourseFileEntry = z.infer<typeof CourseFileEntrySchema>;

// --- New #9 Learning Patterns ---
export const LearningPatternsReportSchema = z.object({
  overview: z.object({
    totalReviews: z.number().int().nonnegative(),
    uniqueConceptsReviewed: z.number().int().nonnegative(),
    overallAccuracyPct: z.number(),
    meanResponseMs: z.number(),
    medianStabilityDays: z.number(),
    activeSessionsCount: z.number().int().nonnegative(),
    totalStudyMinutes: z.number(),
  }),
  fsrsStabilityDistribution: z.array(
    z.object({
      bucket: z.string(),
      minDays: z.number(),
      maxDays: z.number().nullable(),
      cardCount: z.number().int().nonnegative(),
      averageRetrievability: z.number(),
    }),
  ),
  errorBreakdown: z.object({
    totalMisses: z.number().int().nonnegative(),
    highConfidenceMisses: z.number().int().nonnegative(),
    repeatLapseConcepts: z.array(
      z.object({
        conceptId: z.string(),
        title: z.string(),
        lapses: z.number().int().nonnegative(),
        accuracyPct: z.number(),
      }),
    ),
    byQuestionKind: z.array(
      z.object({
        kind: z.string(),
        attempts: z.number().int().nonnegative(),
        accuracyPct: z.number(),
      }),
    ),
  }),
  confidenceCalibration: z.object({
    totalSamples: z.number().int().nonnegative(),
    meanPredictedPct: z.number(),
    meanActualPct: z.number(),
    biasPct: z.number(),
    buckets: z.array(
      z.object({
        label: z.string(),
        min: z.number(),
        max: z.number(),
        count: z.number().int().nonnegative(),
        meanPredictedPct: z.number(),
        meanActualPct: z.number(),
      }),
    ),
  }),
  modalityRoi: z.array(
    z.object({
      modality: z.string(),
      attempts: z.number().int().nonnegative(),
      accuracyPct: z.number(),
      avgStabilityGainDays: z.number(),
      avgResponseMs: z.number(),
      roiScore: z.number(),
    }),
  ),
  timeOfDayRetention: z.array(
    z.object({
      bucket: z.string(),
      label: z.string(),
      attempts: z.number().int().nonnegative(),
      accuracyPct: z.number(),
      avgResponseMs: z.number(),
    }),
  ),
  peakStudyBucket: z.string().nullable(),
  domainBreakdown: z.array(
    z.object({
      domain: z.string(),
      conceptsCount: z.number().int().nonnegative(),
      avgMastery: z.number(),
      accuracyPct: z.number(),
      avgStabilityDays: z.number(),
    }),
  ),
  actionableInsights: z.array(z.string()),
});
export type LearningPatternsReport = z.infer<typeof LearningPatternsReportSchema>;

export const LearnerProfileSummarySchema = z.object({
  recommendedChunkSize: z.number().int().positive(),
  preferredEntryModality: z.string(),
  weakDomains: z.array(z.string()),
  weakModalities: z.array(z.string()),
  calibrationTendency: z.enum([
    'overconfident',
    'underconfident',
    'calibrated',
    'insufficient_data',
  ]),
  peakStudyWindow: z.string().nullable(),
  observedReviewCount: z.number().int().nonnegative(),
  generatedAt: z.string(),
});
export type LearnerProfileSummary = z.infer<typeof LearnerProfileSummarySchema>;

// --- New #10 Cognitive / IQ Profile ---
export const PsychometricIndicesSchema = z.object({
  fsiq: z.number().min(40).max(165).optional(),
  vci: z.number().min(40).max(165).optional(),
  fri: z.number().min(40).max(165).optional(),
  pri: z.number().min(40).max(165).optional(),
  vsi: z.number().min(40).max(165).optional(),
  wmi: z.number().min(40).max(165).optional(),
  psi: z.number().min(40).max(165).optional(),
});

export const CognitiveProfileDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  sourceInstrument: z.string(),
  evaluatedAt: z.string().optional(),
  importedAt: z.string(),
  indices: PsychometricIndicesSchema,
  subtests: z.record(z.string(), z.number()),
  asymmetries: z.array(z.string()),
  clinicalNotes: z.string().optional(),
  ignoredVarkWarning: z.boolean(),
});
export type CognitiveProfileDocument = z.infer<typeof CognitiveProfileDocumentSchema>;

export const AdaptiveLearningProfileSchema = z.object({
  priorWeight: z.number().min(0).max(1),
  observedWeight: z.number().min(0).max(1),
  observedReviews: z.number().int().nonnegative(),
  maxNovelElementsPerChunk: z.number().int().min(1).max(10),
  workedExampleStepGranularity: z.enum(['fine', 'standard', 'compact']),
  hintDelaySeconds: z.number().nonnegative(),
  suppressSpeedPenalties: z.boolean(),
  entryModalityRamp: z.enum([
    'concrete_visual_first',
    'verbal_definition_first',
    'dual_coding_balanced',
  ]),
  rationale: z.array(z.string()),
  varkRejected: z.literal(true),
});
export type AdaptiveLearningProfile = z.infer<typeof AdaptiveLearningProfileSchema>;

// --- #20b Syllabus CSV ---
export const SyllabusEntrySchema = z.object({
  week: z.string(),
  date: z.string().nullable(),
  topic: z.string(),
  subtopics: z.array(z.string()),
  examWeight: z.number(),
  hoursEstimate: z.number(),
  readingRef: z.string().nullable(),
  notes: z.string().nullable(),
});
export type SyllabusEntry = z.infer<typeof SyllabusEntrySchema>;
