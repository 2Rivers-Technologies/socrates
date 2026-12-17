import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const electronBin = path.join(
  repoRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron.cmd' : 'electron',
);
const desktopEntry = path.join(repoRoot, 'apps', 'desktop', 'out', 'main', 'index.js');

if (!fs.existsSync(desktopEntry)) {
  console.error(`Missing built desktop entry: ${desktopEntry}. Run "npm run build" first.`);
  process.exit(1);
}

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'socrates-smoke-'));
const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
const sockDir = path.join(os.tmpdir(), `la-${uid}-sm`);
const tempSocketPath =
  process.platform === 'win32'
    ? `\\\\.\\pipe\\socrates-smoke-${process.pid}`
    : path.join(sockDir, `${process.pid}.sock`);

if (process.platform !== 'win32' && Buffer.byteLength(tempSocketPath, 'utf8') >= 80) {
  console.error(`Smoke socket path >= 80 bytes: ${tempSocketPath}`);
  process.exit(1);
}

const electronArgs = [desktopEntry];
if (process.platform === 'linux') {
  electronArgs.push('--no-sandbox', '--disable-gpu');
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    electronArgs.push('--ozone-platform=headless');
  }
}

const env = {
  ...process.env,
  SOCRATES_SMOKE_TEST: '1',
  SOCRATES_DATA_DIR: tempDataDir,
  SOCRATES_SOCKET_PATH: tempSocketPath,
  SOCRATES_CORE_NODE: process.execPath,
};

console.log('[smoke] Launching Electron vertical smoke test...');
const child = spawn(electronBin, electronArgs, {
  cwd: repoRoot,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stdout = '';
let stderr = '';
let smokeResult = null;

child.stdout.on('data', (chunk) => {
  const text = chunk.toString('utf8');
  stdout += text;
  for (const line of text.split('\n')) {
    if (line.startsWith('SOCRATES_SMOKE_RESULT:')) {
      try {
        smokeResult = JSON.parse(line.slice('SOCRATES_SMOKE_RESULT:'.length));
      } catch {
        // handled below
      }
    }
  }
});

child.stderr.on('data', (chunk) => {
  stderr += chunk.toString('utf8');
});

const timeout = setTimeout(() => {
  console.error('[smoke] Timed out after 30s');
  child.kill('SIGKILL');
}, 30_000);

child.on('exit', (code, signal) => {
  clearTimeout(timeout);

  const dbPath = path.join(tempDataDir, 'private', 'knowledge.db');
  const dbExists = fs.existsSync(dbPath);
  const socketCleaned = process.platform === 'win32' || !fs.existsSync(tempSocketPath);

  // Clean up temporary smoke artifacts
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    if (process.platform !== 'win32') {
      fs.rmSync(sockDir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup errors
  }

  if (code !== 0 || !smokeResult || !smokeResult.ok || !dbExists || !socketCleaned) {
    console.error('[smoke] FAILED', {
      code,
      signal,
      smokeResult,
      dbExists,
      socketCleaned,
    });
    if (stdout.trim()) console.error('--- stdout ---\n' + stdout);
    if (stderr.trim()) console.error('--- stderr ---\n' + stderr);
    process.exit(1);
  }

  console.log('[smoke] PASS:', JSON.stringify({ ...smokeResult, dbExists, socketCleaned }));
  process.exit(0);
});
