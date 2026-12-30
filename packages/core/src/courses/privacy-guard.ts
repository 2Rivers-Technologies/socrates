import fs from 'node:fs';
import path from 'node:path';

/**
 * Single source of truth for Socrates' hard privacy & security boundary on
 * shareable course packages (`courses/<slug>/`).
 *
 * Never write personal state (`knowledge.db`, `margins`, `notes`, `recordings`,
 * copyrighted PDFs, API keys, vaults, profiles) or symlinks into shareable
 * course directories.
 */

export const FORBIDDEN_PRIVATE_PATTERNS: readonly RegExp[] = [
  /(^|\/)private(\/|$)/i,
  /(^|\/)margins(\/|$)/i,
  /(^|\/)notes(\/|$)/i,
  /(^|\/)recordings(\/|$)/i,
  /(^|\/)copyrighted-sources(\/|$)/i,
  /(^|\/)knowledge\.db(-wal|-shm)?$/i,
  /(^|\/)secrets\.vault\.enc$/i,
  /(^|\/)secrets\.keychain\.enc$/i,
  /(^|\/)secrets\.vault(\..+)?$/i,
  /(^|\/)cognitive_profile\.json$/i,
  /(^|\/)learner-profile-summary\.json$/i,
  /(^|\/)settings\.json$/i,
  /(^|\/)core\.lock$/i,
  /(^|\/)\.env(\..+)?$/i,
  /\.db(-wal|-shm)?$/i,
  /\.sqlite3?(-wal|-shm)?$/i,
  /-wal$/i,
  /-shm$/i,
];

export interface SecretPatternDefinition {
  readonly label: string;
  readonly regex: RegExp;
}

export const FORBIDDEN_SECRET_PATTERNS: readonly SecretPatternDefinition[] = [
  { label: 'OpenAI/Anthropic sk- key', regex: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'Google/Gemini AIza key', regex: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { label: 'Google OAuth GOCSPX- secret', regex: /\bGOCSPX-[0-9A-Za-z_-]{12,}\b/ },
  { label: 'Vertex Express AQ. key', regex: /\bAQ\.[0-9A-Za-z_-]{16,}\b/ },
  { label: 'OAuth refresh_token field', regex: /"refresh_token"\s*:/ },
  { label: 'GitHub ghp_ token', regex: /\bghp_[0-9A-Za-z]{20,}\b/ },
  { label: 'GitHub github_pat_ token', regex: /\bgithub_pat_[0-9A-Za-z_]{20,}\b/ },
  {
    label: 'Private key PEM block',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  },
];

const TEXT_SCAN_EXTENSIONS = new Set([
  '.json',
  '.md',
  '.txt',
  '.yaml',
  '.yml',
  '.ts',
  '.js',
  '.mjs',
  '.cjs',
  '.py',
  '.c',
  '.cpp',
  '.h',
  '.sql',
  '.sh',
  '.svg',
  '.jsonl',
  '.csv',
  '.env',
  '.pem',
  '.key',
]);

const MAX_SECRET_SCAN_BYTES = 2 * 1024 * 1024; // 2 MiB

export class PrivacyBoundaryViolationError extends Error {
  readonly code = 'PRIVACY_BOUNDARY_VIOLATION';
  readonly offendingPath: string;

  constructor(offendingPath: string, reason?: string) {
    super(
      reason ??
        `Hard privacy boundary violation: forbidden private path "${offendingPath}" cannot be inside a shareable course package`,
    );
    this.name = 'PrivacyBoundaryViolationError';
    this.offendingPath = offendingPath;
  }
}

export function toPosixRelative(rootDir: string, fullPath: string): string {
  return path.relative(rootDir, fullPath).split(path.sep).join('/');
}

/**
 * Checks whether a directory entry name or relative POSIX path violates the
 * forbidden private entry list. Returns a descriptive violation message or null.
 */
export function checkForbiddenCourseEntry(
  entryName: string,
  relPosixPath: string,
): string | null {
  const normalizedRel = relPosixPath.replace(/\\/g, '/');
  for (const pattern of FORBIDDEN_PRIVATE_PATTERNS) {
    if (pattern.test(normalizedRel) || pattern.test(entryName)) {
      return `Forbidden private entry inside shareable course package: ${normalizedRel}`;
    }
  }
  return null;
}

/**
 * Scans text content against all forbidden API key / credential patterns.
 * Returns an array of matched secret labels.
 */
export function scanTextForSecrets(content: string): string[] {
  const hits: string[] = [];
  for (const pattern of FORBIDDEN_SECRET_PATTERNS) {
    if (pattern.regex.test(content)) {
      hits.push(pattern.label);
    }
  }
  return hits;
}

/**
 * Rejects any symbolic link at `targetPath` or at any intermediate path
 * segment inside `rootDir`, AND verifies that `fs.realpathSync(targetPath)`
 * remains strictly inside `fs.realpathSync(rootDir) + path.sep` (or equals
 * `realRoot` when `targetPath === rootDir`).
 *
 * Uses `fs.lstatSync` so even dangling/broken symlinks are caught and rejected.
 */
export function assertNoSymlinkInside(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new PrivacyBoundaryViolationError(
      targetPath,
      `Path escapes package root "${resolvedRoot}": ${targetPath}`,
    );
  }

  // Walk every intermediate segment inside rootDir using lstatSync (catches broken symlinks too)
  const rel = path.relative(resolvedRoot, resolvedTarget);
  const segments = rel ? rel.split(path.sep).filter((s) => s.length > 0) : [];
  let cursor = resolvedRoot;
  let targetExists = true;

  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(cursor);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        targetExists = false;
        break;
      }
      throw err;
    }
    if (stat.isSymbolicLink()) {
      const relPosix = toPosixRelative(resolvedRoot, cursor);
      throw new PrivacyBoundaryViolationError(
        relPosix,
        `Symbolic link rejected inside shareable course package: ${relPosix}`,
      );
    }
  }

  // Also explicitly lstat the final targetPath (in case segments was empty or edge-case)
  if (targetExists && segments.length > 0) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRootWithSep = realRoot.endsWith(path.sep)
      ? realRoot
      : realRoot + path.sep;
    if (realTarget !== realRoot && !realTarget.startsWith(realRootWithSep)) {
      const relPosix = toPosixRelative(resolvedRoot, resolvedTarget);
      throw new PrivacyBoundaryViolationError(
        relPosix,
        `Resolved path escapes package root via link: ${relPosix}`,
      );
    }
  }

  return resolvedTarget;
}

