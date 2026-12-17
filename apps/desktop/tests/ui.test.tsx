// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CourseCardSummary, CoreRpcMethod, VaultStatus } from '@socrates/contracts';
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

describe('Desktop UI (Onboarding -> Dashboard -> Multi-Tab)', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders zero-key onboarding, completes offline, and opens course tab on Continue Learning', async () => {
    const vaultStatus: VaultStatus = {
      mode: 'uninitialized',
      backend: 'basic_text',
      rejectedBasicText: true,
      hasPassphraseVault: false,
      unlocked: false,
      configuredProviders: [],
    };

    const desktopApi: SocratesDesktopApi = {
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

    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'app.getBootstrapState') {
          return {
            onboardingComplete: false,
            offlineMode: true,
            hasAnyKey: false,
            totalDueCards: 0,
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
        if (method === 'courses.getOverview') {
          return {
            course: SAMPLE_COURSES[0],
            concepts: [
              {
                id: 'concept-1',
                title: 'Frank-Starling Mechanism',
                domain: 'Medicine',
                masteryLevel: 3,
                dueCardCount: 2,
              },
            ],
            verifiedPropositionsCount: 5,
            verifiedQuestionsCount: 4,
          };
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(<App coreClient={coreClient} desktopApi={desktopApi} />);

    // 1. Zero-key Onboarding Wizard renders
    const startBtn = await screen.findByRole('button', {
      name: /Start Offline Now \(0 Keys\)/i,
    });
    expect(startBtn).toBeTruthy();

    // 2. Click "Start Offline Now (0 Keys)"
    fireEvent.click(startBtn);

    // 3. Main Dashboard renders with multi-tab strip & Course Card buttons
    await waitFor(() => {
      expect(screen.getByText('Dashboard')).toBeTruthy();
      expect(screen.getByText('MIR Cardiology — Starter Pack')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Continue Learning' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Review / Strengthen' })).toBeTruthy();
    });

    // 4. Click "Continue Learning" -> opens a new tab in the multi-tab strip and loads overview
    fireEvent.click(screen.getByRole('button', { name: 'Continue Learning' }));

    await waitFor(() => {
      expect(screen.getByText('Frank-Starling Mechanism')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Close MIR Cardiology/i })).toBeTruthy();
    });
  });
});
