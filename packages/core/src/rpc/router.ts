import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CORE_PROTOCOL_VERSION,
  CoreRpcSchemas,
  ExtractedMasteryProposalSchema,
  type CoreRpcMethod,
  type ExtractedMasteryProposal,
  type FilmStoryboard,
  type FilmStylePreset,
  type LanEngineConfig,
  type MarginMessage,
  type MarginThread,
  type MasteryLevel,
  type PresentationDefenseState,
  type ProviderRoleSlot,
  type RecoveryReport,
  type RpcResponseEnvelope,
  type SttEngineId,
  type StudyMode,
  type StudyTurnResponse,
  RpcRequestEnvelopeSchema,
} from '@socrates/contracts';
import {
  compileLessonStoryboard,
  evaluatePostVideoGate,
  type StoryboardCitationInput,
} from '@socrates/media-director';
import {
  AlvarSessionMachine,
  buildInterleavedReviewQueue,
  extractMasteryProposalsFromTranscript,
  SocraticExamMachine,
  startPresentationDefense,
  submitDefenseAnswer,
  submitLearnerPresentation,
  type KnownConceptForExtraction,
} from '@socrates/pedagogy';
import {
  LiveDuplexManager,
  LiveSessionInactiveError,
  LiveSessionNotFoundError,
  ProviderRouter,
  resolveRoleSlots,
  SpendBudgetGate,
  SttManager,
  type RoleSlotOverride,
} from '@socrates/providers';
import { z } from 'zod';
import { runCloudBackup } from '../backup/backup-service.js';
import { PaperBridgeError, PaperBridgeService } from '../camera/paper-bridge.js';
import { exportCoursePackage } from '../courses/exporter.js';
import {
  CoursePackageValidationError,
  installCoursePackage,
  listCourseLessons,
  PrivacyBoundaryViolationError,
  readCourseLesson,
} from '../courses/package-loader.js';
import { validateLanEngineConfig } from '../daemon/lan-transport.js';
import type { SecretsStore } from '../daemon/secrets-store.js';
import type { SettingsStore, SlotOverrideEntry } from '../daemon/settings-store.js';
import {
  CourseNotFoundError,
  getCourseOverview,
  listCoursesWithStats,
  seedStarterCoursesFromPacks,
} from '../db/demo-seeder.js';
import type { SingleWriterQueue } from '../db/writer-queue.js';
import {
  applyStagedMasteryProposal,
  getDueReviewQueue,
  submitFsrsReview,
} from '../fsrs/scheduler.js';
import {
  gradeLearnerTurnDeterministically,
  type NeuroSymbolicGradeResult,
} from '../grading/neuro-symbolic-grader.js';
import { importAnkiDeck } from '../importers/anki-importer.js';
import { importMirJsonl } from '../importers/mir-jsonl-importer.js';
import { calibratePdfEdition } from '../importers/pdf-calibrator.js';
import { LocalMcpServer } from '../mcp/mcp-server.js';
import { CourseRegistryService, RegistryError } from '../registry/course-registry.js';
import { NativeShellService, ShellServiceError } from '../shell/pty-service.js';

export class CoreRpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CoreRpcError';
    this.code = code;
  }
}

export interface CoreRouterDeps {
  dataDir: string;
  dbPath: string;
  appliedMigrations: string[];
  recovery: RecoveryReport;
  startedAtMs: number;
  writerQueue: SingleWriterQueue;
  secretsStore: SecretsStore;
  settingsStore: SettingsStore;
  budgetGate?: SpendBudgetGate;
  providerRouter?: ProviderRouter;
  sttManager?: SttManager;
  mcpServer?: LocalMcpServer;
  onShutdownRequested: (reason?: string) => void;
}

interface ActiveStudySession {
  sessionId: string;
  mode: StudyMode;
  courseId: string | null;
  conceptId: string;
  conceptTitle: string;
  propositionId: string | null;
  propositionStatement: string;
  propositionCorrection: string | null;
  targetCardId: string | null;
  citations: Array<{ sourceId: string; locator: string; excerpt: string }>;
  alvar?: AlvarSessionMachine;
  socratic?: SocraticExamMachine;
  turnCount: number;
}

const NOTE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function validateNoteId(noteId: string): string {
  if (!NOTE_ID_REGEX.test(noteId)) {
    throw new CoreRpcError(
      'INVALID_NOTE_ID',
      'Invalid noteId: must be 1-128 alphanumeric, hyphen, or underscore characters',
    );
  }
  return noteId;
}

