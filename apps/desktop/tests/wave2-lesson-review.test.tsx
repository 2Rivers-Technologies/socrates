// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CourseCardSummary,
  CoreRpcMethod,
  DueReviewCard,
  LessonVisualOverlay,
  MarginThread,
  SpecificSessionPraise,
} from '@socrates/contracts';
import { LessonWorkspace } from '../src/renderer/src/components/LessonWorkspace';
import { MarginRail } from '../src/renderer/src/components/MarginRail';
import { ReviewStrengthenView } from '../src/renderer/src/components/ReviewStrengthenView';
import { StudySessionView } from '../src/renderer/src/components/StudySessionView';
import type { CoreRpcClientLike } from '../src/renderer/src/lib/core-client';
import {
  MarkdownContent,
  parseLayoutDirectives,
} from '../src/renderer/src/lib/markdown';

const COURSE: CourseCardSummary = {
  id: 'course-1',
  slug: 'mir-cardiology',
  title: 'MIR Cardiology — Starter Pack',
  domain: 'Medicine',
  contentVersion: '1.0.0',
  conceptCount: 4,
  masteredConceptCount: 1,
  dueCardCount: 2,
  totalCardCount: 8,
  examTarget: {
    title: 'MIR 2027',
    examDate: '2027-01-24',
    daysRemaining: 180,
  },
  updatedAt: '2026-12-17T00:00:00.000Z',
};

const SAMPLE_OVERLAY: LessonVisualOverlay = {
  id: 'overlay-1',
  courseId: 'course-1',
  lessonId: 'lesson-1',
  anchorParagraphHash: 'abc12345',
  anchorQuote: 'end-diastolic volume',
  visualKind: 'layered_svg',
  title: 'Cardiac Shunt Layered Diagram',
  payloadJson: JSON.stringify({ deterministic: true, layers: ['RA', 'RV', 'LA', 'LV'] }),
  layoutAlign: 'center',
  userConfirmed: true,
  estimatedUsd: 0,
  createdAt: '2026-12-17T00:00:00.000Z',
  deletedAt: null,
};

