// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdaptiveLearningProfile,
  CompletedCoursesStatus,
  CoreRpcMethod,
  CourseCardSummary,
  LearningPatternsReport,
  WeeklyMilestoneProgress,
} from '@socrates/contracts';
import { DashboardShell } from '../src/renderer/src/components/DashboardShell';
import { CompletedCoursesView } from '../src/renderer/src/components/CompletedCoursesView';
import { LearningPatternsView } from '../src/renderer/src/components/LearningPatternsView';
import { CourseFilesTab } from '../src/renderer/src/components/CourseFilesTab';
import { CourseAuthoringModal } from '../src/renderer/src/components/CourseAuthoringModal';
import type { CoreRpcClientLike } from '../src/renderer/src/lib/core-client';

const SAMPLE_COURSE: CourseCardSummary = {
  id: 'course-mir-cardio',
  slug: 'mir-cardiology',
  title: 'MIR Cardiology — Starter Pack',
  domain: 'Medicine',
  contentVersion: '1.0.0',
  conceptCount: 6,
  masteredConceptCount: 2,
  dueCardCount: 4,
  totalCardCount: 10,
  defaultQuestionFormat: 'mcq_primary',
  updatedAt: '2026-12-17T00:00:00.000Z',
};

const MILESTONE_PROGRESS: WeeklyMilestoneProgress = {
  milestoneId: 'ms-1',
  courseId: null,
  weekStartIso: '2026-12-14',
  weekEndIso: '2026-12-21',
  targetReviews: 100,
  targetSessions: 5,
  targetConcepts: 5,
  completedReviews: 25,
  completedSessions: 2,
  masteredConcepts: 1,
  reviewPct: 25,
  sessionPct: 40,
  conceptPct: 20,
  overallPct: 28.33,
  isMet: false,
  notes: null,
  hasExplicitContract: true,
};

const COMPLETED_STATUS: CompletedCoursesStatus = {
  completedCourses: [
    {
      courseId: 'course-mir-cardio',
      slug: 'mir-cardiology',
      title: 'MIR Cardiology — Completed',
      domain: 'Medicine',
      completedAt: '2026-12-01T10:00:00.000Z',
      totalConcepts: 12,
      fadingConceptsCount: 2,
      fadingConcepts: [
        {
          conceptId: 'concept-1',
          title: 'Preload Mechanics',
          retrievability: 0.58,
          lastReinforcedAt: '2026-11-20T00:00:00.000Z',
          implicitCreditCount: 2,
        },
        {
          conceptId: 'concept-2',
          title: 'Frank-Starling Law',
          retrievability: 0.64,
          lastReinforcedAt: null,
          implicitCreditCount: 0,
        },
      ],
      needsMaintenance: true,
      averageRetrievability: 0.72,
    },
  ],
  courses: [],
  totalCompletedCourses: 1,
  totalFadingConcepts: 2,
};
COMPLETED_STATUS.courses = COMPLETED_STATUS.completedCourses;

const ADAPTIVE_DEFAULT: AdaptiveLearningProfile = {
  priorWeight: 0.5,
  observedWeight: 0.5,
  observedReviews: 4,
  maxNovelElementsPerChunk: 4,
  workedExampleStepGranularity: 'standard',
  hintDelaySeconds: 15,
  suppressSpeedPenalties: false,
  entryModalityRamp: 'dual_coding_balanced',
  rationale: ['Balanced default profile.'],
  varkRejected: true,
};

