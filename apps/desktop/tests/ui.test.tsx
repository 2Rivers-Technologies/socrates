// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSettingsSnapshot,
  CourseCardSummary,
  CoreRpcMethod,
  DueReviewCard,
  MarginThread,
  VaultStatus,
} from '@socrates/contracts';
import { App } from '../src/renderer/src/App';
import type { CoreRpcClientLike } from '../src/renderer/src/lib/core-client';
import type { SocratesDesktopApi } from '../src/renderer/src/types/global';

const SAMPLE_COURSES: CourseCardSummary[] = [
  {
    id: 'course-mir-cardio',
    slug: 'mir-cardiology',
    title: 'MIR Cardiology — Starter Pack',
    domain: 'Medicine',
    contentVersion: '1.0.0',
    conceptCount: 6,
    masteredConceptCount: 2,
    dueCardCount: 4,
    totalCardCount: 10,
    examTarget: {
      title: 'MIR 2027',
      examDate: '2027-01-24',
      daysRemaining: 180,
    },
    updatedAt: '2026-12-17T00:00:00.000Z',
  },
];

const SAMPLE_SVG_B64 = btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g id="lv" data-label="Left Ventricle"><circle cx="50" cy="50" r="20"/></g></svg>',
);

const SAMPLE_DUE_CARD: DueReviewCard = {
  cardId: 'card-1',
  courseId: 'course-mir-cardio',
  courseTitle: 'MIR Cardiology — Starter Pack',
  conceptId: 'concept-1',
  conceptTitle: 'Frank-Starling Mechanism',
  propositionId: 'prop-1',
  questionId: 'q-1',
  cardType: 'mcq',
  state: 0,
  dueAt: '2026-12-17T00:00:00.000Z',
  stability: 1.5,
  difficulty: 5,
  reps: 0,
  lapses: 0,
  priorityScore: 1,
  examDaysRemaining: 180,
  stem: 'What increases stroke volume when preload increases?',
  options: [
    'Increased sarcomere stretch and cross-bridge overlap',
    'Decreased venous return',
  ],
  correctAnswer: 'Increased sarcomere stretch and cross-bridge overlap',
  explanation: 'Greater end-diastolic volume stretches myocardial fibers.',
  verificationStatus: 'verified_source',
  sourceLocator: 'Guyton Ch.9 p.115',
  sourceExcerpt: 'Within physiological limits, the heart pumps all the blood that returns to it.',
  questionKind: 'mcq',
};

const SAMPLE_SETTINGS: AppSettingsSnapshot = {
  onboardingComplete: true,
  offlineMode: true,
  monthlyBudgetCapUsd: 25,
  spentMtdUsd: 0,
  cloudBackupDir: null,
  localLlmBaseUrl: null,
  localLlmModel: null,
  sttEngine: 'parakeet-tdt-0.6b-v3',
  mcpEnabled: false,
  mcpPort: null,
  roleSlots: [
    {
      slot: 'tutor_reasoning',
      label: 'Teacher (Alvar & Socratic)',
      tooltip: 'Main pedagogical reasoning model',
      providerId: 'opencode_go',
      modelId: 'deepseek-v4.1-flash',
      displayName: 'DeepSeek V4.1 Flash',
      burnTier: 'green',
      customSystemPrompt: null,
      defaultSystemPrompt: 'Teach one reasoning step at a time.',
    },
  ],
};

function createMockDesktopApi(vaultStatus: VaultStatus): SocratesDesktopApi {
  return {
    requestCorePort: vi.fn(async () => {}),
    getVaultStatus: vi.fn(async () => vaultStatus),
    createPassphraseVault: vi.fn(async () => vaultStatus),
    unlockPassphraseVault: vi.fn(async () => vaultStatus),
    saveProviderKey: vi.fn(async () => vaultStatus),
    clearProviderKey: vi.fn(async () => vaultStatus),
    getAppMeta: vi.fn(async () => ({
      version: '0.1.0',
      platform: 'linux',
      dataDir: '/tmp/socrates',
    })),
  };
}