const SAMPLE_CARD: DueReviewCard = {
  cardId: 'card-1',
  courseId: 'course-1',
  courseTitle: COURSE.title,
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

afterEach(() => {
  cleanup();
});

describe('Wave 2 New #6 vertical editorial lesson layout', () => {
  it('parses layout directives cleanly', () => {
    expect(parseLayoutDirectives('{align=center}')).toMatchObject({
      align: 'center',
      sticky: false,
    });
    expect(parseLayoutDirectives('{align=right sticky=true}')).toMatchObject({
      align: 'right',
      sticky: true,
    });
    expect(
      parseLayoutDirectives(':::visual{align=right sticky=true title="Cardiac Shunt"}'),
    ).toMatchObject({
      align: 'right',
      sticky: true,
      title: 'Cardiac Shunt',
    });
  });

  it('renders centered editorial figures and right-sticky 2-column editorial rows', () => {
    const { container } = render(
      <MarkdownContent
        markdown={[
          '![Cardiac Cycle](https://example.test/cardiac.png){align=center}',
          '',
          ':::visual{align=right sticky=true title="Cardiac Shunt"}',
          'Stepwise left-to-right shunt diagram with oxygen saturation arrows.',
          ':::',
          '',
          'Preload stretches cardiac sarcomeres before systole.',
          '',
          'Greater end-diastolic volume increases cross-bridge overlap.',
        ].join('\n')}
      />,
    );

    const centered = container.querySelector('[data-layout-align="center"]');
    expect(centered).toBeTruthy();
    expect(centered?.textContent).toContain('Cardiac Cycle');

    const sticky = container.querySelector('[data-layout-align="right-sticky"]');
    expect(sticky).toBeTruthy();
    expect(sticky?.className).toContain('lg:sticky');
    expect(sticky?.className).toContain('lg:top-24');
    expect(sticky?.textContent).toContain('Cardiac Shunt');

    const gridRow = sticky?.parentElement;
    expect(gridRow?.className).toContain('grid-cols-1');
    expect(gridRow?.className).toContain('lg:grid-cols-[minmax(0,1fr)_320px]');
    expect(gridRow?.textContent).toContain(
      'Preload stretches cardiac sarcomeres before systole.',
    );
    expect(gridRow?.textContent).toContain(
      'Greater end-diastolic volume increases cross-bridge overlap.',
    );
  });

  it('renders visual:<id> directives and video media lines with layout attributes', () => {
    const { container } = render(
      <MarkdownContent
        markdown={[
          '::visual[Heart Schematic](visual:heart-1){align=center}',
          '',
          '![Clip](clip.mp4){align=center}',
        ].join('\n')}
      />,
    );

    const centered = container.querySelectorAll('[data-layout-align="center"]');
    expect(centered.length).toBe(2);
    expect(centered[0].textContent).toContain('Heart Schematic');
    expect(centered[1].querySelector('video')).toBeTruthy();
  });
});

describe('Wave 2 New #8 confirmation-gated visual creation & non-destructive overlays', () => {
  function makeLessonClient(deleteSpy = vi.fn(async () => ({ deleted: true }))): CoreRpcClientLike {
    return {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'courses.listLessons') {
          return {
            courseId: 'course-1',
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
            markdown: '# Frank-Starling Law\n\nCanonical lesson text stays untouched.',
            visuals: [],
            citations: [],
          };
        }
        if (method === 'margins.list') return { threads: [], orphanedCount: 0 };
        if (method === 'overlays.list') return { overlays: [SAMPLE_OVERLAY] };
        if (method === 'overlays.delete') return deleteSpy();
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };
  }

  it('LessonWorkspace shows Create Visual Learning Materials and renders overlays without altering lesson text', async () => {
    const deleteSpy = vi.fn(async () => ({ deleted: true }));
    const coreClient = makeLessonClient(deleteSpy);

    render(
      <LessonWorkspace
        coreClient={coreClient}
        course={COURSE}
        onLaunchStudy={vi.fn()}
        onLaunchReview={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Canonical lesson text stays untouched.')).toBeTruthy();
    });

    expect(
      screen.getByRole('button', { name: /Create Visual Learning Materials/i }),
    ).toBeTruthy();
    expect(screen.queryByText(/Film Storyboard/i)).toBeNull();

    const dock = screen.getByTestId('lesson-overlays-dock');
    expect(dock.textContent).toContain('Visual Overlays (Non-Destructive)');
    expect(dock.textContent).toContain('Cardiac Shunt Layered Diagram');
    expect(dock.textContent).toContain('Anchored to:');
    expect(dock.textContent).toContain('end-diastolic volume');
    expect(screen.getByText('Canonical lesson text stays untouched.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove Overlay' }));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('lesson-overlays-dock')).toBeNull();
    });
  });

  it('MarginRail requires explicit confirmation on visual requests, cancels with zero RPCs, and saves only after Confirm & Generate', async () => {
    const saveSpy = vi.fn(async (params: Record<string, unknown>) => ({
      ...SAMPLE_OVERLAY,
      id: 'overlay-new',
      title: String(params.title ?? ''),
      visualKind: params.visualKind as LessonVisualOverlay['visualKind'],
      layoutAlign: params.layoutAlign as LessonVisualOverlay['layoutAlign'],
      anchorQuote: String(params.anchorQuote ?? ''),
    }));
    const createThreadSpy = vi.fn(async (params: Record<string, unknown>): Promise<MarginThread> => ({
      id: 'thread-visual',
      targetType: 'course_lesson',
      targetId: 'lesson-1',
      contentVersion: '1.0.0',
      anchorQuote: String(params.anchorQuote ?? ''),
      anchorPrefix: null,
      anchorSuffix: null,
      anchorStatus: 'attached',
      mode: 'visualize',
      resolved: false,
      createdAt: '2026-12-17T00:00:00.000Z',
      messages: [
        {
          id: 'm1',
          threadId: 'thread-visual',
          role: 'user',
          contentMd: String(params.userPrompt ?? ''),
          citations: [],
          createdAt: '2026-12-17T00:00:00.000Z',
        },
      ],
    }));
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
        if (method === 'overlays.saveConfirmed') {
          return saveSpy(params as Record<string, unknown>);
        }
        if (method === 'margins.createThread') {
          return createThreadSpy(params as Record<string, unknown>);
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };
    const onOverlayCreated = vi.fn();
    const onThreadsChange = vi.fn();

    render(
      <MarginRail
        coreClient={coreClient}
        courseId="course-1"
        targetType="course_lesson"
        targetId="lesson-1"
        threads={[]}
        orphanedCount={0}
        onThreadsChange={onThreadsChange}
        onOverlayCreated={onOverlayCreated}
      />,
    );

    fireEvent.change(screen.getByLabelText('Anchor quote'), {
      target: { value: 'ventricular septal defect' },
    });
    fireEvent.change(screen.getByLabelText('Margin question'), {
      target: { value: 'Draw a diagram of the cardiac shunt' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));

    const card = await screen.findByTestId('visual-confirm-card');
    expect(
      (screen.getByLabelText('Proposed visual title') as HTMLInputElement).value,
    ).toContain('cardiac shunt');
    expect(card.textContent).toContain('$0.00 USD');
    expect(card.textContent).toContain(
      'Saved as a non-destructive overlay — lesson text will NOT be modified.',
    );
    expect(saveSpy).not.toHaveBeenCalled();
    expect(createThreadSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('visual-confirm-card')).toBeNull();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(createThreadSpy).not.toHaveBeenCalled();
    expect(onOverlayCreated).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));
    await screen.findByTestId('visual-confirm-card');
    fireEvent.change(screen.getByLabelText('Visual kind'), {
      target: { value: 'interactive_schema' },
    });
    fireEvent.change(screen.getByLabelText('Layout alignment'), {
      target: { value: 'right_sticky' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Confirm & Generate/i }));

    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));
    expect(saveSpy.mock.calls[0][0]).toMatchObject({
      courseId: 'course-1',
      lessonId: 'lesson-1',
      anchorQuote: 'ventricular septal defect',
      visualKind: 'interactive_schema',
      layoutAlign: 'right_sticky',
      userConfirmed: true,
      estimatedUsd: 0,
    });
    await waitFor(() => expect(createThreadSpy).toHaveBeenCalledTimes(1));
    expect(onOverlayCreated).toHaveBeenCalledTimes(1);
    expect(onThreadsChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('visual-confirm-card')).toBeNull();
  });
});

