import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { CoreRpcSchemas } from '@socrates/contracts';
import {
  compileTtmCourseDraft,
  publishTtmCourseDraftToDirectory,
  type TtmCourseDraft,
} from '../src/authoring/ttm-builder.js';
import {
  detectImageMimeFromMagicBytes,
  PaperBridgeError,
  PaperBridgeService,
} from '../src/camera/paper-bridge.js';
import { exportCoursePackage } from '../src/courses/exporter.js';
import { installCoursePackage } from '../src/courses/package-loader.js';
import {
  assertNoSymlinkInside,
  assertShareableCoursePrivacy,
  PrivacyBoundaryViolationError,
  scanCourseDirectoryPrivacy,
} from '../src/courses/privacy-guard.js';
import { validateLanEngineConfig } from '../src/daemon/lan-transport.js';
import { SecretsStore } from '../src/daemon/secrets-store.js';
import { SettingsStore } from '../src/daemon/settings-store.js';
import { ensureDataDirectories, runMigrations } from '../src/db/migrator.js';
import { SingleWriterQueue } from '../src/db/writer-queue.js';
import {
  deleteLessonVisualOverlay,
  saveLessonVisualOverlay,
} from '../src/fsrs/scheduler.js';
import { LocalMcpServer } from '../src/mcp/mcp-server.js';
import { CourseRegistryService } from '../src/registry/course-registry.js';
import {
  CoreRpcRouter,
  sanitizeFts5Query,
  validateLocalLlmBaseUrl,
} from '../src/rpc/router.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix = 'soc-sec-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function rawHttpRequest(options: {
  port: number;
  host?: string;
  path?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
}): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        path: options.path ?? '/',
        method: options.method ?? 'POST',
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch {
      // ignore cleanup errors
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// 1. CRIT-02 + HIGH-04 (partial): TTM Builder Path Traversal & Private RawText
// ============================================================================

describe('CRIT-02 & HIGH-04: publishTtmCourseDraftToDirectory hardening', () => {
  const sampleSource =
    '# Hemodynamics\n\nIncreased preload stretches sarcomeres and increases stroke volume via the Frank-Starling law.';

  it('rejects path traversal payloads in lesson.relativePath and cleans up staging', async () => {
    const baseDraft = await compileTtmCourseDraft({
      courseSlug: 'safe-cardio',
      courseTitle: 'Safe Cardio',
      domain: 'Medicine',
      sources: [
        {
          id: 'src-open',
          title: 'Open Cardio',
          kind: 'course_lesson',
          rawText: sampleSource,
        },
      ],
    });

    const badPaths = [
      '../escaped.md',
      'lessons/../../escaped.md',
      '/etc/passwd',
      '\\Windows\\System32\\evil.md',
      'C:\\evil\\lesson.md',
      'lessons/ok\0.md',
    ];

    const parent = makeTempDir('soc-ttm-trav-');
    const targetDir = path.join(parent, 'safe-cardio');

    for (const badPath of badPaths) {
      const poisoned: TtmCourseDraft = {
        ...baseDraft,
        lessons: baseDraft.lessons.map((l, idx) =>
          idx === 0 ? { ...l, relativePath: badPath } : l,
        ),
      };
      expect(() => publishTtmCourseDraftToDirectory(poisoned, targetDir)).toThrow(
        /Path traversal rejected/i,
      );
    }

    // No target dir or leftover .staging-* dir created on failure
    expect(fs.existsSync(targetDir)).toBe(false);
    const parentEntries = fs.readdirSync(parent);
    expect(parentEntries.filter((e) => e.startsWith('.staging-'))).toEqual([]);
    expect(fs.existsSync(path.join(parent, 'escaped.md'))).toBe(false);
  });

  it('validates draft structure (slug regex, non-array lessons/sources) before writing', async () => {
    const baseDraft = await compileTtmCourseDraft({
      courseSlug: 'valid-slug',
      courseTitle: 'Valid Course',
      domain: 'Medicine',
      sources: [{ id: 's1', title: 'S1', kind: 'course_lesson', rawText: sampleSource }],
    });

    const parent = makeTempDir('soc-ttm-struct-');
    const targetDir = path.join(parent, 'out');

    for (const badSlug of ['', '../escape', 'BadCaps', 'has/slash', 'a'.repeat(85)]) {
      expect(() =>
        publishTtmCourseDraftToDirectory({ ...baseDraft, courseSlug: badSlug }, targetDir),
      ).toThrow(/courseSlug/i);
    }

    expect(() =>
      publishTtmCourseDraftToDirectory(
        { ...baseDraft, lessons: 'not-an-array' as unknown as TtmCourseDraft['lessons'] },
        targetDir,
      ),
    ).toThrow(/lessons must be an array/i);

    expect(fs.existsSync(targetDir)).toBe(false);
  });

  it('omits rawText for private pdf and user_note sources unless openLicensed === true', async () => {
    const draft = await compileTtmCourseDraft({
      courseSlug: 'privacy-check',
      courseTitle: 'Privacy Check Course',
      domain: 'Medicine',
      sources: [
        {
          id: 'copyrighted-pdf',
          title: 'Copyrighted Textbook PDF',
          kind: 'pdf',
          rawText: 'SECRET_PDF_BODY_DO_NOT_LEAK_12345. Preload increases stroke volume.',
        },
        {
          id: 'private-note',
          title: 'Personal Study Note',
          kind: 'user_note',
          rawText: 'SECRET_USER_NOTE_DO_NOT_LEAK_67890. Afterload opposes ejection.',
        },
        {
          id: 'open-pdf',
          title: 'CC-BY Open Textbook',
          kind: 'pdf',
          openLicensed: true,
          rawText: 'OPEN_LICENSED_TEXT_OK. Cardiac output equals heart rate times stroke volume.',
        },
      ],
    });

    const parent = makeTempDir('soc-ttm-priv-');
    const courseDir = path.join(parent, 'privacy-check');
    publishTtmCourseDraftToDirectory(draft, courseDir);

    const sourcesDir = path.join(courseDir, 'sources');
    expect(fs.existsSync(path.join(sourcesDir, 'copyrighted-pdf.txt'))).toBe(false);
    expect(fs.existsSync(path.join(sourcesDir, 'private-note.txt'))).toBe(false);
    expect(fs.existsSync(path.join(sourcesDir, 'open-pdf.txt'))).toBe(true);

    const indexJson = JSON.parse(
      fs.readFileSync(path.join(sourcesDir, 'index.json'), 'utf8'),
    ) as {
      sources: Array<{
        id: string;
        uriOrPath?: string;
        rawTextOmitted?: boolean;
      }>;
    };

    const pdfMeta = indexJson.sources.find((s) => s.id === 'copyrighted-pdf');
    const noteMeta = indexJson.sources.find((s) => s.id === 'private-note');
    const openMeta = indexJson.sources.find((s) => s.id === 'open-pdf');

    expect(pdfMeta?.uriOrPath).toBeUndefined();
    expect(pdfMeta?.rawTextOmitted).toBe(true);
    expect(noteMeta?.uriOrPath).toBeUndefined();
    expect(noteMeta?.rawTextOmitted).toBe(true);
    expect(openMeta?.uriOrPath).toBe('sources/open-pdf.txt');
  });
});

// ============================================================================
// 2. HIGH-04: Unified Privacy Guard & Symlink Rejection
// ============================================================================

describe('HIGH-04: Unified privacy-guard, symlink rejection, exporter & registry lint', () => {
  it('blocks symlinks via assertNoSymlinkInside, assertShareableCoursePrivacy, installCoursePackage, exportCoursePackage & lintCourseDirectory', async () => {
    const outsideDir = makeTempDir('soc-outside-');
    const secretFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(secretFile, 'TOP_SECRET_OUTSIDE_FILE', 'utf8');

    const pkgDir = makeTempDir('soc-sym-pkg-');
    fs.writeFileSync(
      path.join(pkgDir, 'course.json'),
      JSON.stringify({
        schemaVersion: '1.0.0',
        courseUuid: randomUUID(),
        slug: 'symlink-test',
        title: 'Symlink Test',
        domain: 'Test',
        contentVersion: '1.0.0',
        licence: 'MIT',
        authors: ['Test'],
        lessons: [
          {
            lessonUuid: 'lesson-1',
            order: 0,
            title: 'Lesson 1',
            relativePath: 'lessons/01.md',
            conceptIds: [],
          },
        ],
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(pkgDir, 'graph.json'),
      JSON.stringify({ concepts: [], edges: [] }),
      'utf8',
    );
    fs.mkdirSync(path.join(pkgDir, 'lessons'), { recursive: true });
    const symlinkLessonPath = path.join(pkgDir, 'lessons', '01.md');
    fs.symlinkSync(secretFile, symlinkLessonPath);

    // 1. assertNoSymlinkInside rejects symlink
    expect(() => assertNoSymlinkInside(pkgDir, symlinkLessonPath)).toThrow(
      PrivacyBoundaryViolationError,
    );

    // 2. assertShareableCoursePrivacy rejects symlink
    expect(() => assertShareableCoursePrivacy(pkgDir)).toThrow(
      PrivacyBoundaryViolationError,
    );

    // 3. CourseRegistryService.lintCourseDirectory reports symlink violation
    const registry = new CourseRegistryService();
    const lint = registry.lintCourseDirectory(pkgDir);
    expect(lint.passed).toBe(false);
    expect(lint.violations.some((v) => /symbolic link/i.test(v))).toBe(true);

    // 4. installCoursePackage rejects symlinked package
    const dataDir = makeTempDir('soc-sym-data-');
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    cleanups.push(() => wq.close());

    await expect(installCoursePackage(wq, dataDir, pkgDir)).rejects.toThrow(
      PrivacyBoundaryViolationError,
    );

    // 5. exportCoursePackage rejects course dir containing a symlink
    const courseId = randomUUID();
    const nowIso = new Date().toISOString();
    await wq.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
         VALUES (?, 'symlink-test', 'Symlink Test', 'Test', '1.0.0', ?, ?, ?)`,
      ).run(courseId, pkgDir, nowIso, nowIso);
    });

    const exportOut = path.join(makeTempDir('soc-exp-out-'), 'exported');
    expect(() =>
      wq.read((db) => exportCoursePackage(db, dataDir, courseId, exportOut)),
    ).toThrow(PrivacyBoundaryViolationError);
  });

  it('rejects all forbidden private filenames and embedded secret patterns', () => {
    const forbiddenNames = [
      'private/foo.txt',
      'margins/note.json',
      'notes/personal.md',
      'knowledge.db',
      'knowledge.db-wal',
      'knowledge.db-shm',
      'secrets.vault.enc',
      'secrets.keychain.enc',
      'cognitive_profile.json',
      'learner-profile-summary.json',
      'settings.json',
      'core.lock',
      '.env',
      '.env.production',
      'custom.db',
      'dump.sqlite',
      'dump.sqlite-wal',
    ];

    for (const rel of forbiddenNames) {
      const dir = makeTempDir('soc-forbid-');
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, 'placeholder', 'utf8');
      expect(() => assertShareableCoursePrivacy(dir)).toThrow(
        PrivacyBoundaryViolationError,
      );
    }

    const secretPayloads = [
      'apiKey: sk-1234567890abcdefghij',
      'google: AIzaSyD1234567890abcdefghijklmno',
      'oauth: GOCSPX-abcdef1234567890',
      'vertex: AQ.Ab8RN6abcdef1234567890',
      '{"refresh_token": "1//0gABCDEF"}',
      'gh: ghp_1234567890abcdefghij1234567890',
      'ghpat: github_pat_11ABCDEF0123456789_xyz',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIE...',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl...',
    ];

    for (const payload of secretPayloads) {
      const dir = makeTempDir('soc-secret-');
      fs.writeFileSync(path.join(dir, 'lesson.md'), payload, 'utf8');
      const report = scanCourseDirectoryPrivacy(dir, { scanSecrets: true });
      expect(report.violations.length).toBeGreaterThan(0);
      expect(() => assertShareableCoursePrivacy(dir)).toThrow(
        PrivacyBoundaryViolationError,
      );
    }
  });
});

// ============================================================================
// 3. HIGH-02 + LOW-04: LocalMcpServer Security Hardening
// ============================================================================

describe('HIGH-02 & LOW-04: LocalMcpServer auth, Host/Origin/Content-Type, 1MiB cap & staged mastery', () => {
  async function setupMcp() {
    const dataDir = makeTempDir('soc-mcp-sec-');
    const { dbPath } = ensureDataDirectories(dataDir);
    runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    const mcp = new LocalMcpServer({ writerQueue: wq, port: 0 });
    const started = await mcp.start();
    cleanups.push(async () => {
      if (mcp.isRunning) await mcp.stop();
      await wq.close();
    });
    return { wq, mcp, started };
  }

  it('enforces per-boot 256-bit Bearer token, Host header, Origin rejection, Content-Type & 1 MiB body limit', async () => {
    const { mcp, started } = await setupMcp();

    expect(started.authToken).toMatch(/^[0-9a-f]{64}$/);
    expect(mcp.getAuthToken()).toBe(started.authToken);
    expect(mcp.status().authToken).toBe(started.authToken);

    const validBody = JSON.stringify({
      jsonrpc: '2.0',
      id: '1',
      method: 'tools/list',
      params: {},
    });

    // 1. DNS rebinding Host header -> 403
    const badHost = await rawHttpRequest({
      port: started.port,
      headers: {
        Host: `evil.attacker.com:${started.port}`,
        Authorization: `Bearer ${started.authToken}`,
        'Content-Type': 'application/json',
      },
      body: validBody,
    });
    expect(badHost.statusCode).toBe(403);

    // 2. Origin header present (browser tab CSRF) -> 403
    const withOrigin = await rawHttpRequest({
      port: started.port,
      headers: {
        Host: `127.0.0.1:${started.port}`,
        Origin: 'https://evil.example',
        Authorization: `Bearer ${started.authToken}`,
        'Content-Type': 'application/json',
      },
      body: validBody,
    });
    expect(withOrigin.statusCode).toBe(403);

    // 3. Missing or wrong Bearer token -> 401
    const noAuth = await rawHttpRequest({
      port: started.port,
      headers: {
        Host: `127.0.0.1:${started.port}`,
        'Content-Type': 'application/json',
      },
      body: validBody,
    });
    expect(noAuth.statusCode).toBe(401);

    const wrongAuth = await rawHttpRequest({
      port: started.port,
      headers: {
        Host: `127.0.0.1:${started.port}`,
        Authorization: `Bearer ${'0'.repeat(64)}`,
        'Content-Type': 'application/json',
      },
      body: validBody,
    });
    expect(wrongAuth.statusCode).toBe(401);

    // 4. text/plain Content-Type -> 415
    const wrongCt = await rawHttpRequest({
      port: started.port,
      headers: {
        Host: `127.0.0.1:${started.port}`,
        Authorization: `Bearer ${started.authToken}`,
        'Content-Type': 'text/plain',
      },
      body: validBody,
    });
    expect(wrongCt.statusCode).toBe(415);

    // 5. > 1 MiB body -> 413
    const hugeBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 'big',
      method: 'tools/list',
      params: { pad: 'A'.repeat(1024 * 1024 + 1024) },
    });
    try {
      const tooBig = await rawHttpRequest({
        port: started.port,
        headers: {
          Host: `127.0.0.1:${started.port}`,
          Authorization: `Bearer ${started.authToken}`,
          'Content-Type': 'application/json',
        },
        body: hugeBody,
      });
      expect(tooBig.statusCode).toBe(413);
    } catch (err) {
      // Request stream destruction on >1MiB may raise ECONNRESET/EPIPE on client write
      expect(['ECONNRESET', 'EPIPE']).toContain((err as NodeJS.ErrnoException).code);
    }

    // 6. Valid authenticated request succeeds (with localhost:<port> too)
    const okRes = await rawHttpRequest({
      port: started.port,
      headers: {
        Host: `localhost:${started.port}`,
        Authorization: `Bearer ${started.authToken}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: validBody,
    });
    expect(okRes.statusCode).toBe(200);
    expect(JSON.parse(okRes.body).result.tools.length).toBe(5);
  });

  it('stages graph.upsert_mastery into pending_sync_queue awaiting user approval and overwrites forged createdAt', async () => {
    const { wq, started } = await setupMcp();

    const conceptId = 'concept-mcp-sec';
    const nowIso = new Date().toISOString();
    await wq.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, created_at, updated_at)
         VALUES (?, 'sec.mcp', 'MCP Mastery Guard', 'Security', 1, 0, 0.0, ?, ?)`,
      ).run(conceptId, nowIso, nowIso);
    });

    const forgedCreatedAt = '2099-01-01T00:00:00.000Z';
    const beforeMs = Date.now();
    const res = await fetch(started.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${started.authToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'upsert-1',
        method: 'tools/call',
        params: {
          name: 'graph.upsert_mastery',
          arguments: {
            conceptId,
            proposedMasteryLevel: 5,
            createdAt: forgedCreatedAt,
          },
        },
      }),
    });
    const afterMs = Date.now();
    expect(res.status).toBe(200);
    const rpcJson = (await res.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const payload = JSON.parse(rpcJson.result.content[0]!.text) as {
      staged: boolean;
      applied: boolean;
      proposalId: string;
      status: string;
      createdAt: string;
    };

    expect(payload.staged).toBe(true);
    expect(payload.applied).toBe(false);
    expect(payload.status).toBe('awaiting_user_approval');
    expect(payload.createdAt).not.toBe(forgedCreatedAt);
    const stampedMs = Date.parse(payload.createdAt);
    expect(stampedMs).toBeGreaterThanOrEqual(beforeMs - 1000);
    expect(stampedMs).toBeLessThanOrEqual(afterMs + 1000);

    // Concept mastery_level MUST NOT have been mutated directly!
    const conceptRow = wq.read(
      (db) =>
        db
          .prepare('SELECT mastery_level FROM concepts WHERE id = ?')
          .get(conceptId) as { mastery_level: number },
    );
    expect(conceptRow.mastery_level).toBe(1);

    // Staged row MUST exist in pending_sync_queue with status = 'awaiting_user_approval'
    const queued = wq.read(
      (db) =>
        db
          .prepare('SELECT kind, status, created_at, payload_json FROM pending_sync_queue WHERE id = ?')
          .get(payload.proposalId) as {
          kind: string;
          status: string;
          created_at: string;
          payload_json: string;
        },
    );
    expect(queued.kind).toBe('mastery_staging_proposal');
    expect(queued.status).toBe('awaiting_user_approval');
    expect(queued.created_at).toBe(payload.createdAt);
    expect(JSON.parse(queued.payload_json).createdAt).toBe(payload.createdAt);
  });
});

// ============================================================================
// 4. HIGH-03: PaperBridgeService Token, Magic Bytes, No Fake CA & Router close()
// ============================================================================

describe('HIGH-03: PaperBridgeService capability token, magic bytes, fake CA removal & router close()', () => {
  it('enforces capability token URLs, removes /ca.crt, blocks cross-origin and validates image magic bytes', async () => {
    const bridge = new PaperBridgeService();
    cleanups.push(() => bridge.stop().then(() => undefined));

    const status = await bridge.start({ enableLocalHttpsCa: true });
    expect(status.running).toBe(true);
    expect(status.caCertUrl).toBeNull();
    expect(status.lanHttpUrl).toMatch(/^http:\/\/[^/]+\/s\/[0-9a-f]{32}$/);
    expect(status.qrPayload).toBe(status.lanHttpUrl);

    const token = bridge.getSessionToken()!;
    const port = status.port!;
    const origin = `http://127.0.0.1:${port}`;

    // Fake /ca.crt removed -> 404
    expect((await fetch(`${origin}/ca.crt`)).status).toBe(404);
    // Bare / -> 404
    expect((await fetch(`${origin}/`)).status).toBe(404);
    // Unauthenticated /capture -> 401
    expect(
      (
        await fetch(`${origin}/capture`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        })
      ).status,
    ).toBe(401);
    // Wrong token -> 401
    expect((await fetch(`${origin}/s/${'f'.repeat(32)}`)).status).toBe(401);
    expect(
      (
        await fetch(`${origin}/s/${'f'.repeat(32)}/capture`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg' },
          body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        })
      ).status,
    ).toBe(401);

    // Cross-origin Origin header rejected -> 403
    const crossOriginRes = await rawHttpRequest({
      port,
      method: 'GET',
      path: `/s/${token}`,
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://evil.example',
      },
    });
    expect(crossOriginRes.statusCode).toBe(403);

    // Valid GET /s/<token> returns capture HTML pointing to /s/<token>/capture
    const pageRes = await fetch(`${origin}/s/${token}`);
    expect(pageRes.status).toBe(200);
    const html = await pageRes.text();
    expect(html).toContain(`/s/${token}/capture`);

    // Fake image (HTML disguised as image/png) rejected with 415
    const fakePngRes = await fetch(`${origin}/s/${token}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.from('<script>alert(1)</script>'),
    });
    expect(fakePngRes.status).toBe(415);

    // Mismatched magic bytes (JPEG bytes declared as image/png) rejected with 415
    const mismatchRes = await fetch(`${origin}/s/${token}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    });
    expect(mismatchRes.status).toBe(415);

    // Valid PNG, JPEG, and WebP magic bytes accepted
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00]);
    const validWebp = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([0x24, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP', 'ascii'),
      Buffer.from([0x56, 0x50, 0x38, 0x20]),
    ]);

    expect(detectImageMimeFromMagicBytes(validPng)).toBe('image/png');
    expect(detectImageMimeFromMagicBytes(validJpeg)).toBe('image/jpeg');
    expect(detectImageMimeFromMagicBytes(validWebp)).toBe('image/webp');
    expect(detectImageMimeFromMagicBytes(Buffer.from('plain text'))).toBeNull();

    expect(
      (
        await fetch(`${origin}/s/${token}/capture`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/webp' },
          body: validWebp,
        })
      ).status,
    ).toBe(201);

    // Direct submitSnapshot rejects invalid magic bytes with 415
    expect(() =>
      bridge.submitSnapshot({
        source: 'continuity_camera',
        mimeType: 'image/jpeg',
        bytesBase64: Buffer.from('not a jpeg').toString('base64'),
      }),
    ).toThrow(PaperBridgeError);
  });

  it('CoreRpcRouter.close() cleanly stops both PaperBridge and LocalMcpServer', async () => {
    const dataDir = makeTempDir('soc-router-close-');
    const { dbPath } = ensureDataDirectories(dataDir);
    const mig = runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    const secretsStore = new SecretsStore();
    const settingsStore = new SettingsStore(dataDir);
    const mcpServer = new LocalMcpServer({ writerQueue: wq, port: 0 });
    const router = new CoreRpcRouter({
      dataDir,
      dbPath,
      appliedMigrations: mig.allVersions,
      recovery: { resetSyncRows: 0, resetBuildJobs: 0, cleanedStagingDirs: 0 },
      startedAtMs: Date.now(),
      writerQueue: wq,
      secretsStore,
      settingsStore,
      mcpServer,
      onShutdownRequested: () => undefined,
    });
    cleanups.push(async () => {
      await router.close();
      await wq.close();
    });

    await router.handleRawMessage({
      id: '1',
      method: 'paper.startBridge',
      params: {},
    });
    await router.handleRawMessage({
      id: '2',
      method: 'settings.update',
      params: { mcpEnabled: true },
    });

    const paperBefore = await router.handleRawMessage({
      id: '3',
      method: 'paper.getStatus',
      params: {},
    });
    expect((paperBefore.result as { running: boolean }).running).toBe(true);
    expect(mcpServer.isRunning).toBe(true);

    await router.close();

    const paperAfter = await router.handleRawMessage({
      id: '4',
      method: 'paper.getStatus',
      params: {},
    });
    expect((paperAfter.result as { running: boolean }).running).toBe(false);
    expect(mcpServer.isRunning).toBe(false);
  });
});

