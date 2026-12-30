import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RegistryCourseEntry, RegistryLintReport } from '@socrates/contracts';
import { installCoursePackage } from '../courses/package-loader.js';
import {
  PrivacyBoundaryViolationError,
  scanCourseDirectoryPrivacy,
} from '../courses/privacy-guard.js';
import type { SingleWriterQueue } from '../db/writer-queue.js';

const STARTER_PACKS_DIR = fileURLToPath(
  new URL('../../starter-packs', import.meta.url),
);

export class RegistryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
  }
}

function computeDirectorySha256(dirPath: string): string {
  const hash = createHash('sha256');
  if (!fs.existsSync(dirPath)) {
    return hash.update(dirPath).digest('hex');
  }

  const walk = (current: string) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      const rel = path.relative(dirPath, fullPath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        hash.update(`dir:${rel}\n`);
        walk(fullPath);
      } else if (entry.isFile()) {
        hash.update(`file:${rel}\n`);
        hash.update(fs.readFileSync(fullPath));
      }
    }
  };

  walk(dirPath);
  return hash.digest('hex');
}

export class CourseRegistryService {
  readonly #starterPacksDir: string;

  constructor(starterPacksDir: string = STARTER_PACKS_DIR) {
    this.#starterPacksDir = starterPacksDir;
  }

  lintCourseDirectory(courseDir: string): RegistryLintReport {
    const violations: string[] = [];

    if (!fs.existsSync(courseDir) || !fs.lstatSync(courseDir).isDirectory()) {
      return {
        passed: false,
        violations: [`Course directory does not exist: ${courseDir}`],
        checkedFiles: 0,
      };
    }

    if (!fs.existsSync(path.join(courseDir, 'course.json'))) {
      violations.push('Missing required course.json manifest at package root');
    }
    if (!fs.existsSync(path.join(courseDir, 'graph.json'))) {
      violations.push('Missing required graph.json knowledge graph at package root');
    }

    const privacyScan = scanCourseDirectoryPrivacy(courseDir, { scanSecrets: true });
    violations.push(...privacyScan.violations);

    return {
      passed: violations.length === 0,
      violations,
      checkedFiles: privacyScan.checkedFiles,
    };
  }

  listCatalog(query?: string): RegistryCourseEntry[] {
    const showcaseDir = path.join(this.#starterPacksDir, 'socrates-feature-showcase');
    const mirDir = path.join(this.#starterPacksDir, 'mir-cardiology');
    const cs336Dir = path.join(this.#starterPacksDir, 'stanford-cs336');

    const entries: RegistryCourseEntry[] = [
      {
        slug: 'socrates-feature-showcase',
        title: 'Socrates Feature Showcase — All Modes Test Course',
        domain: 'All-Features Sandbox · Demo',
        contentVersion: '1.2.0',
        licence: 'MIT',
        authors: ['TwoRivers Technologies'],
        gitUrl: 'https://github.com/2Rivers-Technologies/socrates-pack-feature-showcase.git',
        sha256: computeDirectorySha256(showcaseDir),
        summary:
          'Interactive tour of every M1/M2/M3/Wave 2 feature: 3D Heart + synced ECG/Wiggers telemetry & Point Quiz, 3D CAD Drone + Wing G-Force telemetry, Interactive Function Curve Drawer & VSD Causal Slider, Vertical Editorial Layout, Code Labs, Course Files, Learning Patterns, and Per-Vertical DKT.',
        localPath: fs.existsSync(showcaseDir) ? showcaseDir : null,
      },
      {
        slug: 'mir-cardiology',
        title: 'MIR Cardiology — High-Yield Starter Pack',
        domain: 'Medicine / MIR',
        contentVersion: '1.1.0',
        licence: 'MIT',
        authors: ['Socrates Open Curriculum'],
        gitUrl: 'https://github.com/2Rivers-Technologies/socrates-pack-mir-cardiology.git',
        sha256: computeDirectorySha256(mirDir),
        summary:
          'High-yield Spanish MIR cardiology (MCQ-first + optional reasoning): cardiac cycle hemodynamics, synced 3D Heart ECG/Wiggers telemetry, VSD causal slider, STEMI ECG localization, and RAAS heart failure pharmacology.',
        localPath: fs.existsSync(mirDir) ? mirDir : null,
      },
      {
        slug: 'stanford-cs336',
        title: 'Stanford CS336 — Language Modeling from Scratch',
        domain: 'CS / Deep Learning Systems',
        contentVersion: '1.1.0',
        licence: 'MIT',
        authors: ['Socrates Open Curriculum'],
        gitUrl: 'https://github.com/2Rivers-Technologies/socrates-pack-stanford-cs336.git',
        sha256: computeDirectorySha256(cs336Dir),
        summary:
          'LLM systems from scratch: byte-level BPE tokenization, scaled dot-product attention & KV cache accounting, and Chinchilla interactive scaling curve lab with Python/C code labs.',
        localPath: fs.existsSync(cs336Dir) ? cs336Dir : null,
      },
      {
        slug: 'mit-1806-linear-algebra',
        title: 'MIT 18.06 — Linear Algebra Community Template',
        domain: 'Mathematics / Linear Algebra',
        contentVersion: '1.0.0',
        licence: 'MIT',
        authors: ['Socrates Open Curriculum'],
        gitUrl: 'https://github.com/2Rivers-Technologies/socrates-pack-mit-1806.git',
        sha256: createHash('sha256')
          .update('mit-1806-linear-algebra:1.0.0:MIT')
          .digest('hex'),
        summary:
          'Community template pack covering four fundamental subspaces, SVD, and eigenvalues with Manim-ready storyboard beats.',
        localPath: null,
      },
    ];

    const q = query?.trim().toLowerCase();
    if (!q) {
      return entries;
    }

    return entries.filter(
      (e) =>
        e.slug.toLowerCase().includes(q) ||
        e.title.toLowerCase().includes(q) ||
        e.domain.toLowerCase().includes(q) ||
        e.summary.toLowerCase().includes(q),
    );
  }

  async installCourse(
    slug: string,
    writerQueue: SingleWriterQueue,
    dataDir: string,
  ): Promise<{
    courseId: string;
    slug: string;
    contentVersion: string;
    installedFrom: string;
  }> {
    const entry = this.listCatalog().find((e) => e.slug === slug);
    if (!entry) {
      throw new RegistryError(
        'REGISTRY_COURSE_NOT_FOUND',
        `Course "${slug}" not found in community registry catalog`,
      );
    }

    if (!entry.localPath || !fs.existsSync(entry.localPath)) {
      throw new RegistryError(
        'REGISTRY_REMOTE_UNAVAILABLE',
        `Course "${slug}" has no local cached mirror and remote git clone is offline`,
      );
    }

    const lint = this.lintCourseDirectory(entry.localPath);
    if (!lint.passed) {
      throw new PrivacyBoundaryViolationError(
        `Registry privacy lint failed for "${slug}": ${lint.violations.join('; ')}`,
      );
    }

    const installed = await installCoursePackage(
      writerQueue,
      dataDir,
      entry.localPath,
    );

    return {
      courseId: installed.courseId,
      slug: installed.slug,
      contentVersion: installed.contentVersion,
      installedFrom: entry.localPath,
    };
  }
}
