import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { computeRetrievability } from '../graph/kg-reinforcement.js';
import type { AdaptiveLearningProfile } from './cognitive-profile.js';

const DAY_MS = 86_400_000;

function round(value: number, decimals = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface LearningPatternsOptions {
  courseId?: string;
  now?: Date;
}

export interface StabilityBucket {
  bucket: string;
  minDays: number;
  maxDays: number | null;
  cardCount: number;
  averageRetrievability: number;
}

export interface RepeatLapseConcept {
  conceptId: string;
  title: string;
  lapses: number;
  accuracyPct: number;
}

export interface QuestionKindAccuracy {
  kind: string;
  attempts: number;
  accuracyPct: number;
}

export interface CalibrationBucket {
  label: string;
  min: number;
  max: number;
  count: number;
  meanPredictedPct: number;
  meanActualPct: number;
}

export interface ModalityRoi {
  modality: string;
  attempts: number;
  accuracyPct: number;
  avgStabilityGainDays: number;
  avgResponseMs: number;
  roiScore: number;
}

export interface TimeOfDayBucket {
  bucket: string;
  label: string;
  attempts: number;
  accuracyPct: number;
  avgResponseMs: number;
}

export interface DomainBreakdownEntry {
  domain: string;
  conceptsCount: number;
  avgMastery: number;
  accuracyPct: number;
  avgStabilityDays: number;
}

export interface LearningPatternsReport {
  overview: {
    totalReviews: number;
    uniqueConceptsReviewed: number;
    overallAccuracyPct: number;
    meanResponseMs: number;
    medianStabilityDays: number;
    activeSessionsCount: number;
    totalStudyMinutes: number;
  };
  fsrsStabilityDistribution: StabilityBucket[];
  errorBreakdown: {
    totalMisses: number;
    highConfidenceMisses: number;
    repeatLapseConcepts: RepeatLapseConcept[];
    byQuestionKind: QuestionKindAccuracy[];
  };
  confidenceCalibration: {
    totalSamples: number;
    meanPredictedPct: number;
    meanActualPct: number;
    biasPct: number;
    buckets: CalibrationBucket[];
  };
  modalityRoi: ModalityRoi[];
  timeOfDayRetention: TimeOfDayBucket[];
  peakStudyBucket: string | null;
  domainBreakdown: DomainBreakdownEntry[];
  actionableInsights: string[];
}

export interface LearnerProfileSummary {
  recommendedChunkSize: number;
  preferredEntryModality: string;
  weakDomains: string[];
  weakModalities: string[];
  calibrationTendency: 'overconfident' | 'underconfident' | 'calibrated' | 'insufficient_data';
  peakStudyWindow: string | null;
  observedReviewCount: number;
  generatedAt: string;
}

interface ReviewRow {
  id: string;
  card_id: string;
  session_id: string | null;
  stated_confidence: number | null;
  was_correct: number;
  response_ms: number | null;
  stability_before: number;
  scheduled_days_after: number;
  reviewed_at: string;
  retrieval_mode: string;
  course_id: string | null;
  concept_id: string;
  card_type: string;
  question_kind: string | null;
  concept_title: string;
  concept_domain: string;
  mastery_level: number;
}

interface CardRow {
  id: string;
  course_id: string | null;
  concept_id: string;
  card_type: string;
  stability: number;
  due_at: string;
  reps: number;
  lapses: number;
  last_review_at: string | null;
  concept_title: string;
  concept_domain: string;
}

interface ConceptRow {
  id: string;
  title: string;
  domain: string;
  mastery_level: number;
}

interface SessionRow {
  id: string;
  started_at: string;
  ended_at: string | null;
}

function tableHasColumn(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

function parseTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function analyzeLearningPatterns(
  db: Database.Database,
  options: LearningPatternsOptions = {},
): LearningPatternsReport {
  const courseId = options.courseId ?? null;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();

  const hasRetrievalMode = tableHasColumn(db, 'review_logs', 'retrieval_mode');
  const retrievalModeExpr = hasRetrievalMode ? 'rl.retrieval_mode' : "'standard'";

  const reviewRows = db
    .prepare(
      `SELECT
         rl.id AS id,
         rl.card_id AS card_id,
         rl.session_id AS session_id,
         rl.stated_confidence AS stated_confidence,
         rl.was_correct AS was_correct,
         rl.response_ms AS response_ms,
         rl.stability_before AS stability_before,
         rl.scheduled_days_after AS scheduled_days_after,
         rl.reviewed_at AS reviewed_at,
         ${retrievalModeExpr} AS retrieval_mode,
         f.course_id AS course_id,
         f.concept_id AS concept_id,
         f.card_type AS card_type,
         q.kind AS question_kind,
         c.title AS concept_title,
         c.domain AS concept_domain,
         c.mastery_level AS mastery_level
       FROM review_logs rl
       JOIN fsrs_cards f ON f.id = rl.card_id
       JOIN concepts c ON c.id = f.concept_id
       LEFT JOIN question_bank q ON q.id = f.question_id
       WHERE (? IS NULL OR f.course_id = ?)
       ORDER BY rl.reviewed_at ASC`,
    )
    .all(courseId, courseId) as ReviewRow[];

  const cardRows = db
    .prepare(
      `SELECT
         f.id AS id,
         f.course_id AS course_id,
         f.concept_id AS concept_id,
         f.card_type AS card_type,
         f.stability AS stability,
         f.due_at AS due_at,
         f.reps AS reps,
         f.lapses AS lapses,
         f.last_review_at AS last_review_at,
         c.title AS concept_title,
         c.domain AS concept_domain
       FROM fsrs_cards f
       JOIN concepts c ON c.id = f.concept_id
       WHERE (? IS NULL OR f.course_id = ?)`,
    )
    .all(courseId, courseId) as CardRow[];

  const conceptRows = (
    courseId === null
      ? db
          .prepare(
            `SELECT c.id AS id, c.title AS title, c.domain AS domain, c.mastery_level AS mastery_level
             FROM concepts c
             WHERE c.deprecated_at IS NULL`,
          )
          .all()
      : db
          .prepare(
            `SELECT c.id AS id, c.title AS title, c.domain AS domain, c.mastery_level AS mastery_level
             FROM concepts c
             WHERE c.deprecated_at IS NULL
               AND (
                 EXISTS (
                   SELECT 1 FROM course_concept_map ccm
                   WHERE ccm.concept_id = c.id AND ccm.course_id = ?
                 )
                 OR EXISTS (
                   SELECT 1 FROM fsrs_cards f
                   WHERE f.concept_id = c.id AND f.course_id = ?
                 )
               )`,
          )
          .all(courseId, courseId)
  ) as ConceptRow[];

  const sessionRows = (
    courseId === null
      ? db.prepare('SELECT id, started_at, ended_at FROM study_sessions').all()
      : db
          .prepare('SELECT id, started_at, ended_at FROM study_sessions WHERE course_id = ?')
          .all(courseId)
  ) as SessionRow[];

  // --------------------------------------------------------------------------
  // 1. Overview
  // --------------------------------------------------------------------------
  const totalReviews = reviewRows.length;
  const uniqueConceptIds = new Set(reviewRows.map((row) => row.concept_id));
  const overallAccuracyPct =
    totalReviews > 0
      ? round((reviewRows.filter((row) => row.was_correct === 1).length / totalReviews) * 100)
      : 0;
  const responseValues = reviewRows
    .map((row) => row.response_ms)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const meanResponseMs = round(mean(responseValues));
  const medianStabilityDays = round(
    median(cardRows.map((row) => Math.max(0, Number(row.stability) || 0))),
    4,
  );

  let totalSessionMinutes = 0;
  for (const session of sessionRows) {
    const start = parseTimestampMs(session.started_at);
    const end = parseTimestampMs(session.ended_at);
    if (start !== null && end !== null && end > start) {
      totalSessionMinutes += (end - start) / 60_000;
    }
  }
  if (totalSessionMinutes === 0 && responseValues.length > 0) {
    totalSessionMinutes = responseValues.reduce((sum, value) => sum + value, 0) / 60_000;
  }

  const overview = {
    totalReviews,
    uniqueConceptsReviewed: uniqueConceptIds.size,
    overallAccuracyPct,
    meanResponseMs,
    medianStabilityDays,
    activeSessionsCount: sessionRows.length,
    totalStudyMinutes: round(totalSessionMinutes, 2),
  };

  // --------------------------------------------------------------------------
  // 2. FSRS stability distribution
  // --------------------------------------------------------------------------
  const stabilityDefs: Array<{ bucket: string; minDays: number; maxDays: number | null }> = [
    { bucket: '<1d', minDays: 0, maxDays: 1 },
    { bucket: '1-7d', minDays: 1, maxDays: 7 },
    { bucket: '7-30d', minDays: 7, maxDays: 30 },
    { bucket: '30-90d', minDays: 30, maxDays: 90 },
    { bucket: '>90d', minDays: 90, maxDays: null },
  ];
  const stabilityAccumulator = stabilityDefs.map((def) => ({
    ...def,
    retrievabilities: [] as number[],
  }));
  for (const card of cardRows) {
    const stability = Math.max(0, Number(card.stability) || 0);
    let defIndex: number;
    if (stability < 1) defIndex = 0;
    else if (stability < 7) defIndex = 1;
    else if (stability < 30) defIndex = 2;
    else if (stability <= 90) defIndex = 3;
    else defIndex = 4;

    let retrievability: number;
    if (stability <= 0 && card.reps === 0) {
      retrievability = 0;
    } else {
      const lastReviewMs = parseTimestampMs(card.last_review_at);
      const dueMs = parseTimestampMs(card.due_at);
      const referenceMs =
        lastReviewMs ?? (dueMs !== null ? dueMs - stability * DAY_MS : nowMs);
      const elapsedDays = Math.max(0, (nowMs - referenceMs) / DAY_MS);
      retrievability = computeRetrievability(Math.max(0.1, stability), elapsedDays);
    }
    stabilityAccumulator[defIndex]!.retrievabilities.push(retrievability);
  }
  const fsrsStabilityDistribution: StabilityBucket[] = stabilityAccumulator.map((acc) => ({
    bucket: acc.bucket,
    minDays: acc.minDays,
    maxDays: acc.maxDays,
    cardCount: acc.retrievabilities.length,
    averageRetrievability:
      acc.retrievabilities.length > 0 ? round(mean(acc.retrievabilities), 4) : 0,
  }));

  // --------------------------------------------------------------------------
  // 3. Error breakdown
  // --------------------------------------------------------------------------
  const totalMisses = reviewRows.filter((row) => row.was_correct === 0).length;
  const highConfidenceMisses = reviewRows.filter(
    (row) =>
      row.was_correct === 0 &&
      row.stated_confidence !== null &&
      Number(row.stated_confidence) >= 0.75,
  ).length;

  const conceptLapses = new Map<string, { lapses: number; title: string }>();
  for (const card of cardRows) {
    const prev = conceptLapses.get(card.concept_id);
    conceptLapses.set(card.concept_id, {
      lapses: (prev?.lapses ?? 0) + Math.max(0, Number(card.lapses) || 0),
      title: card.concept_title,
    });
  }
  const reviewByConcept = new Map<string, { attempts: number; correct: number }>();
  for (const row of reviewRows) {
    const prev = reviewByConcept.get(row.concept_id) ?? { attempts: 0, correct: 0 };
    prev.attempts += 1;
    prev.correct += row.was_correct === 1 ? 1 : 0;
    reviewByConcept.set(row.concept_id, prev);
  }
  const repeatLapseConcepts: RepeatLapseConcept[] = [];
  for (const [conceptId, info] of conceptLapses.entries()) {
    if (info.lapses < 2) continue;
    const review = reviewByConcept.get(conceptId);
    repeatLapseConcepts.push({
      conceptId,
      title: info.title,
      lapses: info.lapses,
      accuracyPct: review && review.attempts > 0 ? round((review.correct / review.attempts) * 100) : 0,
    });
  }
  repeatLapseConcepts.sort(
    (a, b) => b.lapses - a.lapses || a.accuracyPct - b.accuracyPct || a.title.localeCompare(b.title),
  );

  const kindMap = new Map<string, { attempts: number; correct: number }>();
  for (const row of reviewRows) {
    const kind = row.question_kind ?? row.card_type ?? 'unknown';
    const prev = kindMap.get(kind) ?? { attempts: 0, correct: 0 };
    prev.attempts += 1;
    prev.correct += row.was_correct === 1 ? 1 : 0;
    kindMap.set(kind, prev);
  }
  const byQuestionKind: QuestionKindAccuracy[] = [...kindMap.entries()]
    .map(([kind, stats]) => ({
      kind,
      attempts: stats.attempts,
      accuracyPct: round((stats.correct / stats.attempts) * 100),
    }))
    .sort((a, b) => b.attempts - a.attempts || a.kind.localeCompare(b.kind));

  const errorBreakdown = {
    totalMisses,
    highConfidenceMisses,
    repeatLapseConcepts,
    byQuestionKind,
  };

  // --------------------------------------------------------------------------
  // 4. Confidence calibration
  // --------------------------------------------------------------------------
  const calibrationRows = reviewRows.filter(
    (row) => row.stated_confidence !== null && Number.isFinite(Number(row.stated_confidence)),
  );
  const totalSamples = calibrationRows.length;
  const meanPredictedPct =
    totalSamples > 0
      ? round(mean(calibrationRows.map((row) => Number(row.stated_confidence) * 100)))
      : 0;
  const meanActualPct =
    totalSamples > 0
      ? round(mean(calibrationRows.map((row) => (row.was_correct === 1 ? 100 : 0))))
      : 0;
  const biasPct = round(meanPredictedPct - meanActualPct);

  const calibrationDefs: Array<{ label: string; min: number; max: number }> = [
    { label: '0-49%', min: 0, max: 50 },
    { label: '50-69%', min: 50, max: 70 },
    { label: '70-84%', min: 70, max: 85 },
    { label: '85-94%', min: 85, max: 95 },
    { label: '95-100%', min: 95, max: 101 },
  ];
  const calibrationBuckets: CalibrationBucket[] = calibrationDefs.map((def) => {
    const rows = calibrationRows.filter((row) => {
      const predicted = Number(row.stated_confidence) * 100;
      return predicted >= def.min && predicted < def.max;
    });
    return {
      label: def.label,
      min: def.min,
      max: def.max === 101 ? 100 : def.max,
      count: rows.length,
      meanPredictedPct:
        rows.length > 0
          ? round(mean(rows.map((row) => Number(row.stated_confidence) * 100)))
          : 0,
      meanActualPct:
        rows.length > 0
          ? round(mean(rows.map((row) => (row.was_correct === 1 ? 100 : 0))))
          : 0,
    };
  });

  const confidenceCalibration = {
    totalSamples,
    meanPredictedPct,
    meanActualPct,
    biasPct,
    buckets: calibrationBuckets,
  };

  // --------------------------------------------------------------------------
  // 5. Modality ROI
  // --------------------------------------------------------------------------
  const modalityMap = new Map<
    string,
    {
      attempts: number;
      correct: number;
      gains: number[];
      responseMs: number[];
    }
  >();
  for (const row of reviewRows) {
    const modality =
      row.retrieval_mode && row.retrieval_mode !== 'standard'
        ? row.retrieval_mode
        : row.card_type;
    const entry = modalityMap.get(modality) ?? {
      attempts: 0,
      correct: 0,
      gains: [],
      responseMs: [],
    };
    entry.attempts += 1;
    entry.correct += row.was_correct === 1 ? 1 : 0;
    const gain = Number(row.scheduled_days_after) - Number(row.stability_before);
    if (Number.isFinite(gain)) entry.gains.push(gain);
    if (row.response_ms !== null && Number.isFinite(Number(row.response_ms))) {
      entry.responseMs.push(Number(row.response_ms));
    }
    modalityMap.set(modality, entry);
  }
  const modalityRoi: ModalityRoi[] = [...modalityMap.entries()]
    .map(([modality, stats]) => {
      const accuracyPct = round((stats.correct / stats.attempts) * 100);
      const avgStabilityGainDays = round(mean(stats.gains));
      const avgResponseMs = round(mean(stats.responseMs));
      const minutes = Math.max(1, avgResponseMs / 60_000);
      const roiScore = round(
        (accuracyPct * (1 + Math.max(0, avgStabilityGainDays))) / minutes,
      );
      return {
        modality,
        attempts: stats.attempts,
        accuracyPct,
        avgStabilityGainDays,
        avgResponseMs,
        roiScore,
      };
    })
    .sort((a, b) => b.roiScore - a.roiScore || b.accuracyPct - a.accuracyPct);

  // --------------------------------------------------------------------------
  // 6. Time-of-day retention (UTC 4-hour blocks)
  // --------------------------------------------------------------------------
  const timeDefs: Array<{ bucket: string; label: string; startHour: number }> = [
    { bucket: '00-04', label: '00:00-04:00 UTC', startHour: 0 },
    { bucket: '04-08', label: '04:00-08:00 UTC', startHour: 4 },
    { bucket: '08-12', label: '08:00-12:00 UTC', startHour: 8 },
    { bucket: '12-16', label: '12:00-16:00 UTC', startHour: 12 },
    { bucket: '16-20', label: '16:00-20:00 UTC', startHour: 16 },
    { bucket: '20-24', label: '20:00-24:00 UTC', startHour: 20 },
  ];
  const timeAccumulator = timeDefs.map((def) => ({
    ...def,
    attempts: 0,
    correct: 0,
    responseMs: [] as number[],
  }));
  for (const row of reviewRows) {
    const ms = parseTimestampMs(row.reviewed_at);
    if (ms === null) continue;
    const hour = new Date(ms).getUTCHours();
    const bucketIndex = Math.min(5, Math.max(0, Math.floor(hour / 4)));
    const acc = timeAccumulator[bucketIndex]!;
    acc.attempts += 1;
    acc.correct += row.was_correct === 1 ? 1 : 0;
    if (row.response_ms !== null && Number.isFinite(Number(row.response_ms))) {
      acc.responseMs.push(Number(row.response_ms));
    }
  }
  const timeOfDayRetention: TimeOfDayBucket[] = timeAccumulator.map((acc) => ({
    bucket: acc.bucket,
    label: acc.label,
    attempts: acc.attempts,
    accuracyPct: acc.attempts > 0 ? round((acc.correct / acc.attempts) * 100) : 0,
    avgResponseMs: round(mean(acc.responseMs)),
  }));
  const bucketsWithAttempts = timeOfDayRetention.filter((entry) => entry.attempts > 0);
  let peakStudyBucket: string | null = null;
  if (bucketsWithAttempts.length > 0) {
    const best = [...bucketsWithAttempts].sort(
      (a, b) =>
        b.accuracyPct - a.accuracyPct ||
        b.attempts - a.attempts ||
        a.bucket.localeCompare(b.bucket),
    )[0]!;
    peakStudyBucket = best.bucket;
  }

  // --------------------------------------------------------------------------
  // 7. Domain breakdown
  // --------------------------------------------------------------------------
  const domainMap = new Map<
    string,
    {
      conceptIds: Set<string>;
      masteries: number[];
      correct: number;
      attempts: number;
      stabilities: number[];
    }
  >();
  for (const concept of conceptRows) {
    const entry = domainMap.get(concept.domain) ?? {
      conceptIds: new Set<string>(),
      masteries: [],
      correct: 0,
      attempts: 0,
      stabilities: [],
    };
    entry.conceptIds.add(concept.id);
    entry.masteries.push(Number(concept.mastery_level) || 0);
    domainMap.set(concept.domain, entry);
  }
  for (const row of reviewRows) {
    const entry = domainMap.get(row.concept_domain) ?? {
      conceptIds: new Set<string>(),
      masteries: [],
      correct: 0,
      attempts: 0,
      stabilities: [],
    };
    entry.attempts += 1;
    entry.correct += row.was_correct === 1 ? 1 : 0;
    domainMap.set(row.concept_domain, entry);
  }
  for (const card of cardRows) {
    const entry = domainMap.get(card.concept_domain);
    if (entry) entry.stabilities.push(Math.max(0, Number(card.stability) || 0));
  }
  const domainBreakdown: DomainBreakdownEntry[] = [...domainMap.entries()]
    .map(([domain, stats]) => ({
      domain,
      conceptsCount: stats.conceptIds.size,
      avgMastery: round(mean(stats.masteries)),
      accuracyPct: stats.attempts > 0 ? round((stats.correct / stats.attempts) * 100) : 0,
      avgStabilityDays: round(mean(stats.stabilities)),
    }))
    .sort((a, b) => a.domain.localeCompare(b.domain));

  // --------------------------------------------------------------------------
  // 8. Actionable deterministic insights
  // --------------------------------------------------------------------------
  const actionableInsights: string[] = [];
  if (totalReviews === 0) {
    actionableInsights.push(
      'Insufficient review data yet; complete reviews to unlock retention-window, calibration, and modality ROI insights.',
    );
  } else {
    if (peakStudyBucket !== null) {
      const peak = timeOfDayRetention.find((entry) => entry.bucket === peakStudyBucket)!;
      actionableInsights.push(
        `Peak retention window is ${peak.bucket} UTC (${peak.accuracyPct}% accuracy across ${peak.attempts} reviews); schedule demanding new learning in this window.`,
      );
    }
    if (totalSamples > 0) {
      if (biasPct > 10) {
        const topBucket = [...calibrationBuckets]
          .filter((bucket) => bucket.count > 0)
          .sort(
            (a, b) =>
              b.meanPredictedPct - b.meanActualPct - (a.meanPredictedPct - a.meanActualPct) ||
              b.count - a.count,
          )[0];
        actionableInsights.push(
          `Overconfidence cluster detected: mean predicted ${meanPredictedPct}% vs actual ${meanActualPct}% (bias +${biasPct} pts)${topBucket ? `; strongest in ${topBucket.label} confidence bucket` : ''}. Require explicit prediction before answers.`,
        );
      } else if (biasPct < -10) {
        actionableInsights.push(
          `Underconfidence tendency: mean predicted ${meanPredictedPct}% vs actual ${meanActualPct}% (bias ${biasPct} pts); learner knows more than they believe.`,
        );
      } else {
        actionableInsights.push(
          `Confidence is well calibrated (predicted ${meanPredictedPct}% vs actual ${meanActualPct}%, bias ${biasPct} pts).`,
        );
      }
    }
    if (modalityRoi.length > 0) {
      const top = modalityRoi[0]!;
      actionableInsights.push(
        `Highest-ROI study modality: ${top.modality} (${top.accuracyPct}% accuracy, ${top.avgStabilityGainDays}d mean stability gain, ROI ${top.roiScore}).`,
      );
    }
    if (highConfidenceMisses > 0) {
      actionableInsights.push(
        `${highConfidenceMisses} high-confidence miss${highConfidenceMisses === 1 ? '' : 'es'} (stated confidence >= 75% but incorrect) indicate calibration risk.`,
      );
    }
    if (repeatLapseConcepts.length > 0) {
      const fragile = repeatLapseConcepts
        .slice(0, 3)
        .map((concept) => `${concept.title} (${concept.lapses} lapses, ${concept.accuracyPct}% accuracy)`)
        .join('; ');
      actionableInsights.push(`Most fragile concepts by repeat lapses: ${fragile}.`);
    }
  }

  return {
    overview,
    fsrsStabilityDistribution,
    errorBreakdown,
    confidenceCalibration,
    modalityRoi,
    timeOfDayRetention,
    peakStudyBucket,
    domainBreakdown,
    actionableInsights,
  };
}

export function buildLearnerProfileSummary(
  report: LearningPatternsReport,
  cognitiveProfile?: AdaptiveLearningProfile | null,
): LearnerProfileSummary {
  const calibrationTendency: LearnerProfileSummary['calibrationTendency'] =
    report.confidenceCalibration.totalSamples === 0
      ? 'insufficient_data'
      : report.confidenceCalibration.biasPct > 10
        ? 'overconfident'
        : report.confidenceCalibration.biasPct < -10
          ? 'underconfident'
          : 'calibrated';

  const weakDomains = [...report.domainBreakdown]
    .sort(
      (a, b) =>
        a.accuracyPct - b.accuracyPct ||
        a.avgMastery - b.avgMastery ||
        a.domain.localeCompare(b.domain),
    )
    .slice(0, 3)
    .map((entry) => entry.domain);

  const weakModalities = [...report.modalityRoi]
    .sort((a, b) => a.accuracyPct - b.accuracyPct || a.roiScore - b.roiScore || a.modality.localeCompare(b.modality))
    .slice(0, 3)
    .map((entry) => entry.modality);

  let recommendedChunkSize: number;
  if (cognitiveProfile) {
    recommendedChunkSize = cognitiveProfile.maxNovelElementsPerChunk;
  } else if (
    report.overview.totalReviews > 0 &&
    report.overview.overallAccuracyPct < 65
  ) {
    recommendedChunkSize = 3;
  } else {
    recommendedChunkSize = 4;
  }
  recommendedChunkSize = Math.min(6, Math.max(2, Math.round(recommendedChunkSize)));

  const preferredEntryModality =
    cognitiveProfile?.entryModalityRamp ??
    report.modalityRoi[0]?.modality ??
    'dual_coding_balanced';

  return {
    recommendedChunkSize,
    preferredEntryModality,
    weakDomains,
    weakModalities,
    calibrationTendency,
    peakStudyWindow: report.peakStudyBucket,
    observedReviewCount: report.overview.totalReviews,
    generatedAt: new Date().toISOString(),
  };
}

export function exportLearnerProfileSummary(
  dataDir: string,
  summary: LearnerProfileSummary,
): { path: string } {
  const privateDir = path.join(dataDir, 'private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    fs.chmodSync(privateDir, 0o700);
  }
  const targetPath = path.join(privateDir, 'learner-profile-summary.json');
  fs.writeFileSync(targetPath, JSON.stringify(summary, null, 2), { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    fs.chmodSync(targetPath, 0o600);
  }
  return { path: targetPath };
}