function sanitizeFts5Query(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/["*^():]/g, ''))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"`).join(' OR ');
}

function tokenizeContentWords(text: string): Set<string> {
  const words = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  return new Set(words);
}

function formatOfflineDiagnosticNote(precheck: NeuroSymbolicGradeResult | null): string {
  if (!precheck) return '';
  if (precheck.polarityInversion) {
    return `\n\n**Polarity reversal detected:** ${precheck.diagnosticSummary}`;
  }
  if (precheck.strategy === 'math_symbolic' || precheck.strategy === 'code') {
    return `\n\n*Deterministic check (${precheck.strategy}):* ${precheck.diagnosticSummary}`;
  }
  if (precheck.missingElements.length > 0 && precheck.verdict !== 'pass') {
    return `\n\n*Missing key elements:* ${precheck.missingElements.slice(0, 3).join('; ')}`;
  }
  return '';
}

function ensureSingleSharpQuestion(candidate: string, fallbackConceptTitle: string): string {
  const cleaned = candidate.trim().replace(/\?+/g, '?');
  const qCount = (cleaned.match(/\?/g) ?? []).length;
  if (qCount === 1) {
    const sentences = cleaned
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (sentences.length <= 3) {
      return cleaned;
    }
  }
  return `What is the key mechanism or rule governing ${fallbackConceptTitle}?`;
}

const StructuredStudyGradeSchema = z.object({
  verdict: z.enum(['pass', 'partial', 'miss']),
  feedbackMd: z.string().min(1),
  nextQuestion: z.string().nullable(),
});

export class CoreRpcRouter {
  readonly #deps: CoreRouterDeps;
  readonly #budgetGate: SpendBudgetGate;
  readonly #providerRouter: ProviderRouter;
  readonly #sttManager: SttManager;
  readonly #mcpServer: LocalMcpServer;
  readonly #liveManager: LiveDuplexManager;
  readonly #paperBridge: PaperBridgeService;
  readonly #shellService: NativeShellService;
  readonly #registryService: CourseRegistryService;
  readonly #studySessions = new Map<string, ActiveStudySession>();
  readonly #defenseSessions = new Map<string, PresentationDefenseState>();
  readonly #storyboards = new Map<string, FilmStoryboard>();
  readonly #liveHeartbeatLedgerState = new Map<
    string,
    { count: number; estimatedCents: number }
  >();

  constructor(deps: CoreRouterDeps) {
    this.#deps = deps;
    const settings = deps.settingsStore.read();
    this.#budgetGate =
      deps.budgetGate ??
      new SpendBudgetGate({ monthlyCapUsd: settings.monthlyBudgetCapUsd });
    this.#providerRouter =
      deps.providerRouter ??
      new ProviderRouter({
        budgetGate: this.#budgetGate,
        getApiKey: (providerId) => deps.secretsStore.getSecret(providerId),
        offlineMode: settings.offlineMode,
        vertexProjectId: settings.vertexProjectId,
        vertexLocation: settings.vertexLocation,
      });
    this.#sttManager = deps.sttManager ?? new SttManager({ dataDir: deps.dataDir });
    this.#mcpServer =
      deps.mcpServer ?? new LocalMcpServer({ writerQueue: deps.writerQueue, port: 0 });
    this.#liveManager = new LiveDuplexManager({
      budgetGate: this.#budgetGate,
      router: this.#providerRouter,
    });
    this.#paperBridge = new PaperBridgeService();
    this.#shellService = new NativeShellService({
      dataDir: deps.dataDir,
      getOptInEnabled: () => deps.settingsStore.read().codeShellOptIn,
    });
    this.#registryService = new CourseRegistryService();
  }

  async handleRawMessage(rawMessage: unknown): Promise<RpcResponseEnvelope> {
    const fallbackId =
      rawMessage !== null &&
      typeof rawMessage === 'object' &&
      typeof (rawMessage as { id?: unknown }).id === 'string' &&
      (rawMessage as { id: string }).id.length > 0
        ? (rawMessage as { id: string }).id
        : 'unknown';

    const envelopeParsed = RpcRequestEnvelopeSchema.safeParse(rawMessage);
    if (!envelopeParsed.success) {
      return {
        id: fallbackId,
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Invalid RPC request envelope',
        },
      };
    }

    const { id, method, params } = envelopeParsed.data;
    if (!(method in CoreRpcSchemas)) {
      return {
        id,
        ok: false,
        error: {
          code: 'METHOD_NOT_FOUND',
          message: `Unknown RPC method: ${method}`,
        },
      };
    }

    const typedMethod = method as CoreRpcMethod;
    const schema = CoreRpcSchemas[typedMethod];
    const paramsParsed = schema.params.safeParse(params ?? {});
    if (!paramsParsed.success) {
      const issueSummary = paramsParsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`)
        .join('; ');
      return {
        id,
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          message: issueSummary || 'Invalid method parameters',
        },
      };
    }

    try {
      const result = await this.#dispatch(typedMethod, paramsParsed.data);
      return {
        id,
        ok: true,
        result,
      };
    } catch (err) {
      if (
        err instanceof CourseNotFoundError ||
        err instanceof CoreRpcError ||
        err instanceof CoursePackageValidationError ||
        err instanceof PrivacyBoundaryViolationError ||
        err instanceof ShellServiceError ||
        err instanceof PaperBridgeError ||
        err instanceof RegistryError
      ) {
        return {
          id,
          ok: false,
          error: {
            code: err.code,
            message: err.message,
          },
        };
      }
      if (err instanceof LiveSessionNotFoundError) {
        return {
          id,
          ok: false,
          error: {
            code: 'LIVE_SESSION_NOT_FOUND',
            message: err.message,
          },
        };
      }
      if (err instanceof LiveSessionInactiveError) {
        return {
          id,
          ok: false,
          error: {
            code: 'LIVE_SESSION_INACTIVE',
            message: err.message,
          },
        };
      }
      return {
        id,
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : 'Internal server error',
        },
      };
    }
  }

  async #dispatch(method: CoreRpcMethod, params: unknown): Promise<unknown> {
    switch (method) {
      case 'engine.health': {
        return {
          status: 'ok' as const,
          pid: process.pid,
          protocolVersion: CORE_PROTOCOL_VERSION,
          dbPath: this.#deps.dbPath,
          dataDir: this.#deps.dataDir,
          appliedMigrations: this.#deps.appliedMigrations,
          uptimeMs: Math.max(0, Date.now() - this.#deps.startedAtMs),
          recovery: this.#deps.recovery,
        };
      }

      case 'engine.ping': {
        const { nonce } = params as { nonce?: string };
        return {
          pong: true as const,
          nonce,
          serverTime: new Date().toISOString(),
        };
      }

      case 'secrets.inject': {
        const { secrets } = params as { secrets: Record<string, string> };
        return this.#deps.secretsStore.inject(secrets);
      }

      case 'secrets.clear': {
        this.#deps.secretsStore.clear();
        return { cleared: true as const };
      }

      case 'secrets.status': {
        return this.#deps.secretsStore.getStatus();
      }

      case 'engine.shutdown': {
        const { reason } = params as { reason?: string };
        this.#deps.onShutdownRequested(reason);
        return { shuttingDown: true as const };
      }

      case 'app.getBootstrapState': {
        const settings = this.#deps.settingsStore.read();
        const secretsStatus = this.#deps.secretsStore.getStatus();
        const { courses, totalDueCards } = this.#deps.writerQueue.read((db) =>
          listCoursesWithStats(db),
        );
        return {
          onboardingComplete: settings.onboardingComplete,
          offlineMode: settings.offlineMode,
          hasAnyKey: secretsStatus.hasAnyKey,
          totalDueCards,
          courses,
          appliedMigrations: this.#deps.appliedMigrations,
          enginePid: process.pid,
        };
      }

      case 'onboarding.complete': {
        const { starterPackSlugs, offlineMode } = params as {
          starterPackSlugs: string[];
          offlineMode: boolean;
        };

        const seededCourses = await seedStarterCoursesFromPacks(
          this.#deps.writerQueue,
          starterPackSlugs,
          this.#deps.dataDir,
        );

        this.#deps.settingsStore.update({
          onboardingComplete: true,
          offlineMode,
        });
        this.#providerRouter.setOfflineMode(offlineMode);

        const { courses } = this.#deps.writerQueue.read((db) => listCoursesWithStats(db));
        return {
          onboardingComplete: true as const,
          seededCourses,
          courses,
        };
      }

      case 'courses.list': {
        return this.#deps.writerQueue.read((db) => listCoursesWithStats(db));
      }

      case 'courses.getOverview': {
        const { courseId } = params as { courseId: string };
        return this.#deps.writerQueue.read((db) => getCourseOverview(db, courseId));
      }

      case 'courses.seedDemo': {
        const { slugs } = params as { slugs?: string[] };
        const seededCourses = await seedStarterCoursesFromPacks(
          this.#deps.writerQueue,
          slugs,
          this.#deps.dataDir,
        );
        const { courses } = this.#deps.writerQueue.read((db) => listCoursesWithStats(db));
        return {
          seededCourses,
          courses,
        };
      }

      case 'courses.listLessons': {
        const { courseId } = params as { courseId: string };
        return this.#deps.writerQueue.read((db) =>
          listCourseLessons(db, this.#deps.dataDir, courseId),
        );
      }

      case 'courses.getLesson': {
        const { courseId, lessonUuid } = params as {
          courseId: string;
          lessonUuid: string;
        };
        return this.#deps.writerQueue.read((db) =>
          readCourseLesson(db, this.#deps.dataDir, courseId, lessonUuid),
        );
      }

      case 'courses.importFolder': {
        const { sourceDir } = params as { sourceDir: string };
        return installCoursePackage(this.#deps.writerQueue, this.#deps.dataDir, sourceDir);
      }

      case 'courses.exportFolder': {
        const { courseId, targetDir } = params as { courseId: string; targetDir: string };
        return this.#deps.writerQueue.read((db) =>
          exportCoursePackage(db, this.#deps.dataDir, courseId, targetDir),
        );
      }

      case 'fsrs.getDueQueue': {
        const { courseId, limit } = params as { courseId?: string; limit: number };
        const raw = this.#deps.writerQueue.read((db) =>
          getDueReviewQueue(db, { courseId, limit }),
        );
        const interleaved = buildInterleavedReviewQueue(raw.cards).map((item) => item.card);
        return {
          cards: interleaved,
          totalDue: raw.totalDue,
        };
      }

      case 'fsrs.submitReview': {
        const input = params as z.infer<(typeof CoreRpcSchemas)['fsrs.submitReview']['params']>;
        return submitFsrsReview(this.#deps.writerQueue, input);
      }

      case 'importers.importMirJsonl': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['importers.importMirJsonl']['params']
        >;
        return importMirJsonl(this.#deps.writerQueue, input);
      }

      case 'importers.importAnkiJson': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['importers.importAnkiJson']['params']
        >;
        return importAnkiDeck(this.#deps.writerQueue, input);
      }

      case 'backup.runNow': {
        const { targetCloudDir } = params as { targetCloudDir: string };
        return runCloudBackup({
          dataDir: this.#deps.dataDir,
          targetCloudDir,
        });
      }

      case 'study.startSession': {
        const input = params as {
          courseId?: string;
          conceptId?: string;
          mode: StudyMode;
        };
        return this.#startStudySession(input);
      }

      case 'study.submitTurn': {
        const input = params as {
          sessionId: string;
          learnerInput: string;
          statedConfidence?: number;
          action: 'answer' | 'park_and_return' | 'idk';
        };
        return this.#submitStudyTurn(input);
      }

      case 'margins.list': {
        const { targetType, targetId } = params as {
          targetType: 'course_lesson' | 'riddled_note';
          targetId: string;
        };
        return this.#deps.writerQueue.read((db) => this.#listMarginThreads(db, targetType, targetId));
      }

      case 'margins.createThread': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['margins.createThread']['params']
        >;
        return this.#createMarginThread(input);
      }

      case 'margins.replyThread': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['margins.replyThread']['params']
        >;
        return this.#replyMarginThread(input);
      }

      case 'notes.list': {
        return this.#listNotes();
      }

      case 'notes.read': {
        const { noteId } = params as { noteId: string };
        return this.#readNote(noteId);
      }

      case 'notes.save': {
        const { noteId, title, contentMd } = params as {
          noteId?: string;
          title: string;
          contentMd: string;
        };
        return this.#saveNote({ noteId, title, contentMd });
      }

      case 'graph.search': {
        const { query, limit } = params as { query: string; limit: number };
        return this.#searchGraph(query, limit);
      }

      case 'settings.get': {
        return this.#getSettingsSnapshot();
      }

      case 'settings.update': {
        const patch = params as z.infer<(typeof CoreRpcSchemas)['settings.update']['params']>;
        return this.#updateSettings(patch);
      }

      case 'stt.getStatus': {
        const settings = this.#deps.settingsStore.read();
        return this.#sttManager.getState(settings.sttEngine);
      }

      case 'stt.startDownload': {
        const { engine } = params as { engine: SttEngineId };
        const current = this.#sttManager.getState(engine);
        if (current.status !== 'downloading') {
          void this.#sttManager.downloadModel(engine).catch(() => undefined);
        }
        return this.#sttManager.getState(engine);
      }

      case 'stt.cancelDownload': {
        const settings = this.#deps.settingsStore.read();
        await this.#sttManager.cancelDownload();
        return this.#sttManager.getState(settings.sttEngine);
      }

      // --- M2: Live Voice Tutor ---
      case 'live.startSession': {
        const { courseId, conceptId, maxSilenceSeconds } = params as z.infer<
          (typeof CoreRpcSchemas)['live.startSession']['params']
        >;
        const state = this.#liveManager.startSession({
          courseId: courseId ?? null,
          conceptId: conceptId ?? null,
          maxSilenceSeconds,
        });
        this.#liveHeartbeatLedgerState.set(state.sessionId, {
          count: state.heartbeatCount,
          estimatedCents: state.estimatedCents,
        });
        return state;
      }

      case 'live.sendUtterance': {
        const { sessionId, transcript, includeAnalogyCheck } = params as z.infer<
          (typeof CoreRpcSchemas)['live.sendUtterance']['params']
        >;
        return this.#liveManager.sendUtterance(sessionId, transcript, {
          includeAnalogyCheck,
        });
      }

      case 'live.tickHeartbeat': {
        const { sessionId, silenceDeltaSeconds } = params as z.infer<
          (typeof CoreRpcSchemas)['live.tickHeartbeat']['params']
        >;
        return this.#tickLiveHeartbeat(sessionId, silenceDeltaSeconds);
      }

      case 'live.endSession': {
        const { sessionId, reason } = params as z.infer<
          (typeof CoreRpcSchemas)['live.endSession']['params']
        >;
        return this.#liveManager.endSession(sessionId, reason);
      }

      case 'live.getSession': {
        const { sessionId } = params as z.infer<
          (typeof CoreRpcSchemas)['live.getSession']['params']
        >;
        return this.#liveManager.getSession(sessionId);
      }

      // --- M2: Presentation Defense ---
      case 'defense.start': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['defense.start']['params']
        >;
        return this.#startDefense(input);
      }

      case 'defense.submitPresentation': {
        const { sessionId, transcript } = params as z.infer<
          (typeof CoreRpcSchemas)['defense.submitPresentation']['params']
        >;
        const existing = this.#defenseSessions.get(sessionId);
        if (!existing) {
          throw new CoreRpcError(
            'DEFENSE_SESSION_NOT_FOUND',
            `Presentation defense session not found: ${sessionId}`,
          );
        }
        const updated = submitLearnerPresentation(existing, transcript);
        this.#defenseSessions.set(sessionId, updated);
        return updated;
      }

      case 'defense.submitAnswer': {
        const { sessionId, answer } = params as z.infer<
          (typeof CoreRpcSchemas)['defense.submitAnswer']['params']
        >;
        const existing = this.#defenseSessions.get(sessionId);
        if (!existing) {
          throw new CoreRpcError(
            'DEFENSE_SESSION_NOT_FOUND',
            `Presentation defense session not found: ${sessionId}`,
          );
        }
        const updated = submitDefenseAnswer(existing, answer);
        this.#defenseSessions.set(sessionId, updated);
        return updated;
      }

      // --- M2: Post-Session Graph Extractor ---
      case 'extractor.extractFromTranscript': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['extractor.extractFromTranscript']['params']
        >;
        return this.#extractFromTranscript(input);
      }

      case 'extractor.listPending': {
        return this.#listPendingExtractorProposals();
      }

      case 'extractor.resolveProposal': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['extractor.resolveProposal']['params']
        >;
        return this.#resolveExtractorProposal(input);
      }

      // --- M2: Phone-over-Paper Bridge ---
      case 'paper.getStatus': {
        return this.#paperBridge.getStatus();
      }

      case 'paper.startBridge': {
        const { enableLocalHttpsCa } = params as z.infer<
          (typeof CoreRpcSchemas)['paper.startBridge']['params']
        >;
        return this.#paperBridge.start({ enableLocalHttpsCa });
      }

      case 'paper.stopBridge': {
        return this.#paperBridge.stop();
      }

      case 'paper.listSnapshots': {
        return { snapshots: this.#paperBridge.listSnapshots() };
      }

      case 'paper.submitSnapshot': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['paper.submitSnapshot']['params']
        >;
        return this.#paperBridge.submitSnapshot(input);
      }

      // --- M2: Tier 2 Opt-In Native PTY/Shell ---
      case 'shell.getPolicy': {
        return this.#shellService.getPolicy();
      }

      case 'shell.setOptIn': {
        const { enabled } = params as z.infer<
          (typeof CoreRpcSchemas)['shell.setOptIn']['params']
        >;
        this.#deps.settingsStore.update({ codeShellOptIn: enabled });
        return this.#shellService.getPolicy();
      }

      case 'shell.execCommand': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['shell.execCommand']['params']
        >;
        return this.#shellService.execCommand(input);
      }

      case 'shell.resetWorkspace': {
        const { courseId } = params as z.infer<
          (typeof CoreRpcSchemas)['shell.resetWorkspace']['params']
        >;
        return this.#shellService.resetWorkspace(courseId);
      }

      // --- M2: AI Film Director ---
      case 'media.listStoryboards': {
        const { courseId } = params as z.infer<
          (typeof CoreRpcSchemas)['media.listStoryboards']['params']
        >;
        const storyboards = Array.from(this.#storyboards.values()).filter(
          (sb) => sb.courseId === courseId,
        );
        return { storyboards };
      }

      case 'media.compileStoryboard': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['media.compileStoryboard']['params']
        >;
        return this.#compileStoryboard(input);
      }

      case 'media.submitGateAnswers': {
        const { storyboardId, answers } = params as z.infer<
          (typeof CoreRpcSchemas)['media.submitGateAnswers']['params']
        >;
        const storyboard = this.#storyboards.get(storyboardId);
        if (!storyboard) {
          throw new CoreRpcError(
            'STORYBOARD_NOT_FOUND',
            `Storyboard not found: ${storyboardId}`,
          );
        }
        return evaluatePostVideoGate(storyboard, answers);
      }

      // --- M2: Cross-Edition PDF Calibration ---
      case 'importers.calibratePdfEdition': {
        const input = params as z.infer<
          (typeof CoreRpcSchemas)['importers.calibratePdfEdition']['params']
        >;
        return this.#calibratePdfEdition(input);
      }

      // --- M2: mTLS / Tailscale LAN Engine ---
      case 'lan.getConfig': {
        return this.#deps.settingsStore.read().lanEngine;
      }

      case 'lan.validateEndpoint': {
        const config = params as LanEngineConfig;
        return validateLanEngineConfig(config);
      }

      // --- M3: Community Course Sharing Registry ---
      case 'registry.listCatalog': {
        const { query } = params as z.infer<
          (typeof CoreRpcSchemas)['registry.listCatalog']['params']
        >;
        return { entries: this.#registryService.listCatalog(query) };
      }

      case 'registry.lintCourseDir': {
        const { courseDir } = params as z.infer<
          (typeof CoreRpcSchemas)['registry.lintCourseDir']['params']
        >;
        return this.#registryService.lintCourseDirectory(courseDir);
      }

      case 'registry.installCourse': {
        const { slug } = params as z.infer<
          (typeof CoreRpcSchemas)['registry.installCourse']['params']
        >;
        return this.#registryService.installCourse(
          slug,
          this.#deps.writerQueue,
          this.#deps.dataDir,
        );
      }
    }
  }

  // ==========================================================================
  // Study Sessions (Alvar, Strict Socratic, Zero-AI Offline)
  // ==========================================================================

  async #startStudySession(input: {
    courseId?: string;
    conceptId?: string;
    mode: StudyMode;
  }): Promise<{
    sessionId: string;
    mode: StudyMode;
    initialPrompt: string;
    targetConceptTitle: string | null;
    targetPropositionId: string | null;
    tierUsed: 'primary_cloud' | 'secondary_cheap_api' | 'opt_in_local_llm' | 'zero_ai_offline';
  }> {
    const sessionId = randomUUID();
    const nowIso = new Date().toISOString();

    const target = this.#deps.writerQueue.read((db) => {
      let conceptRow:
        | {
            id: string;
            title: string;
            mastery_level: number;
            last_tested_at: string | null;
          }
        | undefined;

      if (input.conceptId) {
        conceptRow = db
          .prepare(
            `SELECT id, title, mastery_level, last_tested_at
             FROM concepts
             WHERE id = ? AND deprecated_at IS NULL`,
          )
          .get(input.conceptId) as typeof conceptRow;
      } else if (input.courseId) {
        conceptRow = db
          .prepare(
            `SELECT c.id, c.title, c.mastery_level, c.last_tested_at
             FROM course_concept_map ccm
             JOIN concepts c ON c.id = ccm.concept_id
             WHERE ccm.course_id = ? AND c.deprecated_at IS NULL
             ORDER BY c.mastery_level ASC, c.created_at ASC
             LIMIT 1`,
          )
          .get(input.courseId) as typeof conceptRow;
      } else {
        conceptRow = db
          .prepare(
            `SELECT id, title, mastery_level, last_tested_at
             FROM concepts
             WHERE deprecated_at IS NULL
             ORDER BY mastery_level ASC, created_at ASC
             LIMIT 1`,
          )
          .get() as typeof conceptRow;
      }

      if (!conceptRow) {
        return null;
      }

      const propRow = db
        .prepare(
          `SELECT id, statement, correction
           FROM propositions
           WHERE concept_id = ? AND deprecated_at IS NULL
           ORDER BY CASE WHEN verification_status = 'verified_source' THEN 0 ELSE 1 END, created_at ASC
           LIMIT 1`,
        )
        .get(conceptRow.id) as
        | { id: string; statement: string; correction: string | null }
        | undefined;

      const citations = propRow
        ? (db
            .prepare(
              `SELECT source_id AS sourceId, locator, excerpt
               FROM proposition_sources
               WHERE proposition_id = ? AND match_score >= 0.85
               ORDER BY match_score DESC`,
            )
            .all(propRow.id) as Array<{
            sourceId: string;
            locator: string;
            excerpt: string;
          }>)
        : [];

      const cardRow = propRow
        ? (db
            .prepare(
              `SELECT id FROM fsrs_cards
               WHERE proposition_id = ? AND suspended = 0
               LIMIT 1`,
            )
            .get(propRow.id) as { id: string } | undefined)
        : (db
            .prepare(
              `SELECT id FROM fsrs_cards
               WHERE concept_id = ? AND suspended = 0
               LIMIT 1`,
            )
            .get(conceptRow.id) as { id: string } | undefined);

      return {
        concept: conceptRow,
        proposition: propRow ?? null,
        citations,
        cardId: cardRow?.id ?? null,
      };
    });

    if (!target) {
      throw new CoreRpcError(
        'NO_STUDY_CONCEPTS',
        'No active concepts found to start a study session',
      );
    }

    await this.#deps.writerQueue.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO study_sessions (id, course_id, mode, pinned_provider, started_at, summary_json, graph_synced)
         VALUES (?, ?, ?, NULL, ?, '{}', 0)`,
      ).run(sessionId, input.courseId ?? null, input.mode, nowIso);
    });

    const hoursSinceLastTest = target.concept.last_tested_at
      ? (Date.now() - Date.parse(target.concept.last_tested_at)) / 3_600_000
      : null;

    const sessionState: ActiveStudySession = {
      sessionId,
      mode: input.mode,
      courseId: input.courseId ?? null,
      conceptId: target.concept.id,
      conceptTitle: target.concept.title,
      propositionId: target.proposition?.id ?? null,
      propositionStatement: target.proposition?.statement ?? target.concept.title,
      propositionCorrection: target.proposition?.correction ?? null,
      targetCardId: target.cardId,
      citations: target.citations,
      turnCount: 0,
    };

    if (input.mode === 'alvar_learn') {
      const alvar = new AlvarSessionMachine({
        sessionId,
        conceptId: target.concept.id,
        stepId: target.proposition?.id ?? target.concept.id,
      });
      alvar.startPlan();
      alvar.beginPredict();
      sessionState.alvar = alvar;
    } else if (input.mode === 'socratic_exam') {
      sessionState.socratic = new SocraticExamMachine({
        sessionId,
        targetConceptId: target.concept.id,
        targetPropositionId: target.proposition?.id ?? target.concept.id,
        targetCardId: target.cardId ?? `virtual-${target.concept.id}`,
        priorMasteryLevel: Math.min(5, Math.max(0, target.concept.mastery_level)) as MasteryLevel,
        hoursSinceLastTest,
      });
    }

    this.#studySessions.set(sessionId, sessionState);

    const settings = this.#deps.settingsStore.read();
    const roleSlots = resolveRoleSlots(settings.slotOverrides as Partial<Record<ProviderRoleSlot, RoleSlotOverride>>);
    const tutorSlot = roleSlots.find((r) => r.slot === 'tutor_reasoning')!;

    let tierUsed: 'primary_cloud' | 'secondary_cheap_api' | 'opt_in_local_llm' | 'zero_ai_offline' =
      'zero_ai_offline';
    let initialPrompt =
      input.mode === 'alvar_learn'
        ? `Before we review **${target.concept.title}**, predict in your own words: what is the core mechanism or principle at work here?`
        : `Explain **${target.concept.title}** in your own words — what is the primary relationship or rule you would rely on?`;

    if (!settings.offlineMode && this.#deps.secretsStore.getStatus().hasAnyKey) {
      const aiRes = await this.#providerRouter.completeText({
        slot: 'tutor_reasoning',
        primaryModel: {
          providerId: tutorSlot.providerId,
          modelId: tutorSlot.modelId,
          displayName: tutorSlot.displayName,
          burnTier: tutorSlot.burnTier,
        },
        systemPrompt: tutorSlot.customSystemPrompt ?? tutorSlot.defaultSystemPrompt,
        messages: [
          {
            role: 'user',
            content: `Start a ${input.mode} turn for concept "${target.concept.title}". Ask one crisp opening question without revealing the answer: "${sessionState.propositionStatement}".`,
          },
        ],
      });
      tierUsed = aiRes.tierUsed;
      if (aiRes.text && !aiRes.offlineFallback) {
        initialPrompt = aiRes.text.trim();
      }
    }

    return {
      sessionId,
      mode: input.mode,
      initialPrompt,
      targetConceptTitle: target.concept.title,
      targetPropositionId: target.proposition?.id ?? null,
      tierUsed,
    };
  }

  async #submitStudyTurn(input: {
    sessionId: string;
    learnerInput: string;
    statedConfidence?: number;
    action: 'answer' | 'park_and_return' | 'idk';
  }): Promise<StudyTurnResponse> {
    const session = this.#studySessions.get(input.sessionId);
    if (!session) {
      throw new CoreRpcError('SESSION_NOT_FOUND', `Study session not found: ${input.sessionId}`);
    }

    session.turnCount += 1;

    if (input.action === 'park_and_return') {
      session.alvar?.parkCurrentStep('Learner requested park-and-return');
      return {
        sessionId: session.sessionId,
        mode: session.mode,
        tierUsed: 'zero_ai_offline',
        verdict: 'parked',
        feedbackMd: `Parked **${session.conceptTitle}** for later return. Stepping away prevents Einstellung fixation.`,
        nextQuestion: null,
        hintGiven: false,
        highConfidenceMisconception: false,
        einstellungTriggered: false,
        sleepGateHeld: false,
        knowledgeCollapseProtected: false,
        devilsAdvocateChallenge: false,
        consecutiveMisses: session.alvar?.getConsecutiveMisses() ?? session.socratic?.consecutiveMisses ?? 0,
        citations: session.citations,
      };
    }

    const isIdk = input.action === 'idk';
    const settings = this.#deps.settingsStore.read();
    const roleSlots = resolveRoleSlots(settings.slotOverrides as Partial<Record<ProviderRoleSlot, RoleSlotOverride>>);
    const tutorSlot = roleSlots.find((r) => r.slot === 'tutor_reasoning')!;

    let tierUsed: StudyTurnResponse['tierUsed'] = 'zero_ai_offline';
    let isCorrect = false;
    let verdict: StudyTurnResponse['verdict'] = 'miss';
    let aiFeedback: string | null = null;
    let aiNextQuestion: string | null = null;
    let precheck: NeuroSymbolicGradeResult | null = null;

    if (isIdk) {
      isCorrect = false;
      verdict = 'miss';
    } else {
      // Always run deterministic Neuro-Symbolic Grader FIRST before any LLM call
      precheck = gradeLearnerTurnDeterministically({
        learnerInput: input.learnerInput,
        referenceText: session.propositionStatement,
        conceptTitle: session.conceptTitle,
      });

      if (!settings.offlineMode && this.#deps.secretsStore.getStatus().hasAnyKey) {
        const deterministicGuidance = precheck.verifiedDeterministically
          ? [
              '',
              'DETERMINISTIC VERIFIER RESULT (BINDING GROUND TRUTH — DO NOT OVERRIDE):',
              `- Strategy: ${precheck.strategy}`,
              `- Verdict: ${precheck.verdict} (confidence: ${precheck.confidence.toFixed(2)})`,
              `- Polarity inversion: ${precheck.polarityInversion ? 'YES' : 'no'}`,
              `- Diagnostic: ${precheck.diagnosticSummary}`,
              ...(precheck.missingElements.length > 0
                ? [`- Missing elements: ${precheck.missingElements.join('; ')}`]
                : []),
              'Provide concise pedagogical coaching/explanation aligned with this deterministic verdict without contradicting it.',
            ].join('\n')
          : [
              '',
              'STRUCTURED RUBRIC PRECHECK (ADVISORY):',
              `- Strategy: ${precheck.strategy}`,
              `- Matched elements: ${precheck.matchedElements.join('; ') || 'none'}`,
              `- Missing elements: ${precheck.missingElements.join('; ') || 'none'}`,
            ].join('\n');

        const graded = await this.#providerRouter.completeStructured({
          slot: 'tutor_reasoning',
          primaryModel: {
            providerId: tutorSlot.providerId,
            modelId: tutorSlot.modelId,
            displayName: tutorSlot.displayName,
            burnTier: tutorSlot.burnTier,
          },
          systemPrompt: tutorSlot.customSystemPrompt ?? tutorSlot.defaultSystemPrompt,
          schema: StructuredStudyGradeSchema,
          messages: [
            {
              role: 'user',
              content: `Concept: ${session.conceptTitle}\nGround truth: ${session.propositionStatement}\nLearner answer: ${input.learnerInput}${deterministicGuidance}\nGrade as JSON {verdict, feedbackMd, nextQuestion}.`,
            },
          ],
        });
        tierUsed = graded.tierUsed;
        if (graded.data && !graded.offlineFallback) {
          // Enforce binding deterministic verdict when confidence >= 0.9
          verdict =
            precheck.verifiedDeterministically && precheck.confidence >= 0.9
              ? precheck.verdict
              : graded.data.verdict;
          isCorrect = verdict === 'pass';
          aiFeedback = graded.data.feedbackMd;
          aiNextQuestion = graded.data.nextQuestion;
        } else {
          verdict = precheck.verdict;
          isCorrect = precheck.verdict === 'pass';
        }
      } else {
        verdict = precheck.verdict;
        isCorrect = precheck.verdict === 'pass';
      }
    }

    const offlineDiagnosticNote = formatOfflineDiagnosticNote(precheck);

    if (session.mode === 'alvar_learn' && session.alvar) {
      const outcome = session.alvar.submitPrediction({
        thinkingFieldText: input.learnerInput,
        statedConfidence: input.statedConfidence ?? 0.5,
        isCorrect,
        isIdk,
      });

      let feedbackMd = aiFeedback ?? '';
      if (!feedbackMd) {
        if (isIdk) {
          feedbackMd = `Good epistemic calibration! Here is the core principle for **${session.conceptTitle}**:\n\n> ${session.propositionStatement}`;
        } else if (outcome.highConfidenceMisconception) {
          feedbackMd = `**High-confidence misconception detected** (confidence ${(
            (input.statedConfidence ?? 0.5) * 100
          ).toFixed(0)}%). Let us repair this directly from the verified source:${offlineDiagnosticNote}\n\n> ${session.propositionStatement}`;
        } else if (isCorrect) {
          feedbackMd = `Solid reasoning on **${session.conceptTitle}**: ${session.propositionStatement}${offlineDiagnosticNote}`;
        } else {
          feedbackMd = `Not quite — compare your prediction with the verified source:${offlineDiagnosticNote}\n\n> ${session.propositionStatement}`;
        }
      }

      const nextQuestion = outcome.einstellung.triggered
        ? `Let us switch perspectives or park this step: how would you test **${session.conceptTitle}** using a concrete example?`
        : outcome.state === 'COMPLETE'
          ? null
          : aiNextQuestion ?? `Can you restate why this holds for **${session.conceptTitle}** in one sentence?`;

      return {
        sessionId: session.sessionId,
        mode: session.mode,
        tierUsed,
        verdict: isIdk ? 'info' : verdict,
        feedbackMd,
        nextQuestion,
        hintGiven: false,
        highConfidenceMisconception: outcome.highConfidenceMisconception,
        einstellungTriggered: outcome.einstellung.triggered,
        sleepGateHeld: false,
        knowledgeCollapseProtected: false,
        devilsAdvocateChallenge: false,
        consecutiveMisses: outcome.consecutiveMisses,
        citations: session.citations,
      };
    }

    if (session.mode === 'socratic_exam' && session.socratic) {
      const candidateQuestion = ensureSingleSharpQuestion(
        aiNextQuestion ??
          (isCorrect
            ? `What happens to **${session.conceptTitle}** if the key boundary condition is reversed?`
            : `Which core mechanism in **${session.conceptTitle}** directly contradicts that assumption?`),
        session.conceptTitle,
      );

      const outcome = session.socratic.processLearnerTurn({
        verdict: isCorrect ? 'pass' : 'miss',
        turn: {
          question: candidateQuestion,
          targetSubskillId: session.propositionId ?? session.conceptId,
          verdictOnPrior: isCorrect ? 'pass' : 'miss',
          hintGiven: false,
          explanation:
            session.socratic.consecutiveMisses + (isCorrect ? 0 : 1) >= 2
              ? session.propositionStatement
              : undefined,
        },
      });

      // Carbon #12: Scoped socratic_synthetic_again persisted into review_logs (max 1 per card+session)
      if (outcome.syntheticAgainEvent && session.targetCardId) {
        try {
          await submitFsrsReview(this.#deps.writerQueue, {
            cardId: session.targetCardId,
            rating: 1,
            wasCorrect: false,
            statedConfidence: input.statedConfidence,
            thinkingFieldText: input.learnerInput,
            sessionId: session.sessionId,
            sourceEvent: 'socratic_synthetic_again',
          });
        } catch {
          // Unique index debounce or card state guard — never crash the study turn
        }
      }

      const feedbackMd =
        aiFeedback ??
        (isCorrect
          ? `Accurate recall on **${session.conceptTitle}**.${offlineDiagnosticNote}`
          : outcome.explanationAllowed
            ? `Two consecutive misses — switching approach (Einstellung Escape).${offlineDiagnosticNote}\n\nGrounded reference:\n\n> ${session.propositionStatement}`
            : `Not quite. Re-examine the core relationship in **${session.conceptTitle}**.${offlineDiagnosticNote}`);

      return {
        sessionId: session.sessionId,
        mode: session.mode,
        tierUsed,
        verdict,
        feedbackMd,
        nextQuestion: outcome.turn.question,
        hintGiven: false,
        highConfidenceMisconception:
          !isCorrect && !isIdk && (input.statedConfidence ?? 0) >= 0.75,
        einstellungTriggered: outcome.einstellung.triggered,
        sleepGateHeld: outcome.sleepGateHeld,
        knowledgeCollapseProtected: false,
        devilsAdvocateChallenge: outcome.devilsAdvocateChallenge,
        consecutiveMisses: outcome.consecutiveMisses,
        citations: session.citations,
      };
    }

    // Fallback for review_strengthen / riddled_write modes
    return {
      sessionId: session.sessionId,
      mode: session.mode,
      tierUsed,
      verdict: isIdk ? 'info' : verdict,
      feedbackMd:
        aiFeedback ??
        (isCorrect
          ? `Confirmed: ${session.propositionStatement}${offlineDiagnosticNote}`
          : `Reference for **${session.conceptTitle}**: ${session.propositionStatement}${offlineDiagnosticNote}`),
      nextQuestion: aiNextQuestion ?? `How does **${session.conceptTitle}** apply to a real case?`,
      hintGiven: false,
      highConfidenceMisconception: false,
      einstellungTriggered: false,
      sleepGateHeld: false,
      knowledgeCollapseProtected: false,
      devilsAdvocateChallenge: false,
      consecutiveMisses: 0,
      citations: session.citations,
    };
  }

  // ==========================================================================
  // Riddled Margins
  // ==========================================================================

  #listMarginThreads(
    db: import('better-sqlite3').Database,
    targetType: 'course_lesson' | 'riddled_note',
    targetId: string,
  ): { threads: MarginThread[]; orphanedCount: number } {
    const threadRows = db
      .prepare(
        `SELECT id, target_type, target_id, content_version, anchor_quote,
                anchor_prefix, anchor_suffix, anchor_status, mode, resolved, created_at
         FROM margin_threads
         WHERE target_type = ? AND target_id = ?
         ORDER BY created_at ASC`,
      )
      .all(targetType, targetId) as Array<{
      id: string;
      target_type: 'course_lesson' | 'riddled_note';
      target_id: string;
      content_version: string | null;
      anchor_quote: string;
      anchor_prefix: string | null;
      anchor_suffix: string | null;
      anchor_status: 'attached' | 'fuzzy_matched' | 'orphaned';
      mode: 'when_you_ask' | 'think_with_you' | 'visualize';
      resolved: number;
      created_at: string;
    }>;

    const msgStmt = db.prepare(
      `SELECT id, thread_id, role, content_md, visualizer_json, citations_json, created_at
       FROM margin_messages
       WHERE thread_id = ?
       ORDER BY created_at ASC`,
    );

    let orphanedCount = 0;
    const threads: MarginThread[] = threadRows.map((t) => {
      if (t.anchor_status === 'orphaned') {
        orphanedCount += 1;
      }
      const msgRows = msgStmt.all(t.id) as Array<{
        id: string;
        thread_id: string;
        role: 'user' | 'assistant';
        content_md: string;
        visualizer_json: string | null;
        citations_json: string;
        created_at: string;
      }>;
      const messages: MarginMessage[] = msgRows.map((m) => ({
        id: m.id,
        threadId: m.thread_id,
        role: m.role,
        contentMd: m.content_md,
        visualizerJson: m.visualizer_json,
        citations: JSON.parse(m.citations_json) as MarginMessage['citations'],
        createdAt: m.created_at,
      }));
      return {
        id: t.id,
        targetType: t.target_type,
        targetId: t.target_id,
        contentVersion: t.content_version,
        anchorQuote: t.anchor_quote,
        anchorPrefix: t.anchor_prefix,
        anchorSuffix: t.anchor_suffix,
        anchorStatus: t.anchor_status,
        mode: t.mode,
        resolved: t.resolved === 1,
        createdAt: t.created_at,
        messages,
      };
    });

    return { threads, orphanedCount };
  }

  #getMarginThreadById(
    db: import('better-sqlite3').Database,
    threadId: string,
  ): MarginThread | null {
    const t = db
      .prepare(
        `SELECT id, target_type, target_id, content_version, anchor_quote,
                anchor_prefix, anchor_suffix, anchor_status, mode, resolved, created_at
         FROM margin_threads
         WHERE id = ?`,
      )
      .get(threadId) as
      | {
          id: string;
          target_type: 'course_lesson' | 'riddled_note';
          target_id: string;
          content_version: string | null;
          anchor_quote: string;
          anchor_prefix: string | null;
          anchor_suffix: string | null;
          anchor_status: 'attached' | 'fuzzy_matched' | 'orphaned';
          mode: 'when_you_ask' | 'think_with_you' | 'visualize';
          resolved: number;
          created_at: string;
        }
      | undefined;

    if (!t) return null;

    const msgRows = db
      .prepare(
        `SELECT id, thread_id, role, content_md, visualizer_json, citations_json, created_at
         FROM margin_messages
         WHERE thread_id = ?
         ORDER BY created_at ASC`,
      )
      .all(t.id) as Array<{
      id: string;
      thread_id: string;
      role: 'user' | 'assistant';
      content_md: string;
      visualizer_json: string | null;
      citations_json: string;
      created_at: string;
    }>;

    return {
      id: t.id,
      targetType: t.target_type,
      targetId: t.target_id,
      contentVersion: t.content_version,
      anchorQuote: t.anchor_quote,
      anchorPrefix: t.anchor_prefix,
      anchorSuffix: t.anchor_suffix,
      anchorStatus: t.anchor_status,
      mode: t.mode,
      resolved: t.resolved === 1,
      createdAt: t.created_at,
      messages: msgRows.map((m) => ({
        id: m.id,
        threadId: m.thread_id,
        role: m.role,
        contentMd: m.content_md,
        visualizerJson: m.visualizer_json,
        citations: JSON.parse(m.citations_json) as MarginMessage['citations'],
        createdAt: m.created_at,
      })),
    };
  }

  async #generateMarginReply(
    anchorQuote: string,
    userPrompt: string,
  ): Promise<{ contentMd: string; citations: MarginMessage['citations'] }> {
    const ftsQuery = sanitizeFts5Query(`${anchorQuote} ${userPrompt}`);
    const localCitations = this.#deps.writerQueue.read((db) => {
      if (!ftsQuery) return [];
      return db
        .prepare(
          `SELECT ps.source_id AS sourceId, ps.locator, ps.excerpt, p.statement
           FROM propositions_fts fts
           JOIN propositions p ON p.rowid = fts.rowid
           JOIN proposition_sources ps ON ps.proposition_id = p.id
           WHERE propositions_fts MATCH ? AND p.deprecated_at IS NULL AND ps.match_score >= 0.85
           LIMIT 3`,
        )
        .all(ftsQuery) as Array<{
        sourceId: string;
        locator: string;
        excerpt: string;
        statement: string;
      }>;
    });

    const citations: MarginMessage['citations'] = localCitations.map((c) => ({
      sourceId: c.sourceId,
      locator: c.locator,
      excerpt: c.excerpt,
    }));

    const settings = this.#deps.settingsStore.read();
    if (!settings.offlineMode && this.#deps.secretsStore.getStatus().hasAnyKey) {
      const roleSlots = resolveRoleSlots(settings.slotOverrides as Partial<Record<ProviderRoleSlot, RoleSlotOverride>>);
      const inlineSlot = roleSlots.find((r) => r.slot === 'fast_inline')!;
      const res = await this.#providerRouter.completeText({
        slot: 'fast_inline',
        primaryModel: {
          providerId: inlineSlot.providerId,
          modelId: inlineSlot.modelId,
          displayName: inlineSlot.displayName,
          burnTier: inlineSlot.burnTier,
        },
        systemPrompt: inlineSlot.customSystemPrompt ?? inlineSlot.defaultSystemPrompt,
        messages: [
          {
            role: 'user',
            content: `Highlighted excerpt: "${anchorQuote}"\nLearner question: ${userPrompt}\nGrounded context: ${localCitations.map((c) => c.excerpt).join(' | ')}`,
          },
        ],
      });
      if (res.text && !res.offlineFallback) {
        return { contentMd: res.text.trim(), citations };
      }
    }

    if (localCitations.length > 0) {
      const top = localCitations[0]!;
      return {
        contentMd: `**Grounded Note (Offline):** ${top.statement}\n\n> *Source (${top.locator}):* "${top.excerpt}"`,
        citations,
      };
    }

    return {
      contentMd: `**Margin Note (Offline):** Recorded your question on "${anchorQuote.slice(0, 80)}". Connect an AI provider key or add a source-grounded course pack for deeper inline synthesis.`,
      citations: [],
    };
  }

  async #createMarginThread(
    input: z.infer<(typeof CoreRpcSchemas)['margins.createThread']['params']>,
  ): Promise<MarginThread> {
    const threadId = randomUUID();
    const userMsgId = randomUUID();
    const nowIso = new Date().toISOString();

    await this.#deps.writerQueue.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO margin_threads (
           id, target_type, target_id, content_version, anchor_quote,
           anchor_prefix, anchor_suffix, anchor_status, mode, resolved, created_at
         ) VALUES (?, ?, ?, NULL, ?, ?, ?, 'attached', ?, 0, ?)`,
      ).run(
        threadId,
        input.targetType,
        input.targetId,
        input.anchorQuote,
        input.anchorPrefix ?? null,
        input.anchorSuffix ?? null,
        input.mode,
        nowIso,
      );

      db.prepare(
        `INSERT INTO margin_messages (id, thread_id, role, content_md, visualizer_json, citations_json, created_at)
         VALUES (?, ?, 'user', ?, NULL, '[]', ?)`,
      ).run(userMsgId, threadId, input.userPrompt, nowIso);
    });

    const reply = await this.#generateMarginReply(input.anchorQuote, input.userPrompt);
    const assistantMsgId = randomUUID();
    const replyIso = new Date().toISOString();

    await this.#deps.writerQueue.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO margin_messages (id, thread_id, role, content_md, visualizer_json, citations_json, created_at)
         VALUES (?, ?, 'assistant', ?, NULL, ?, ?)`,
      ).run(
        assistantMsgId,
        threadId,
        reply.contentMd,
        JSON.stringify(reply.citations),
        replyIso,
      );
    });

    const created = this.#deps.writerQueue.read((db) =>
      this.#getMarginThreadById(db, threadId),
    );
    if (!created) {
      throw new CoreRpcError('INTERNAL_ERROR', 'Failed to load created margin thread');
    }
    return created;
  }

  async #replyMarginThread(
    input: z.infer<(typeof CoreRpcSchemas)['margins.replyThread']['params']>,
  ): Promise<MarginThread> {
    const existing = this.#deps.writerQueue.read((db) =>
      this.#getMarginThreadById(db, input.threadId),
    );
    if (!existing) {
      throw new CoreRpcError('THREAD_NOT_FOUND', `Margin thread not found: ${input.threadId}`);
    }

    const userMsgId = randomUUID();
    const nowIso = new Date().toISOString();
    await this.#deps.writerQueue.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO margin_messages (id, thread_id, role, content_md, visualizer_json, citations_json, created_at)
         VALUES (?, ?, 'user', ?, NULL, '[]', ?)`,
      ).run(userMsgId, input.threadId, input.userPrompt, nowIso);
    });

    const reply = await this.#generateMarginReply(existing.anchorQuote, input.userPrompt);
    const assistantMsgId = randomUUID();
    const replyIso = new Date().toISOString();

    await this.#deps.writerQueue.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO margin_messages (id, thread_id, role, content_md, visualizer_json, citations_json, created_at)
         VALUES (?, ?, 'assistant', ?, NULL, ?, ?)`,
      ).run(
        assistantMsgId,
        input.threadId,
        reply.contentMd,
        JSON.stringify(reply.citations),
        replyIso,
      );
    });

    const updated = this.#deps.writerQueue.read((db) =>
      this.#getMarginThreadById(db, input.threadId),
    );
    if (!updated) {
      throw new CoreRpcError('INTERNAL_ERROR', 'Failed to load updated margin thread');
    }
    return updated;
  }

  // ==========================================================================
  // Private Notes (Strictly in <dataDir>/private/notes/<noteId>.md)
  // ==========================================================================

  #getNotesDir(): string {
    const notesDir = path.join(this.#deps.dataDir, 'private', 'notes');
    fs.mkdirSync(notesDir, { recursive: true, mode: 0o700 });
    return notesDir;
  }

  #listNotes(): { notes: Array<{ noteId: string; title: string; updatedAt: string }> } {
    const notesDir = this.#getNotesDir();
    const entries = fs.readdirSync(notesDir, { withFileTypes: true });
    const notes: Array<{ noteId: string; title: string; updatedAt: string; mtimeMs: number }> = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const noteId = entry.name.slice(0, -3);
      if (!NOTE_ID_REGEX.test(noteId)) continue;
      const fullPath = path.join(notesDir, entry.name);
      const stat = fs.statSync(fullPath);
      const raw = fs.readFileSync(fullPath, 'utf8');
      const firstLine = raw.split(/\r?\n/, 1)[0] ?? '';
      const title = firstLine.startsWith('# ') ? firstLine.slice(2).trim() : noteId;
      notes.push({
        noteId,
        title: title || noteId,
        updatedAt: stat.mtime.toISOString(),
        mtimeMs: stat.mtimeMs,
      });
    }

    notes.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return {
      notes: notes.map(({ noteId, title, updatedAt }) => ({ noteId, title, updatedAt })),
    };
  }

  #readNote(rawNoteId: string): {
    noteId: string;
    title: string;
    contentMd: string;
    updatedAt: string;
  } {
    const noteId = validateNoteId(rawNoteId);
    const notesDir = this.#getNotesDir();
    const notePath = path.join(notesDir, `${noteId}.md`);
    if (!fs.existsSync(notePath)) {
      throw new CoreRpcError('NOTE_NOT_FOUND', `Note not found: ${noteId}`);
    }
    const stat = fs.statSync(notePath);
    const raw = fs.readFileSync(notePath, 'utf8');
    const match = raw.match(/^# ([^\r\n]+)\r?\n\r?\n?([\s\S]*)$/);
    const title = match ? match[1]!.trim() : noteId;
    const contentMd = match ? (match[2] ?? '') : raw;
    return {
      noteId,
      title,
      contentMd,
      updatedAt: stat.mtime.toISOString(),
    };
  }

  #saveNote(input: { noteId?: string; title: string; contentMd: string }): {
    noteId: string;
    title: string;
    updatedAt: string;
  } {
    const noteId = input.noteId ? validateNoteId(input.noteId) : randomUUID();
    const notesDir = this.#getNotesDir();
    const notePath = path.join(notesDir, `${noteId}.md`);
    const tmpPath = path.join(notesDir, `.${noteId}.md.tmp`);
    const cleanTitle = input.title.replace(/[\r\n]+/g, ' ').trim() || 'Untitled Note';
    const serialized = `# ${cleanTitle}\n\n${input.contentMd}`;

    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, notePath);
    const stat = fs.statSync(notePath);
    return {
      noteId,
      title: cleanTitle,
      updatedAt: stat.mtime.toISOString(),
    };
  }

  // ==========================================================================
  // Graph FTS5 Search
  // ==========================================================================

  #searchGraph(query: string, limit: number) {
    const ftsQuery = sanitizeFts5Query(query);
    if (!ftsQuery) {
      return { concepts: [], propositions: [] };
    }

    const nowIso = new Date().toISOString();
    return this.#deps.writerQueue.read((db) => {
      const concepts = db
        .prepare(
          `SELECT
             c.id,
             c.title,
             c.domain,
             c.mastery_level AS masteryLevel,
             (
               SELECT COUNT(*)
               FROM fsrs_cards f
               WHERE f.concept_id = c.id AND f.suspended = 0 AND f.due_at <= ?
             ) AS dueCardCount
           FROM concepts_fts fts
           JOIN concepts c ON c.rowid = fts.rowid
           WHERE concepts_fts MATCH ? AND c.deprecated_at IS NULL
           LIMIT ?`,
        )
        .all(nowIso, ftsQuery, limit) as Array<{
        id: string;
        title: string;
        domain: string;
        masteryLevel: number;
        dueCardCount: number;
      }>;

      const propositions = db
        .prepare(
          `SELECT
             p.id,
             p.concept_id AS conceptId,
             p.statement,
             p.verification_status AS verificationStatus
           FROM propositions_fts fts
           JOIN propositions p ON p.rowid = fts.rowid
           WHERE propositions_fts MATCH ? AND p.deprecated_at IS NULL
           LIMIT ?`,
        )
        .all(ftsQuery, limit) as Array<{
        id: string;
        conceptId: string;
        statement: string;
        verificationStatus: 'verified_source' | 'human_confirmed' | 'unverified';
      }>;

      return { concepts, propositions };
    });
  }

  // ==========================================================================
  // Settings & Opt-In MCP Server
  // ==========================================================================

  #getSettingsSnapshot() {
    const settings = this.#deps.settingsStore.read();
    const monthLike = `${new Date().toISOString().slice(0, 7)}%`;
    const spentMtdUsd = this.#deps.writerQueue.read((db) => {
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(estimated_usd), 0.0) AS total
           FROM spend_ledger
           WHERE ts LIKE ?`,
        )
        .get(monthLike) as { total: number };
      return row.total;
    });

    const roleSlots = resolveRoleSlots(
      settings.slotOverrides as Partial<Record<ProviderRoleSlot, RoleSlotOverride>>,
    );

    return {
      onboardingComplete: settings.onboardingComplete,
      offlineMode: settings.offlineMode,
      monthlyBudgetCapUsd: settings.monthlyBudgetCapUsd,
      spentMtdUsd,
      cloudBackupDir: settings.cloudBackupDir,
      localLlmBaseUrl: settings.localLlmBaseUrl,
      localLlmModel: settings.localLlmModel,
      sttEngine: settings.sttEngine,
      mcpEnabled: settings.mcpEnabled,
      mcpPort: this.#mcpServer.isRunning ? this.#mcpServer.port : null,
      filmStylePreset: settings.filmStylePreset,
      codeShellOptIn: settings.codeShellOptIn,
      vertexProjectId: settings.vertexProjectId,
      vertexLocation: settings.vertexLocation,
      lanEngine: settings.lanEngine,
      roleSlots,
    };
  }

  async #updateSettings(
    patch: z.infer<(typeof CoreRpcSchemas)['settings.update']['params']>,
  ) {
    const current = this.#deps.settingsStore.read();
    const nextOverrides: Record<string, SlotOverrideEntry> = {
      ...current.slotOverrides,
    };

    if (patch.lanEngine !== undefined) {
      const lanValidation = validateLanEngineConfig(patch.lanEngine);
      if (!lanValidation.valid) {
        throw new CoreRpcError('INVALID_LAN_CONFIG', lanValidation.reason);
      }
    }

    if (patch.slotOverride) {
      const { slot, providerId, modelId, customSystemPrompt } = patch.slotOverride;
      const existingSlot = nextOverrides[slot] ?? {};
      const updatedSlot: SlotOverrideEntry = { ...existingSlot };
      if (providerId !== undefined) updatedSlot.providerId = providerId;
      if (modelId !== undefined) updatedSlot.modelId = modelId;
      if (customSystemPrompt === null) {
        delete updatedSlot.customSystemPrompt;
      } else if (customSystemPrompt !== undefined) {
        updatedSlot.customSystemPrompt = customSystemPrompt;
      }
      nextOverrides[slot] = updatedSlot;
    }

    const updated = this.#deps.settingsStore.update({
      offlineMode: patch.offlineMode,
      monthlyBudgetCapUsd: patch.monthlyBudgetCapUsd,
      cloudBackupDir: patch.cloudBackupDir,
      localLlmBaseUrl: patch.localLlmBaseUrl,
      localLlmModel: patch.localLlmModel,
      sttEngine: patch.sttEngine,
      mcpEnabled: patch.mcpEnabled,
      filmStylePreset: patch.filmStylePreset,
      codeShellOptIn: patch.codeShellOptIn,
      vertexProjectId: patch.vertexProjectId,
      vertexLocation: patch.vertexLocation,
      lanEngine: patch.lanEngine,
      slotOverrides: nextOverrides,
    });

    this.#providerRouter.setOfflineMode(updated.offlineMode);
    this.#budgetGate.setMonthlyCapUsd(updated.monthlyBudgetCapUsd);

    if (patch.mcpEnabled === true && !this.#mcpServer.isRunning) {
      await this.#mcpServer.start();
    } else if (patch.mcpEnabled === false && this.#mcpServer.isRunning) {
      await this.#mcpServer.stop();
    }

    return this.#getSettingsSnapshot();
  }

  // ==========================================================================
  // M2 / M3 Subsystems (Live Voice, Defense, Extractor, Media, PDF Calibration)
  // ==========================================================================

  async #tickLiveHeartbeat(sessionId: string, silenceDeltaSeconds: number) {
    const prev = this.#liveHeartbeatLedgerState.get(sessionId) ?? {
      count: 0,
      estimatedCents: 0,
    };
    const state = this.#liveManager.tickHeartbeat(sessionId, silenceDeltaSeconds);

    if (state.heartbeatCount > prev.count) {
      const deltaCents = Math.max(0, state.estimatedCents - prev.estimatedCents);
      const deltaUsd = deltaCents / 100;
      const hbIndex = state.heartbeatCount;
      const idempotencyKey = `live:${sessionId}:hb:${hbIndex}`;
      const nowIso = new Date().toISOString();

      await this.#deps.writerQueue.writeTransaction((db) => {
        db.prepare(
          `INSERT OR IGNORE INTO spend_ledger (
             id, idempotency_key, ts, role_slot, provider_id, model_id,
             input_tokens, output_tokens, audio_seconds, images_count, estimated_usd
           ) VALUES (?, ?, ?, 'live_voice', 'gemini', 'gemini-live-duplex-1', 0, 0, ?, 0, ?)`,
        ).run(
          randomUUID(),
          idempotencyKey,
          nowIso,
          Math.max(0, Math.round(silenceDeltaSeconds)),
          deltaUsd,
        );
      });

      this.#liveHeartbeatLedgerState.set(sessionId, {
        count: state.heartbeatCount,
        estimatedCents: state.estimatedCents,
      });
    }

    return state;
  }

  #startDefense(
    input: z.infer<(typeof CoreRpcSchemas)['defense.start']['params']>,
  ): PresentationDefenseState {
    let rubricPoints = (input.rubricPoints ?? [])
      .map((p) => p.trim())
      .filter((p) => p.length > 0);

    if (rubricPoints.length === 0) {
      rubricPoints = this.#deps.writerQueue.read((db) => {
        const propRows = db
          .prepare(
            `SELECT p.statement
             FROM propositions p
             JOIN course_concept_map ccm ON ccm.concept_id = p.concept_id
             WHERE ccm.course_id = ?
               AND p.deprecated_at IS NULL
             ORDER BY p.created_at ASC
             LIMIT 6`,
          )
          .all(input.courseId) as Array<{ statement: string }>;

        if (propRows.length > 0) {
          return propRows.map((r) => r.statement);
        }

        const conceptRows = db
          .prepare(
            `SELECT c.title
             FROM concepts c
             JOIN course_concept_map ccm ON ccm.concept_id = c.id
             WHERE ccm.course_id = ?
               AND c.deprecated_at IS NULL
             ORDER BY c.created_at ASC
             LIMIT 6`,
          )
          .all(input.courseId) as Array<{ title: string }>;

        return conceptRows.map((r) => r.title);
      });
    }

    const sessionId = randomUUID();
    const state = startPresentationDefense({
      sessionId,
      courseId: input.courseId,
      lessonUuid: input.lessonUuid ?? null,
      visualizerId: input.visualizerId ?? null,
      rubricPoints,
    });
    this.#defenseSessions.set(sessionId, state);
    return state;
  }

  async #extractFromTranscript(
    input: z.infer<(typeof CoreRpcSchemas)['extractor.extractFromTranscript']['params']>,
  ): Promise<{ proposals: ExtractedMasteryProposal[] }> {
    const knownConcepts = this.#deps.writerQueue.read((db) => {
      const conceptRows = input.courseId
        ? (db
            .prepare(
              `SELECT c.id, c.title
               FROM concepts c
               JOIN course_concept_map ccm ON ccm.concept_id = c.id
               WHERE ccm.course_id = ? AND c.deprecated_at IS NULL`,
            )
            .all(input.courseId) as Array<{ id: string; title: string }>)
        : (db
            .prepare(
              `SELECT id, title
               FROM concepts
               WHERE deprecated_at IS NULL`,
            )
            .all() as Array<{ id: string; title: string }>);

      const propStmt = db.prepare(
        `SELECT id, statement
         FROM propositions
         WHERE concept_id = ? AND deprecated_at IS NULL`,
      );

      const result: KnownConceptForExtraction[] = [];
      for (const c of conceptRows) {
        const props = propStmt.all(c.id) as Array<{
          id: string;
          statement: string;
        }>;
        const terms = new Set<string>();
        for (const w of tokenizeContentWords(c.title)) {
          terms.add(w);
        }
        for (const p of props) {
          for (const w of tokenizeContentWords(p.statement)) {
            terms.add(w);
          }
        }
        result.push({
          conceptId: c.id,
          conceptTitle: c.title,
          propositionId: props[0]?.id ?? null,
          keyTerms: Array.from(terms),
        });
      }
      return result;
    });

    const proposals = extractMasteryProposalsFromTranscript({
      sessionId: input.sessionId,
      transcript: input.transcript,
      knownConcepts,
    });

    if (proposals.length > 0) {
      await this.#deps.writerQueue.writeTransaction((db) => {
        const stmt = db.prepare(
          `INSERT OR IGNORE INTO pending_sync_queue (
             id, idempotency_key, kind, payload_json, status, attempt_count, created_at
           ) VALUES (?, ?, 'mastery_staging_proposal', ?, 'awaiting_user_approval', 0, ?)`,
        );
        for (const proposal of proposals) {
          stmt.run(
            proposal.proposalId,
            `mastery:${proposal.proposalId}`,
            JSON.stringify(proposal),
            proposal.createdAt,
          );
        }
      });
    }

    return { proposals };
  }

  #listPendingExtractorProposals(): { proposals: ExtractedMasteryProposal[] } {
    const rows = this.#deps.writerQueue.read((db) =>
      db
        .prepare(
          `SELECT payload_json
           FROM pending_sync_queue
           WHERE kind = 'mastery_staging_proposal'
             AND status = 'awaiting_user_approval'
           ORDER BY created_at DESC`,
        )
        .all() as Array<{ payload_json: string }>,
    );

    const proposals: ExtractedMasteryProposal[] = [];
    for (const row of rows) {
      try {
        proposals.push(ExtractedMasteryProposalSchema.parse(JSON.parse(row.payload_json)));
      } catch {
        // skip malformed staged row
      }
    }
    return { proposals };
  }

  async #resolveExtractorProposal(
    input: z.infer<(typeof CoreRpcSchemas)['extractor.resolveProposal']['params']>,
  ): Promise<ExtractedMasteryProposal> {
    const row = this.#deps.writerQueue.read((db) =>
      db
        .prepare(
          `SELECT id, payload_json, status
           FROM pending_sync_queue
           WHERE id = ? AND kind = 'mastery_staging_proposal'`,
        )
        .get(input.proposalId) as
        | { id: string; payload_json: string; status: string }
        | undefined,
    );

    if (!row) {
      throw new CoreRpcError(
        'PROPOSAL_NOT_FOUND',
        `Mastery proposal not found: ${input.proposalId}`,
      );
    }

    const proposal = ExtractedMasteryProposalSchema.parse(JSON.parse(row.payload_json));
    if (input.decision === 'approve') {
      await applyStagedMasteryProposal(this.#deps.writerQueue, {
        conceptId: proposal.conceptId,
        proposedMasteryLevel: proposal.proposedMasteryLevel,
        createdAt: proposal.createdAt,
      });
    }

    const updated: ExtractedMasteryProposal = {
      ...proposal,
      status: input.decision === 'approve' ? 'approved' : 'rejected',
    };

    await this.#deps.writerQueue.writeTransaction((db) => {
      db.prepare(
        `UPDATE pending_sync_queue
         SET status = 'done', payload_json = ?
         WHERE id = ?`,
      ).run(JSON.stringify(updated), input.proposalId);
    });

    return updated;
  }

  #compileStoryboard(
    input: z.infer<(typeof CoreRpcSchemas)['media.compileStoryboard']['params']>,
  ): FilmStoryboard {
    const settings = this.#deps.settingsStore.read();
    const stylePreset: FilmStylePreset =
      input.stylePreset ?? settings.filmStylePreset;

    const lessonData = this.#deps.writerQueue.read((db) => {
      if (input.lessonUuid) {
        const lesson = readCourseLesson(
          db,
          this.#deps.dataDir,
          input.courseId,
          input.lessonUuid,
        );
        return {
          lessonUuid: lesson.lessonUuid,
          title: lesson.title,
          markdown: lesson.markdown,
          citations: lesson.citations.map((c) => ({
            sourceId: c.sourceId,
            locator: c.locator,
            excerpt: c.excerpt,
          })) satisfies StoryboardCitationInput[],
        };
      }

      const listed = listCourseLessons(db, this.#deps.dataDir, input.courseId);
      if (listed.lessons.length > 0) {
        const first = readCourseLesson(
          db,
          this.#deps.dataDir,
          input.courseId,
          listed.lessons[0]!.lessonUuid,
        );
        return {
          lessonUuid: first.lessonUuid,
          title: first.title,
          markdown: first.markdown,
          citations: first.citations.map((c) => ({
            sourceId: c.sourceId,
            locator: c.locator,
            excerpt: c.excerpt,
          })) satisfies StoryboardCitationInput[],
        };
      }

      const overview = getCourseOverview(db, input.courseId);
      const fallbackMd = overview.concepts
        .map((c) => `## ${c.title}\n\nCore mechanism and recall principles for ${c.title}.`)
        .join('\n\n');
      return {
        lessonUuid: null,
        title: overview.course.title,
        markdown: fallbackMd || `# ${overview.course.title}`,
        citations: [] as StoryboardCitationInput[],
      };
    });

    const storyboard = compileLessonStoryboard({
      courseId: input.courseId,
      lessonUuid: lessonData.lessonUuid,
      title: lessonData.title,
      markdown: lessonData.markdown,
      stylePreset,
      includeCinematicHook: input.includeCinematicHook,
      citations: lessonData.citations,
    });

    this.#storyboards.set(storyboard.storyboardId, storyboard);
    return storyboard;
  }

  async #calibratePdfEdition(
    input: z.infer<(typeof CoreRpcSchemas)['importers.calibratePdfEdition']['params']>,
  ) {
    const anchors = this.#deps.writerQueue.read((db) => {
      const rows = db
        .prepare(
          `SELECT ps.source_id, ps.locator, ps.excerpt
           FROM proposition_sources ps
           JOIN sources s ON s.id = ps.source_id
           WHERE s.course_id = ?`,
        )
        .all(input.courseId) as Array<{
        source_id: string;
        locator: string;
        excerpt: string;
      }>;

      return rows.map((r) => {
        const pageMatch = r.locator.match(/\bp\.?\s*(\d+)\b/i);
        const originalPage = pageMatch ? Number(pageMatch[1]) : 1;
        return {
          sourceId: r.source_id,
          originalPage,
          excerpt: r.excerpt,
        };
      });
    });

    const result = calibratePdfEdition({
      courseId: input.courseId,
      editionLabel: input.editionLabel,
      anchors,
      pages: input.pages,
    });

    if (result.matchedAnchors > 0) {
      const matchedSourceIds = Array.from(
        new Set(result.anchorRemap.map((a) => a.sourceId)),
      );
      await this.#deps.writerQueue.writeTransaction((db) => {
        const stmt = db.prepare('UPDATE sources SET page_offset = ? WHERE id = ?');
        for (const sid of matchedSourceIds) {
          stmt.run(result.medianPageOffset, sid);
        }
      });
    }

    return result;
  }
}
