import { randomUUID } from 'node:crypto';
import type {
  LiveVoiceSessionState,
  LiveVoiceTurn,
  MetaphorBreakdown,
  ProviderModelRef,
} from '@socrates/contracts';
import type { LlmAdapter, LlmMessage } from './adapters.js';
import {
  BudgetCapExceededError,
  type SpendBudgetGate,
} from './budget-gate.js';
import { getDefaultSystemPrompt } from './defaults.js';
import type { ProviderRouter } from './router.js';

export const MAX_LIVE_SILENCE_SECONDS = 600 as const;
export const DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 15 as const;
export const DEFAULT_LIVE_USD_PER_MINUTE = 0.04;

export const SILENCE_AUTO_DISCONNECT_REASON =
  'Auto-disconnected after 10 minutes of silence to protect your budget.';
export const BUDGET_CAPPED_REASON =
  'Live voice session stopped: monthly AI budget cap reached.';

const DEFAULT_LIVE_VOICE_MODEL: ProviderModelRef = {
  providerId: 'gemini',
  modelId: 'gemini-live-duplex-1',
  displayName: 'Gemini Live Duplex 1',
  burnTier: 'red',
  supportsWebGrounding: true,
  estimatedInputUsdPer1M: 3.0,
  estimatedOutputUsdPer1M: 12.0,
};

export class LiveSessionInactiveError extends Error {
  readonly sessionId: string;
  readonly status: LiveVoiceSessionState['status'];
  readonly reason: string | null;

  constructor(
    sessionId: string,
    status: LiveVoiceSessionState['status'],
    reason: string | null,
  ) {
    super(
      reason ??
        `Live voice session "${sessionId}" is not active (status: ${status})`,
    );
    this.name = 'LiveSessionInactiveError';
    this.sessionId = sessionId;
    this.status = status;
    this.reason = reason;
  }
}

export class LiveSessionNotFoundError extends Error {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(`Live voice session "${sessionId}" not found`);
    this.name = 'LiveSessionNotFoundError';
    this.sessionId = sessionId;
  }
}

export interface LiveDuplexSessionOptions {
  sessionId?: string;
  courseId?: string | null;
  conceptId?: string | null;
  /** Hard-capped at 600 seconds (10 minutes) per Invariant #9. */
  maxSilenceSeconds?: number;
  budgetGate: SpendBudgetGate;
  /** USD per minute of active duplex voice stream (default $0.04/min = 1c per 15s). */
  usdPerMinute?: number;
  heartbeatIntervalSeconds?: number;
  router?: ProviderRouter;
  adapter?: LlmAdapter;
  adapterApiKey?: string;
  liveVoiceModel?: ProviderModelRef;
  now?: () => Date;
}

export interface SendUtteranceOptions {
  includeAnalogyCheck?: boolean;
  systemPrompt?: string;
}

const ANALOGY_HINT_REGEX =
  /\b(analogy|metaphor|like a|like an|imagine|similar to|compare|pump|pipe|water|circuit|traffic|highway|engine|battery)\b/i;

function buildMetaphorBreakdownIfApplicable(
  learnerTranscript: string,
  tutorReply: string,
): MetaphorBreakdown | null {
  const combined = `${learnerTranscript}\n${tutorReply}`;
  if (!ANALOGY_HINT_REGEX.test(combined)) {
    return null;
  }

  const lower = combined.toLowerCase();
  if (lower.includes('pump') || lower.includes('pipe') || lower.includes('water')) {
    return {
      analogy: 'Fluid flowing through pressurized pipes driven by a mechanical pump',
      mapsTo: 'Pressure gradients driving flow rate against downstream resistance',
      breaksDownWhere:
        'Living vessels actively constrict, dilate, and stretch with nonlinear compliance rather than acting as rigid plumbing.',
    };
  }
  if (lower.includes('circuit') || lower.includes('battery')) {
    return {
      analogy: 'Voltage pushing electrical current through resistors in a circuit',
      mapsTo: 'Driving potential proportional to flow multiplied by resistance',
      breaksDownWhere:
        'Real biological or physical systems exhibit pulsatile waves, turbulence, and feedback regulation beyond simple linear Ohm’s law.',
    };
  }

  return {
    analogy: 'Everyday mental model used to anchor the underlying mechanism',
    mapsTo: 'Core causal direction and proportional relationship of the target concept',
    breaksDownWhere:
      'Edge cases, nonlinear thresholds, and quantitative constraints diverge from the simplified analogy.',
  };
}

