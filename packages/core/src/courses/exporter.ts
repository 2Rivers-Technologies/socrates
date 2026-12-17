import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  assertShareableCoursePrivacy,
  CoursePackageValidationError,
} from './package-loader.js';

export interface ExportCourseResult {
  exportedPath: string;
  fileCount: number;
}

function copyShareableRecursive(srcDir: string, destDir: string): number {
  fs.mkdirSync(destDir, { recursive: true });
  let count = 0;
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      count += copyShareableRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      count += 1;
    }
  }
  return count;
}

/**
 * Exports ONLY the Shareable Course Core from <dataDir>/courses/<slug>/ to targetDir,
 * enforcing assertShareableCoursePrivacy before and after copy.
 */
export function exportCoursePackage(
  db: Database.Database,
  dataDir: string,
  courseId: string,
  targetDir: string,
): ExportCourseResult {
  const row = db
    .prepare('SELECT id, slug, root_path FROM courses WHERE id = ?')
    .get(courseId) as { id: string; slug: string; root_path: string } | undefined;

  if (!row) {
    throw new CoursePackageValidationError(`Course not found: ${courseId}`);
  }

  const coursesRoot = path.join(dataDir, 'courses');
  const slugDir = path.join(coursesRoot, row.slug);
  const sourceDir = fs.existsSync(path.join(slugDir, 'course.json'))
    ? slugDir
    : row.root_path;

  if (!fs.existsSync(sourceDir)) {
    throw new CoursePackageValidationError(`Course directory not found: ${sourceDir}`);
  }

  // Pre-export privacy check
  assertShareableCoursePrivacy(sourceDir);

  fs.mkdirSync(targetDir, { recursive: true });
  const fileCount = copyShareableRecursive(sourceDir, targetDir);

  // Post-export privacy check
  assertShareableCoursePrivacy(targetDir);

  return {
    exportedPath: targetDir,
    fileCount,
  };
}