const LEARNING_PATTERNS: LearningPatternsReport = {
  overview: {
    totalReviews: 120,
    uniqueConceptsReviewed: 18,
    overallAccuracyPct: 84,
    meanResponseMs: 4200,
    medianStabilityDays: 6.5,
    activeSessionsCount: 9,
    totalStudyMinutes: 95,
  },
  fsrsStabilityDistribution: [
    { bucket: '<1d', minDays: 0, maxDays: 1, cardCount: 4, averageRetrievability: 0.69 },
    { bucket: '1-7d', minDays: 1, maxDays: 7, cardCount: 10, averageRetrievability: 0.82 },
    { bucket: '7-30d', minDays: 7, maxDays: 30, cardCount: 6, averageRetrievability: 0.9 },
    { bucket: '30-90d', minDays: 30, maxDays: 90, cardCount: 2, averageRetrievability: 0.94 },
    { bucket: '>90d', minDays: 90, maxDays: null, cardCount: 1, averageRetrievability: 0.97 },
  ],
  errorBreakdown: {
    totalMisses: 19,
    highConfidenceMisses: 5,
    repeatLapseConcepts: [
      { conceptId: 'concept-1', title: 'Preload Mechanics', lapses: 4, accuracyPct: 61 },
    ],
    byQuestionKind: [{ kind: 'mcq', attempts: 90, accuracyPct: 86 }],
  },
  confidenceCalibration: {
    totalSamples: 120,
    meanPredictedPct: 82,
    meanActualPct: 74,
    biasPct: 8,
    buckets: [
      {
        label: '50-60%',
        min: 0.5,
        max: 0.6,
        count: 10,
        meanPredictedPct: 55,
        meanActualPct: 50,
      },
      {
        label: '80-90%',
        min: 0.8,
        max: 0.9,
        count: 30,
        meanPredictedPct: 85,
        meanActualPct: 74,
      },
    ],
  },
  modalityRoi: [
    {
      modality: 'mcq',
      attempts: 80,
      accuracyPct: 86,
      avgStabilityGainDays: 3.2,
      avgResponseMs: 4100,
      roiScore: 1.42,
    },
  ],
  timeOfDayRetention: [
    { bucket: 'morning', label: 'Morning (6-12)', attempts: 40, accuracyPct: 91, avgResponseMs: 3900 },
    { bucket: 'afternoon', label: 'Afternoon (12-18)', attempts: 30, accuracyPct: 84, avgResponseMs: 4200 },
    { bucket: 'evening', label: 'Evening (18-24)', attempts: 30, accuracyPct: 79, avgResponseMs: 4400 },
    { bucket: 'night', label: 'Night (0-6)', attempts: 20, accuracyPct: 74, avgResponseMs: 4600 },
    { bucket: 'early_morning', label: 'Early (5-8)', attempts: 0, accuracyPct: 0, avgResponseMs: 0 },
    { bucket: 'late_evening', label: 'Late (22-2)', attempts: 0, accuracyPct: 0, avgResponseMs: 0 },
  ],
  peakStudyBucket: 'morning',
  domainBreakdown: [
    { domain: 'Medicine', conceptsCount: 18, avgMastery: 3.4, accuracyPct: 84, avgStabilityDays: 6.5 },
  ],
  actionableInsights: ['Keep reviewing in the morning — retention peaks at 91%.'],
};

afterEach(() => {
  cleanup();
});