describe('Desktop UI (M1 Full Workspace)', () => {
  afterEach(() => {
    cleanup();
  });

  it('completes onboarding offline, opens LessonWorkspace with sandboxed visualizer & margins, runs Review/Strengthen, and keeps Settings Advanced collapsed until clicked', async () => {
    const vaultStatus: VaultStatus = {
      mode: 'uninitialized',
      backend: 'basic_text',
      rejectedBasicText: true,
      hasPassphraseVault: false,
      unlocked: false,
      configuredProviders: [],
    };
    const desktopApi = createMockDesktopApi(vaultStatus);
    const submitReviewSpy = vi.fn(async () => ({
      cardId: 'card-1',
      newState: 1,
      newDueAt: '2026-12-18T00:00:00.000Z',
      newStability: 3.2,
      newDifficulty: 4.8,
      scheduledDays: 3,
      sleepGateHeld: false,
      knowledgeCollapseProtected: false,
    }));

    const createThreadSpy = vi.fn(
      async (params: {
        targetType: 'course_lesson' | 'riddled_note';
        targetId: string;
        anchorQuote: string;
        userPrompt: string;
        mode: 'when_you_ask' | 'think_with_you' | 'visualize';
      }): Promise<MarginThread> => ({
        id: 'thread-1',
        targetType: params.targetType,
        targetId: params.targetId,
        contentVersion: '1.0.0',
        anchorQuote: params.anchorQuote,
        anchorPrefix: null,
        anchorSuffix: null,
        anchorStatus: 'attached',
        mode: params.mode,
        resolved: false,
        createdAt: '2026-12-17T00:00:00.000Z',
        messages: [
          {
            id: 'm1',
            threadId: 'thread-1',
            role: 'user',
            contentMd: params.userPrompt,
            citations: [],
            createdAt: '2026-12-17T00:00:00.000Z',
          },
          {
            id: 'm2',
            threadId: 'thread-1',
            role: 'assistant',
            contentMd: 'Preload stretches cardiac sarcomeres before systole.',
            citations: [],
            createdAt: '2026-12-17T00:00:01.000Z',
          },
        ],
      }),
    );

    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
        if (method === 'app.getBootstrapState') {
          return {
            onboardingComplete: false,
            offlineMode: true,
            hasAnyKey: false,
            totalDueCards: 4,
            courses: [],
            appliedMigrations: ['0001_init.sql'],
            enginePid: 4242,
          };
        }
        if (method === 'onboarding.complete') {
          return {
            onboardingComplete: true as const,
            seededCourses: 1,
            courses: SAMPLE_COURSES,
          };
        }
        if (method === 'courses.listLessons') {
          return {
            courseId: 'course-mir-cardio',
            lessons: [
              {
                lessonUuid: 'lesson-1',
                order: 1,
                title: 'Cardiac Cycle & Preload',
                relativePath: '01-cardiac-cycle.md',
                readingMinutes: 6,
                conceptIds: ['concept-1'],
                completed: false,
              },
            ],
          };
        }
        if (method === 'courses.getLesson') {
          return {
            lessonUuid: 'lesson-1',
            order: 1,
            title: 'Cardiac Cycle & Preload',
            relativePath: '01-cardiac-cycle.md',
            readingMinutes: 6,
            conceptIds: ['concept-1'],
            completed: false,
            markdown: '# Frank-Starling Law\n\nPreload determines **end-diastolic volume**.',
            visuals: [
              {
                id: 'vis-1',
                kind: 'layered-svg' as const,
                title: 'Left Ventricle Layers',
                mimeType: 'image/svg+xml',
                payloadBase64: SAMPLE_SVG_B64,
              },
            ],
            citations: [
              {
                sourceId: 'src-1',
                locator: 'Guyton Ch.9',
                title: 'Textbook of Medical Physiology',
                excerpt: 'The heart pumps all blood that returns to it.',
                matchScore: 0.96,
              },
            ],
          };
        }
        if (method === 'margins.list') {
          return { threads: [], orphanedCount: 0 };
        }
        if (method === 'margins.createThread') {
          return createThreadSpy(params as never);
        }
        if (method === 'fsrs.getDueQueue') {
          return { cards: [SAMPLE_DUE_CARD], totalDue: 1 };
        }
        if (method === 'fsrs.submitReview') {
          return submitReviewSpy();
        }
        if (method === 'settings.get') {
          return SAMPLE_SETTINGS;
        }
        if (method === 'stt.getStatus') {
          return {
            engine: 'parakeet-tdt-0.6b-v3' as const,
            status: 'not_installed' as const,
            bytesDownloaded: 0,
            totalBytes: 600_000_000,
            percent: 0,
            localPath: null,
          };
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    const { container } = render(<App coreClient={coreClient} desktopApi={desktopApi} />);

    // 1. Zero-key Onboarding -> Dashboard
    const startBtn = await screen.findByRole('button', {
      name: /Start Offline Now \(0 Keys\)/i,
    });
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(screen.getByText('MIR Cardiology — Starter Pack')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Continue Learning' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Review / Strengthen' })).toBeTruthy();
    });

    // 2. Click Continue Learning -> LessonWorkspace + TREE + VisualizerFrame + MarginRail
    fireEvent.click(screen.getByRole('button', { name: 'Continue Learning' }));

    await waitFor(() => {
      expect(screen.getAllByText('Cardiac Cycle & Preload').length).toBeGreaterThan(0);
      expect(screen.getAllByText(/TREE · Outline/i).length).toBeGreaterThan(0);
      expect(screen.getByText('Left Ventricle Layers')).toBeTruthy();
    });

    // Verify sandboxed iframe & Strip Labels toggle
    const iframe = container.querySelector('iframe[sandbox="allow-scripts"]');
    expect(iframe).toBeTruthy();

    const stripBtn = screen.getByRole('button', { name: /Strip Labels \(Self-Test\)/i });
    fireEvent.click(stripBtn);
    expect(screen.getByRole('button', { name: /Restore Labels \(Self-Test\)/i })).toBeTruthy();

    // Create a Riddled Margin thread
    const quoteInputs = screen.getAllByLabelText('Anchor quote');
    const questionInputs = screen.getAllByLabelText('Margin question');
    fireEvent.change(quoteInputs[0], { target: { value: 'end-diastolic volume' } });
    fireEvent.change(questionInputs[0], { target: { value: 'Why does EDV increase SV?' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Ask AI' })[0]);

    await waitFor(() => {
      expect(createThreadSpy).toHaveBeenCalledTimes(1);
      expect(
        screen.getAllByText('Preload stretches cardiac sarcomeres before systole.').length,
      ).toBeGreaterThan(0);
    });

    // 3. Switch back to Dashboard -> Click Review / Strengthen
    fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review / Strengthen' }));

    await waitFor(() => {
      expect(
        screen.getByText('What increases stroke volume when preload increases?'),
      ).toBeTruthy();
    });

    // Cover-Up Recall: reveal options, then submit 3 · Good
    fireEvent.click(screen.getByRole('button', { name: /Reveal Options \/ Answer/i }));
    const goodBtn = await screen.findByRole('button', { name: /3 · Good/i });
    fireEvent.click(goodBtn);

    await waitFor(() => {
      expect(submitReviewSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/Next review in 3d/i)).toBeTruthy();
    });

    // 4. Open Settings -> Burn Legend visible & Advanced collapsed until clicked
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    await waitFor(() => {
      expect(screen.getByText(/Green \(light \/ flat\)/i)).toBeTruthy();
    });

    expect(screen.queryByLabelText('Toggle Local MCP Server')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));

    await waitFor(() => {
      expect(screen.getByLabelText('Toggle Local MCP Server')).toBeTruthy();
      expect(
        screen.getByLabelText('Teacher (Alvar & Socratic) system prompt'),
      ).toBeTruthy();
    });
  });
});