describe('Wave 2 New #4/#14/#19 ReviewStrengthenView', () => {
  it('shows MIR MCQ choices immediately with optional reasoning box, elaborated retrieval prompt, RichStudyTextarea, and no Sleep-Gate chip', async () => {
    const submitSpy = vi.fn(async () => ({
      cardId: 'card-1',
      newState: 1,
      newDueAt: '2026-12-18T00:00:00.000Z',
      newStability: 3.2,
      newDifficulty: 4.8,
      scheduledDays: 3,
      sleepGateHeld: true,
      knowledgeCollapseProtected: false,
    }));
    const setFormatSpy = vi.fn(async (params: { defaultQuestionFormat: string }) => ({
      courseId: 'course-1',
      defaultQuestionFormat: params.defaultQuestionFormat,
    }));
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod, params?: unknown) => {
        if (method === 'fsrs.getDueQueue') {
          return { cards: [SAMPLE_CARD], totalDue: 1 };
        }
        if (method === 'fsrs.submitReview') return submitSpy();
        if (method === 'courses.setQuestionFormat') {
          return setFormatSpy(params as { defaultQuestionFormat: string });
        }
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    const { container } = render(
      <ReviewStrengthenView
        coreClient={coreClient}
        courseId="course-1"
        courseTitle="MIR Cardiology — Starter Pack"
      />,
    );

    await waitFor(() => expect(screen.getByText(SAMPLE_CARD.stem)).toBeTruthy());

    // Format toggle inferred as MCQ-First (MIR)
    const formatToggle = screen.getByTestId('question-format-toggle');
    expect(formatToggle.textContent).toContain('Format: MCQ-First (MIR)');

    // Official-style MCQ choices are immediately visible even while Cover-Up Recall is ON
    expect(screen.getByTestId('mir-mcq-choices')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Correct answer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wrong answer' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Reveal Options \/ Answer/i })).toBeTruthy();

    // Optional Reasoning Box opens to a RichStudyTextarea (symbol toolbar visible)
    fireEvent.click(screen.getByRole('button', { name: /Optional Reasoning Box/i }));
    const optionalBox = screen.getByLabelText('Optional reasoning box');
    expect(optionalBox.getAttribute('dir')).toBe('auto');
    expect(screen.getAllByRole('button', { name: /Insert math & symbols/i }).length).toBeGreaterThanOrEqual(1);

    // #14 Elaborated Retrieval callout for reps >= 2
    const elaborated = screen.getByTestId('elaborated-retrieval-prompt');
    expect(elaborated.textContent).toContain('Elaborated Retrieval · Why / Apply');
    expect(elaborated.textContent).toContain(
      'Why does this mechanism hold, and how would you apply it if a key condition changed?',
    );

    // Select MCQ immediately -> reveals model answer and rating bar
    fireEvent.click(screen.getByRole('button', { name: 'Correct answer' }));
    fireEvent.click(screen.getByRole('button', { name: /3 · Good/i }));

    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    expect(
      (coreClient.call as ReturnType<typeof vi.fn>).mock.calls.find(
        (call) => call[0] === 'fsrs.submitReview',
      )?.[1],
    ).toMatchObject({
      cardId: 'card-1',
      wasCorrect: true,
      retrievalMode: 'elaborated_why_apply',
    });

    // #19 Sleep-Gate Held chip removed even if backend returns sleepGateHeld=true
    await waitFor(() => expect(screen.getByText(/Next review in 3d/i)).toBeTruthy());
    expect(container.textContent).not.toContain('Sleep-Gate Held');
  });
});

describe('Wave 2 StudySessionView RichStudyTextarea & Specific Post-Session Praise', () => {
  it('uses RichStudyTextarea for learner response and renders Specific Post-Session Verbal Praise', async () => {
    const praise: SpecificSessionPraise = {
      headline: 'You repaired the Frank-Starling misconception and reasoned from preload.',
      specificWins: [
        'You correctly linked end-diastolic volume to sarcomere stretch.',
        'You recovered after the initial misconception without hints.',
      ],
      repairedConcepts: ['Frank-Starling Mechanism'],
      nextFocus: 'Apply the same mechanism to exercise physiology.',
    };
    const getPraiseSpy = vi.fn(async () => praise);
    const coreClient: CoreRpcClientLike = {
      call: vi.fn(async (method: CoreRpcMethod) => {
        if (method === 'study.startSession') {
          return {
            sessionId: 'session-1',
            mode: 'alvar_learn' as const,
            initialPrompt: 'Predict what happens next.',
            targetConceptTitle: 'Frank-Starling Mechanism',
            targetPropositionId: 'prop-1',
            tierUsed: 'zero_ai_offline' as const,
          };
        }
        if (method === 'study.getSessionPraise') return getPraiseSpy();
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    const { container } = render(
      <StudySessionView
        coreClient={coreClient}
        courseId="course-1"
        conceptId="concept-1"
        initialMode="alvar_learn"
        conceptMasteryLevel={3}
      />,
    );

    await waitFor(() => expect(screen.getByText('Predict what happens next.')).toBeTruthy());

    const response = screen.getByPlaceholderText('Explain your reasoning step-by-step...');
    expect(response.getAttribute('dir')).toBe('auto');
    expect(response.getAttribute('aria-label')).toBe('Learner response');
    expect(container.textContent).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /Insert math & symbols/i }).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: /End & Summarize Session/i }));

    const praiseCard = await screen.findByTestId('session-praise-card');
    expect(praiseCard.textContent).toContain('Specific Post-Session Verbal Praise');
    expect(praiseCard.textContent).toContain(praise.headline);
    expect(praiseCard.textContent).toContain(
      'You correctly linked end-diastolic volume to sarcomere stretch.',
    );
    expect(praiseCard.textContent).toContain('Frank-Starling Mechanism');
    expect(praiseCard.textContent).toContain(
      'Apply the same mechanism to exercise physiology.',
    );
    expect(getPraiseSpy).toHaveBeenCalledTimes(1);
  });
});
