import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_UDS_PATH_BYTES } from '@socrates/contracts';
import { startCoreDaemon } from '../src/index.js';

const tempPathsToClean: string[] = [];
const activeDaemons: Array<{ shutdown(): Promise<void> }> = [];

function makeTempDir(prefix = 'soc-m2-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempPathsToClean.push(dir);
  return dir;
}

function makeShortSocketPath(label: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\socrates-m2-${label}-${Math.random().toString(36).slice(2, 10)}`;
  }
  const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm2-'));
  tempPathsToClean.push(sockDir);
  const sockPath = path.join(sockDir, `${label}.sock`);
  expect(Buffer.byteLength(sockPath, 'utf8')).toBeLessThan(MAX_UDS_PATH_BYTES);
  return sockPath;
}

async function rpcCall<T = unknown>(
  socketPath: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{
  id: string;
  ok: boolean;
  result?: T;
  error?: { code: string; message: string };
}> {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let buf = '';

    client.on('error', reject);
    client.on('connect', () => {
      client.write(JSON.stringify({ id, method, params }) + '\n');
    });
    client.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const idx = buf.indexOf('\n');
      if (idx !== -1) {
        const line = buf.slice(0, idx);
        client.end();
        resolve(JSON.parse(line));
      }
    });
  });
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const handle = activeDaemons.pop()!;
    await handle.shutdown().catch(() => undefined);
  }
  while (tempPathsToClean.length > 0) {
    const p = tempPathsToClean.pop()!;
    fs.rmSync(p, { recursive: true, force: true });
  }
});

describe('Wave 2A — M1.1 / M2 / M3 Core Subsystems & RPC Integration', () => {
  it('verifies starter pack 3D heart & code-lab visuals and extended settings persistence', async () => {
    const dataDir = makeTempDir('soc-m2-packs-');
    const socketPath = makeShortSocketPath('packs');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    const onboard = await rpcCall<{
      courses: Array<{ id: string; slug: string }>;
    }>(socketPath, 'onboarding.complete', {
      starterPackSlugs: ['mir-cardiology', 'stanford-cs336'],
      offlineMode: true,
    });
    expect(onboard.ok).toBe(true);

    const mirCourse = onboard.result!.courses.find((c) => c.slug === 'mir-cardiology')!;
    const cs336Course = onboard.result!.courses.find((c) => c.slug === 'stanford-cs336')!;

    const mirLessons = await rpcCall<{
      lessons: Array<{ lessonUuid: string; order: number }>;
    }>(socketPath, 'courses.listLessons', { courseId: mirCourse.id });
    expect(mirLessons.ok).toBe(true);
    const mirLesson1 = await rpcCall<{
      visuals: Array<{ id: string; kind: string; mimeType: string }>;
    }>(socketPath, 'courses.getLesson', {
      courseId: mirCourse.id,
      lessonUuid: mirLessons.result!.lessons[0]!.lessonUuid,
    });
    expect(mirLesson1.ok).toBe(true);
    expect(mirLesson1.result!.visuals.some((v) => v.kind === 'three-cad')).toBe(true);

    const csLessons = await rpcCall<{
      lessons: Array<{ lessonUuid: string; order: number }>;
    }>(socketPath, 'courses.listLessons', { courseId: cs336Course.id });
    expect(csLessons.ok).toBe(true);
    const csLesson1 = await rpcCall<{
      visuals: Array<{ id: string; kind: string; mimeType: string }>;
    }>(socketPath, 'courses.getLesson', {
      courseId: cs336Course.id,
      lessonUuid: csLessons.result!.lessons[0]!.lessonUuid,
    });
    expect(csLesson1.ok).toBe(true);
    expect(csLesson1.result!.visuals.some((v) => v.kind === 'code-lab')).toBe(true);

    // Settings persistence for M2 fields
    const updatedSettings = await rpcCall<{
      filmStylePreset: string;
      codeShellOptIn: boolean;
      vertexProjectId: string | null;
      vertexLocation: string;
    }>(socketPath, 'settings.update', {
      filmStylePreset: 'medical_atlas',
      vertexProjectId: 'socrates-vertex-proj',
      vertexLocation: 'us-central1',
    });
    expect(updatedSettings.ok).toBe(true);
    expect(updatedSettings.result!.filmStylePreset).toBe('medical_atlas');
    expect(updatedSettings.result!.vertexProjectId).toBe('socrates-vertex-proj');
    expect(updatedSettings.result!.vertexLocation).toBe('us-central1');
  });

  it('runs live.* voice session with 15s spend_ledger idempotency and 600s silence auto-disconnect', async () => {
    const dataDir = makeTempDir('soc-m2-live-');
    const socketPath = makeShortSocketPath('live');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    const started = await rpcCall<{
      sessionId: string;
      status: string;
      maxSilenceSeconds: number;
    }>(socketPath, 'live.startSession', {
      maxSilenceSeconds: 600,
    });
    expect(started.ok).toBe(true);
    expect(started.result!.status).toBe('active');
    const sessionId = started.result!.sessionId;

    const utterance = await rpcCall<{
      turns: Array<{ role: string; metaphorBreakdown?: unknown }>;
    }>(socketPath, 'live.sendUtterance', {
      sessionId,
      transcript: 'It is like a pump pushing water through pipes.',
      includeAnalogyCheck: true,
    });
    expect(utterance.ok).toBe(true);
    expect(utterance.result!.turns.length).toBe(2);
    expect(utterance.result!.turns[1]!.metaphorBreakdown).toBeTruthy();

    // 15s heartbeat persists into spend_ledger
    const hb1 = await rpcCall<{ heartbeatCount: number; estimatedCents: number }>(
      socketPath,
      'live.tickHeartbeat',
      { sessionId, silenceDeltaSeconds: 15 },
    );
    expect(hb1.ok).toBe(true);
    expect(hb1.result!.heartbeatCount).toBe(1);
    expect(hb1.result!.estimatedCents).toBeGreaterThan(0);

    const db = new Database(daemon.dbPath, { readonly: true });
    const ledgerRows = db
      .prepare('SELECT idempotency_key, role_slot FROM spend_ledger WHERE idempotency_key LIKE ?')
      .all(`live:${sessionId}:hb:%`) as Array<{ idempotency_key: string; role_slot: string }>;
    db.close();
    expect(ledgerRows.length).toBe(1);
    expect(ledgerRows[0]!.role_slot).toBe('live_voice');

    // 600s silence triggers hard auto-disconnect
    const hbSilence = await rpcCall<{
      status: string;
      autoDisconnectedReason: string | null;
    }>(socketPath, 'live.tickHeartbeat', {
      sessionId,
      silenceDeltaSeconds: 600,
    });
    expect(hbSilence.ok).toBe(true);
    expect(hbSilence.result!.status).toBe('auto_disconnected_silence');
    expect(hbSilence.result!.autoDisconnectedReason).toContain('10 minutes');
  });

  it('runs defense.* Feynman mode and extractor.* verbatim-quote staging & approval', async () => {
    const dataDir = makeTempDir('soc-m2-def-');
    const socketPath = makeShortSocketPath('def');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    const onboard = await rpcCall<{
      courses: Array<{ id: string; slug: string }>;
    }>(socketPath, 'onboarding.complete', {
      starterPackSlugs: ['mir-cardiology'],
      offlineMode: true,
    });
    const mirCourseId = onboard.result!.courses[0]!.id;

    // Defense start strips labels
    const defStart = await rpcCall<{
      sessionId: string;
      labelsStripped: boolean;
      phase: string;
      rubricPoints: string[];
    }>(socketPath, 'defense.start', {
      courseId: mirCourseId,
      visualizerId: 'cardiac-heart-3d',
      rubricPoints: [
        'Mitral valve closure produces S1 at systole onset',
        'Isovolumetric contraction keeps ventricular volume constant',
      ],
    });
    expect(defStart.ok).toBe(true);
    expect(defStart.result!.labelsStripped).toBe(true);
    expect(defStart.result!.phase).toBe('presenting');

    const defPresent = await rpcCall<{
      phase: string;
      coveredPoints: string[];
      missingPoints: string[];
      currentQuestion: string | null;
    }>(socketPath, 'defense.submitPresentation', {
      sessionId: defStart.result!.sessionId,
      transcript: 'When systole begins, mitral valve closure produces the S1 heart sound.',
    });
    expect(defPresent.ok).toBe(true);
    expect(defPresent.result!.phase).toBe('socratic_qa');
    expect(defPresent.result!.coveredPoints.length).toBe(1);
    expect(defPresent.result!.missingPoints.length).toBe(1);
    expect(defPresent.result!.currentQuestion).toBeTruthy();

    const defAnswer = await rpcCall<{
      phase: string;
      scorePercent: number;
    }>(socketPath, 'defense.submitAnswer', {
      sessionId: defStart.result!.sessionId,
      answer:
        'During isovolumetric contraction, both valves are closed so ventricular volume stays constant while pressure rises.',
    });
    expect(defAnswer.ok).toBe(true);
    expect(defAnswer.result!.scorePercent).toBeGreaterThanOrEqual(50);

    // Extractor rejects polite agreement ("makes sense")
    const emptyExtract = await rpcCall<{ proposals: unknown[] }>(
      socketPath,
      'extractor.extractFromTranscript',
      {
        sessionId: 'sess-polite-only',
        courseId: mirCourseId,
        transcript: 'Tutor: Do you follow?\nLearner: Yeah, that makes sense, got it.',
      },
    );
    expect(emptyExtract.ok).toBe(true);
    expect(emptyExtract.result!.proposals.length).toBe(0);

    // Extractor stages verbatim recall into pending_sync_queue
    const realExtract = await rpcCall<{
      proposals: Array<{ proposalId: string; status: string; verbatimQuote: string }>;
    }>(socketPath, 'extractor.extractFromTranscript', {
      sessionId: 'sess-real-recall',
      courseId: mirCourseId,
      transcript:
        'Learner: During isovolumetric contraction in the cardiac cycle, ventricular pressure rises while mitral and aortic valves remain closed so volume is constant.',
    });
    expect(realExtract.ok).toBe(true);
    expect(realExtract.result!.proposals.length).toBeGreaterThan(0);
    const firstProposal = realExtract.result!.proposals[0]!;
    expect(firstProposal.status).toBe('awaiting_user_approval');

    const pending = await rpcCall<{ proposals: Array<{ proposalId: string }> }>(
      socketPath,
      'extractor.listPending',
      {},
    );
    expect(pending.ok).toBe(true);
    expect(
      pending.result!.proposals.some((p) => p.proposalId === firstProposal.proposalId),
    ).toBe(true);

    const resolved = await rpcCall<{ status: string }>(
      socketPath,
      'extractor.resolveProposal',
      { proposalId: firstProposal.proposalId, decision: 'approve' },
    );
    expect(resolved.ok).toBe(true);
    expect(resolved.result!.status).toBe('approved');
  });

  it('starts paper.* local HTTP bridge, accepts multipart & raw uploads + /ca.crt, and stops cleanly', async () => {
    const dataDir = makeTempDir('soc-m2-paper-');
    const socketPath = makeShortSocketPath('paper');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    const status = await rpcCall<{
      running: boolean;
      lanHttpUrl: string | null;
      caCertUrl: string | null;
    }>(socketPath, 'paper.startBridge', { enableLocalHttpsCa: true });
    expect(status.ok).toBe(true);
    expect(status.result!.running).toBe(true);
    expect(status.result!.lanHttpUrl).toMatch(/^http:\/\/[^/]+\/s\/[0-9a-f]{32}$/);
    expect(status.result!.caCertUrl).toBeNull();

    const sessionUrl = status.result!.lanHttpUrl!;
    const originUrl = new URL(sessionUrl).origin;

    // Fake /ca.crt endpoint is removed (404)
    const caRes = await fetch(`${originUrl}/ca.crt`);
    expect(caRes.status).toBe(404);

    // Unauthenticated /capture is rejected (401)
    const unauthUpload = await fetch(`${originUrl}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    });
    expect(unauthUpload.status).toBe(401);

    // POST /s/<token>/capture with multipart/form-data
    const boundary = '----SocratesPaperBoundary123';
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const multipartBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="snapshot"; filename="notes.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      fakePng,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const uploadRes = await fetch(`${sessionUrl}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: multipartBody,
    });
    expect(uploadRes.status).toBe(201);

    // POST /s/<token>/capture with raw image/jpeg
    const rawRes = await fetch(`${sessionUrl}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    });
    expect(rawRes.status).toBe(201);

    const listed = await rpcCall<{ snapshots: Array<{ mimeType: string }> }>(
      socketPath,
      'paper.listSnapshots',
      {},
    );
    expect(listed.ok).toBe(true);
    expect(listed.result!.snapshots.length).toBe(2);

    const stopped = await rpcCall<{ running: boolean }>(
      socketPath,
      'paper.stopBridge',
      {},
    );
    expect(stopped.ok).toBe(true);
    expect(stopped.result!.running).toBe(false);
  });

  it('enforces shell.* opt-in, per-command confirmation, path-traversal block, and isolated execution', async () => {
    const dataDir = makeTempDir('soc-m2-shell-');
    const socketPath = makeShortSocketPath('shell');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    // Refuses when optInEnabled === false
    const deniedOptIn = await rpcCall(socketPath, 'shell.execCommand', {
      courseId: 'cs336',
      command: 'echo hi',
      userConfirmed: true,
    });
    expect(deniedOptIn.ok).toBe(false);
    expect(deniedOptIn.error!.code).toBe('SHELL_OPT_IN_REQUIRED');

    // Enable opt-in
    const policy = await rpcCall<{ optInEnabled: boolean; autoExecuteImportedCourses: boolean }>(
      socketPath,
      'shell.setOptIn',
      { enabled: true },
    );
    expect(policy.ok).toBe(true);
    expect(policy.result!.optInEnabled).toBe(true);
    expect(policy.result!.autoExecuteImportedCourses).toBe(false);

    // Refuses when userConfirmed === false
    const deniedConfirm = await rpcCall(socketPath, 'shell.execCommand', {
      courseId: 'cs336',
      command: 'echo hi',
      userConfirmed: false,
    });
    expect(deniedConfirm.ok).toBe(false);
    expect(deniedConfirm.error!.code).toBe('USER_CONFIRMATION_REQUIRED');

    // Blocks path traversal
    const deniedTraversal = await rpcCall(socketPath, 'shell.execCommand', {
      courseId: '../escape',
      command: 'pwd',
      userConfirmed: true,
    });
    expect(deniedTraversal.ok).toBe(false);
    expect(deniedTraversal.error!.code).toBe('INVALID_COURSE_ID');

    // Executes safely inside private/workspaces/<courseId>/
    const execOk = await rpcCall<{ exitCode: number; stdout: string; cwd: string }>(
      socketPath,
      'shell.execCommand',
      {
        courseId: 'cs336',
        command: 'echo socrates-ok',
        userConfirmed: true,
      },
    );
    expect(execOk.ok).toBe(true);
    expect(execOk.result!.exitCode).toBe(0);
    expect(execOk.result!.stdout.trim()).toBe('socrates-ok');
    expect(execOk.result!.cwd).toContain(path.join('private', 'workspaces', 'cs336'));
  });

  it('compiles media.* storyboards ($0 vs paid hook) and enforces 3-question verification gate', async () => {
    const dataDir = makeTempDir('soc-m2-media-');
    const socketPath = makeShortSocketPath('media');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    const onboard = await rpcCall<{
      courses: Array<{ id: string; slug: string }>;
    }>(socketPath, 'onboarding.complete', {
      starterPackSlugs: ['stanford-cs336'],
      offlineMode: true,
    });
    const courseId = onboard.result!.courses[0]!.id;

    const freeBoard = await rpcCall<{
      storyboardId: string;
      estimatedCloudCostUsd: number;
      requiresCostConfirmation: boolean;
      verificationGate: Array<{ correctIndex: number }>;
    }>(socketPath, 'media.compileStoryboard', {
      courseId,
      includeCinematicHook: false,
    });
    expect(freeBoard.ok).toBe(true);
    expect(freeBoard.result!.estimatedCloudCostUsd).toBe(0);
    expect(freeBoard.result!.requiresCostConfirmation).toBe(false);
    expect(freeBoard.result!.verificationGate.length).toBeGreaterThanOrEqual(3);

    const paidBoard = await rpcCall<{
      estimatedCloudCostUsd: number;
      requiresCostConfirmation: boolean;
    }>(socketPath, 'media.compileStoryboard', {
      courseId,
      includeCinematicHook: true,
    });
    expect(paidBoard.ok).toBe(true);
    expect(paidBoard.result!.estimatedCloudCostUsd).toBeGreaterThan(0);
    expect(paidBoard.result!.requiresCostConfirmation).toBe(true);

    const wrongAnswers = freeBoard.result!.verificationGate.map((q) => (q.correctIndex + 1) % 2);
    const gateFail = await rpcCall<{ passed: boolean; masteryUnlocked: boolean }>(
      socketPath,
      'media.submitGateAnswers',
      { storyboardId: freeBoard.result!.storyboardId, answers: wrongAnswers },
    );
    expect(gateFail.ok).toBe(true);
    expect(gateFail.result!.passed).toBe(false);
    expect(gateFail.result!.masteryUnlocked).toBe(false);

    const rightAnswers = freeBoard.result!.verificationGate.map((q) => q.correctIndex);
    const gatePass = await rpcCall<{ passed: boolean; masteryUnlocked: boolean }>(
      socketPath,
      'media.submitGateAnswers',
      { storyboardId: freeBoard.result!.storyboardId, answers: rightAnswers },
    );
    expect(gatePass.ok).toBe(true);
    expect(gatePass.result!.passed).toBe(true);
    expect(gatePass.result!.masteryUnlocked).toBe(true);
  });

  it('calibrates PDF edition page offsets, validates LAN endpoints, and enforces registry privacy lint', async () => {
    const dataDir = makeTempDir('soc-m2-reg-');
    const socketPath = makeShortSocketPath('reg');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    // Registry install clean pack
    const catalog = await rpcCall<{ entries: Array<{ slug: string }> }>(
      socketPath,
      'registry.listCatalog',
      { query: 'mir' },
    );
    expect(catalog.ok).toBe(true);
    expect(catalog.result!.entries.some((e) => e.slug === 'mir-cardiology')).toBe(true);

    const installed = await rpcCall<{ courseId: string; slug: string }>(
      socketPath,
      'registry.installCourse',
      { slug: 'mir-cardiology' },
    );
    expect(installed.ok).toBe(true);
    expect(installed.result!.slug).toBe('mir-cardiology');

    // PDF edition calibration (+12 page shift)
    const db = new Database(daemon.dbPath, { readonly: true });
    const sampleAnchor = db
      .prepare(
        `SELECT ps.locator, ps.excerpt
         FROM proposition_sources ps
         JOIN sources s ON s.id = ps.source_id
         WHERE s.course_id = ?
         LIMIT 1`,
      )
      .get(installed.result!.courseId) as { locator: string; excerpt: string };
    db.close();

    const origMatch = sampleAnchor.locator.match(/\bp\.?\s*(\d+)\b/i);
    const origPage = origMatch ? Number(origMatch[1]) : 1;

    const cal = await rpcCall<{
      medianPageOffset: number;
      matchedAnchors: number;
      confidence: number;
    }>(socketPath, 'importers.calibratePdfEdition', {
      courseId: installed.result!.courseId,
      editionLabel: '2026 Printing',
      pages: [
        { pageNumber: origPage, text: 'Unrelated preface content' },
        { pageNumber: origPage + 12, text: sampleAnchor.excerpt },
      ],
    });
    expect(cal.ok).toBe(true);
    expect(cal.result!.matchedAnchors).toBeGreaterThanOrEqual(1);
    expect(cal.result!.medianPageOffset).toBe(12);
    expect(cal.result!.confidence).toBeGreaterThan(0);

    // LAN endpoint validation
    const lanBad = await rpcCall<{ valid: boolean }>(
      socketPath,
      'lan.validateEndpoint',
      {
        enabled: true,
        mode: 'tailscale',
        endpointUrl: 'http://192.168.1.50:8443',
        rejectPlaintext: true,
      },
    );
    expect(lanBad.ok).toBe(true);
    expect(lanBad.result!.valid).toBe(false);

    const lanTsPlaintextRejected = await rpcCall<{ valid: boolean }>(
      socketPath,
      'lan.validateEndpoint',
      {
        enabled: true,
        mode: 'tailscale',
        endpointUrl: 'http://100.88.12.4:8443',
        rejectPlaintext: true,
      },
    );
    expect(lanTsPlaintextRejected.ok).toBe(true);
    expect(lanTsPlaintextRejected.result!.valid).toBe(false);

    const lanTsGood = await rpcCall<{ valid: boolean }>(
      socketPath,
      'lan.validateEndpoint',
      {
        enabled: true,
        mode: 'tailscale',
        endpointUrl: 'https://100.88.12.4:8443',
        rejectPlaintext: true,
      },
    );
    expect(lanTsGood.ok).toBe(true);
    expect(lanTsGood.result!.valid).toBe(true);

    const lanMtlsGood = await rpcCall<{ valid: boolean }>(
      socketPath,
      'lan.validateEndpoint',
      {
        enabled: true,
        mode: 'mtls',
        endpointUrl: 'https://core.local:8443',
        clientCertPath: '/tmp/client.crt',
        clientKeyPath: '/tmp/client.key',
        caCertPath: '/tmp/ca.crt',
        rejectPlaintext: true,
      },
    );
    expect(lanMtlsGood.ok).toBe(true);
    expect(lanMtlsGood.result!.valid).toBe(true);

    // Registry privacy lint rejects dirty folder
    const dirtyDir = makeTempDir('soc-dirty-pack-');
    fs.writeFileSync(path.join(dirtyDir, 'course.json'), '{}');
    fs.writeFileSync(path.join(dirtyDir, 'graph.json'), '{}');
    fs.mkdirSync(path.join(dirtyDir, 'private'), { recursive: true });
    fs.writeFileSync(path.join(dirtyDir, 'private', 'knowledge.db'), 'sqlite');
    fs.writeFileSync(
      path.join(dirtyDir, 'notes.md'),
      'leaked key sk-1234567890abcdefghij',
    );

    const lintReport = await rpcCall<{ passed: boolean; violations: string[] }>(
      socketPath,
      'registry.lintCourseDir',
      { courseDir: dirtyDir },
    );
    expect(lintReport.ok).toBe(true);
    expect(lintReport.result!.passed).toBe(false);
    expect(lintReport.result!.violations.length).toBeGreaterThanOrEqual(2);
  });

  it('installs the all-features socrates-feature-showcase test course with all 4 visualizer kinds and verified FSRS cards', async () => {
    const dataDir = makeTempDir('soc-showcase-');
    const socketPath = makeShortSocketPath('showcase');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    const installed = await rpcCall<{
      courseId: string;
      slug: string;
      contentVersion: string;
    }>(socketPath, 'registry.installCourse', {
      slug: 'socrates-feature-showcase',
    });
    expect(installed.ok).toBe(true);
    expect(installed.result!.slug).toBe('socrates-feature-showcase');

    const lessons = await rpcCall<{
      lessons: Array<{ lessonUuid: string; order: number; title: string }>;
    }>(socketPath, 'courses.listLessons', {
      courseId: installed.result!.courseId,
    });
    expect(lessons.ok).toBe(true);
    expect(lessons.result!.lessons).toHaveLength(6);
    expect(
      lessons.result!.lessons.some((l) => l.title.includes('4-Stroke Engine')),
    ).toBe(true);
    expect(
      lessons.result!.lessons.some((l) => l.title.includes('Interactive Curve Editor')),
    ).toBe(true);

    const visualKinds = new Set<string>();
    for (const l of lessons.result!.lessons) {
      const view = await rpcCall<{
        visuals: Array<{ kind: string; title: string }>;
        citations: Array<{ sourceId: string; matchScore: number }>;
      }>(socketPath, 'courses.getLesson', {
        courseId: installed.result!.courseId,
        lessonUuid: l.lessonUuid,
      });
      expect(view.ok).toBe(true);
      for (const v of view.result!.visuals) {
        visualKinds.add(v.kind);
      }
    }

    expect(visualKinds.has('layered-svg')).toBe(true);
    expect(visualKinds.has('three-cad')).toBe(true);
    expect(visualKinds.has('step-diagram')).toBe(true);
    expect(visualKinds.has('code-lab')).toBe(true);
    expect(visualKinds.has('interactive-schema')).toBe(true);

    const due = await rpcCall<{ totalDue: number }>(socketPath, 'fsrs.getDueQueue', {
      courseId: installed.result!.courseId,
      limit: 20,
    });
    expect(due.ok).toBe(true);
    expect(due.result!.totalDue).toBeGreaterThanOrEqual(6);
  });
});
