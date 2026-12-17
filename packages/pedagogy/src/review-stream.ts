import type { DueReviewCard } from '@socrates/contracts';

export type ReviewPresentationMode =
  | 'cover_up_mcq'
  | 'thinking_field'
  | 'socratic_prompt';

export interface ReviewStreamCard {
  cardId: string;
  conceptId: string;
  priorityScore: number;
  cardType: DueReviewCard['cardType'];
  options?: string[] | null;
}

export interface InterleavedReviewItem<T extends ReviewStreamCard> {
  card: T;
  presentationMode: ReviewPresentationMode;
  offlineReady: true;
}

export interface InterleaveOptions {
  maxConsecutiveSameConcept?: number;
}

export function determineReviewPresentationMode(
  card: ReviewStreamCard,
): ReviewPresentationMode {
  if (card.cardType === 'socratic_prompt') {
    return 'socratic_prompt';
  }
  if (card.cardType === 'mcq' && Array.isArray(card.options) && card.options.length > 0) {
    return 'cover_up_mcq';
  }
  return 'thinking_field';
}

export function buildInterleavedReviewQueue<T extends ReviewStreamCard>(
  cards: readonly T[],
  options?: InterleaveOptions,
): InterleavedReviewItem<T>[] {
  const maxConsecutive = Math.max(1, options?.maxConsecutiveSameConcept ?? 2);
  const pool = [...cards].sort((a, b) => b.priorityScore - a.priorityScore);
  const result: InterleavedReviewItem<T>[] = [];

  while (pool.length > 0) {
    let pickIndex = 0;

    if (result.length >= maxConsecutive) {
      const tailConcept = result[result.length - 1]!.card.conceptId;
      const allSameTail = result
        .slice(-maxConsecutive)
        .every((item) => item.card.conceptId === tailConcept);

      if (allSameTail) {
        const altIndex = pool.findIndex((c) => c.conceptId !== tailConcept);
        if (altIndex !== -1) {
          pickIndex = altIndex;
        }
      }
    }

    const [chosen] = pool.splice(pickIndex, 1);
    if (chosen) {
      result.push({
        card: chosen,
        presentationMode: determineReviewPresentationMode(chosen),
        offlineReady: true,
      });
    }
  }

  return result;
}
