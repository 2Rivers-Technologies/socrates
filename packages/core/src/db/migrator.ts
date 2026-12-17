import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

export class MigrationChecksumError extends Error {
  readonly code = 'MIGRATION_CHECKSUM_MISMATCH';
  readonly version: string;
  readonly expectedChecksum: string;
  readonly actualChecksum: string;

  constructor(version: string, expectedChecksum: string, actualChecksum: string) {
    super(
      `Migration checksum mismatch for ${version}: expected ${expectedChecksum}, got ${actualChecksum}`,
    );
    this.name = 'MigrationChecksumError';
    this.version = version;
    this.expectedChecksum = expectedChecksum;
    this.actualChecksum = actualChecksum;
  }
}

export interface RunMigrationsOptions {
  dataDir: string;
  migrationsDir?: string;
}

export interface MigrationResult {
  dbPath: string;
  applied: string[];
  alreadyApplied: string[];
  allVersions: string[];
}

const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export function ensureDataDirectories(dataDir: string): {
  privateDir: string;
  coursesDir: string;
  dbPath: string;
} {
  fs.mkdirSync(dataDir, { recursive: true });

  const privateDir = path.join(dataDir, 'private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    fs.chmodSync(privateDir, 0o700);
  }

  const coursesDir = path.join(dataDir, 'courses');
  fs.mkdirSync(coursesDir, { recursive: true, mode: 0o755 });
  if (process.platform !== 'win32') {
    fs.chmodSync(coursesDir, 0o755);
  }

  return {
    privateDir,
    coursesDir,
    dbPath: path.join(privateDir, 'knowledge.db'),
  };
}

export function applyStandardPragmas(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
}

export function runMigrations(options: RunMigrationsOptions): MigrationResult {
  const { dbPath } = ensureDataDirectories(options.dataDir);
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;

  const db = new Database(dbPath);
  try {
    applyStandardPragmas(db);

    db.exec(`
      CREATE TABLE IF NOT EXISTS _socrates_migrations (
        version    TEXT PRIMARY KEY,
        checksum   TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);

    const files = fs.existsSync(migrationsDir)
      ? fs
          .readdirSync(migrationsDir)
          .filter((name) => name.endsWith('.sql'))
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      : [];

    const existingRows = db
      .prepare('SELECT version, checksum FROM _socrates_migrations')
      .all() as Array<{ version: string; checksum: string }>;
    const existingMap = new Map<string, string>(
      existingRows.map((row) => [row.version, row.checksum]),
    );

    const applied: string[] = [];
    const alreadyApplied: string[] = [];
    const allVersions: string[] = [];

    const insertMigration = db.prepare(
      'INSERT INTO _socrates_migrations (version, checksum, applied_at) VALUES (?, ?, ?)',
    );

    for (const fileName of files) {
      const filePath = path.join(migrationsDir, fileName);
      const sql = fs.readFileSync(filePath, 'utf8');
      const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
      allVersions.push(fileName);

      const recordedChecksum = existingMap.get(fileName);
      if (recordedChecksum !== undefined) {
        if (recordedChecksum !== checksum) {
          throw new MigrationChecksumError(fileName, recordedChecksum, checksum);
        }
        alreadyApplied.push(fileName);
        continue;
      }

      const applyOne = db.transaction(() => {
        db.exec(sql);
        insertMigration.run(fileName, checksum, new Date().toISOString());
      });
      applyOne();
      applied.push(fileName);
    }

    return {
      dbPath,
      applied,
      alreadyApplied,
      allVersions,
    };
  } finally {
    db.close();
  }
}
