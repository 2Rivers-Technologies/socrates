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

function makeTempDir(prefix = 'soc-m1-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempPathsToClean.push(dir);
  return dir;
}

function makeShortSocketPath(label: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\socrates-m1-${label}-${Math.random().toString(36).slice(2, 10)}`;
  }
  const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm1-'));
  tempPathsToClean.push(sockDir);
  const sockPath = path.join(sockDir, `${label}.sock`);
  expect(Buffer.byteLength(sockPath, 'utf8')).toBeLessThan(MAX_UDS_PATH_BYTES);
  return sockPath;
}

async function rpcCall<T = unknown>(
  socketPath: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ id: string; ok: boolean; result?: T; error?: { code: string; message: string } }> {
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

describe('Wave 2A — Full M1 Integration over Live Core Daemon UDS', () => {
  it('installs real starter packs, exposes lessons & visuals, runs FSRS, Zero-AI study, margins, notes, FTS5, settings/MCP, backup & importers', async () => {
    const dataDir = makeTempDir('soc-m1-data-');
    const socketPath = makeShortSocketPath('m1');
    const daemon = await startCoreDaemon({ dataDir, socketPath });
    activeDaemons.push(daemon);

    // 1. Onboarding installs both real starter packs from packages/core/starter-packs/
    const onboard = await rpcCall<{
      onboardingComplete: boolean;
      seededCourses: number;
      courses: Array<{ id: string; slug: string; dueCardCount: number }>;
    }>(socketPath, 'onboarding.complete', {
      starterPackSlugs: ['mir-cardiology', 'stanford-cs336'],
      offlineMode: true,
    });
    expect(onboard.ok).toBe(true);
    expect(onboard.result?.onboardingComplete).toBe(true);
    expect(onboard.result?.seededCourses).toBe(2);
    expect(onboard.result?.courses).toHaveLength(2);

    const mirCourse = onboard.result!.courses.find((c) => c.slug === 'mir-cardiology')!;
    const csCourse = onboard.result!.courses.find((c) => c.slug === 'stanford-cs336')!;
    expect(mirCourse).toBeDefined();
    expect(csCourse).toBeDefined();
    expect(mirCourse.dueCardCount).toBeGreaterThanOrEqual(8);
    expect(csCourse.dueCardCount).toBeGreaterThanOrEqual(8);

    // Verify match_score >= 0.95 on all proposition_sources and question_bank rows
    const verifyDb = new Database(daemon.dbPath, { readonly: true });
    try {
      const lowPropScores = verifyDb
        .prepare('SELECT COUNT(*) AS cnt FROM proposition_sources WHERE match_score < 0.95')
        .get() as { cnt: number };
      expect(lowPropScores.cnt).toBe(0);

      const lowQScores = verifyDb
        .prepare('SELECT COUNT(*) AS cnt FROM question_bank WHERE match_score < 0.95')
        .get() as { cnt: number };
      expect(lowQScores.cnt).toBe(0);
    } finally {
      verifyDb.close();
    }

    // 1b. courses.listLessons + courses.getLesson (layered-svg & step-diagram)
    const mirLessons = await rpcCall<{
      lessons: Array<{ lessonUuid: string; title: string; order: number }>;
    }>(socketPath, 'courses.listLessons', { courseId: mirCourse.id });
    expect(mirLessons.ok).toBe(true);
    expect(mirLessons.result?.lessons).toHaveLength(3);

    const mirLesson1 = await rpcCall<{
      lessonUuid: string;
      markdown: string;
      visuals: Array<{ id: string; kind: string; payloadBase64: string }>;
      citations: Array<{ sourceId: string; matchScore: number }>;
    }>(socketPath, 'courses.getLesson', {
      courseId: mirCourse.id,
      lessonUuid: mirLessons.result!.lessons[0]!.lessonUuid,
    });
    expect(mirLesson1.ok).toBe(true);
    expect(mirLesson1.result?.visuals.length).toBeGreaterThanOrEqual(2);
    expect(mirLesson1.result?.visuals[0]!.kind).toBe('layered-svg');
    expect(mirLesson1.result?.visuals.some((v) => v.kind === 'three-cad')).toBe(true);
    const svgText = Buffer.from(mirLesson1.result!.visuals[0]!.payloadBase64, 'base64').toString(
      'utf8',
    );
    expect(svgText).toContain('data-part-id="sa-node"');
    expect(svgText).toContain('data-part-id="coronary-lad"');
    expect(svgText).toContain('data-label="true"');
    expect(mirLesson1.result?.citations.length).toBeGreaterThanOrEqual(2);

    const csLessons = await rpcCall<{
      lessons: Array<{ lessonUuid: string; title: string; order: number }>;
    }>(socketPath, 'courses.listLessons', { courseId: csCourse.id });
    expect(csLessons.ok).toBe(true);
    expect(csLessons.result?.lessons).toHaveLength(3);

    const csLesson2 = await rpcCall<{
      visuals: Array<{ id: string; kind: string; payloadBase64: string }>;
    }>(socketPath, 'courses.getLesson', {
      courseId: csCourse.id,
      lessonUuid: csLessons.result!.lessons[1]!.lessonUuid,
    });
    expect(csLesson2.ok).toBe(true);
    expect(csLesson2.result?.visuals).toHaveLength(1);
    expect(csLesson2.result?.visuals[0]!.kind).toBe('step-diagram');
    const stepJson = JSON.parse(
      Buffer.from(csLesson2.result!.visuals[0]!.payloadBase64, 'base64').toString('utf8'),
    ) as { steps: Array<{ highlightNodeIds: string[]; formula?: string }>; nodes: unknown[] };
    expect(stepJson.nodes.length).toBe(5);
    expect(stepJson.steps.length).toBe(5);
    expect(stepJson.steps[2]!.formula).toContain('softmax');

    // 2. fsrs.getDueQueue + fsrs.submitReview
    const dueQueue = await rpcCall<{
      cards: Array<{ cardId: string; courseId: string | null; priorityScore: number }>;
      totalDue: number;
    }>(socketPath, 'fsrs.getDueQueue', { limit: 20 });
    expect(dueQueue.ok).toBe(true);
    expect(dueQueue.result!.totalDue).toBeGreaterThanOrEqual(16);
    expect(dueQueue.result!.cards.length).toBe(20);

    const firstCard = dueQueue.result!.cards[0]!;
    const reviewRes = await rpcCall<{
      cardId: string;
      newState: number;
      scheduledDays: number;
    }>(socketPath, 'fsrs.submitReview', {
      cardId: firstCard.cardId,
      rating: 3,
      wasCorrect: true,
      statedConfidence: 0.85,
      responseMs: 2400,
    });
    expect(reviewRes.ok).toBe(true);
    expect(reviewRes.result?.cardId).toBe(firstCard.cardId);
    expect(reviewRes.result?.newState).toBeGreaterThanOrEqual(1);

    // 3. study.startSession + study.submitTurn in Zero-AI Offline Mode
    // 3a. Alvar Learn: High-Confidence Misconception + IDK + Park
    const alvarStart = await rpcCall<{
      sessionId: string;
      tierUsed: string;
      initialPrompt: string;
    }>(socketPath, 'study.startSession', {
      courseId: mirCourse.id,
      mode: 'alvar_learn',
    });
    expect(alvarStart.ok).toBe(true);
    expect(alvarStart.result?.tierUsed).toBe('zero_ai_offline');

    const alvarMisconception = await rpcCall<{
      highConfidenceMisconception: boolean;
      consecutiveMisses: number;
      tierUsed: string;
    }>(socketPath, 'study.submitTurn', {
      sessionId: alvarStart.result!.sessionId,
      learnerInput: 'Totally unrelated wrong guess about astrology.',
      statedConfidence: 0.9,
      action: 'answer',
    });
    expect(alvarMisconception.ok).toBe(true);
    expect(alvarMisconception.result?.highConfidenceMisconception).toBe(true);
    expect(alvarMisconception.result?.consecutiveMisses).toBe(1);

    const alvarIdk = await rpcCall<{
      verdict: string;
      highConfidenceMisconception: boolean;
      feedbackMd: string;
    }>(socketPath, 'study.submitTurn', {
      sessionId: alvarStart.result!.sessionId,
      learnerInput: 'I do not know',
      statedConfidence: 0.1,
      action: 'idk',
    });
    expect(alvarIdk.ok).toBe(true);
    expect(alvarIdk.result?.verdict).toBe('info');
    expect(alvarIdk.result?.highConfidenceMisconception).toBe(false);
    expect(alvarIdk.result?.feedbackMd.toLowerCase()).toContain('calibration');

    // 3b. Socratic Exam: 2-miss Einstellung trigger + Carbon #12 scoped socratic_synthetic_again debounce
    const socraticStart = await rpcCall<{
      sessionId: string;
      tierUsed: string;
    }>(socketPath, 'study.startSession', {
      courseId: csCourse.id,
      mode: 'socratic_exam',
    });
    expect(socraticStart.ok).toBe(true);

    const miss1 = await rpcCall<{
      einstellungTriggered: boolean;
      consecutiveMisses: number;
    }>(socketPath, 'study.submitTurn', {
      sessionId: socraticStart.result!.sessionId,
      learnerInput: 'Wrong guess one.',
      action: 'answer',
    });
    expect(miss1.ok).toBe(true);
    expect(miss1.result?.consecutiveMisses).toBe(1);
    expect(miss1.result?.einstellungTriggered).toBe(false);

    const miss2 = await rpcCall<{
      einstellungTriggered: boolean;
      consecutiveMisses: number;
    }>(socketPath, 'study.submitTurn', {
      sessionId: socraticStart.result!.sessionId,
      learnerInput: 'Wrong guess two.',
      action: 'answer',
    });
    expect(miss2.ok).toBe(true);
    expect(miss2.result?.consecutiveMisses).toBe(2);
    expect(miss2.result?.einstellungTriggered).toBe(true);

    // Carbon #12: At most 1 synthetic Socratic Again row for that session
    const socraticDb = new Database(daemon.dbPath, { readonly: true });
    try {
      const synthCount = socraticDb
        .prepare(
          `SELECT COUNT(*) AS cnt FROM review_logs
           WHERE session_id = ? AND source_event = 'socratic_synthetic_again'`,
        )
        .get(socraticStart.result!.sessionId) as { cnt: number };
      expect(synthCount.cnt).toBe(1);
    } finally {
      socraticDb.close();
    }

    // 4. margins.createThread + margins.replyThread + margins.list
    const createdThread = await rpcCall<{
      id: string;
      messages: Array<{ role: string; contentMd: string }>;
    }>(socketPath, 'margins.createThread', {
      targetType: 'course_lesson',
      targetId: mirLessons.result!.lessons[0]!.lessonUuid,
      anchorQuote: 'isovolumetric contraction',
      mode: 'when_you_ask',
      userPrompt: 'Why does ventricular volume stay constant during isovolumetric contraction?',
    });
    expect(createdThread.ok).toBe(true);
    expect(createdThread.result?.messages).toHaveLength(2);
    expect(createdThread.result?.messages[1]!.role).toBe('assistant');

    const repliedThread = await rpcCall<{
      messages: Array<{ role: string; contentMd: string }>;
    }>(socketPath, 'margins.replyThread', {
      threadId: createdThread.result!.id,
      userPrompt: 'What happens next when aortic pressure is exceeded?',
    });
    expect(repliedThread.ok).toBe(true);
    expect(repliedThread.result?.messages).toHaveLength(4);

    const listedMargins = await rpcCall<{
      threads: unknown[];
      orphanedCount: number;
    }>(socketPath, 'margins.list', {
      targetType: 'course_lesson',
      targetId: mirLessons.result!.lessons[0]!.lessonUuid,
    });
    expect(listedMargins.ok).toBe(true);
    expect(listedMargins.result?.threads).toHaveLength(1);
    expect(listedMargins.result?.orphanedCount).toBe(0);

    // 5. notes.save / notes.read / notes.list + path traversal rejection
    const savedNote = await rpcCall<{ noteId: string; title: string }>(socketPath, 'notes.save', {
      noteId: 'cardio-scratchpad',
      title: 'Cardio Scratchpad',
      contentMd: 'Remember V4R for inferior STEMI!',
    });
    expect(savedNote.ok).toBe(true);
    expect(
      fs.existsSync(path.join(dataDir, 'private', 'notes', 'cardio-scratchpad.md')),
    ).toBe(true);

    const readNote = await rpcCall<{ title: string; contentMd: string }>(
      socketPath,
      'notes.read',
      { noteId: 'cardio-scratchpad' },
    );
    expect(readNote.ok).toBe(true);
    expect(readNote.result?.title).toBe('Cardio Scratchpad');
    expect(readNote.result?.contentMd).toContain('V4R');

    const listNotes = await rpcCall<{ notes: Array<{ noteId: string }> }>(
      socketPath,
      'notes.list',
    );
    expect(listNotes.ok).toBe(true);
    expect(listNotes.result?.notes.map((n) => n.noteId)).toContain('cardio-scratchpad');

    const badNote = await rpcCall(socketPath, 'notes.save', {
      noteId: '../../etc/passwd',
      title: 'Evil',
      contentMd: 'nope',
    });
    expect(badNote.ok).toBe(false);
    expect(badNote.error?.code).toBe('INVALID_NOTE_ID');

    // 6. graph.search (FTS5)
    const searchCardiac = await rpcCall<{
      concepts: Array<{ title: string }>;
      propositions: Array<{ statement: string }>;
    }>(socketPath, 'graph.search', { query: 'cardiac' });
    expect(searchCardiac.ok).toBe(true);
    expect(searchCardiac.result!.concepts.length).toBeGreaterThanOrEqual(1);

    const searchAttn = await rpcCall<{
      concepts: Array<{ title: string }>;
      propositions: Array<{ statement: string }>;
    }>(socketPath, 'graph.search', { query: 'attention*' });
    expect(searchAttn.ok).toBe(true);
    expect(searchAttn.result!.concepts.length).toBeGreaterThanOrEqual(1);

    // 7. settings.get + settings.update (customSystemPrompt + reset null + MCP start/stop)
    const initialSettings = await rpcCall<{
      mcpEnabled: boolean;
      mcpPort: number | null;
      roleSlots: Array<{ slot: string; customSystemPrompt: string | null }>;
    }>(socketPath, 'settings.get');
    expect(initialSettings.ok).toBe(true);
    expect(initialSettings.result?.mcpEnabled).toBe(false);
    expect(initialSettings.result?.mcpPort).toBeNull();
    expect(initialSettings.result?.roleSlots).toHaveLength(7);

    const updatedSettings = await rpcCall<{
      mcpEnabled: boolean;
      mcpPort: number | null;
      mcpAuthToken: string | null;
      roleSlots: Array<{ slot: string; customSystemPrompt: string | null }>;
    }>(socketPath, 'settings.update', {
      mcpEnabled: true,
      slotOverride: {
        slot: 'tutor_reasoning',
        customSystemPrompt: 'Be ultra concise.',
      },
    });
    expect(updatedSettings.ok).toBe(true);
    expect(updatedSettings.result?.mcpEnabled).toBe(true);
    expect(updatedSettings.result?.mcpPort).toBeTypeOf('number');
    expect(updatedSettings.result?.mcpAuthToken).toMatch(/^[0-9a-f]{64}$/);
    expect(
      updatedSettings.result?.roleSlots.find((s) => s.slot === 'tutor_reasoning')
        ?.customSystemPrompt,
    ).toBe('Be ultra concise.');

    // Verify live MCP port rejects unauthenticated requests and responds to authenticated tools/list
    const unauthMcpResp = await fetch(`http://127.0.0.1:${updatedSettings.result!.mcpPort}/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: '0', method: 'tools/list', params: {} }),
    });
    expect(unauthMcpResp.status).toBe(401);

    const mcpResp = await fetch(`http://127.0.0.1:${updatedSettings.result!.mcpPort}/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${updatedSettings.result!.mcpAuthToken!}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method: 'tools/list', params: {} }),
    });
    expect(mcpResp.ok).toBe(true);

    // Reset prompt with null & stop MCP
    const resetSettings = await rpcCall<{
      mcpEnabled: boolean;
      mcpPort: number | null;
      roleSlots: Array<{ slot: string; customSystemPrompt: string | null }>;
    }>(socketPath, 'settings.update', {
      mcpEnabled: false,
      slotOverride: {
        slot: 'tutor_reasoning',
        customSystemPrompt: null,
      },
    });
    expect(resetSettings.ok).toBe(true);
    expect(resetSettings.result?.mcpEnabled).toBe(false);
    expect(resetSettings.result?.mcpPort).toBeNull();
    expect(
      resetSettings.result?.roleSlots.find((s) => s.slot === 'tutor_reasoning')
        ?.customSystemPrompt,
    ).toBeNull();

    // 8. backup.runNow + importers.importMirJsonl + importers.importAnkiJson + stt.getStatus
    const cloudDir = makeTempDir('soc-m1-cloud-');
    const backupRes = await rpcCall<{
      snapshotPath: string;
      bytes: number;
      mirroredNotesCount: number;
    }>(socketPath, 'backup.runNow', { targetCloudDir: cloudDir });
    expect(backupRes.ok).toBe(true);
    expect(backupRes.result?.bytes).toBeGreaterThan(0);
    expect(backupRes.result?.mirroredNotesCount).toBe(1);
    expect(fs.existsSync(backupRes.result!.snapshotPath)).toBe(true);

    const mirImportRes = await rpcCall<{
      importedCount: number;
      createdCardsCount: number;
    }>(socketPath, 'importers.importMirJsonl', {
      courseId: mirCourse.id,
      confirmOfficialKey: true,
      jsonlText: JSON.stringify({
        stem: 'Which drug class is contraindicated in bilateral renal artery stenosis?',
        options: ['ACE inhibitors', 'Loop diuretics'],
        correct_answer: 'ACE inhibitors',
        explanation: 'Efferent arteriolar dilation drops GFR.',
      }),
    });
    expect(mirImportRes.ok).toBe(true);
    expect(mirImportRes.result?.importedCount).toBe(1);
    expect(mirImportRes.result?.createdCardsCount).toBe(1);

    const ankiImportRes = await rpcCall<{
      stagedCount: number;
      promotedCount: number;
    }>(socketPath, 'importers.importAnkiJson', {
      deckName: 'M1 RPC Anki Deck',
      humanConfirmed: true,
      notes: [
        {
          guid: 'rpc-anki-1',
          frontHtml: 'What is S1?',
          backHtml: 'Closure of mitral and tricuspid valves',
          tags: ['cardio'],
        },
      ],
    });
    expect(ankiImportRes.ok).toBe(true);
    expect(ankiImportRes.result?.stagedCount).toBe(1);
    expect(ankiImportRes.result?.promotedCount).toBe(1);

    const sttStatus = await rpcCall<{ engine: string; status: string }>(
      socketPath,
      'stt.getStatus',
    );
    expect(sttStatus.ok).toBe(true);
    expect(sttStatus.result?.engine).toBe('parakeet-tdt-0.6b-v3');
  });
});
