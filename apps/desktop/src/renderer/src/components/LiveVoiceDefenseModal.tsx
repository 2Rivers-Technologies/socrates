import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  DollarSign,
  EyeOff,
  GraduationCap,
  HeartPulse,
  Mic,
  PhoneOff,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Upload,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CourseCardSummary,
  ExtractedMasteryProposal,
  LiveVoiceSessionState,
  PaperBridgeStatus,
  PaperSnapshot,
  PresentationDefenseState,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

type ModalTab = 'live_voice' | 'defense' | 'paper_extractor';

export interface LiveVoiceDefenseModalProps {
  coreClient: CoreRpcClientLike;
  course: CourseCardSummary;
  lessonUuid?: string;
  visualizerId?: string;
  onLabelsStrippedChange?: (stripped: boolean) => void;
  onClose: () => void;
}

function formatSecondsMmSs(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const LiveVoiceDefenseModal: React.FC<LiveVoiceDefenseModalProps> = ({
  coreClient,
  course,
  lessonUuid,
  visualizerId,
  onLabelsStrippedChange,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>('live_voice');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Tab 1: Live Voice Tutor state
  const [liveSession, setLiveSession] = useState<LiveVoiceSessionState | null>(null);
  const [utteranceInput, setUtteranceInput] = useState('');

  // Tab 2: Presentation / Feynman Defense state
  const [defense, setDefense] = useState<PresentationDefenseState | null>(null);
  const [presentationText, setPresentationText] = useState('');
  const [qaAnswerText, setQaAnswerText] = useState('');

  // Tab 3: Phone-over-Paper & Post-Call Extractor state
  const [paperStatus, setPaperStatus] = useState<PaperBridgeStatus | null>(null);
  const [snapshots, setSnapshots] = useState<PaperSnapshot[]>([]);
  const [pendingProposals, setPendingProposals] = useState<ExtractedMasteryProposal[]>([]);

  // Automatic 15s heartbeat while Live Voice session is active
  useEffect(() => {
    if (!liveSession || liveSession.status !== 'active') return;
    const interval = setInterval(() => {
      void coreClient
        .call('live.tickHeartbeat', {
          sessionId: liveSession.sessionId,
          silenceDeltaSeconds: 15,
        })
        .then((next) => setLiveSession(next))
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(interval);
  }, [coreClient, liveSession?.sessionId, liveSession?.status]);

  // Load Paper Bridge & Pending Proposals when switching to Tab 3
  useEffect(() => {
    if (activeTab !== 'paper_extractor') return;
    let cancelled = false;
    Promise.all([
      coreClient.call('paper.getStatus', {}),
      coreClient.call('paper.listSnapshots', {}),
      coreClient.call('extractor.listPending', {}),
    ])
      .then(([status, snapRes, propRes]) => {
        if (cancelled) return;
        setPaperStatus(status);
        setSnapshots(snapRes.snapshots);
        setPendingProposals(propRes.proposals);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, coreClient]);

  // Ensure labels are restored if modal closes
  const handleClose = (): void => {
    onLabelsStrippedChange?.(false);
    onClose();
  };

  // --- Tab 1 Handlers ---
  const handleStartLive = async (): Promise<void> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const session = await coreClient.call('live.startSession', {
        courseId: course.id,
        maxSilenceSeconds: 600,
      });
      setLiveSession(session);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSendUtterance = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!liveSession || !utteranceInput.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await coreClient.call('live.sendUtterance', {
        sessionId: liveSession.sessionId,
        transcript: utteranceInput.trim(),
        includeAnalogyCheck: true,
      });
      setLiveSession(next);
      setUtteranceInput('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTickHeartbeat = async (): Promise<void> => {
    if (!liveSession) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await coreClient.call('live.tickHeartbeat', {
        sessionId: liveSession.sessionId,
        silenceDeltaSeconds: 15,
      });
      setLiveSession(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleEndLive = async (): Promise<void> => {
    if (!liveSession) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const ended = await coreClient.call('live.endSession', {
        sessionId: liveSession.sessionId,
        reason: 'user_ended',
      });
      setLiveSession(ended);

      const transcript = ended.turns
        .filter((t) => t.role === 'learner')
        .map((t) => t.transcript)
        .join('\n');
      if (transcript.trim().length > 0) {
        const extracted = await coreClient.call('extractor.extractFromTranscript', {
          sessionId: ended.sessionId,
          courseId: course.id,
          transcript,
        });
        setPendingProposals(extracted.proposals);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- Tab 2 Handlers ---
  const handleStartDefense = async (): Promise<void> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const state = await coreClient.call('defense.start', {
        courseId: course.id,
        lessonUuid,
        visualizerId,
      });
      setDefense(state);
      onLabelsStrippedChange?.(state.labelsStripped);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitPresentation = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!defense || !presentationText.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await coreClient.call('defense.submitPresentation', {
        sessionId: defense.sessionId,
        transcript: presentationText.trim(),
      });
      setDefense(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitDefenseAnswer = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!defense || !qaAnswerText.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await coreClient.call('defense.submitAnswer', {
        sessionId: defense.sessionId,
        answer: qaAnswerText.trim(),
      });
      setDefense(next);
      setQaAnswerText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- Tab 3 Handlers ---
  const handleTogglePaperBridge = async (): Promise<void> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = paperStatus?.running
        ? await coreClient.call('paper.stopBridge', {})
        : await coreClient.call('paper.startBridge', { enableLocalHttpsCa: false });
      setPaperStatus(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTestSnapshot = async (): Promise<void> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const sampleB64 = btoa('handwritten-derivation-snapshot');
      const snap = await coreClient.call('paper.submitSnapshot', {
        source: 'lan_qr_http',
        mimeType: 'image/png',
        bytesBase64: sampleB64,
        label: 'Handwritten Derivation',
      });
      setSnapshots((prev) => [snap, ...prev]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveProposal = async (
    proposalId: string,
    decision: 'approve' | 'reject',
  ): Promise<void> => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await coreClient.call('extractor.resolveProposal', { proposalId, decision });
      setPendingProposals((prev) => prev.filter((p) => p.proposalId !== proposalId));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const silenceRemaining = liveSession
    ? Math.max(0, liveSession.maxSilenceSeconds - liveSession.silenceSeconds)
    : 600;
  const budgetPct = liveSession
    ? Math.min(100, Math.round((liveSession.spentMtdUsd / liveSession.monthlyCapUsd) * 100))
    : 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Live Voice and Presentation Defense"
        className="apple-card rounded-2xl w-full max-w-3xl overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-base font-semibold text-[#1D1D1F]">
              Live Tutor &amp; Feynman Defense
            </h2>
            <span className="rounded-full bg-black/[0.05] px-2.5 py-0.5 text-[11px] font-medium text-[#6E6E73]">
              {course.title}
            </span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close live voice modal"
            className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-Tab Strip */}
        <div className="flex items-center gap-1 border-b border-black/[0.06] bg-[#FBFBFD] px-6 py-2">
          <button
            type="button"
            onClick={() => setActiveTab('live_voice')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'live_voice'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <Mic className="h-3.5 w-3.5" />
            <span>Live Voice Tutor</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('defense')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'defense'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <GraduationCap className="h-3.5 w-3.5" />
            <span>Presentation Defense</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('paper_extractor')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'paper_extractor'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <Camera className="h-3.5 w-3.5" />
            <span>Paper Bridge &amp; Mastery Approvals</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto bg-white">
          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          {/* TAB 1: LIVE VOICE TUTOR */}
          {activeTab === 'live_voice' && (
            <div className="space-y-4">
              {!liveSession ? (
                <div className="rounded-2xl border border-black/[0.08] bg-[#FBFBFD] p-6 text-center space-y-3">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[#0071E3]/10">
                    <Mic className="h-5 w-5 text-[#0071E3]" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-[#1D1D1F]">
                      Start Live Duplex Voice Session
                    </h3>
                    <p className="text-xs text-[#6E6E73] max-w-md mx-auto">
                      Includes live cents metering, 15s spend heartbeats, monthly budget cap
                      enforcement, and automatic 10-minute silence disconnect.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartLive()}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    <span>{busy ? 'Starting...' : 'Start Live Voice Session'}</span>
                  </button>
                </div>
              ) : (
                <>
                  {/* Telemetry Strip: Elapsed, Cents Meter, 10-Min Silence Countdown, Budget */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3">
                      <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73]">
                        <Clock className="h-3 w-3" />
                        <span>Elapsed</span>
                      </div>
                      <div className="mt-1 font-mono text-sm font-semibold text-[#1D1D1F]">
                        {formatSecondsMmSs(liveSession.elapsedSeconds)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3">
                      <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73]">
                        <DollarSign className="h-3 w-3 text-[#0071E3]" />
                        <span>Live Cents Meter</span>
                      </div>
                      <div
                        data-testid="live-cents-meter"
                        className="mt-1 font-mono text-sm font-semibold text-[#0071E3]"
                      >
                        ${(liveSession.estimatedCents / 100).toFixed(2)} (
                        {liveSession.estimatedCents.toFixed(1)}¢)
                      </div>
                    </div>

                    <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3">
                      <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73]">
                        <AlertCircle className="h-3 w-3 text-amber-600" />
                        <span>Silence Auto-Disconnect</span>
                      </div>
                      <div
                        data-testid="silence-countdown"
                        className="mt-1 font-mono text-sm font-semibold text-[#1D1D1F]"
                      >
                        {formatSecondsMmSs(silenceRemaining)}
                      </div>
                    </div>

                    <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-[#6E6E73]">
                        Monthly Budget
                      </div>
                      <div className="mt-1 text-xs font-semibold text-[#1D1D1F] tabular-nums">
                        ${liveSession.spentMtdUsd.toFixed(2)} / $
                        {liveSession.monthlyCapUsd.toFixed(2)}
                      </div>
                      <div className="mt-1 h-1 w-full rounded-full bg-black/[0.08] overflow-hidden">
                        <div
                          className="h-full bg-[#0071E3]"
                          style={{ width: `${budgetPct}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {liveSession.status !== 'active' && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                      Session status: <strong>{liveSession.status}</strong>
                      {liveSession.autoDisconnectedReason
                        ? ` — ${liveSession.autoDisconnectedReason}`
                        : ''}
                    </div>
                  )}

                  {/* Transcript + Metaphor Breakdown Cards */}
                  <div className="space-y-2.5 max-h-60 overflow-y-auto rounded-xl border border-black/[0.07] bg-[#FBFBFD] p-3.5">
                    {liveSession.turns.length === 0 ? (
                      <div className="text-xs text-[#6E6E73] text-center py-4">
                        Speak or type your first explanation below.
                      </div>
                    ) : (
                      liveSession.turns.map((turn) => (
                        <div key={turn.id} className="space-y-2">
                          <div
                            className={`rounded-xl px-3.5 py-2.5 text-xs ${
                              turn.role === 'learner'
                                ? 'bg-[#0071E3] text-white ml-8'
                                : 'bg-white border border-black/[0.08] text-[#1D1D1F] mr-8'
                            }`}
                          >
                            <div className="text-[10px] opacity-75 mb-0.5 uppercase tracking-wide">
                              {turn.role === 'learner' ? 'You' : 'Socrates Live Tutor'}
                            </div>
                            <p className="leading-relaxed">{turn.transcript}</p>
                          </div>

                          {turn.metaphorBreakdown && (
                            <div className="mr-8 rounded-xl border border-[#0071E3]/25 bg-[#0071E3]/[0.04] p-3 text-xs space-y-1">
                              <div className="flex items-center gap-1.5 font-semibold text-[#0071E3]">
                                <Sparkles className="h-3.5 w-3.5" />
                                <span>Metaphor Breakdown</span>
                              </div>
                              <div>
                                <strong>Analogy:</strong> {turn.metaphorBreakdown.analogy}
                              </div>
                              <div>
                                <strong>Maps To:</strong> {turn.metaphorBreakdown.mapsTo}
                              </div>
                              <div>
                                <strong>Where It Breaks Down:</strong>{' '}
                                {turn.metaphorBreakdown.breaksDownWhere}
                              </div>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {/* Utterance Form & Controls */}
                  <form onSubmit={handleSendUtterance} className="flex gap-2">
                    <input
                      type="text"
                      aria-label="Live voice utterance"
                      disabled={liveSession.status !== 'active' || busy}
                      value={utteranceInput}
                      onChange={(e) => setUtteranceInput(e.target.value)}
                      placeholder="Speak or type your reasoning..."
                      className="flex-1 rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none disabled:opacity-50"
                    />
                    <button
                      type="submit"
                      disabled={
                        liveSession.status !== 'active' || busy || !utteranceInput.trim()
                      }
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span>Send</span>
                    </button>
                  </form>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={liveSession.status !== 'active' || busy}
                      onClick={() => void handleTickHeartbeat()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 text-xs font-medium text-[#424245] hover:bg-black/[0.03] disabled:opacity-40 cursor-pointer"
                    >
                      <HeartPulse className="h-3.5 w-3.5 text-[#0071E3]" />
                      <span>15s Heartbeat Tick</span>
                    </button>

                    <button
                      type="button"
                      disabled={liveSession.status !== 'active' || busy}
                      onClick={() => void handleEndLive()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-40 cursor-pointer"
                    >
                      <PhoneOff className="h-3.5 w-3.5" />
                      <span>End Session &amp; Extract Mastery</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 2: PRESENTATION / FEYNMAN DEFENSE */}
          {activeTab === 'defense' && (
            <div className="space-y-4">
              {!defense ? (
                <div className="rounded-2xl border border-black/[0.08] bg-[#FBFBFD] p-6 text-center space-y-3">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[#0071E3]/10">
                    <GraduationCap className="h-5 w-5 text-[#0071E3]" />
                  </div>
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-[#1D1D1F]">
                      Presentation / Feynman Defense
                    </h3>
                    <p className="text-xs text-[#6E6E73] max-w-md mx-auto">
                      All diagram labels are stripped so you must explain the mechanism from
                      memory, followed by strict Socratic Q&amp;A.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleStartDefense()}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#0071E3] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    <span>{busy ? 'Starting...' : 'Start Presentation Defense'}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Prominent Labels Stripped Badge + Score */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 border border-amber-300 px-3 py-1 text-xs font-semibold text-amber-950">
                      <EyeOff className="h-3.5 w-3.5" />
                      <span>Labels Stripped — Explain From Memory</span>
                    </span>
                    <span className="rounded-full bg-[#0071E3]/10 px-3 py-1 text-xs font-semibold text-[#0071E3]">
                      Defense Score: {Math.round(defense.scorePercent)}%
                    </span>
                  </div>

                  {/* Rubric Checklist */}
                  <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3.5 space-y-2">
                    <div className="text-xs font-semibold text-[#1D1D1F]">
                      Rubric Checklist ({defense.coveredPoints.length}/
                      {defense.rubricPoints.length} covered)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                      {defense.rubricPoints.map((pt) => {
                        const covered = defense.coveredPoints.includes(pt);
                        return (
                          <div key={pt} className="flex items-center gap-1.5">
                            {covered ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-[#86868B] shrink-0" />
                            )}
                            <span
                              className={covered ? 'text-[#1D1D1F] font-medium' : 'text-[#6E6E73]'}
                            >
                              {pt}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {defense.phase === 'presenting' && (
                    <form onSubmit={handleSubmitPresentation} className="space-y-3">
                      <label className="block text-xs font-medium text-[#1D1D1F]">
                        Deliver Your Explanation (Phase 1)
                      </label>
                      <textarea
                        aria-label="Defense presentation"
                        value={presentationText}
                        onChange={(e) => setPresentationText(e.target.value)}
                        rows={5}
                        placeholder="Explain the full mechanism clearly from memory..."
                        className="w-full rounded-xl border border-black/[0.12] bg-[#FBFBFD] px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                      />
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={busy || !presentationText.trim()}
                          className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                        >
                          Submit Presentation
                        </button>
                      </div>
                    </form>
                  )}

                  {(defense.phase === 'socratic_qa' || defense.phase === 'completed') && (
                    <div className="space-y-3">
                      {defense.qaTurns.map((qa, idx) => (
                        <div
                          key={idx}
                          className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3 text-xs space-y-1.5"
                        >
                          <div className="font-semibold text-[#1D1D1F]">Q: {qa.question}</div>
                          {qa.answer && <div className="text-[#424245]">A: {qa.answer}</div>}
                          {qa.feedback && (
                            <div className="text-[#0071E3] font-medium">{qa.feedback}</div>
                          )}
                        </div>
                      ))}

                      {defense.phase === 'socratic_qa' && defense.currentQuestion && (
                        <form onSubmit={handleSubmitDefenseAnswer} className="space-y-2.5">
                          <div className="rounded-xl border border-[#0071E3]/25 bg-[#0071E3]/[0.04] p-3 text-xs font-medium text-[#1D1D1F]">
                            {defense.currentQuestion}
                          </div>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              aria-label="Socratic defense answer"
                              value={qaAnswerText}
                              onChange={(e) => setQaAnswerText(e.target.value)}
                              placeholder="Defend your reasoning..."
                              className="flex-1 rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                            />
                            <button
                              type="submit"
                              disabled={busy || !qaAnswerText.trim()}
                              className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                            >
                              Submit Answer
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: PHONE-OVER-PAPER & POST-CALL EXTRACTOR */}
          {activeTab === 'paper_extractor' && (
            <div className="space-y-6">
              {/* Phone-over-Paper Bridge */}
              <div className="rounded-2xl border border-black/[0.08] bg-[#FBFBFD] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wifi className="h-4 w-4 text-[#0071E3]" />
                    <h3 className="text-xs font-semibold text-[#1D1D1F]">
                      Phone-over-Paper Bridge (Carbon #6)
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTestSnapshot()}
                      className="inline-flex items-center gap-1 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1 text-[11px] font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
                    >
                      <Upload className="h-3 w-3" />
                      <span>Upload Test Snapshot</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTogglePaperBridge()}
                      className={`rounded-lg px-3 py-1 text-[11px] font-medium text-white cursor-pointer ${
                        paperStatus?.running ? 'bg-red-600' : 'bg-[#0071E3]'
                      }`}
                    >
                      {paperStatus?.running ? 'Stop LAN Bridge' : 'Start LAN Bridge'}
                    </button>
                  </div>
                </div>

                {paperStatus && (
                  <div className="text-[11px] text-[#424245] space-y-1">
                    <div>
                      Continuity Camera:{' '}
                      <strong>
                        {paperStatus.continuityCameraSupported ? 'Ready' : 'LAN QR Mode'}
                      </strong>
                    </div>
                    {paperStatus.lanHttpUrl && (
                      <div>
                        Zero-Cert LAN QR URL:{' '}
                        <code className="font-mono text-[#0071E3]">
                          {paperStatus.lanHttpUrl}
                        </code>
                      </div>
                    )}
                    {paperStatus.caCertUrl && (
                      <div>
                        Optional Local CA:{' '}
                        <code className="font-mono">{paperStatus.caCertUrl}</code>
                      </div>
                    )}
                  </div>
                )}

                {snapshots.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                    {snapshots.map((snap) => (
                      <div
                        key={snap.id}
                        className="rounded-xl border border-black/[0.08] bg-white p-2 text-[11px] space-y-1"
                      >
                        <div className="font-medium text-[#1D1D1F] truncate">
                          {snap.label || snap.source}
                        </div>
                        <div className="text-[10px] text-[#6E6E73]">
                          {snap.mimeType} · {snap.capturedAt.slice(0, 10)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Post-Session Mastery Proposals */}
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  <h3 className="text-xs font-semibold text-[#1D1D1F]">
                    Post-Session Mastery Proposals ({pendingProposals.length} pending)
                  </h3>
                </div>

                {pendingProposals.length === 0 ? (
                  <div className="rounded-xl border border-black/[0.07] bg-[#FBFBFD] p-4 text-xs text-[#6E6E73]">
                    No pending proposals. End a Live Voice session to extract unprompted recall
                    proposals.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {pendingProposals.map((prop) => (
                      <div
                        key={prop.proposalId}
                        className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3.5 space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[#1D1D1F]">
                            {prop.conceptTitle}
                          </span>
                          <span className="rounded-full bg-[#0071E3]/10 px-2 py-0.5 text-[10px] font-semibold text-[#0071E3]">
                            Level {prop.proposedMasteryLevel}/5
                          </span>
                        </div>
                        <blockquote className="rounded-lg bg-white border border-black/[0.06] px-3 py-2 italic text-[#424245]">
                          &ldquo;{prop.verbatimQuote}&rdquo;
                        </blockquote>
                        <p className="text-[11px] text-[#6E6E73]">{prop.rationale}</p>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveProposal(prop.proposalId, 'reject')}
                            className="inline-flex items-center gap-1 rounded-lg border border-black/[0.1] bg-white px-3 py-1 text-[11px] font-medium text-[#424245] hover:bg-black/[0.04] cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                            <span>Reject</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveProposal(prop.proposalId, 'approve')}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-emerald-700 cursor-pointer"
                          >
                            <Check className="h-3 w-3" />
                            <span>Approve</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
