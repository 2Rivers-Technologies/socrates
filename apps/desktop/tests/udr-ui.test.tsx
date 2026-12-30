// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CoreRpcMethod,
  DueReviewCard,
  MarginThread,
} from '@socrates/contracts';
import { MarginRail } from '../src/renderer/src/components/MarginRail';
import { StudySessionView } from '../src/renderer/src/components/StudySessionView';
import { ReviewStrengthenView } from '../src/renderer/src/components/ReviewStrengthenView';
import type { CoreRpcClientLike } from '../src/renderer/src/lib/core-client';

const SAMPLE_CARD: DueReviewCard = {
  cardId: 'card-1',
  courseId: 'course-1',
  courseTitle: 'Cardiology',
  conceptId: 'concept-1',
  conceptTitle: 'Frank-Starling Mechanism',
  propositionId: 'prop-1',
  questionId: 'q-1',
  cardType: 'mcq',
  state: 0,
  dueAt: '2026-12-17T00:00:00.000Z',
  stability: 1.5,
  difficulty: 5,
  reps: 2,
  lapses: 0,
  priorityScore: 1,
  examDaysRemaining: 180,
  stem: 'What increases stroke volume when preload increases?',
  options: ['Correct answer', 'Wrong answer'],
  correctAnswer: 'Correct answer',
  explanation: 'Greater end-diastolic volume stretches myocardial fibers.',
  verificationStatus: 'verified_source',
  sourceLocator: 'Guyton Ch.9',
  sourceExcerpt: 'Within physiological limits, the heart pumps all the blood that returns to it.',
  questionKind: 'mcq',
};

const STUDY_START_PAYLOAD = {
  sessionId: 'session-1',
  mode: 'alvar_learn' as const,
  initialPrompt: 'Predict what happens next.',
  targetConceptTitle: 'Frank-Starling Mechanism',
  targetPropositionId: 'prop-1',
  tierUsed: 'zero_ai_offline' as const,
};

function makeMarginClient(onCreate: (params: Record<string, unknown>) => void): CoreRpcClientLike {
  return {
    call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
      if (method === 'margins.createThread') {
        const p = params as {
          targetType: 'course_lesson' | 'riddled_note';
          targetId: string;
          anchorQuote: string;
          userPrompt: string;
          mode: 'when_you_ask' | 'think_with_you' | 'visualize';
        };
        onCreate(params as Record<string, unknown>);
        const thread: MarginThread = {
          id: 'thread-1',
          targetType: p.targetType,
          targetId: p.targetId,
          contentVersion: '1.0.0',
          anchorQuote: p.anchorQuote,
          anchorPrefix: null,
          anchorSuffix: null,
          anchorStatus: 'attached',
          mode: p.mode,
          resolved: false,
          createdAt: '2026-12-17T00:00:00.000Z',
          messages: [
            {
              id: 'm1',
              threadId: 'thread-1',
              role: 'user',
              contentMd: p.userPrompt,
              citations: [],
              createdAt: '2026-12-17T00:00:00.000Z',
            },
          ],
        };
        return thread;
      }
      throw new Error(`Unexpected method: ${method}`);
    }) as CoreRpcClientLike['call'],
  };
}

afterEach(() => {
  cleanup();
});

