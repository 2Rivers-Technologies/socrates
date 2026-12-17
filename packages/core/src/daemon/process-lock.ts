import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export class CoreAlreadyRunningError extends Error {
  readonly code = 'CORE_ALREADY_RUNNING';
  readonly lockPath: string;

  constructor(lockPath: string, cause?: unknown) {
    super(`Core daemon is already running (lock held at ${lockPath})`);
    this.name = 'CoreAlreadyRunningError';
    this.lockPath = lockPath;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

const inProcessLocks = new Set<string>();

function canonicalizeLockPath(lockPath: string): string {
  const resolved = path.resolve(lockPath);
  const dir = path.dirname(resolved);
  if (fs.existsSync(dir)) {
    return path.join(fs.realpathSync(dir), path.basename(resolved));
  }
  return resolved;
}

function isSqliteBusyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('SQLITE_BUSY');
}

export class ProcessLock {
  readonly lockPath: string;
  readonly #canonicalPath: string;
  #db: Database.Database | null;
  #released = false;

  private constructor(lockPath: string, canonicalPath: string, db: Database.Database) {
    this.lockPath = lockPath;
    this.#canonicalPath = canonicalPath;
    this.#db = db;
  }

  static acquire(dataDir: string, socketPath = ''): ProcessLock {
    const privateDir = path.join(dataDir, 'private');
    fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      fs.chmodSync(privateDir, 0o700);
    }

    const lockPath = path.join(privateDir, 'core.lock');
    const canonicalPath = canonicalizeLockPath(lockPath);

    if (inProcessLocks.has(canonicalPath)) {
      throw new CoreAlreadyRunningError(lockPath);
    }

    const db = new Database(lockPath, { timeout: 0 });
    try {
      db.pragma('busy_timeout = 0');
      db.pragma('locking_mode = EXCLUSIVE');
      db.exec('BEGIN EXCLUSIVE;');
      db.exec(`
        CREATE TABLE IF NOT EXISTS lock_holder (
          id          INTEGER PRIMARY KEY CHECK (id = 1),
          pid         INTEGER NOT NULL,
          started_at  TEXT NOT NULL,
          socket_path TEXT NOT NULL
        );
      `);
      db.prepare(
        'INSERT OR REPLACE INTO lock_holder (id, pid, started_at, socket_path) VALUES (1, ?, ?, ?)',
      ).run(process.pid, new Date().toISOString(), socketPath);

      inProcessLocks.add(canonicalPath);
      return new ProcessLock(lockPath, canonicalPath, db);
    } catch (err) {
      try {
        if (db.inTransaction) {
          db.exec('ROLLBACK;');
        }
      } catch {
        // ignore rollback error during failed lock acquisition
      }
      try {
        db.close();
      } catch {
        // ignore close error
      }

      if (isSqliteBusyError(err)) {
        throw new CoreAlreadyRunningError(lockPath, err);
      }
      throw err;
    }
  }

  release(): void {
    if (this.#released) {
      return;
    }
    this.#released = true;

    const db = this.#db;
    this.#db = null;

    try {
      if (db) {
        try {
          if (db.inTransaction) {
            db.exec('COMMIT;');
          }
        } catch {
          try {
            if (db.inTransaction) {
              db.exec('ROLLBACK;');
            }
          } catch {
            // ignore
          }
        }
        db.close();
      }
    } finally {
      inProcessLocks.delete(this.#canonicalPath);
    }
  }
}
