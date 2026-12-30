#!/usr/bin/env node
/**
 * Bundles @socrates/core daemon & backup-worker into self-contained ESM files
 * under apps/desktop/out/core/dist/daemon/ so packaged Electron apps spawning
 * Core Engine with ELECTRON_RUN_AS_NODE=1 never depend on reading inside app.asar.
 *
 * Only the native C++ addon `better-sqlite3` stays external and is resolved via
 * SOCRATES_NATIVE_NODE_MODULES (pointing to Resources/app.asar.unpacked/node_modules).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '../..');
const outCoreRoot = path.join(desktopRoot, 'out', 'core');
const outDaemonDir = path.join(outCoreRoot, 'dist', 'daemon');

fs.rmSync(outCoreRoot, { recursive: true, force: true });
fs.mkdirSync(outDaemonDir, { recursive: true });

// Ensure Node treats files under Resources/core/ as ESM so import.meta.url works
// identically for ../../migrations, ../../starter-packs, and ./backup-worker.js.
fs.writeFileSync(
  path.join(outCoreRoot, 'package.json'),
  JSON.stringify({ name: '@socrates/core-bundled', private: true, type: 'module' }, null, 2) + '\n',
  'utf8',
);

const nativeSqlitePlugin = {
  name: 'socrates-native-better-sqlite3',
  setup(build) {
    build.onResolve({ filter: /^better-sqlite3$/ }, () => ({
      path: 'better-sqlite3',
      namespace: 'socrates-native-sqlite',
    }));
    build.onLoad({ filter: /.*/, namespace: 'socrates-native-sqlite' }, () => ({
      contents: [
        `import { createRequire } from 'node:module';`,
        `import path from 'node:path';`,
        `const _req = createRequire(import.meta.url);`,
        `const _base = process.env.SOCRATES_NATIVE_NODE_MODULES;`,
        `const _mod = _base ? _req(path.join(_base, 'better-sqlite3')) : _req('better-sqlite3');`,
        `const _Database = _mod?.default ?? _mod;`,
        `export default _Database;`,
        `export const SqliteError = _mod?.SqliteError;`,
      ].join('\n'),
      loader: 'js',
    }));
  },
};

const commonOptions = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: false,
  minify: false,
  plugins: [nativeSqlitePlugin],
  banner: {
    js: `import { createRequire as __socratesCreateRequire } from 'node:module'; const require = __socratesCreateRequire(import.meta.url);`,
  },
};

const daemonEntry = path.join(repoRoot, 'packages', 'core', 'dist', 'daemon', 'main.js');
const backupWorkerEntry = path.join(
  repoRoot,
  'packages',
  'core',
  'dist',
  'backup',
  'backup-worker.js',
);

await esbuild.build({
  ...commonOptions,
  entryPoints: [daemonEntry],
  outfile: path.join(outDaemonDir, 'main.js'),
});

await esbuild.build({
  ...commonOptions,
  entryPoints: [backupWorkerEntry],
  outfile: path.join(outDaemonDir, 'backup-worker.js'),
});

const mainSizeKb = (fs.statSync(path.join(outDaemonDir, 'main.js')).size / 1024).toFixed(1);
const workerSizeKb = (fs.statSync(path.join(outDaemonDir, 'backup-worker.js')).size / 1024).toFixed(1);
console.log(
  `[desktop] Bundled self-contained Core Engine daemon (${mainSizeKb} KB) & backup-worker (${workerSizeKb} KB)`,
);