// ============================================================================
// 5. MED-01, MED-02, MED-05, LOW-04: SSRF, LAN Plaintext, Migration 0004, Overlays, FTS5
// ============================================================================

describe('MED-01: localLlmBaseUrl SSRF validation & live ProviderRouter sync', () => {
  it('validates localLlmBaseUrl against SSRF, link-local/metadata, 0.0.0.0, and non-loopback hosts', () => {
    // Loopback allowed even with LAN disabled
    expect(validateLocalLlmBaseUrl('http://localhost:11434/', false)).toBe(
      'http://localhost:11434',
    );
    expect(validateLocalLlmBaseUrl('http://127.0.0.1:8000', false)).toBe(
      'http://127.0.0.1:8000',
    );
    expect(validateLocalLlmBaseUrl('http://[::1]:11434', false)).toBe(
      'http://[::1]:11434',
    );

    // Non-loopback blocked when lanEnabled is false
    expect(() => validateLocalLlmBaseUrl('http://192.168.1.50:11434', false)).toThrow(
      /Non-loopback/i,
    );
    expect(() => validateLocalLlmBaseUrl('https://attacker.example', false)).toThrow(
      /Non-loopback/i,
    );

    // Allowed when lanEnabled is true
    expect(validateLocalLlmBaseUrl('http://192.168.1.50:11434', true)).toBe(
      'http://192.168.1.50:11434',
    );

    // Always blocked (even when lanEnabled === true): metadata, link-local, 0.0.0.0, non-http(s)
    const alwaysBlocked = [
      'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/',
      'http://[fe80::1]:11434',
      'http://0.0.0.0:11434',
      'http://metadata.google.internal/computeMetadata/v1/',
      'file:///etc/passwd',
      'ftp://localhost:21',
    ];
    for (const url of alwaysBlocked) {
      expect(() => validateLocalLlmBaseUrl(url, true)).toThrow();
    }
  });

  it('rejects SSRF localLlmBaseUrl in settings.update and syncs live ProviderRouter on valid update', async () => {
    const dataDir = makeTempDir('soc-ssrf-router-');
    const { dbPath } = ensureDataDirectories(dataDir);
    const mig = runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    const router = new CoreRpcRouter({
      dataDir,
      dbPath,
      appliedMigrations: mig.allVersions,
      recovery: { resetSyncRows: 0, resetBuildJobs: 0, cleanedStagingDirs: 0 },
      startedAtMs: Date.now(),
      writerQueue: wq,
      secretsStore: new SecretsStore(),
      settingsStore: new SettingsStore(dataDir),
      onShutdownRequested: () => undefined,
    });
    cleanups.push(async () => {
      await router.close();
      await wq.close();
    });

    const initialProviderRouter = router.getProviderRouter();

    const blocked = await router.handleRawMessage({
      id: 'ssrf-1',
      method: 'settings.update',
      params: { localLlmBaseUrl: 'http://169.254.169.254/latest/meta-data' },
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe('INVALID_LOCAL_LLM_URL');

    const okUpdate = await router.handleRawMessage({
      id: 'ssrf-2',
      method: 'settings.update',
      params: {
        localLlmBaseUrl: 'http://127.0.0.1:11434/v1',
        localLlmModel: 'qwen3:8b',
        vertexProjectId: 'my-gcp-project',
        vertexLocation: 'us-central1',
      },
    });
    expect(okUpdate.ok).toBe(true);
    expect((okUpdate.result as { localLlmBaseUrl: string }).localLlmBaseUrl).toBe(
      'http://127.0.0.1:11434/v1',
    );
    // Live ProviderRouter was rebuilt/synced immediately without restart
    expect(router.getProviderRouter()).not.toBe(initialProviderRouter);
  });
});

describe('MED-02: validateLanEngineConfig rejects plaintext in tailscale mode', () => {
  it('rejects http:// and ws:// in tailscale mode when rejectPlaintext !== false and accepts https:// / wss://', () => {
    const httpTailscale = validateLanEngineConfig({
      enabled: true,
      mode: 'tailscale',
      endpointUrl: 'http://100.88.12.4:8443',
      clientCertPath: null,
      clientKeyPath: null,
      caCertPath: null,
      rejectPlaintext: true,
    });
    expect(httpTailscale.valid).toBe(false);

    const wsTailscale = validateLanEngineConfig({
      enabled: true,
      mode: 'tailscale',
      endpointUrl: 'ws://study-box.ts.net:8443',
      clientCertPath: null,
      clientKeyPath: null,
      caCertPath: null,
      rejectPlaintext: true,
    });
    expect(wsTailscale.valid).toBe(false);

    const httpsTailscale = validateLanEngineConfig({
      enabled: true,
      mode: 'tailscale',
      endpointUrl: 'https://100.88.12.4:8443',
      clientCertPath: null,
      clientKeyPath: null,
      caCertPath: null,
      rejectPlaintext: true,
    });
    expect(httpsTailscale.valid).toBe(true);

    const wssTailscale = validateLanEngineConfig({
      enabled: true,
      mode: 'tailscale',
      endpointUrl: 'wss://study-box.ts.net:8443',
      clientCertPath: null,
      clientKeyPath: null,
      caCertPath: null,
      rejectPlaintext: true,
    });
    expect(wssTailscale.valid).toBe(true);

    // SettingsStore rejects tampered plaintext tailscale config on disk
    const dataDir = makeTempDir('soc-settings-lan-');
    const store = new SettingsStore(dataDir);
    fs.mkdirSync(path.dirname(store.settingsPath), { recursive: true });
    fs.writeFileSync(
      store.settingsPath,
      JSON.stringify({
        lanEngine: {
          enabled: true,
          mode: 'tailscale',
          endpointUrl: 'http://100.88.12.4:8443',
          rejectPlaintext: true,
        },
      }),
      'utf8',
    );
    const loaded = store.read();
    expect(loaded.lanEngine.enabled).toBe(false);
    expect(loaded.lanEngine.mode).toBe('disabled');
  });
});

describe('MED-05: 0004_security_grounding.sql AFTER UPDATE trigger & overlays.delete return shape', () => {
  it('retracts proposition and suspends active FSRS cards when proposition_sources.match_score or proposition_id is updated', () => {
    const dataDir = makeTempDir('soc-mig0004-');
    const mig = runMigrations({ dataDir });
    expect(mig.allVersions).toContain('0004_security_grounding.sql');

    const db = new Database(mig.dbPath);
    cleanups.push(() => db.close());
    db.pragma('foreign_keys = ON');

    const now = '2026-12-30T00:00:00Z';
    db.exec(`
      INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
        VALUES ('c1','cardio','Cardio','medicine','1.0.0','/tmp/cardio','${now}','${now}');
      INSERT INTO sources (id, course_id, kind, title, uri_or_path, content_sha256, page_offset, retrieved_at, metadata_json)
        VALUES ('s1','c1','course_lesson','Ref','sources/ref.md','abc',0,'${now}','{}');
      INSERT INTO concepts (id, canonical_key, title, domain, mastery_level, independent_checks, confidence_bias, created_at, updated_at)
        VALUES ('k1','cardio.k1','Preload','medicine',0,0,0.0,'${now}','${now}');
      INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, created_at, updated_at)
        VALUES ('p1','k1','fact','Prop 1',NULL,'verified_source','${now}','${now}');
      INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, created_at, updated_at)
        VALUES ('p2','k1','fact','Prop 2',NULL,'verified_source','${now}','${now}');
      INSERT INTO propositions (id, concept_id, kind, statement, correction, verification_status, created_at, updated_at)
        VALUES ('p3','k1','fact','Prop 3 multi-span',NULL,'verified_source','${now}','${now}');
      INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
        VALUES ('p1','s1','p.1','Prop 1 excerpt',0.95);
      INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
        VALUES ('p2','s1','p.2','Prop 2 excerpt',0.92);
      INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
        VALUES ('p3','s1','p.3a','Prop 3 span A',0.96);
      INSERT INTO proposition_sources (proposition_id, source_id, locator, excerpt, match_score)
        VALUES ('p3','s1','p.3b','Prop 3 span B',0.91);
      INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended)
        VALUES ('card1','c1','k1','p1',NULL,'dynamic_recall',0,'${now}',1.0,5.0,0,1,0,0,0);
      INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended)
        VALUES ('card2','c1','k1','p2',NULL,'dynamic_recall',0,'${now}',1.0,5.0,0,1,0,0,0);
      INSERT INTO fsrs_cards (id, course_id, concept_id, proposition_id, question_id, card_type, state, due_at, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, suspended)
        VALUES ('card3','c1','k1','p3',NULL,'dynamic_recall',0,'${now}',1.0,5.0,0,1,0,0,0);
    `);

    // Case 1: Lowering match_score below 0.85 retracts p1 and suspends card1
    db.prepare(`UPDATE proposition_sources SET match_score = 0.40 WHERE proposition_id = 'p1'`).run();
    const p1 = db.prepare(`SELECT verification_status FROM propositions WHERE id = 'p1'`).get() as {
      verification_status: string;
    };
    const c1 = db
      .prepare(`SELECT suspended, suspend_reason FROM fsrs_cards WHERE id = 'card1'`)
      .get() as { suspended: number; suspend_reason: string | null };
    expect(p1.verification_status).toBe('unverified');
    expect(c1.suspended).toBe(1);
    expect(c1.suspend_reason).toBe('proposition_retracted');

    // Case 2: Re-pointing p2's only span to p1 retracts p2 and suspends card2
    db.prepare(
      `UPDATE proposition_sources SET proposition_id = 'p1', match_score = 0.50 WHERE proposition_id = 'p2'`,
    ).run();
    const p2 = db.prepare(`SELECT verification_status FROM propositions WHERE id = 'p2'`).get() as {
      verification_status: string;
    };
    const c2 = db
      .prepare(`SELECT suspended, suspend_reason FROM fsrs_cards WHERE id = 'card2'`)
      .get() as { suspended: number; suspend_reason: string | null };
    expect(p2.verification_status).toBe('unverified');
    expect(c2.suspended).toBe(1);
    expect(c2.suspend_reason).toBe('proposition_retracted');

    // Case 3: Lowering ONE of two spans on p3 keeps p3 verified & card3 active
    db.prepare(
      `UPDATE proposition_sources SET match_score = 0.30 WHERE proposition_id = 'p3' AND locator = 'p.3a'`,
    ).run();
    const p3 = db.prepare(`SELECT verification_status FROM propositions WHERE id = 'p3'`).get() as {
      verification_status: string;
    };
    const c3 = db.prepare(`SELECT suspended FROM fsrs_cards WHERE id = 'card3'`).get() as {
      suspended: number;
    };
    expect(p3.verification_status).toBe('verified_source');
    expect(c3.suspended).toBe(0);
  });

  it('overlays.delete returns { deleted: boolean } matching CoreRpcSchemas', async () => {
    const dataDir = makeTempDir('soc-overlay-del-');
    const { dbPath } = ensureDataDirectories(dataDir);
    const mig = runMigrations({ dataDir });
    const wq = new SingleWriterQueue(dbPath);
    const router = new CoreRpcRouter({
      dataDir,
      dbPath,
      appliedMigrations: mig.allVersions,
      recovery: { resetSyncRows: 0, resetBuildJobs: 0, cleanedStagingDirs: 0 },
      startedAtMs: Date.now(),
      writerQueue: wq,
      secretsStore: new SecretsStore(),
      settingsStore: new SettingsStore(dataDir),
      onShutdownRequested: () => undefined,
    });
    cleanups.push(async () => {
      await router.close();
      await wq.close();
    });

    const courseId = randomUUID();
    const now = new Date().toISOString();
    await wq.writeTransaction((db) => {
      db.prepare(
        `INSERT INTO courses (id, slug, title, domain, content_version, root_path, installed_at, updated_at)
         VALUES (?, 'ov-course', 'Overlay Course', 'Test', '1.0.0', '/tmp/ov', ?, ?)`,
      ).run(courseId, now, now);
    });

    const saved = await saveLessonVisualOverlay(wq, {
      courseId,
      lessonId: 'lesson-1',
      anchorParagraphHash: 'hash-1',
      anchorQuote: 'Sample quote',
      visualKind: 'layered_svg',
      title: 'Test Overlay',
      payloadJson: '{}',
      userConfirmed: true,
    });

    // Direct function returns deleted: true first time, false second time
    const directRes = await deleteLessonVisualOverlay(wq, saved.id);
    expect(directRes.deleted).toBe(true);
    const secondDirectRes = await deleteLessonVisualOverlay(wq, saved.id);
    expect(secondDirectRes.deleted).toBe(false);

    // RPC overlays.delete matches CoreRpcSchemas['overlays.delete'].result strictly
    const saved2 = await saveLessonVisualOverlay(wq, {
      courseId,
      lessonId: 'lesson-1',
      anchorParagraphHash: 'hash-2',
      anchorQuote: 'Sample quote 2',
      visualKind: 'diagram',
      title: 'Test Overlay 2',
      payloadJson: '{}',
      userConfirmed: true,
    });

    const rpcFirst = await router.handleRawMessage({
      id: 'ov-del-1',
      method: 'overlays.delete',
      params: { overlayId: saved2.id },
    });
    expect(rpcFirst.ok).toBe(true);
    expect(CoreRpcSchemas['overlays.delete'].result.parse(rpcFirst.result)).toEqual({
      deleted: true,
    });

    const rpcSecond = await router.handleRawMessage({
      id: 'ov-del-2',
      method: 'overlays.delete',
      params: { overlayId: saved2.id },
    });
    expect(rpcSecond.ok).toBe(true);
    expect(CoreRpcSchemas['overlays.delete'].result.parse(rpcSecond.result)).toEqual({
      deleted: false,
    });
  });
});

describe('LOW-04: sanitizeFts5Query strips ASCII control bytes', () => {
  it('strips NUL and control characters 0x00-0x1F and 0x7F while preserving search tokens', () => {
    expect(sanitizeFts5Query('frank\u0000starling\u0007\u001B[31m\u007Fpreload')).toBe(
      '"frank" OR "starling" OR "[31m" OR "preload"',
    );
    expect(sanitizeFts5Query('\u0000\u0001\u001F\u007F')).toBe('');
    expect(sanitizeFts5Query('cardiac* "output"^: (test)')).toBe(
      '"cardiac" OR "output" OR "test"',
    );
  });
});
