import Database from 'better-sqlite3';
import { applyStandardPragmas } from './migrator.js';

export class SingleWriterQueue {
  readonly dbPath: string;
  #db: Database.Database;
  #tail: Promise<void> = Promise.resolve();
  #closed = false;
  #closingPromise: Promise<void> | null = null;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.#db = new Database(dbPath);
    applyStandardPragmas(this.#db);
  }

  writeTransaction<T>(fn: (db: Database.Database) => T): Promise<T> {
    if (this.#closed || this.#closingPromise !== null) {
      return Promise.reject(new Error('WRITER_QUEUE_CLOSED: cannot enqueue write after close()'));
    }

    const run = (): T => {
      if (this.#closed) {
        throw new Error('WRITER_QUEUE_CLOSED: database is closed');
      }
      const tx = this.#db.transaction(() => {
        const res = fn(this.#db);
        if (
          res !== null &&
          (typeof res === 'object' || typeof res === 'function') &&
          typeof (res as { then?: unknown }).then === 'function'
        ) {
          throw new Error(
            'ASYNC_TRANSACTION_FORBIDDEN: db.transaction() must be synchronous (Carbon #8)',
          );
        }
        return res;
      });
      return tx();
    };

    const resultPromise = this.#tail.then(run);
    this.#tail = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }

  read<T>(fn: (db: Database.Database) => T): T {
    if (this.#closed) {
      throw new Error('WRITER_QUEUE_CLOSED: cannot read after close()');
    }
    return fn(this.#db);
  }

  close(): Promise<void> {
    if (this.#closingPromise !== null) {
      return this.#closingPromise;
    }

    this.#closingPromise = this.#tail.then(() => {
      if (!this.#closed) {
        try {
          this.#db.pragma('wal_checkpoint(PASSIVE)');
        } finally {
          this.#closed = true;
          this.#db.close();
        }
      }
    });

    return this.#closingPromise;
  }
}
