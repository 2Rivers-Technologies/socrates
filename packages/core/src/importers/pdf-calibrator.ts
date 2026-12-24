import type { PdfCalibrationResult } from '@socrates/contracts';
import { verifyExcerptAgainstSource } from '../grounding/verifier.js';

export interface PdfCalibrationAnchorInput {
  sourceId: string;
  originalPage: number;
  excerpt: string;
}

export interface PdfCalibrationPageInput {
  pageNumber: number;
  text: string;
}

export interface CalibratePdfEditionInput {
  courseId: string;
  editionLabel: string;
  anchors: PdfCalibrationAnchorInput[];
  pages: PdfCalibrationPageInput[];
}

function computeMedianInteger(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export function calibratePdfEdition(
  input: CalibratePdfEditionInput,
): PdfCalibrationResult {
  const anchorRemap: PdfCalibrationResult['anchorRemap'] = [];
  const offsets: number[] = [];

  for (const anchor of input.anchors) {
    let bestPage: number | null = null;
    let bestScore = 0;

    for (const page of input.pages) {
      if (!page.text || page.text.trim().length === 0) continue;
      const res = verifyExcerptAgainstSource(anchor.excerpt, page.text, 0.85);
      if (res.verified && res.matchScore > bestScore) {
        bestScore = res.matchScore;
        bestPage = page.pageNumber;
        if (bestScore === 1) break;
      }
    }

    if (bestPage !== null) {
      offsets.push(bestPage - anchor.originalPage);
      anchorRemap.push({
        sourceId: anchor.sourceId,
        originalPage: anchor.originalPage,
        calibratedPage: bestPage,
        matchScore: Number(bestScore.toFixed(4)),
      });
    }
  }

  const totalAnchors = input.anchors.length;
  const matchedAnchors = anchorRemap.length;
  const medianPageOffset = computeMedianInteger(offsets);
  const confidence =
    totalAnchors === 0 ? 0 : Number((matchedAnchors / totalAnchors).toFixed(4));

  return {
    courseId: input.courseId,
    editionLabel: input.editionLabel,
    medianPageOffset,
    matchedAnchors,
    totalAnchors,
    confidence,
    anchorRemap,
  };
}