function generateOfflineLiveReply(
  learnerTranscript: string,
  conceptId: string | null,
): string {
  const snippet = learnerTranscript.trim().slice(0, 140);
  const topicSuffix = conceptId ? ` on ${conceptId}` : '';
  if (ANALOGY_HINT_REGEX.test(learnerTranscript)) {
    return `Good intuition${topicSuffix} — you compared it using "${snippet}". Before we trust that analogy, what exact physical variable does it map to, and where does the analogy break down?`;
  }
  return `Got it${topicSuffix}: "${snippet}". Now test your model — what would change first if the primary driving variable doubled?`;
}

/**
 * Single Gemini Live Duplex 1 session controller enforcing:
 * - Invariant #9 (Live Voice Safety): live cents meter, 15s idempotent spend
 *   heartbeats, and hard auto-disconnect at >= 600s (10 min) of silence.
 * - Carbon #12: atomic SpendBudgetGate reservation & idempotent settlement.
 */
export class LiveDuplexSessionController {
  readonly sessionId: string;
  readonly courseId: string | null;
  readonly conceptId: string | null;
  readonly maxSilenceSeconds: number;

  private readonly budgetGate: SpendBudgetGate;
  private readonly usdPerMinute: number;
  private readonly heartbeatIntervalSeconds: number;
  private readonly router?: ProviderRouter;
  private readonly adapter?: LlmAdapter;
  private readonly adapterApiKey?: string;
  private readonly liveVoiceModel: ProviderModelRef;
  private readonly now: () => Date;

  private status: LiveVoiceSessionState['status'] = 'active';
  private readonly startedAt: string;
  private lastSpeechAt: string;
  private elapsedSeconds = 0;
  private silenceSeconds = 0;
  private estimatedCents = 0;
  private heartbeatCount = 0;
  private autoDisconnectedReason: string | null = null;
  private readonly turns: LiveVoiceTurn[] = [];
  private readonly settledHeartbeatIndices = new Set<number>();

  constructor(options: LiveDuplexSessionOptions) {
    this.sessionId = options.sessionId ?? randomUUID();
    this.courseId = options.courseId ?? null;
    this.conceptId = options.conceptId ?? null;
    this.budgetGate = options.budgetGate;
    this.usdPerMinute = options.usdPerMinute ?? DEFAULT_LIVE_USD_PER_MINUTE;
    this.heartbeatIntervalSeconds =
      options.heartbeatIntervalSeconds ?? DEFAULT_HEARTBEAT_INTERVAL_SECONDS;
    this.router = options.router;
    this.adapter = options.adapter;
    this.adapterApiKey = options.adapterApiKey;
    this.liveVoiceModel = options.liveVoiceModel ?? DEFAULT_LIVE_VOICE_MODEL;
    this.now = options.now ?? (() => new Date());

    // Hard cap at 600s (10 minutes) per Invariant #9.
    const requestedMax = options.maxSilenceSeconds ?? MAX_LIVE_SILENCE_SECONDS;
    this.maxSilenceSeconds = Math.min(
      MAX_LIVE_SILENCE_SECONDS,
      Math.max(1, Math.floor(requestedMax)),
    );

    const startIso = this.now().toISOString();
    this.startedAt = startIso;
    this.lastSpeechAt = startIso;

    // Atomic pre-flight budget reservation check before starting the stream.
    const initialHeartbeatUsd = this.computeCostUsd(this.heartbeatIntervalSeconds);
    try {
      const { reservationId } = this.budgetGate.reserve(initialHeartbeatUsd);
      this.budgetGate.release(reservationId);
    } catch (err) {
      if (err instanceof BudgetCapExceededError) {
        this.status = 'budget_capped';
        this.autoDisconnectedReason = BUDGET_CAPPED_REASON;
      } else {
        throw err;
      }
    }
  }

  private computeCostUsd(deltaSeconds: number): number {
    if (deltaSeconds <= 0 || this.usdPerMinute <= 0) {
      return 0;
    }
    return (this.usdPerMinute / 60) * deltaSeconds;
  }