describe('Wave 2 dashboard tabs, milestones, completed courses, patterns, files & authoring', () => {
  it('DashboardShell shows Weekly Milestone Contract (no If-Then Plan box), fading pill, inline milestone editing, and opens all new tabs', async () => {
    const callSpy = vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
      if (method === 'courses.getCompletedStatus') return COMPLETED_STATUS;
      if (method === 'milestones.getProgress') return MILESTONE_PROGRESS;
      if (method === 'milestones.upsert') {
        const p = params as { targetReviews: number; targetSessions: number; targetConcepts: number; notes: string | null };
        return {
          id: 'ms-1',
          courseId: null,
          weekStartIso: '2026-12-14',
          targetReviews: p.targetReviews,
          targetSessions: p.targetSessions,
          targetConcepts: p.targetConcepts,
          notes: p.notes,
          createdAt: '2026-12-14T00:00:00.000Z',
          updatedAt: '2026-12-17T00:00:00.000Z',
        };
      }
      if (method === 'analytics.getLearningPatterns') return LEARNING_PATTERNS;
      if (method === 'cognitive.getProfile') {
        return { profile: null, adaptive: ADAPTIVE_DEFAULT };
      }
      if (method === 'courseFiles.list') return { files: [] };
      throw new Error(`Unexpected method: ${method}`);
    });

    const coreClient: CoreRpcClientLike = { call: callSpy as CoreRpcClientLike['call'] };

    const { container } = render(
      <DashboardShell
        coreClient={coreClient}
        initialCourses={[SAMPLE_COURSE]}
        initialTotalDueCards={4}
        appliedMigrations={['0001_init.sql']}
        enginePid={4242}
        vaultStatus={null}
        onVaultStatusChange={vi.fn()}
      />,
    );

    expect(screen.getByText('Weekly Milestone Contract')).toBeTruthy();
    expect(container.textContent).not.toMatch(/If-Then Plan/i);

    await waitFor(() => {
      expect(screen.getByText('25 / 100')).toBeTruthy();
      expect(screen.getByText('2 / 5')).toBeTruthy();
      expect(screen.getByText('28.3%')).toBeTruthy();
    });

    // Quiet fading pill only when totalFadingConcepts > 0
    const completedBtn = await screen.findByRole('button', {
      name: 'Completed · 2 fading',
    });
    expect(completedBtn).toBeTruthy();

    // Edit Target inline form calls milestones.upsert
    fireEvent.click(screen.getByRole('button', { name: 'Edit Target' }));
    fireEvent.change(screen.getByLabelText('Target Reviews'), { target: { value: '120' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Target' }));
    await waitFor(() => {
      expect(callSpy).toHaveBeenCalledWith(
        'milestones.upsert',
        expect.objectContaining({ targetReviews: 120, targetSessions: 5, targetConcepts: 5 }),
      );
    });

    // Open Completed tab
    fireEvent.click(screen.getByRole('button', { name: 'Completed · 2 fading' }));
    await screen.findByRole('heading', { name: 'Completed Courses' });

    // Open Learning Patterns tab
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Learning Patterns' }));
    await screen.findByRole('heading', { name: 'Learning Patterns' });

    // Open Course Files tab from the course card
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Course Files' }));
    await screen.findByRole('heading', { name: 'Course Files' });

    // Open Author Course modal
    fireEvent.click(screen.getByRole('button', { name: '+ Author Course' }));
    await screen.findByRole('dialog', { name: 'Course Authoring Studio' });
  });

  it('DashboardShell shows plain Completed when totalFadingConcepts is 0', async () => {
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'courses.getCompletedStatus') {
          return {
            completedCourses: [],
            courses: [],
            totalCompletedCourses: 0,
            totalFadingConcepts: 0,
          };
        }
        if (method === 'milestones.getProgress') return MILESTONE_PROGRESS;
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(
      <DashboardShell
        coreClient={coreClient}
        initialCourses={[SAMPLE_COURSE]}
        initialTotalDueCards={4}
        appliedMigrations={['0001_init.sql']}
        enginePid={4242}
        vaultStatus={null}
        onVaultStatusChange={vi.fn()}
      />,
    );

    const completedBtn = await screen.findByRole('button', { name: 'Completed' });
    expect(completedBtn).toBeTruthy();
    expect(screen.queryByRole('button', { name: /fading/i })).toBeNull();
  });

  it('CompletedCoursesView renders Theory + Maintenance Exam and runs an inline maintenance exam item', async () => {
    const onOpenTheory = vi.fn();
    let completed = true;
    const submitReviewSpy = vi.fn(async () => ({
      cardId: 'card-fading-1',
      newState: 2,
      newDueAt: '2026-12-24T00:00:00.000Z',
      newStability: 4.2,
      newDifficulty: 4.5,
      scheduledDays: 7,
      sleepGateHeld: false,
      knowledgeCollapseProtected: false,
    }));

    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
        if (method === 'courses.getCompletedStatus') {
          return completed
            ? COMPLETED_STATUS
            : {
                completedCourses: [],
                courses: [],
                totalCompletedCourses: 0,
                totalFadingConcepts: 0,
              };
        }
        if (method === 'courses.getMaintenanceExam') {
          return {
            courseId: (params as { courseId: string }).courseId,
            items: [
              {
                cardId: 'card-fading-1',
                conceptId: 'concept-1',
                conceptTitle: 'Preload Mechanics',
                questionId: 'q-1',
                propositionId: 'p-1',
                cardType: 'mcq',
                state: 2,
                dueAt: '2026-12-17T00:00:00.000Z',
                stability: 3,
                reps: 2,
                lapses: 1,
                retrievability: 0.58,
                conceptRetrievability: 0.58,
                stem: 'What is preload?',
                options: ['End-diastolic volume', 'Aortic pressure'],
                correctAnswer: 'End-diastolic volume',
                explanation: 'Preload is the end-diastolic stretch of the ventricle.',
              },
            ],
          };
        }
        if (method === 'fsrs.submitReview') return submitReviewSpy();
        if (method === 'courses.markCompleted') {
          completed = false;
          return { courseId: 'course-mir-cardio', completedAt: null };
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(
      <CompletedCoursesView coreClient={coreClient} onOpenTheory={onOpenTheory} />,
    );

    await screen.findByRole('heading', { name: 'MIR Cardiology — Completed' });
    expect(screen.getAllByText('72%').length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Knowledge-graph implicit reinforcement kept prerequisite concepts fresh/i),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Theory/i }));
    expect(onOpenTheory).toHaveBeenCalledWith('course-mir-cardio');

    fireEvent.click(screen.getByRole('button', { name: /Maintenance Exam/i }));
    await screen.findByText('What is preload?');

    fireEvent.click(screen.getByLabelText('End-diastolic volume'));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Answer' }));

    await waitFor(() => {
      expect(submitReviewSpy).toHaveBeenCalledTimes(1);
      expect(coreClient.call).toHaveBeenCalledWith(
        'fsrs.submitReview',
        expect.objectContaining({
          cardId: 'card-fading-1',
          wasCorrect: true,
          retrievalMode: 'maintenance_exam',
        }),
      );
    });
    expect(await screen.findByText(/Preload is the end-diastolic stretch/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Finish Exam' }));

    fireEvent.click(screen.getByRole('button', { name: /Reopen Course/i }));
    await waitFor(() => {
      expect(coreClient.call).toHaveBeenCalledWith('courses.markCompleted', {
        courseId: 'course-mir-cardio',
        completed: false,
      });
    });
  });

  it('LearningPatternsView renders charts, exports learner-profile-summary.json, trains DKT, and imports a WAIS IQ report with Bayesian weights & VARK rejection', async () => {
    const callSpy = vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
      if (method === 'analytics.getLearningPatterns') return LEARNING_PATTERNS;
      if (method === 'analytics.exportLearnerSummary') {
        return {
          summary: {
            recommendedChunkSize: 4,
            preferredEntryModality: 'dual_coding_balanced',
            weakDomains: [],
            weakModalities: [],
            calibrationTendency: 'overconfident',
            peakStudyWindow: 'morning',
            observedReviewCount: 120,
            generatedAt: '2026-12-17T00:00:00.000Z',
          },
          path: '/tmp/socrates-test/.socrates/private/learner-profile-summary.json',
        };
      }
      if (method === 'cognitive.getProfile') {
        return { profile: null, adaptive: ADAPTIVE_DEFAULT };
      }
      if (method === 'cognitive.importIqReport') {
        const p = params as { rawText?: string };
        expect(p.rawText).toContain('WAIS-IV');
        return {
          profile: {
            schemaVersion: 1,
            sourceInstrument: 'WAIS-IV',
            evaluatedAt: '2026-11-01',
            importedAt: '2026-12-17T00:00:00.000Z',
            indices: { fsiq: 128, vci: 132, fri: 118, wmi: 112, psi: 105 },
            subtests: { similarities: 14 },
            asymmetries: ['VCI exceeds PSI by 27 points'],
            ignoredVarkWarning: true,
          },
          adaptive: {
            priorWeight: 0.85,
            observedWeight: 0.15,
            observedReviews: 4,
            maxNovelElementsPerChunk: 3,
            workedExampleStepGranularity: 'fine',
            hintDelaySeconds: 12,
            suppressSpeedPenalties: true,
            entryModalityRamp: 'dual_coding_balanced',
            rationale: ['High VCI favors worked-example elaboration.'],
            varkRejected: true as const,
          },
          path: '/tmp/socrates/private/cognitive_profile.json',
        };
      }
      if (method === 'cognitive.deleteProfile') return { deleted: true };
      if (method === 'dkt.trainVertical') {
        return {
          vertical: 'medicine',
          conceptCount: 12,
          trainedSamples: 40,
          initialLoss: 0.68,
          finalLoss: 0.31,
          trainAuc: 0.86,
          validationAuc: 0.82,
          modelVersion: 2,
          persisted: true,
        };
      }
      if (method === 'dkt.getRecommendations') {
        return {
          vertical: 'medicine',
          modelSource: 'persisted',
          recommendations: [
            {
              conceptId: 'concept-1',
              title: 'Frank-Starling Mechanism',
              dktMasteryProb: 0.18,
              fsrsRetrievability: 0.24,
              combinedRisk: 0.82,
              isUntested: false,
              reviewCount: 3,
              weakPrerequisites: ['prereq-1'],
              predictedFading: true,
              reason: 'dkt_fading',
              weakPrerequisiteTitles: ['Preload Mechanics'],
            },
          ],
        };
      }
      throw new Error(`Unexpected method: ${method}`);
    });
    const coreClient: CoreRpcClientLike = { call: callSpy as CoreRpcClientLike['call'] };

    render(<LearningPatternsView coreClient={coreClient} courses={[SAMPLE_COURSE]} />);

    await screen.findByText('120');
    expect(screen.getByText('FSRS Stability Distribution')).toBeTruthy();
    expect(screen.getByText('Confidence Calibration Curve')).toBeTruthy();
    expect(screen.getByText('Modality ROI')).toBeTruthy();
    expect(screen.getByText('Time-of-Day Retention')).toBeTruthy();
    expect(screen.getByText('Error Breakdown')).toBeTruthy();
    expect(screen.getByText('Actionable Insights')).toBeTruthy();
    expect(screen.getByTestId('calibration-bias-badge').textContent).toContain('+8%');
    expect(screen.getByTestId('time-bucket-morning').getAttribute('data-peak')).toBe('true');

    // Export learner summary
    fireEvent.click(
      screen.getByRole('button', { name: 'Export learner-profile-summary.json' }),
    );
    const exportConf = await screen.findByTestId('export-confirmation');
    expect(exportConf.textContent).toContain('learner-profile-summary.json');

    // DKT train + predict
    fireEvent.click(screen.getByRole('button', { name: 'Train Vertical DKT' }));
    const dktResult = await screen.findByTestId('dkt-training-result');
    expect(dktResult.textContent).toContain('0.680');
    expect(dktResult.textContent).toContain('0.310');
    expect(dktResult.textContent).toContain('ROC-AUC');
    expect(dktResult.textContent).toContain('0.820');

    fireEvent.click(
      screen.getByRole('button', { name: 'Predict Weak / Untested Concepts' }),
    );
    await screen.findByText('Frank-Starling Mechanism');
    expect(screen.getByTestId('dkt-mastery-prob').textContent).toContain('18%');
    expect(screen.getByTestId('fsrs-retrievability').textContent).toContain('24%');
    expect(screen.getByTestId('weak-prerequisites').textContent).toContain('Preload Mechanics');

    // IQ report import
    expect(
      screen.getByText(/Stored strictly in private\/cognitive_profile\.json — never exported\./i),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Uses validated psychometric dimensions \(WMI, PSI, VCI, FRI\/PRI\) as Day-1 Bayesian priors/i,
      ),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText('WAIS/WISC/neuropsych report'), {
      target: {
        value: 'WAIS-IV: FSIQ 128, VCI 132, FRI 118, WMI 112, PSI 105. VARK visual learner.',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import IQ Report' }));

    await screen.findByText('FSIQ 128');
    expect(screen.getByText('VCI 132')).toBeTruthy();
    expect(screen.getByText('FRI/PRI 118')).toBeTruthy();
    expect(screen.getByText('WMI 112')).toBeTruthy();
    expect(screen.getByText('PSI 105')).toBeTruthy();
    expect(screen.getByText(/VCI exceeds PSI by 27 points/i)).toBeTruthy();
    expect(screen.getByText(/VARK learning-style claims were detected/i)).toBeTruthy();
    expect(screen.getByTestId('prior-weight').textContent).toBe('85%');
    expect(screen.getByTestId('observed-weight').textContent).toBe('15%');
    expect(screen.getByText('Max Novel Elements/Chunk').parentElement?.textContent).toContain('3');
    expect(screen.getByText('Hint Delay (s)').parentElement?.textContent).toContain('12');
    expect(screen.getByText('Dual-Coding Balanced')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Profile' }));
    await waitFor(() => {
      expect(callSpy).toHaveBeenCalledWith('cognitive.deleteProfile', {});
    });
    expect(screen.getByText(/No cognitive profile imported yet/i)).toBeTruthy();
  });

  it('CourseFilesTab lists private files, adds a note file, and triggers 1-click Index into Course Sources', async () => {
    const initialFile = {
      relativePath: 'sources/lecture.pdf',
      fileName: 'lecture.pdf',
      extension: 'pdf',
      category: 'pdf' as const,
      sizeBytes: 2048,
      modifiedAt: '2026-12-10T09:30:00.000Z',
      sha256: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      indexedSourceId: null,
    };
    const noteFile = {
      relativePath: 'notes/study-notes.md',
      fileName: 'study-notes.md',
      extension: 'md',
      category: 'notes' as const,
      sizeBytes: 15,
      modifiedAt: '2026-12-17T12:00:00.000Z',
      sha256: '1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff',
      indexedSourceId: null,
    };
    const callSpy = vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
      if (method === 'courseFiles.list') return { files: [initialFile] };
      if (method === 'courseFiles.add') {
        const p = params as { fileName: string; contentBase64: string };
        expect(p.fileName).toBe('study-notes.md');
        expect(p.contentBase64).toBe(btoa('# Preload notes'));
        return noteFile;
      }
      if (method === 'courseFiles.indexToSource') {
        return {
          sourceId: 'src-indexed-99',
          sha256: initialFile.sha256,
          kind: 'pdf',
          title: 'lecture.pdf',
          uriOrPath: 'private/course-files/course-mir-cardio/sources/lecture.pdf',
          relativePath: 'sources/lecture.pdf',
          alreadyIndexed: false,
          excerpt: 'Preload stretches cardiac sarcomeres.',
        };
      }
      if (method === 'courseFiles.delete') return { deleted: true };
      throw new Error(`Unexpected method: ${method}`);
    });
    const coreClient: CoreRpcClientLike = { call: callSpy as CoreRpcClientLike['call'] };

    render(<CourseFilesTab coreClient={coreClient} course={SAMPLE_COURSE} />);

    await screen.findByText('lecture.pdf');
    expect(
      screen.getByText(
        /Private Course Folder \(private\/course-files\/\) — excluded from shareable course exports\./i,
      ),
    ).toBeTruthy();
    expect(screen.getByText('2.0 KB')).toBeTruthy();
    expect(screen.getByText(/SHA-256 abcdef12/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Index into Course Sources' }));
    await waitFor(() => {
      expect(callSpy).toHaveBeenCalledWith('courseFiles.indexToSource', {
        courseId: 'course-mir-cardio',
        relativePath: 'sources/lecture.pdf',
      });
    });
    expect(await screen.findByTestId('indexed-badge')).toBeTruthy();
    expect(screen.getByTestId('indexed-badge').textContent).toContain('Indexed');

    // Add quick note file
    fireEvent.change(screen.getByLabelText('Note file name'), {
      target: { value: 'study-notes.md' },
    });
    fireEvent.change(screen.getByLabelText('Note content'), {
      target: { value: '# Preload notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'New Note File (.md)' }));

    await waitFor(() => {
      expect(callSpy).toHaveBeenCalledWith(
        'courseFiles.add',
        expect.objectContaining({
          courseId: 'course-mir-cardio',
          fileName: 'study-notes.md',
          contentBase64: btoa('# Preload notes'),
        }),
      );
    });
    expect(await screen.findByText('study-notes.md')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]!);
    await waitFor(() => {
      expect(callSpy).toHaveBeenCalledWith('courseFiles.delete', {
        courseId: 'course-mir-cardio',
        relativePath: 'sources/lecture.pdf',
      });
    });
  });

  it('CourseAuthoringModal compiles + reviews + publishes an edited TTM draft and renders copyable syllabus prompt + CSV validation preview', async () => {
    const draft = {
      draftId: 'draft-1',
      courseSlug: 'cardiac-physiology',
      courseTitle: 'Cardiac Physiology',
      domain: 'Medicine',
      defaultQuestionFormat: 'mcq_primary',
      generatedBy: 'deterministic_ttm',
      sources: [
        {
          id: 'src-1',
          title: 'Pasted Notes',
          kind: 'user_note',
          sha256: 'abc',
          rawText: 'Preload stretches cardiac sarcomeres.',
        },
      ],
      concepts: [
        {
          id: 'c1',
          slug: 'frank-starling',
          title: 'Frank-Starling Mechanism',
          targetLevel: 4,
          summary: 'How preload changes stroke volume.',
          workedExample: {
            problem: 'What happens when preload rises?',
            steps: ['Increase end-diastolic volume', 'Increase sarcomere stretch'],
            finalAnswer: 'Stroke volume rises',
            fadedPrompt: 'Fill in the missing step linking EDV to stretch.',
          },
          propositions: [
            {
              id: 'p1',
              kind: 'fact',
              statement: 'Increased preload stretches cardiac sarcomeres.',
              correction: null,
              sourceId: 'src-1',
              locator: 'Guyton Ch.9',
              excerpt: 'Increased preload stretches cardiac sarcomeres.',
              matchScore: 0.96,
              verified: true,
            },
          ],
        },
      ],
      edges: [{ fromConceptId: 'c1', toConceptId: 'c2', relation: 'requires', weight: 1 }],
      questions: [
        {
          id: 'q1',
          conceptId: 'c1',
          kind: 'mcq',
          interactionType: 'mcq',
          stem: 'Which change increases stroke volume?',
          options: ['Increased preload', 'Decreased venous return'],
          correctAnswer: 'Increased preload',
          explanation: 'Frank-Starling law.',
          sourceId: 'src-1',
          sourceLocator: 'Guyton Ch.9',
          sourceExcerpt: 'Increased preload stretches cardiac sarcomeres.',
          matchScore: 0.94,
          verified: true,
        },
      ],
      lessons: [
        {
          lessonUuid: 'l1',
          order: 1,
          title: 'Cardiac Basics',
          relativePath: '01-cardiac-basics.md',
          conceptIds: ['c1'],
        },
      ],
      stats: {
        totalPropositions: 1,
        verifiedPropositions: 1,
        totalQuestions: 1,
        verifiedQuestions: 1,
        rejectedUnverifiedCount: 0,
        dagCyclesRemoved: 0,
      },
    };

    const csvTemplate =
      'week,date,topic,subtopics,exam_weight,hours_estimate,reading_ref,notes\n1,2026-12-21,Cardiac Cycle,Preload;Afterload,40,12.5,Guyton Ch.9,\n';
    const parsedEntry = {
      week: '1',
      date: '2026-12-21',
      topic: 'Cardiac Cycle',
      subtopics: ['Preload', 'Afterload'],
      examWeight: 40,
      hoursEstimate: 12.5,
      readingRef: 'Guyton Ch.9',
      notes: null,
    };
    const clipboardWrite = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboardWrite },
      configurable: true,
    });

    const compileSpy = vi.fn(async () => draft);
    const publishSpy = vi.fn(async () => ({
      courseId: 'course-new',
      slug: 'cardiac-physiology',
      contentVersion: '1.0.0',
      installedPath: '/tmp/courses/cardiac-physiology',
      importedLessons: 1,
      importedConcepts: 1,
      importedQuestions: 1,
    }));
    const parseSpy = vi.fn(async () => ({
      entries: [parsedEntry],
      errors: [{ line: 3, message: 'Missing topic' }],
      totalHours: 12.5,
      totalExamWeight: 40,
      detectedExamDate: '2027-01-24',
    }));

    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
        if (method === 'authoring.compileDraft') return compileSpy();
        if (method === 'authoring.publishDraft') return publishSpy();
        if (method === 'syllabus.getPromptAndTemplate') {
          return {
            headers: [
              'week',
              'date',
              'topic',
              'subtopics',
              'exam_weight',
              'hours_estimate',
              'reading_ref',
              'notes',
            ],
            csvTemplate,
            copyablePrompt: 'Convert this syllabus into the Socrates JSON format.',
          };
        }
        if (method === 'syllabus.parseCsv') return parseSpy();
        if (method === 'syllabus.importToCourse') {
          return {
            sourceId: 'src-syllabus',
            sourceTitle: 'Syllabus CSV',
            entries: [parsedEntry],
            totalHours: 12.5,
            totalExamWeight: 40,
            detectedExamDate: '2027-01-24',
            examDate: '2027-01-24',
            examTargetId: 'exam-1',
          };
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    const onCourseCreated = vi.fn();
    render(
      <CourseAuthoringModal
        coreClient={coreClient}
        courses={[SAMPLE_COURSE]}
        onClose={vi.fn()}
        onCourseCreated={onCourseCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText('Course Title'), {
      target: { value: 'Cardiac Physiology' },
    });
    expect((screen.getByLabelText('Course Slug') as HTMLInputElement).value).toBe(
      'cardiac-physiology',
    );
    fireEvent.change(screen.getByLabelText('Default Question Format'), {
      target: { value: 'mcq_primary' },
    });
    fireEvent.change(screen.getByLabelText('Source 1 Text'), {
      target: { value: 'Increased preload stretches cardiac sarcomeres.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Compile Structured Course Draft' }));
    await waitFor(() => {
      expect(compileSpy).toHaveBeenCalledTimes(1);
    });
    expect(coreClient.call).toHaveBeenCalledWith(
      'authoring.compileDraft',
      expect.objectContaining({
        courseSlug: 'cardiac-physiology',
        courseTitle: 'Cardiac Physiology',
        domain: 'Medicine',
        defaultQuestionFormat: 'mcq_primary',
        sources: [
          expect.objectContaining({
            title: 'Pasted Notes',
            rawText: 'Increased preload stretches cardiac sarcomeres.',
          }),
        ],
      }),
    );

    const review = await screen.findByTestId('draft-review-panel');
    expect(review.textContent).toContain('Frank-Starling Mechanism');
    expect(review.textContent).toContain(
      'Increased preload stretches cardiac sarcomeres.',
    );
    expect(review.textContent).toContain('What happens when preload rises?');
    expect(review.textContent).toContain('Grounding 96% (0.96)');
    expect(review.textContent).toContain('requires');
    expect(review.textContent).toContain('Which change increases stroke volume?');

    // Inline edit concept title + proposition statement before publish
    fireEvent.change(screen.getByLabelText('Concept 1 Title'), {
      target: { value: 'Edited Frank-Starling Mechanism' },
    });
    fireEvent.change(screen.getByLabelText('Proposition 1.1 Statement'), {
      target: { value: 'Edited proposition statement.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Approve & Publish Course' }));
    await waitFor(() => {
      expect(publishSpy).toHaveBeenCalledTimes(1);
      expect(onCourseCreated).toHaveBeenCalledTimes(1);
    });
    expect(coreClient.call).toHaveBeenCalledWith(
      'authoring.publishDraft',
      expect.objectContaining({
        draft: expect.objectContaining({
          concepts: [
            expect.objectContaining({
              title: 'Edited Frank-Starling Mechanism',
              propositions: [
                expect.objectContaining({ statement: 'Edited proposition statement.' }),
              ],
            }),
          ],
        }),
      }),
    );

    // Syllabus tab: prompt + copy + template + validate + import
    fireEvent.click(screen.getByRole('button', { name: 'Syllabus / Schedule Import' }));
    const promptBox = await screen.findByTestId('syllabus-prompt');
    expect(promptBox.textContent).toContain('Convert this syllabus into the Socrates JSON format.');

    fireEvent.click(screen.getByRole('button', { name: 'Copy Prompt for Browser AI' }));
    await waitFor(() => {
      expect(clipboardWrite).toHaveBeenCalledWith(
        'Convert this syllabus into the Socrates JSON format.',
      );
    });
    expect(screen.getByRole('button', { name: 'Copied!' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load CSV Template' }));
    expect((screen.getByLabelText('Syllabus CSV') as HTMLTextAreaElement).value).toBe(
      csvTemplate,
    );

    fireEvent.change(screen.getByLabelText('Syllabus CSV'), {
      target: { value: csvTemplate },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Validate CSV' }));
    await waitFor(() => expect(parseSpy).toHaveBeenCalledTimes(1));
    const preview = await screen.findByTestId('csv-validation-preview');
    expect(preview.textContent).toContain('Parsed rows');
    expect(preview.textContent).toContain('12.5');
    expect(preview.textContent).toContain('40');
    expect(preview.textContent).toContain('2027-01-24');
    expect(preview.textContent).toContain('Line 3: Missing topic');
    expect(preview.textContent).toContain('Cardiac Cycle');

    fireEvent.click(screen.getByRole('button', { name: 'Import into Course' }));
    await waitFor(() => {
      expect(coreClient.call).toHaveBeenCalledWith(
        'syllabus.importToCourse',
        expect.objectContaining({
          courseId: 'course-mir-cardio',
          csvText: csvTemplate,
        }),
      );
    });
    expect(await screen.findByText(/Imported 1 entries/i)).toBeTruthy();
  });
});