describe('UDR Frontend Pedagogy UX', () => {
  it('MarginRail defaults Predict-First ON, prepends prediction, and supports Quick Lookup bypass', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const coreClient = makeMarginClient((params) => calls.push(params));
    const onThreadsChange = vi.fn();

    render(
      <MarginRail
        coreClient={coreClient}
        targetType="course_lesson"
        targetId="lesson-1"
        threads={[]}
        orphanedCount={0}
        onThreadsChange={onThreadsChange}
      />,
    );

    expect(screen.getByRole('button', { name: /Predict first \(ON\)/i })).toBeTruthy();
    const predictionInput = screen.getByLabelText('Quick prediction');
    expect(predictionInput.getAttribute('dir')).toBe('auto');
    expect(
      (screen.getByLabelText('Margin question') as HTMLTextAreaElement).getAttribute('dir'),
    ).toBe('auto');

    fireEvent.change(screen.getByLabelText('Anchor quote'), {
      target: { value: 'end-diastolic volume' },
    });
    fireEvent.change(screen.getByLabelText('Margin question'), {
      target: { value: 'Why does EDV increase SV?' },
    });
    fireEvent.change(predictionInput, {
      target: { value: 'Stretching sarcomeres increases cross-bridge overlap' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].userPrompt).toBe(
      'My prediction: Stretching sarcomeres increases cross-bridge overlap\nQuestion: Why does EDV increase SV?',
    );

    // Quick Lookup bypasses the prediction prefix
    fireEvent.click(screen.getByRole('button', { name: /Quick Lookup \(skip\)/i }));
    fireEvent.change(screen.getByLabelText('Anchor quote'), {
      target: { value: 'preload' },
    });
    fireEvent.change(screen.getByLabelText('Margin question'), {
      target: { value: 'What does preload mean?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].userPrompt).toBe('What does preload mean?');
  });

  it('StudySessionView renders the 2-button Socratic Novice Gate for low mastery and enters the exam on Continue Either Way', async () => {
    const startSession = vi.fn(async () => STUDY_START_PAYLOAD);
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'study.startSession') return startSession();
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(
      <StudySessionView
        coreClient={coreClient}
        initialMode="socratic_exam"
        conceptMasteryLevel={0}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain('Strict Socratic works best');
    expect(screen.getByRole('button', { name: 'Continue Either Way' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Learn the Basics / Back' })).toBeTruthy();
    // Strict Socratic turns have not started before the gate is cleared.
    expect(startSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Continue Either Way' }));

    await waitFor(() => expect(startSession).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Predict what happens next.')).toBeTruthy();
  });

  it('StudySessionView Learn the Basics / Back calls onBackToBasics or switches to Alvar Worked Examples', async () => {
    const onBackToBasics = vi.fn();
    const calls: Array<{ mode?: string }> = [];
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
        if (method === 'study.startSession') {
          const p = params as { mode?: string };
          calls.push(p);
          return { ...STUDY_START_PAYLOAD, mode: p.mode ?? 'alvar_learn' };
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(
      <StudySessionView
        coreClient={coreClient}
        initialMode="socratic_exam"
        conceptMasteryLevel={1}
        onBackToBasics={onBackToBasics}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Learn the Basics / Back' }));
    expect(onBackToBasics).toHaveBeenCalledTimes(1);
  });

  it('StudySessionView switches to Phase-1 Alvar Worked → Faded Examples and unlocks unaided PREDICT', async () => {
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
        if (method === 'study.startSession') {
          const p = params as { mode?: string };
          return { ...STUDY_START_PAYLOAD, mode: p.mode ?? 'alvar_learn' };
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(
      <StudySessionView
        coreClient={coreClient}
        initialMode="socratic_exam"
        conceptMasteryLevel={0}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Learn the Basics / Back' }));

    await waitFor(() =>
      expect(screen.getByText(/Phase-1 Worked → Faded Example/)).toBeTruthy(),
    );

    // Step 1 -> Step 2
    fireEvent.click(screen.getByRole('button', { name: /Next: Faded Step/i }));
    expect(screen.getByText(/Step 2 · Complete one faded key step/)).toBeTruthy();

    const fadedInput = screen.getByLabelText('Faded key step');
    fireEvent.change(fadedInput, { target: { value: 'More stretch means stronger contraction' } });
    fireEvent.click(screen.getByRole('button', { name: /Complete Faded Step/i }));

    await waitFor(() => expect(screen.getByText(/Unaided PREDICT · Worked→Faded complete/)).toBeTruthy());
    const thinkingField = screen.getByPlaceholderText('Explain your reasoning step-by-step...');
    expect(thinkingField.getAttribute('dir')).toBe('auto');
  });

  it('StudySessionView allows Skip to Predict for fast learners', async () => {
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'study.startSession') return STUDY_START_PAYLOAD;
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(
      <StudySessionView
        coreClient={coreClient}
        initialMode="alvar_learn"
        conceptMasteryLevel={0}
      />,
    );

    await waitFor(() => expect(screen.getByText(/Phase-1 Worked → Faded Example/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Skip to Predict/i }));
    expect(await screen.findByText(/Unaided PREDICT/)).toBeTruthy();
  });

  it('ReviewStrengthenView selects daily target (20/50/100/custom), passes limit, and warns >50/>100 without mentioning burnout', async () => {
    const getDueQueue = vi.fn(async () => ({ cards: [SAMPLE_CARD], totalDue: 5 }));
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'fsrs.getDueQueue') return getDueQueue();
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    const { container } = render(<ReviewStrengthenView coreClient={coreClient} />);

    await waitFor(() =>
      expect(screen.getByText(SAMPLE_CARD.stem)).toBeTruthy(),
    );
    expect(getDueQueue).toHaveBeenCalled();
    expect((coreClient.call as ReturnType<typeof vi.fn>).mock.calls[0][1]).toMatchObject({
      limit: 20,
    });

    fireEvent.click(screen.getByRole('button', { name: '50' }));
    await waitFor(() =>
      expect((coreClient.call as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]).toMatchObject({
        limit: 50,
      }),
    );
    expect(screen.queryByTestId('retention-warning-50')).toBeNull();

    expect(screen.getByRole('button', { name: 'Custom' })).toBeTruthy();
    const customInput = screen.getByLabelText('Custom daily review target');
    fireEvent.change(customInput, { target: { value: '60' } });

    await waitFor(() => expect(screen.getByTestId('retention-warning-50')).toBeTruthy());
    expect(screen.getByTestId('retention-warning-50').textContent).toContain('50+ reviews/day');
    expect(container.textContent?.toLowerCase()).not.toContain('burnout');

    fireEvent.change(customInput, { target: { value: '120' } });

    await waitFor(() => expect(screen.getByTestId('retention-warning-100')).toBeTruthy());
    expect(screen.getByTestId('retention-warning-100').textContent).toContain('100+ reviews/day');
    expect(container.textContent?.toLowerCase()).not.toContain('burnout');
    await waitFor(() =>
      expect((coreClient.call as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]).toMatchObject({
        limit: 120,
      }),
    );
  });

  it('ReviewStrengthenView shows consolidation progress, delayed JOL slider, and live calibration tally after 2 reviews', async () => {
    const cards: DueReviewCard[] = [
      { ...SAMPLE_CARD, cardId: 'card-1', reps: 2 },
      { ...SAMPLE_CARD, cardId: 'card-2', reps: 3 },
    ];
    const submitReview = vi.fn(async () => ({
      cardId: 'card-1',
      newState: 1,
      newDueAt: '2026-12-18T00:00:00.000Z',
      newStability: 3.2,
      newDifficulty: 4.8,
      scheduledDays: 3,
      sleepGateHeld: false,
      knowledgeCollapseProtected: false,
    }));
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'fsrs.getDueQueue') return { cards, totalDue: 2 };
        if (method === 'fsrs.submitReview') return submitReview();
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(<ReviewStrengthenView coreClient={coreClient} />);

    await waitFor(() => expect(screen.getByText(SAMPLE_CARD.stem)).toBeTruthy());
    expect(screen.getByTestId('consolidation-indicator').textContent).toContain('2/3');

    const jolSlider = screen.getByLabelText('Delayed Recall Check (JOL)');
    fireEvent.change(jolSlider, { target: { value: '70' } });

    // First card: reveal, choose wrong answer, rate 3 -> incorrect
    fireEvent.click(screen.getByRole('button', { name: /Reveal Options \/ Answer/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Wrong answer' }));
    fireEvent.click(screen.getByRole('button', { name: /3 · Good/i }));

    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    // Only 1 reviewed card so far -> no tally yet
    expect(screen.queryByTestId('calibration-tally')).toBeNull();

    // Second card: reps=3 -> Consolidated; JOL 90; choose correct answer -> correct
    fireEvent.change(screen.getByLabelText('Delayed Recall Check (JOL)'), {
      target: { value: '90' },
    });
    expect(screen.getByTestId('consolidation-indicator').textContent).toContain(
      '3/3 Consolidated',
    );
    fireEvent.click(screen.getByRole('button', { name: /Reveal Options \/ Answer/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Correct answer' }));
    fireEvent.click(screen.getByRole('button', { name: /3 · Good/i }));

    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(2));
    const tally = await screen.findByTestId('calibration-tally');
    // Predicted avg (70 + 90)/2 = 80%, Actual 1/2 = 50%, +30% overconfident
    expect(tally.textContent).toContain('Predicted 80% · Actual 50% · +30% overconfident');
  });
});