  /**
   * Flushes a 15-second (or custom delta) spend heartbeat idempotently using
   * key `live:${sessionId}:hb:${heartbeatIndex}`, updates silence tracking,
   * enforces the monthly budget cap, and hard auto-disconnects at >= maxSilenceSeconds.
   */
  tickHeartbeat(
    silenceDeltaSeconds: number = this.heartbeatIntervalSeconds,
    heartbeatIndexOverride?: number,
  ): LiveVoiceSessionState {
    if (this.status !== 'active') {
      return this.getState();
    }

    const delta = Math.max(0, silenceDeltaSeconds);
    const heartbeatIndex = heartbeatIndexOverride ?? this.heartbeatCount + 1;
    const idempotencyKey = `live:${this.sessionId}:hb:${heartbeatIndex}`;

    // Idempotent replay of an already-settled heartbeat must not double-bill or advance counters.
    if (this.settledHeartbeatIndices.has(heartbeatIndex)) {
      return this.getState();
    }

    const costUsd = this.computeCostUsd(delta);

    let reservationId: string;
    try {
      const reserved = this.budgetGate.reserve(costUsd);
      reservationId = reserved.reservationId;
    } catch (err) {
      if (err instanceof BudgetCapExceededError) {
        this.status = 'budget_capped';
        this.autoDisconnectedReason = BUDGET_CAPPED_REASON;
        return this.getState();
      }
      throw err;
    }

    const settlement = this.budgetGate.settle(
      reservationId,
      costUsd,
      idempotencyKey,
    );

    if (settlement.settled && !settlement.duplicate) {
      this.settledHeartbeatIndices.add(heartbeatIndex);
      this.heartbeatCount = Math.max(this.heartbeatCount + 1, heartbeatIndex);
      this.elapsedSeconds += delta;
      this.silenceSeconds += delta;
      this.estimatedCents += costUsd * 100;
    }

    if (this.silenceSeconds >= this.maxSilenceSeconds) {
      this.status = 'auto_disconnected_silence';
      this.autoDisconnectedReason = SILENCE_AUTO_DISCONNECT_REASON;
    }

    return this.getState();
  }

  /**
   * Records a learner spoken utterance, resets silenceSeconds to 0, and
   * generates a concise Socratic tutor reply (via injected router/adapter or
   * deterministic offline fallback). Refuses utterances if session is inactive.
   */
  async sendUtterance(
    transcript: string,
    options: SendUtteranceOptions = {},
  ): Promise<LiveVoiceSessionState> {
    if (this.status !== 'active') {
      throw new LiveSessionInactiveError(
        this.sessionId,
        this.status,
        this.autoDisconnectedReason,
      );
    }

    const trimmed = transcript.trim();
    if (!trimmed) {
      throw new Error('Utterance transcript must not be empty');
    }

    const nowIso = this.now().toISOString();
    this.silenceSeconds = 0;
    this.lastSpeechAt = nowIso;

    this.turns.push({
      id: randomUUID(),
      role: 'learner',
      transcript: trimmed,
      timestamp: nowIso,
      metaphorBreakdown: null,
    });

    const systemPrompt =
      options.systemPrompt ?? getDefaultSystemPrompt('live_voice');
    const historyMessages: LlmMessage[] = this.turns.slice(-10).map((t) => ({
      role: t.role === 'learner' ? 'user' : 'assistant',
      content: t.transcript,
    }));

    let tutorText: string | null = null;

    if (this.router) {
      const routed = await this.router.completeText({
        slot: 'live_voice',
        primaryModel: this.liveVoiceModel,
        messages: historyMessages,
        systemPrompt,
        maxTokens: 256,
      });
      if (!routed.offlineFallback && routed.text && routed.text.trim()) {
        tutorText = routed.text.trim();
      }
    } else if (this.adapter) {
      try {
        const res = await this.adapter.complete(
          {
            modelId: this.liveVoiceModel.modelId,
            messages: historyMessages,
            systemPrompt,
            maxTokens: 256,
          },
          this.adapterApiKey,
        );
        if (res.text && res.text.trim()) {
          tutorText = res.text.trim();
        }
      } catch {
        tutorText = null;
      }
    }

    if (!tutorText) {
      tutorText = generateOfflineLiveReply(trimmed, this.conceptId);
    }

    const includeAnalogyCheck = options.includeAnalogyCheck ?? true;
    const metaphorBreakdown = includeAnalogyCheck
      ? buildMetaphorBreakdownIfApplicable(trimmed, tutorText)
      : null;

    this.turns.push({
      id: randomUUID(),
      role: 'tutor',
      transcript: tutorText,
      timestamp: this.now().toISOString(),
      metaphorBreakdown,
    });

    return this.getState();
  }

