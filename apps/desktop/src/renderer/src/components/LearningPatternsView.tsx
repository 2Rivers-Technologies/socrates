import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Brain,
  CheckCircle2,
  Download,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
} from 'lucide-react';
import type {
  AdaptiveLearningProfile,
  CognitiveProfileDocument,
  CoreRpcResult,
  CourseCardSummary,
  LearningPatternsReport,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

type CrossConceptRecommendationsResult = CoreRpcResult<'dkt.getRecommendations'>;
type TrainVerticalDktResult = CoreRpcResult<'dkt.trainVertical'>;

export interface LearningPatternsViewProps {
  coreClient: CoreRpcClientLike;
  courseId?: string;
  courses?: CourseCardSummary[];
}

const DEFAULT_ADAPTIVE: AdaptiveLearningProfile = {
  priorWeight: 0.5,
  observedWeight: 0.5,
  observedReviews: 0,
  maxNovelElementsPerChunk: 4,
  workedExampleStepGranularity: 'standard',
  hintDelaySeconds: 15,
  suppressSpeedPenalties: false,
  entryModalityRamp: 'dual_coding_balanced',
  rationale: [],
  varkRejected: true,
};

function normalizeVertical(domain: string): string {
  const normalized = domain
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || 'general';
}

function fmtPct(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return `${Math.round(value)}%`;
}

function fmtBias(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

function calibrationBiasLabel(biasPct: number): string {
  if (biasPct > 5) return 'overconfident';
  if (biasPct < -5) return 'underconfident';
  return 'calibrated';
}

function modalityRampLabel(ramp: AdaptiveLearningProfile['entryModalityRamp']): string {
  if (ramp === 'concrete_visual_first') return 'Concrete Visual First';
  if (ramp === 'verbal_definition_first') return 'Verbal Definition First';
  return 'Dual-Coding Balanced';
}

export const LearningPatternsView: React.FC<LearningPatternsViewProps> = ({
  coreClient,
  courseId,
  courses = [],
}) => {
  const [report, setReport] = useState<LearningPatternsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [vertical, setVertical] = useState<string>('medicine');
  const [dktTraining, setDktTraining] = useState(false);
  const [dktResult, setDktResult] = useState<TrainVerticalDktResult | null>(null);
  const [dktError, setDktError] = useState<string | null>(null);
  const [predicting, setPredicting] = useState(false);
  const [recommendations, setRecommendations] =
    useState<CrossConceptRecommendationsResult | null>(null);

  const [profile, setProfile] = useState<CognitiveProfileDocument | null>(null);
  const [adaptive, setAdaptive] = useState<AdaptiveLearningProfile>(DEFAULT_ADAPTIVE);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [iqText, setIqText] = useState('');
  const [importingIq, setImportingIq] = useState(false);
  const [iqError, setIqError] = useState<string | null>(null);
  const [iqSavedPath, setIqSavedPath] = useState<string | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportPath, setExportPath] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const verticalOptions = useMemo(() => {
    const values = new Set<string>(['medicine', 'computer_science']);
    for (const course of courses) {
      if (course.domain) values.add(normalizeVertical(course.domain));
    }
    if (vertical) values.add(vertical);
    return Array.from(values);
  }, [courses, vertical]);

  useEffect(() => {
    if (courses.length === 0) return;
    const first = normalizeVertical(courses[0]!.domain || '');
    if (first) {
      setVertical((prev) => (prev === 'medicine' && first !== 'medicine' ? first : prev));
    }
  }, [courses]);

  const loadReport = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await coreClient.call('analytics.getLearningPatterns', {
        ...(courseId ? { courseId } : {}),
      });
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [coreClient, courseId]);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      await loadReport();
      if (cancelled) return;
      try {
        const cog = await coreClient.call('cognitive.getProfile', {});
        if (!cancelled) {
          setProfile(cog.profile);
          setAdaptive(cog.adaptive);
          setProfileLoaded(true);
        }
      } catch {
        if (!cancelled) setProfileLoaded(true);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [coreClient, loadReport]);

  const handleExportSummary = async (): Promise<void> => {
    setExporting(true);
    setExportError(null);
    try {
      const res = await coreClient.call('analytics.exportLearnerSummary', {
        ...(courseId ? { courseId } : {}),
      });
      setExportPath(res.path);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleTrainDkt = async (): Promise<void> => {
    if (!vertical.trim()) return;
    setDktTraining(true);
    setDktError(null);
    try {
      const res = await coreClient.call('dkt.trainVertical', {
        vertical: vertical.trim(),
      });
      setDktResult(res);
    } catch (err) {
      setDktError(err instanceof Error ? err.message : String(err));
    } finally {
      setDktTraining(false);
    }
  };

  const handlePredictWeak = async (): Promise<void> => {
    if (!vertical.trim()) return;
    setPredicting(true);
    setDktError(null);
    try {
      const res = await coreClient.call('dkt.getRecommendations', {
        vertical: vertical.trim(),
      });
      setRecommendations(res);
    } catch (err) {
      setDktError(err instanceof Error ? err.message : String(err));
    } finally {
      setPredicting(false);
    }
  };

  const handleImportIq = async (): Promise<void> => {
    if (!iqText.trim()) return;
    setImportingIq(true);
    setIqError(null);
    try {
      const res = await coreClient.call('cognitive.importIqReport', {
        rawText: iqText,
      });
      setProfile(res.profile);
      setAdaptive(res.adaptive);
      setProfileLoaded(true);
      setIqSavedPath(res.path);
      setIqText('');
    } catch (err) {
      setIqError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingIq(false);
    }
  };

  const handleDeleteProfile = async (): Promise<void> => {
    setImportingIq(true);
    setIqError(null);
    try {
      await coreClient.call('cognitive.deleteProfile', {});
      setProfile(null);
      setIqSavedPath(null);
      setAdaptive(DEFAULT_ADAPTIVE);
    } catch (err) {
      setIqError(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingIq(false);
    }
  };

  const stabilityMax = Math.max(
    1,
    ...(report?.fsrsStabilityDistribution.map((b) => b.cardCount) ?? [1]),
  );
  const timeMaxAccuracy = Math.max(
    1,
    ...(report?.timeOfDayRetention.map((b) => b.accuracyPct) ?? [1]),
  );
  const biasPct = report?.confidenceCalibration.biasPct ?? 0;
  const biasLabel = calibrationBiasLabel(biasPct);

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Learning Patterns</h1>
          <p className="text-sm text-[#6E6E73]">
            Deterministic, local-first analytics of your recall, calibration, and study rhythm.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadReport()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* ================================================================
          1. Observed Learning Patterns
         ================================================================ */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-[#0071E3]" />
          <h2 className="text-base font-semibold tracking-tight">Observed Learning Patterns</h2>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
          >
            {error}
          </div>
        )}

        {loading && !report ? (
          <div className="apple-card rounded-2xl p-8 text-sm text-[#6E6E73]">
            Analyzing your local review history…
          </div>
        ) : report ? (
          <div className="space-y-4">
            {/* KPI strip */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="apple-card rounded-2xl p-4">
                <div className="text-[11px] text-[#6E6E73]">Total Reviews</div>
                <div className="mt-1 text-xl font-semibold">
                  {report.overview.totalReviews}
                </div>
              </div>
              <div className="apple-card rounded-2xl p-4">
                <div className="text-[11px] text-[#6E6E73]">Overall Accuracy %</div>
                <div className="mt-1 text-xl font-semibold">
                  {fmtPct(report.overview.overallAccuracyPct)}
                </div>
              </div>
              <div className="apple-card rounded-2xl p-4">
                <div className="text-[11px] text-[#6E6E73]">Median FSRS Stability (days)</div>
                <div className="mt-1 text-xl font-semibold">
                  {report.overview.medianStabilityDays}d
                </div>
              </div>
              <div className="apple-card rounded-2xl p-4">
                <div className="text-[11px] text-[#6E6E73]">Mean Response Time</div>
                <div className="mt-1 text-xl font-semibold">
                  {Math.round(report.overview.meanResponseMs)} ms
                </div>
              </div>
              <div className="apple-card rounded-2xl p-4">
                <div className="text-[11px] text-[#6E6E73]">Active Study Minutes</div>
                <div className="mt-1 text-xl font-semibold">
                  {Math.round(report.overview.totalStudyMinutes)} min
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Stability distribution */}
              <div className="apple-card rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-semibold">FSRS Stability Distribution</h3>
                <div className="space-y-2">
                  {report.fsrsStabilityDistribution.map((bucket) => {
                    const widthPct = Math.round((bucket.cardCount / stabilityMax) * 100);
                    return (
                      <div
                        key={bucket.bucket}
                        data-testid={`stability-bucket-${bucket.bucket}`}
                        className="space-y-1"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-[#1D1D1F]">{bucket.bucket}</span>
                          <span className="text-[#6E6E73]">
                            {bucket.cardCount} cards · {fmtPct(bucket.averageRetrievability * 100)}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-black/[0.05]">
                          <div
                            className="h-full rounded-full bg-[#0071E3]"
                            style={{ width: `${Math.max(2, widthPct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Confidence calibration */}
              <div className="apple-card rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Confidence Calibration Curve</h3>
                  <span
                    data-testid="calibration-bias-badge"
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      biasLabel === 'overconfident'
                        ? 'bg-amber-50 text-amber-800 border border-amber-200/70'
                        : biasLabel === 'underconfident'
                          ? 'bg-sky-50 text-sky-800 border border-sky-200/70'
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                    }`}
                  >
                    Bias {fmtBias(biasPct)} · {biasLabel}
                  </span>
                </div>
                <div className="space-y-2">
                  {report.confidenceCalibration.buckets.map((bucket) => (
                    <div
                      key={bucket.label}
                      data-testid={`calibration-bucket-${bucket.label}`}
                      className="space-y-1"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-medium text-[#1D1D1F]">{bucket.label}</span>
                        <span className="text-[#6E6E73]">
                          Predicted {Math.round(bucket.meanPredictedPct)}% · Actual{' '}
                          {Math.round(bucket.meanActualPct)}% (n={bucket.count})
                        </span>
                      </div>
                      <div className="space-y-1">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.05]">
                          <div
                            className="h-full rounded-full bg-[#6E6E73]/60"
                            style={{
                              width: `${Math.max(2, Math.min(100, bucket.meanPredictedPct))}%`,
                            }}
                          />
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.05]">
                          <div
                            className="h-full rounded-full bg-[#0071E3]"
                            style={{
                              width: `${Math.max(2, Math.min(100, bucket.meanActualPct))}%`,
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Modality ROI */}
              <div className="apple-card rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-semibold">Modality ROI</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead className="text-[#6E6E73]">
                      <tr>
                        <th className="py-1.5 pr-2 font-medium">Modality</th>
                        <th className="py-1.5 pr-2 font-medium">Accuracy</th>
                        <th className="py-1.5 pr-2 font-medium">Stability Gain</th>
                        <th className="py-1.5 font-medium">ROI Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.modalityRoi.map((row) => (
                        <tr key={row.modality} className="border-t border-black/[0.05]">
                          <td className="py-1.5 pr-2 font-medium text-[#1D1D1F]">
                            {row.modality}
                          </td>
                          <td className="py-1.5 pr-2">{fmtPct(row.accuracyPct)}</td>
                          <td className="py-1.5 pr-2">
                            +{row.avgStabilityGainDays.toFixed(1)}d
                          </td>
                          <td className="py-1.5">{row.roiScore.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Time-of-day retention */}
              <div className="apple-card rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Time-of-Day Retention</h3>
                  {report.peakStudyBucket && (
                    <span className="rounded-full bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                      Peak: {report.peakStudyBucket}
                    </span>
                  )}
                </div>
                <div className="space-y-2">
                  {report.timeOfDayRetention.map((bucket) => {
                    const isPeak = bucket.bucket === report.peakStudyBucket;
                    const widthPct = Math.round((bucket.accuracyPct / timeMaxAccuracy) * 100);
                    return (
                      <div
                        key={bucket.bucket}
                        data-testid={`time-bucket-${bucket.bucket}`}
                        data-peak={isPeak ? 'true' : 'false'}
                        className="space-y-1"
                      >
                        <div className="flex items-center justify-between text-[11px]">
                          <span
                            className={`font-medium ${
                              isPeak ? 'text-emerald-700' : 'text-[#1D1D1F]'
                            }`}
                          >
                            {bucket.label}
                            {isPeak ? ' · Peak' : ''}
                          </span>
                          <span className="text-[#6E6E73]">
                            {fmtPct(bucket.accuracyPct)} · n={bucket.attempts}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-black/[0.05]">
                          <div
                            className={`h-full rounded-full ${
                              isPeak ? 'bg-emerald-500' : 'bg-[#0071E3]/70'
                            }`}
                            style={{ width: `${Math.max(2, widthPct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Error breakdown + insights + export */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="apple-card rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-semibold">Error Breakdown</h3>
                <div className="flex flex-wrap gap-2 text-[11px]">
                  <span className="rounded-full bg-amber-50 border border-amber-200/70 px-2.5 py-1 text-amber-800">
                    Total misses: {report.errorBreakdown.totalMisses}
                  </span>
                  <span className="rounded-full bg-red-50 border border-red-200/70 px-2.5 py-1 text-red-700">
                    High-confidence misses: {report.errorBreakdown.highConfidenceMisses}
                  </span>
                </div>
                {report.errorBreakdown.repeatLapseConcepts.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium uppercase tracking-wide text-[#6E6E73]">
                      Repeat-lapse concepts
                    </div>
                    {report.errorBreakdown.repeatLapseConcepts.map((concept) => (
                      <div
                        key={concept.conceptId}
                        className="flex items-center justify-between rounded-lg border border-black/[0.06] px-3 py-1.5 text-[11px]"
                      >
                        <span className="font-medium text-[#1D1D1F]">{concept.title}</span>
                        <span className="text-[#6E6E73]">
                          {concept.lapses} lapses · {fmtPct(concept.accuracyPct)} accuracy
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-[#6E6E73]">
                    No repeat-lapse concepts recorded yet.
                  </div>
                )}
              </div>

              <div className="apple-card rounded-2xl p-5 space-y-3">
                <h3 className="text-sm font-semibold">Actionable Insights</h3>
                <ul className="space-y-2">
                  {report.actionableInsights.map((insight, idx) => (
                    <li key={`${idx}-${insight}`} className="flex items-start gap-2 text-xs">
                      <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0071E3]" />
                      <span>{insight}</span>
                    </li>
                  ))}
                </ul>
                <div className="pt-1 space-y-2">
                  <button
                    type="button"
                    onClick={() => void handleExportSummary()}
                    disabled={exporting}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>
                      {exporting ? 'Exporting…' : 'Export learner-profile-summary.json'}
                    </span>
                  </button>
                  {exportPath && (
                    <div
                      data-testid="export-confirmation"
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800"
                    >
                      Saved privately to {exportPath}
                    </div>
                  )}
                  {exportError && (
                    <div className="text-[11px] text-red-700">{exportError}</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* ================================================================
          2. Per-Vertical Deep Knowledge Tracing
         ================================================================ */}
      <section className="apple-card rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-[#0071E3]" />
          <h2 className="text-base font-semibold tracking-tight">
            Per-Vertical Deep Knowledge Tracing
          </h2>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="dkt-vertical-select" className="block text-[11px] font-medium text-[#6E6E73]">
              Vertical
            </label>
            <select
              id="dkt-vertical-select"
              aria-label="Vertical"
              value={vertical}
              onChange={(e) => setVertical(e.target.value)}
              className="mt-1 rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
            >
              {verticalOptions.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="dkt-custom-vertical" className="block text-[11px] font-medium text-[#6E6E73]">
              Custom vertical
            </label>
            <input
              id="dkt-custom-vertical"
              aria-label="Custom vertical"
              value={vertical}
              onChange={(e) => setVertical(e.target.value)}
              className="mt-1 rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
              placeholder="e.g. medicine"
            />
          </div>
          <button
            type="button"
            onClick={() => void handleTrainDkt()}
            disabled={dktTraining || !vertical.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1D1D1F] px-4 py-2 text-xs font-semibold text-white hover:bg-black disabled:opacity-50 cursor-pointer"
          >
            <Brain className="h-3.5 w-3.5" />
            <span>{dktTraining ? 'Training…' : 'Train Vertical DKT'}</span>
          </button>
          <button
            type="button"
            onClick={() => void handlePredictWeak()}
            disabled={predicting || !vertical.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.12] bg-white px-4 py-2 text-xs font-semibold text-[#1D1D1F] hover:bg-black/[0.03] disabled:opacity-50 cursor-pointer"
          >
            <Activity className="h-3.5 w-3.5" />
            <span>
              {predicting ? 'Predicting…' : 'Predict Weak / Untested Concepts'}
            </span>
          </button>
        </div>

        {dktError && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
            {dktError}
          </div>
        )}

        {dktResult && (
          <div
            data-testid="dkt-training-result"
            className="grid grid-cols-2 md:grid-cols-4 gap-3 rounded-xl border border-black/[0.06] bg-black/[0.02] p-4"
          >
            <div>
              <div className="text-[11px] text-[#6E6E73]">Trained samples</div>
              <div className="text-sm font-semibold">{dktResult.trainedSamples}</div>
            </div>
            <div>
              <div className="text-[11px] text-[#6E6E73]">Final Loss</div>
              <div className="text-sm font-semibold">
                {dktResult.initialLoss.toFixed(3)} → {dktResult.finalLoss.toFixed(3)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#6E6E73]">ROC-AUC</div>
              <div className="text-sm font-semibold">
                {dktResult.validationAuc !== null
                  ? dktResult.validationAuc.toFixed(3)
                  : dktResult.trainAuc !== null
                    ? dktResult.trainAuc.toFixed(3)
                    : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#6E6E73]">Model</div>
              <div className="text-sm font-semibold">
                v{dktResult.modelVersion} · {dktResult.persisted ? 'Persisted' : 'In-memory'}
              </div>
            </div>
          </div>
        )}

        {recommendations && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Predict Weak / Untested Concepts</h3>
              <span className="text-[11px] text-[#6E6E73]">
                Source: {recommendations.modelSource}
              </span>
            </div>
            {recommendations.recommendations.length === 0 ? (
              <div className="text-xs text-[#6E6E73]">
                No weak or untested concepts detected in this vertical.
              </div>
            ) : (
              <div className="space-y-2">
                {recommendations.recommendations.map((rec) => (
                  <div
                    key={rec.conceptId}
                    data-testid={`dkt-rec-${rec.conceptId}`}
                    className="rounded-xl border border-black/[0.07] bg-white px-4 py-3 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-medium text-[#1D1D1F]">{rec.title}</span>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span
                          data-testid="dkt-mastery-prob"
                          className="rounded-full bg-[#0071E3]/10 px-2 py-0.5 font-medium text-[#0071E3]"
                        >
                          DKT mastery {fmtPct(rec.dktMasteryProb * 100)}
                        </span>
                        <span
                          data-testid="fsrs-retrievability"
                          className="rounded-full bg-black/[0.05] px-2 py-0.5 font-medium text-[#424245]"
                        >
                          FSRS retrievability{' '}
                          {rec.fsrsRetrievability !== null
                            ? fmtPct(rec.fsrsRetrievability * 100)
                            : 'untested'}
                        </span>
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-800">
                          {rec.reason.replace(/_/g, ' ')}
                        </span>
                      </div>
                    </div>
                    <div data-testid="weak-prerequisites" className="text-[11px] text-[#6E6E73]">
                      Weak prerequisites:{' '}
                      {rec.weakPrerequisiteTitles.length > 0
                        ? rec.weakPrerequisiteTitles.join(', ')
                        : 'none'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* ================================================================
          3. Cognitive Profile & Psychiatric IQ Report Import
         ================================================================ */}
      <section className="apple-card rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-base font-semibold tracking-tight">
              Cognitive Profile &amp; Psychiatric IQ Report Import
            </h2>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.045] px-2.5 py-1 text-[11px] font-medium text-[#424245]">
            <Lock className="h-3 w-3" />
            <span>
              Stored strictly in private/cognitive_profile.json — never exported.
            </span>
          </span>
        </div>

        <div className="rounded-xl border border-sky-200/70 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
          Uses validated psychometric dimensions (WMI, PSI, VCI, FRI/PRI) as Day-1 Bayesian
          priors progressively overridden by real review patterns. Debunked VARK styles are
          rejected.
        </div>

        <div className="space-y-2">
          <label
            htmlFor="iq-report-textarea"
            className="block text-[11px] font-medium text-[#6E6E73]"
          >
            Paste WAIS/WISC/neuropsych report (or quick JSON)
          </label>
          <textarea
            id="iq-report-textarea"
            aria-label="WAIS/WISC/neuropsych report"
            value={iqText}
            onChange={(e) => setIqText(e.target.value)}
            rows={4}
            placeholder='e.g. WAIS-IV: FSIQ 126, VCI 132, FRI 118, WMI 112, PSI 104 ...'
            className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleImportIq()}
              disabled={importingIq || !iqText.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{importingIq ? 'Importing…' : 'Import IQ Report'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteProfile()}
              disabled={importingIq || (!profile && !profileLoaded)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete Profile</span>
            </button>
            {iqSavedPath && (
              <span className="text-[11px] text-emerald-700">Saved privately to {iqSavedPath}</span>
            )}
          </div>
          {iqError && (
            <div role="alert" className="text-[11px] text-red-700">
              {iqError}
            </div>
          )}
        </div>

        {profile ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-black/[0.05] px-2.5 py-1 text-[11px] font-medium text-[#424245]">
                {profile.sourceInstrument}
              </span>
              <span className="text-[11px] text-[#6E6E73]">
                Imported {profile.importedAt.slice(0, 10)}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              {profile.indices.fsiq !== undefined && (
                <span className="rounded-full bg-[#0071E3]/10 px-3 py-1 text-xs font-semibold text-[#0071E3]">
                  FSIQ {profile.indices.fsiq}
                </span>
              )}
              {profile.indices.vci !== undefined && (
                <span className="rounded-full bg-black/[0.05] px-3 py-1 text-xs font-semibold text-[#1D1D1F]">
                  VCI {profile.indices.vci}
                </span>
              )}
              {(profile.indices.fri !== undefined || profile.indices.pri !== undefined) && (
                <span className="rounded-full bg-black/[0.05] px-3 py-1 text-xs font-semibold text-[#1D1D1F]">
                  FRI/PRI {profile.indices.fri ?? profile.indices.pri}
                </span>
              )}
              {profile.indices.wmi !== undefined && (
                <span className="rounded-full bg-black/[0.05] px-3 py-1 text-xs font-semibold text-[#1D1D1F]">
                  WMI {profile.indices.wmi}
                </span>
              )}
              {profile.indices.psi !== undefined && (
                <span className="rounded-full bg-black/[0.05] px-3 py-1 text-xs font-semibold text-[#1D1D1F]">
                  PSI {profile.indices.psi}
                </span>
              )}
              {profile.indices.vsi !== undefined && (
                <span className="rounded-full bg-black/[0.05] px-3 py-1 text-xs font-semibold text-[#1D1D1F]">
                  VSI {profile.indices.vsi}
                </span>
              )}
            </div>

            {profile.ignoredVarkWarning && (
              <div
                role="alert"
                className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              >
                VARK learning-style claims were detected in this report and ignored — VARK styles
                are debunked and rejected by this app.
              </div>
            )}

            {profile.asymmetries.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-medium uppercase tracking-wide text-[#6E6E73]">
                  Detected asymmetries
                </div>
                <ul className="space-y-1">
                  {profile.asymmetries.map((asymmetry, idx) => (
                    <li
                      key={`${idx}-${asymmetry}`}
                      className="flex items-start gap-2 text-xs text-[#424245]"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                      <span>{asymmetry}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          <div className="text-xs text-[#6E6E73]">
            No cognitive profile imported yet. Day-1 Bayesian priors default to balanced
            dual-coding.
          </div>
        )}

        <div className="rounded-xl border border-black/[0.07] bg-black/[0.02] p-4 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <h3 className="text-sm font-semibold">Bayesian Adaptive Profile</h3>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
            <div>
              <div className="text-[11px] text-[#6E6E73]">Prior Weight %</div>
              <div className="text-base font-semibold" data-testid="prior-weight">
                {Math.round(adaptive.priorWeight * 100)}%
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#6E6E73]">Observed Weight %</div>
              <div className="text-base font-semibold" data-testid="observed-weight">
                {Math.round(adaptive.observedWeight * 100)}%
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#6E6E73]">Max Novel Elements/Chunk</div>
              <div className="text-base font-semibold">{adaptive.maxNovelElementsPerChunk}</div>
            </div>
            <div>
              <div className="text-[11px] text-[#6E6E73]">Hint Delay (s)</div>
              <div className="text-base font-semibold">{adaptive.hintDelaySeconds}</div>
            </div>
            <div>
              <div className="text-[11px] text-[#6E6E73]">Entry Modality Ramp</div>
              <div className="text-sm font-semibold">
                {modalityRampLabel(adaptive.entryModalityRamp)}
              </div>
              <div className="font-mono text-[10px] text-[#6E6E73]">
                {adaptive.entryModalityRamp}
              </div>
            </div>
          </div>
          <div className="text-[11px] text-[#6E6E73]">
            Observed reviews: {adaptive.observedReviews} · VARK rejected:{' '}
            {adaptive.varkRejected ? 'yes' : 'no'}
          </div>
          {adaptive.rationale.length > 0 && (
            <ul className="space-y-1 text-[11px] text-[#424245]">
              {adaptive.rationale.map((line, idx) => (
                <li key={`${idx}-${line}`} className="flex items-start gap-1.5">
                  <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-600" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
};

export default LearningPatternsView;