export interface CoursePrivacyScanOptions {
  scanSecrets?: boolean;
}

export interface CoursePrivacyViolationItem {
  offendingPath: string;
  message: string;
}

export interface CoursePrivacyScanReport {
  violations: string[];
  violationItems: CoursePrivacyViolationItem[];
  checkedFiles: number;
}

/**
 * Recursively walks `dirPath` (without following symlinks) and collects all
 * privacy/security violations: symlinks, forbidden private files/folders, and
 * (when `scanSecrets` is true) embedded API keys / private keys.
 */
export function scanCourseDirectoryPrivacy(
  dirPath: string,
  options: CoursePrivacyScanOptions = {},
): CoursePrivacyScanReport {
  const scanSecrets = options.scanSecrets ?? true;
  const resolvedRoot = path.resolve(dirPath);
  const violationItems: CoursePrivacyViolationItem[] = [];
  let checkedFiles = 0;

  const pushViolation = (offendingPath: string, message: string): void => {
    violationItems.push({ offendingPath, message });
  };

  if (!fs.existsSync(resolvedRoot)) {
    const message = `Course directory does not exist: ${dirPath}`;
    return {
      violations: [message],
      violationItems: [{ offendingPath: dirPath, message }],
      checkedFiles: 0,
    };
  }

  const rootStat = fs.lstatSync(resolvedRoot);
  if (rootStat.isSymbolicLink()) {
    const message = `Course root directory cannot be a symbolic link: ${dirPath}`;
    return {
      violations: [message],
      violationItems: [{ offendingPath: dirPath, message }],
      checkedFiles: 0,
    };
  }
  if (!rootStat.isDirectory()) {
    const message = `Course path is not a directory: ${dirPath}`;
    return {
      violations: [message],
      violationItems: [{ offendingPath: dirPath, message }],
      checkedFiles: 0,
    };
  }

  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = toPosixRelative(resolvedRoot, fullPath);

      // Explicitly detect and reject symlinks (never silently skip or follow!)
      if (entry.isSymbolicLink()) {
        pushViolation(
          relPosix,
          `Symbolic link is forbidden inside shareable course package: ${relPosix}`,
        );
        continue;
      }

      const forbidden = checkForbiddenCourseEntry(entry.name, relPosix);
      if (forbidden) {
        pushViolation(relPosix, forbidden);
      }

      // Verify containment via realpath/lstat
      try {
        assertNoSymlinkInside(resolvedRoot, fullPath);
      } catch (err) {
        pushViolation(
          relPosix,
          err instanceof Error ? err.message : String(err),
        );
        continue;
      }

      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }

      if (entry.isFile()) {
        checkedFiles += 1;
        if (scanSecrets) {
          const ext = path.extname(entry.name).toLowerCase();
          const stat = fs.lstatSync(fullPath);
          if (
            (TEXT_SCAN_EXTENSIONS.has(ext) || entry.name.toLowerCase().startsWith('.env')) &&
            stat.size <= MAX_SECRET_SCAN_BYTES
          ) {
            const content = fs.readFileSync(fullPath, 'utf8');
            const secretHits = scanTextForSecrets(content);
            for (const label of secretHits) {
              pushViolation(
                relPosix,
                `Potential secret (${label}) detected in ${relPosix}`,
              );
            }
          }
        }
      }
    }
  };

  walk(resolvedRoot);

  return {
    violations: violationItems.map((item) => item.message),
    violationItems,
    checkedFiles,
  };
}

/**
 * Recursively walks `dirPath` and throws PrivacyBoundaryViolationError if any
 * symlink, forbidden private file/folder, or secret is present.
 */
export function assertShareableCoursePrivacy(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    throw new PrivacyBoundaryViolationError(
      dirPath,
      `Course directory does not exist: ${dirPath}`,
    );
  }

  const report = scanCourseDirectoryPrivacy(dirPath, { scanSecrets: true });
  if (report.violationItems.length > 0) {
    const first = report.violationItems[0]!;
    throw new PrivacyBoundaryViolationError(first.offendingPath, first.message);
  }
}