  endSession(reason?: string): LiveVoiceSessionState {
    if (this.status === 'active') {
      this.status = 'ended';
      this.autoDisconnectedReason = reason ?? null;
    }
    return this.getState();
  }

  getState(): LiveVoiceSessionState {
    const snap = this.budgetGate.getSnapshot();
    return {
      sessionId: this.sessionId,
      courseId: this.courseId,
      conceptId: this.conceptId,
      status: this.status,
      startedAt: this.startedAt,
      lastSpeechAt: this.lastSpeechAt,
      elapsedSeconds: this.elapsedSeconds,
      silenceSeconds: this.silenceSeconds,
      maxSilenceSeconds: this.maxSilenceSeconds,
      estimatedCents: Number(this.estimatedCents.toFixed(4)),
      spentMtdUsd: snap.spentMtdUsd,
      monthlyCapUsd: snap.monthlyCapUsd,
      heartbeatCount: this.heartbeatCount,
      autoDisconnectedReason: this.autoDisconnectedReason,
      turns: this.turns.map((t) => ({
        ...t,
        metaphorBreakdown: t.metaphorBreakdown
          ? { ...t.metaphorBreakdown }
          : (t.metaphorBreakdown ?? null),
      })),
    };
  }
}

export interface LiveDuplexManagerOptions {
  budgetGate: SpendBudgetGate;
  usdPerMinute?: number;
  heartbeatIntervalSeconds?: number;
  router?: ProviderRouter;
  adapter?: LlmAdapter;
  adapterApiKey?: string;
  liveVoiceModel?: ProviderModelRef;
  now?: () => Date;
}

export interface StartLiveSessionParams {
  sessionId?: string;
  courseId?: string | null;
  conceptId?: string | null;
  maxSilenceSeconds?: number;
}

/**
 * Registry/manager for Gemini Live Duplex 1 sessions.
 */
export class LiveDuplexManager {
  private readonly options: LiveDuplexManagerOptions;
  private readonly sessions = new Map<string, LiveDuplexSessionController>();

  constructor(options: LiveDuplexManagerOptions) {
    this.options = options;
  }

  startSession(params: StartLiveSessionParams = {}): LiveVoiceSessionState {
    const controller = new LiveDuplexSessionController({
      sessionId: params.sessionId,
      courseId: params.courseId ?? null,
      conceptId: params.conceptId ?? null,
      maxSilenceSeconds: params.maxSilenceSeconds,
      budgetGate: this.options.budgetGate,
      usdPerMinute: this.options.usdPerMinute,
      heartbeatIntervalSeconds: this.options.heartbeatIntervalSeconds,
      router: this.options.router,
      adapter: this.options.adapter,
      adapterApiKey: this.options.adapterApiKey,
      liveVoiceModel: this.options.liveVoiceModel,
      now: this.options.now,
    });

    this.sessions.set(controller.sessionId, controller);
    return controller.getState();
  }

  private requireController(sessionId: string): LiveDuplexSessionController {
    const controller = this.sessions.get(sessionId);
    if (!controller) {
      throw new LiveSessionNotFoundError(sessionId);
    }
    return controller;
  }

  async sendUtterance(
    sessionId: string,
    transcript: string,
    options?: SendUtteranceOptions,
  ): Promise<LiveVoiceSessionState> {
    return this.requireController(sessionId).sendUtterance(transcript, options);
  }

  tickHeartbeat(
    sessionId: string,
    silenceDeltaSeconds?: number,
    heartbeatIndexOverride?: number,
  ): LiveVoiceSessionState {
    return this.requireController(sessionId).tickHeartbeat(
      silenceDeltaSeconds,
      heartbeatIndexOverride,
    );
  }

  endSession(sessionId: string, reason?: string): LiveVoiceSessionState {
    return this.requireController(sessionId).endSession(reason);
  }

  getSession(sessionId: string): LiveVoiceSessionState {
    return this.requireController(sessionId).getState();
  }

  listSessions(): LiveVoiceSessionState[] {
    return Array.from(this.sessions.values()).map((c) => c.getState());
  }
}
