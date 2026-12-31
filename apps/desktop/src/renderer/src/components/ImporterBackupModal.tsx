import React, { useEffect, useState } from 'react';
import {
  BookOpenCheck,
  CheckCircle2,
  CloudUpload,
  Download,
  FileJson,
  FolderInput,
  FolderOutput,
  Globe,
  Layers,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  CourseCardSummary,
  PdfCalibrationResult,
  RegistryCourseEntry,
  RegistryLintReport,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

type ModalTab = 'pack_backup' | 'jsonl' | 'anki' | 'registry' | 'pdf_calibrator';

export interface ImporterBackupModalProps {
  coreClient: CoreRpcClientLike;
  courses: CourseCardSummary[];
  defaultCloudDir?: string | null;
  onClose: () => void;
  onCoursesUpdated: () => Promise<void> | void;
}

export const ImporterBackupModal: React.FC<ImporterBackupModalProps> = ({
  coreClient,
  courses,
  defaultCloudDir,
  onClose,
  onCoursesUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>('pack_backup');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Question Bank (JSONL) state
  const [jsonlCourseId, setJsonlCourseId] = useState<string>(courses[0]?.id ?? '');
  const [jsonlText, setJsonlText] = useState('');
  const [confirmOfficialKey, setConfirmOfficialKey] = useState(true);

  // Anki JSON state
  const [ankiDeckName, setAnkiDeckName] = useState('');
  const [ankiCourseId, setAnkiCourseId] = useState<string>(courses[0]?.id ?? '');
  const [ankiJsonText, setAnkiJsonText] = useState('');
  const [humanConfirmed, setHumanConfirmed] = useState(false);

  // Course Pack & Backup state
  const [importFolderDir, setImportFolderDir] = useState('');
  const [exportCourseId, setExportCourseId] = useState<string>(courses[0]?.id ?? '');
  const [exportTargetDir, setExportTargetDir] = useState('');
  const [backupCloudDir, setBackupCloudDir] = useState(defaultCloudDir ?? '');

  // Community Registry state
  const [registryQuery, setRegistryQuery] = useState('');
  const [registryEntries, setRegistryEntries] = useState<RegistryCourseEntry[]>([]);
  const [lintDir, setLintDir] = useState('');
  const [lintReport, setLintReport] = useState<RegistryLintReport | null>(null);

  // PDF Edition Calibrator state
  const [pdfCourseId, setPdfCourseId] = useState<string>(courses[0]?.id ?? '');
  const [editionLabel, setEditionLabel] = useState('');
  const [samplePageNumber, setSamplePageNumber] = useState('12');
  const [samplePageText, setSamplePageText] = useState('');
  const [calibrationResult, setCalibrationResult] = useState<PdfCalibrationResult | null>(
    null,
  );

  useEffect(() => {
    if (activeTab !== 'registry') return;
    let cancelled = false;
    coreClient
      .call('registry.listCatalog', { query: registryQuery.trim() || undefined })
      .then((res) => {
        if (!cancelled) {
          setRegistryEntries(res.entries);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, coreClient]);

  const clearFeedback = (): void => {
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleImportJsonl = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!jsonlText.trim()) return;
    setBusy(true);
    clearFeedback();
    try {
      const res = await coreClient.call('importers.importMirJsonl', {
        courseId: jsonlCourseId || undefined,
        jsonlText,
        confirmOfficialKey,
      });
      setStatusMsg(
        `Imported ${res.importedCount} questions (${res.createdCardsCount} FSRS cards created, ${res.skippedCount} skipped).`,
      );
      await onCoursesUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportAnki = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ankiDeckName.trim() || !ankiJsonText.trim()) return;
    setBusy(true);
    clearFeedback();
    try {
      const parsedNotes = JSON.parse(ankiJsonText) as Array<{
        guid: string;
        frontHtml: string;
        backHtml: string;
        tags?: string[];
      }>;
      const res = await coreClient.call('importers.importAnkiJson', {
        deckName: ankiDeckName.trim(),
        courseId: ankiCourseId || undefined,
        notes: parsedNotes.map((n) => ({
          guid: n.guid,
          frontHtml: n.frontHtml,
          backHtml: n.backHtml,
          tags: n.tags ?? [],
        })),
        humanConfirmed,
      });
      setStatusMsg(
        `Staged ${res.stagedCount} Anki notes and promoted ${res.promotedCount} to FSRS.`,
      );
      await onCoursesUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportCourseFolder = async (): Promise<void> => {
    setBusy(true);
    clearFeedback();
    try {
      const desktopApi = window.socratesDesktop;
      if (!desktopApi?.importCourseFolder) {
        throw new Error('Folder import requires the desktop native file picker.');
      }
      const res = (await desktopApi.importCourseFolder({
        sourceDir: importFolderDir.trim() || undefined,
      })) as {
        cancelled?: boolean;
        slug: string;
        importedLessons: number;
        importedConcepts: number;
        importedQuestions: number;
        totalCourses?: number;
        imported?: Array<{
          slug: string;
          importedLessons: number;
          importedConcepts: number;
          importedQuestions: number;
        }>;
        errors?: Array<{ folderName: string; message: string }>;
      };
      if (res.cancelled) return;
      const importedList = Array.isArray(res.imported) ? res.imported : [];
      const errorList = Array.isArray(res.errors) ? res.errors : [];
      if (importedList.length > 1) {
        const names = importedList.map((item) => item.slug).join(', ');
        setStatusMsg(
          `Imported ${importedList.length} courses (${res.importedLessons} lessons, ${res.importedConcepts} concepts, ${res.importedQuestions} questions): ${names}.`,
        );
      } else {
        setStatusMsg(
          `Imported "${res.slug}" (${res.importedLessons} lessons, ${res.importedConcepts} concepts, ${res.importedQuestions} questions).`,
        );
      }
      if (errorList.length > 0) {
        setErrorMsg(
          `${errorList.length} folder(s) skipped: ${errorList
            .map((e) => `${e.folderName} (${e.message})`)
            .join('; ')}`,
        );
      }
      await onCoursesUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExportCourseFolder = async (): Promise<void> => {
    if (!exportCourseId) return;
    setBusy(true);
    clearFeedback();
    try {
      const desktopApi = window.socratesDesktop;
      if (!desktopApi?.exportCourseFolder) {
        throw new Error('Folder export requires the desktop native file picker.');
      }
      const res = (await desktopApi.exportCourseFolder({
        courseId: exportCourseId,
        targetDir: exportTargetDir.trim() || undefined,
      })) as {
        cancelled?: boolean;
        fileCount: number;
        exportedPath: string;
      };
      if (res.cancelled) return;
      setStatusMsg(
        `Exported shareable course core (${res.fileCount} files) to ${res.exportedPath}.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunBackup = async (): Promise<void> => {
    setBusy(true);
    clearFeedback();
    try {
      const desktopApi = window.socratesDesktop;
      if (!desktopApi?.runBackupNow) {
        throw new Error('Cloud backup requires the desktop native file picker.');
      }
      const res = (await desktopApi.runBackupNow({
        targetCloudDir: backupCloudDir.trim() || undefined,
      })) as {
        cancelled?: boolean;
        snapshotPath: string;
        bytes: number;
        durationMs: number;
      };
      if (res.cancelled) return;
      setStatusMsg(
        `Snapshot saved to ${res.snapshotPath} (${res.bytes.toLocaleString()} bytes in ${res.durationMs}ms).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSearchRegistry = async (): Promise<void> => {
    setBusy(true);
    clearFeedback();
    try {
      const res = await coreClient.call('registry.listCatalog', {
        query: registryQuery.trim() || undefined,
      });
      setRegistryEntries(res.entries);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLintCourseDir = async (): Promise<void> => {
    setBusy(true);
    clearFeedback();
    try {
      const desktopApi = window.socratesDesktop;
      if (!desktopApi?.lintCourseDir) {
        throw new Error('Course folder linting requires the desktop native file picker.');
      }
      const report = (await desktopApi.lintCourseDir({
        courseDir: lintDir.trim() || undefined,
      })) as unknown as RegistryLintReport & { cancelled?: boolean };
      if (report.cancelled) return;
      setLintReport(report);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInstallRegistryCourse = async (slug: string): Promise<void> => {
    setBusy(true);
    clearFeedback();
    try {
      const res = await coreClient.call('registry.installCourse', { slug });
      setStatusMsg(
        `Installed "${res.slug}" v${res.contentVersion} from ${res.installedFrom}.`,
      );
      await onCoursesUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCalibratePdf = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!pdfCourseId || !editionLabel.trim() || !samplePageText.trim()) return;
    setBusy(true);
    clearFeedback();
    try {
      const pageNum = Math.max(1, Number(samplePageNumber) || 1);
      const res = await coreClient.call('importers.calibratePdfEdition', {
        courseId: pdfCourseId,
        editionLabel: editionLabel.trim(),
        pages: [{ pageNumber: pageNum, text: samplePageText.trim() }],
      });
      setCalibrationResult(res);
      setStatusMsg(
        `Calibrated "${res.editionLabel}": median offset ${res.medianPageOffset >= 0 ? '+' : ''}${res.medianPageOffset} pages (${Math.round(res.confidence * 100)}% confidence).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Import and Backup"
        className="apple-card rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4">
          <h2 className="text-base font-semibold text-[#1D1D1F]">Import &amp; Cloud Backup</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 5-Tab Strip */}
        <div className="flex flex-wrap items-center gap-1 border-b border-black/[0.06] bg-[#FBFBFD] px-6 py-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('pack_backup');
              clearFeedback();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'pack_backup'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <CloudUpload className="h-3.5 w-3.5" />
            <span>Course Packs &amp; Backup</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('jsonl');
              clearFeedback();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'jsonl'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <FileJson className="h-3.5 w-3.5" />
            <span>Question Bank (JSONL)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('anki');
              clearFeedback();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'anki'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Anki Deck</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('registry');
              clearFeedback();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'registry'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            <span>Community Registry</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab('pdf_calibrator');
              clearFeedback();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'pdf_calibrator'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <BookOpenCheck className="h-3.5 w-3.5" />
            <span>PDF Edition Calibrator</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          {statusMsg && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-xs text-emerald-950 flex items-start gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              <span>{statusMsg}</span>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              {errorMsg}
            </div>
          )}

          {activeTab === 'jsonl' && (
            <form onSubmit={handleImportJsonl} className="space-y-4">
              <div className="rounded-xl border border-[#0071E3]/15 bg-[#0071E3]/[0.04] px-3.5 py-2.5 text-xs text-[#3A3A3C] leading-relaxed">
                <strong className="text-[#1D1D1F]">What this is:</strong> Bulk-import practice
                questions for any subject in JSON Lines format (one JSON object per line). Paste
                lines with <code className="font-mono text-[11px]">stem</code>,{' '}
                <code className="font-mono text-[11px]">options</code>,{' '}
                <code className="font-mono text-[11px]">answer</code>, and optional{' '}
                <code className="font-mono text-[11px]">explanation</code>. Keep{' '}
                <em>Confirm official key</em> checked to add them directly to your review queue.
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#1D1D1F]">Target Course (Optional)</label>
                <select
                  value={jsonlCourseId}
                  onChange={(e) => setJsonlCourseId(e.target.value)}
                  className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                >
                  <option value="">Auto / Unassigned</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#1D1D1F]">Question Bank JSONL Lines</label>
                <textarea
                  value={jsonlText}
                  onChange={(e) => setJsonlText(e.target.value)}
                  placeholder='{"stem":"...","options":["A","B","C","D"],"answer":"A","explanation":"..."}'
                  rows={6}
                  className="w-full rounded-xl border border-black/[0.12] bg-[#FBFBFD] px-3 py-2 font-mono text-xs focus:border-[#0071E3] focus:outline-none"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-[#1D1D1F] cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmOfficialKey}
                  onChange={(e) => setConfirmOfficialKey(e.target.checked)}
                  className="rounded border-black/20 text-[#0071E3]"
                />
                <span>Confirm official key (marks imported items as verified for FSRS review)</span>
              </label>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy || !jsonlText.trim()}
                  className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                >
                  {busy ? 'Importing...' : 'Import Question Bank'}
                </button>
              </div>
            </form>
          )}

          {activeTab === 'anki' && (
            <form onSubmit={handleImportAnki} className="space-y-4">
              <div className="rounded-xl border border-[#0071E3]/15 bg-[#0071E3]/[0.04] px-3.5 py-2.5 text-xs text-[#3A3A3C] leading-relaxed">
                <strong className="text-[#1D1D1F]">What this is:</strong> Import flashcards exported
                from Anki as a JSON array of objects (
                <code className="font-mono text-[11px]">guid</code>,{' '}
                <code className="font-mono text-[11px]">frontHtml</code>,{' '}
                <code className="font-mono text-[11px]">backHtml</code>, optional{' '}
                <code className="font-mono text-[11px]">tags</code>). Link to a course or leave as a
                standalone deck, and check <em>Human-confirm</em> to schedule cards immediately in
                FSRS.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[#1D1D1F]">Deck Name</label>
                  <input
                    type="text"
                    value={ankiDeckName}
                    onChange={(e) => setAnkiDeckName(e.target.value)}
                    placeholder="e.g. Cardiology Anki"
                    className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[#1D1D1F]">Course (Optional)</label>
                  <select
                    value={ankiCourseId}
                    onChange={(e) => setAnkiCourseId(e.target.value)}
                    className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  >
                    <option value="">Standalone Deck</option>
                    {courses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#1D1D1F]">Anki Notes JSON Array</label>
                <textarea
                  value={ankiJsonText}
                  onChange={(e) => setAnkiJsonText(e.target.value)}
                  placeholder='[{"guid":"1","frontHtml":"Front","backHtml":"Back","tags":["cardio"]}]'
                  rows={5}
                  className="w-full rounded-xl border border-black/[0.12] bg-[#FBFBFD] px-3 py-2 font-mono text-xs focus:border-[#0071E3] focus:outline-none"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-[#1D1D1F] cursor-pointer">
                <input
                  type="checkbox"
                  checked={humanConfirmed}
                  onChange={(e) => setHumanConfirmed(e.target.checked)}
                  className="rounded border-black/20 text-[#0071E3]"
                />
                <span>Human-confirm cards for FSRS (promotes staged Anki cards into review queue)</span>
              </label>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy || !ankiDeckName.trim() || !ankiJsonText.trim()}
                  className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                >
                  {busy ? 'Importing...' : 'Import Anki JSON'}
                </button>
              </div>
            </form>
          )}

          {activeTab === 'pack_backup' && (
            <div className="space-y-5">
              <div className="rounded-xl border border-[#0071E3]/15 bg-[#0071E3]/[0.04] px-3.5 py-2.5 text-xs text-[#3A3A3C] leading-relaxed">
                <strong className="text-[#1D1D1F]">What this is:</strong> Complete Socrates Course
                Pack folders (each containing a{' '}
                <code className="font-mono text-[11px]">course.json</code>, lessons, visuals, and
                questions). Click <em>Choose Folder(s)</em> to pick one course, Cmd/Ctrl-click
                several courses at once, or select a parent folder to auto-import every course
                inside.
              </div>

              {/* Import Course Pack(s) */}
              <div className="rounded-xl border border-black/[0.08] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F]">
                    <FolderInput className="h-3.5 w-3.5 text-[#0071E3]" />
                    <span>Import Course Pack Folder(s)</span>
                  </div>
                  <span className="text-[11px] text-[#6E6E73]">
                    Single, multi-select, or parent folder
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setImportFolderDir('');
                      void handleImportCourseFolder();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                  >
                    <FolderInput className="h-3.5 w-3.5" />
                    <span>{busy ? 'Importing...' : 'Choose Course Folder(s) or Parent Folder…'}</span>
                  </button>
                </div>
              </div>

              {/* Export Course Pack */}
              <div className="rounded-xl border border-black/[0.08] p-4 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F]">
                  <FolderOutput className="h-3.5 w-3.5 text-[#0071E3]" />
                  <span>Export Shareable Course Core (No Private Data)</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={exportCourseId}
                    onChange={(e) => setExportCourseId(e.target.value)}
                    className="rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  >
                    {courses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={exportTargetDir}
                      onChange={(e) => setExportTargetDir(e.target.value)}
                      placeholder="/path/to/export-dir"
                      className="flex-1 rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={busy || !exportCourseId}
                      onClick={() => void handleExportCourseFolder()}
                      className="rounded-xl bg-[#1D1D1F] px-3.5 py-2 text-xs font-medium text-white hover:bg-black disabled:opacity-40 cursor-pointer"
                    >
                      Export
                    </button>
                  </div>
                </div>
              </div>

              {/* 1-Click VACUUM INTO Cloud Backup */}
              <div className="rounded-xl border border-[#0071E3]/25 bg-[#0071E3]/[0.03] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F]">
                    <CloudUpload className="h-3.5 w-3.5 text-[#0071E3]" />
                    <span>VACUUM INTO Cloud Backup</span>
                  </div>
                  <span className="text-[11px] text-[#6E6E73]">
                    Non-blocking worker_thread snapshot
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={backupCloudDir}
                    onChange={(e) => setBackupCloudDir(e.target.value)}
                    placeholder="/Users/you/Library/Mobile Documents/com~apple~CloudDocs/SocratesBackup"
                    className="flex-1 rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRunBackup()}
                    className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                  >
                    Backup Now
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'registry' && (
            <div className="space-y-5">
              <div className="rounded-xl border border-[#0071E3]/15 bg-[#0071E3]/[0.04] px-3.5 py-2.5 text-xs text-[#3A3A3C] leading-relaxed">
                <strong className="text-[#1D1D1F]">What this is:</strong> Open-licensed community
                Course Packs you can install in 1 click, plus a privacy linter to verify your own
                course folder contains no private notes, databases, or API keys before sharing.
              </div>

              {/* Search Catalog */}
              <div className="flex gap-2">
                <input
                  type="text"
                  value={registryQuery}
                  onChange={(e) => setRegistryQuery(e.target.value)}
                  placeholder="Search MIT community courses..."
                  className="flex-1 rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSearchRegistry()}
                  className="rounded-xl bg-[#1D1D1F] px-3.5 py-2 text-xs font-medium text-white hover:bg-black disabled:opacity-40 cursor-pointer"
                >
                  Search
                </button>
              </div>

              {/* Catalog Entries */}
              <div className="space-y-2.5">
                {registryEntries.length === 0 ? (
                  <div className="rounded-xl border border-black/[0.07] bg-[#FBFBFD] p-4 text-xs text-[#6E6E73]">
                    No community courses matched your search.
                  </div>
                ) : (
                  registryEntries.map((entry) => (
                    <div
                      key={entry.slug}
                      className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-[#1D1D1F] truncate">
                            {entry.title}
                          </span>
                          <span className="rounded-full bg-black/[0.05] px-2 py-0.5 text-[10px] font-medium text-[#6E6E73]">
                            {entry.licence} · v{entry.contentVersion}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#6E6E73]">{entry.summary}</p>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleInstallRegistryCourse(entry.slug)}
                        className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-[#0071E3] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                      >
                        <Download className="h-3 w-3" />
                        <span>Install</span>
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Privacy Lint */}
              <div className="rounded-xl border border-black/[0.08] p-4 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F]">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                  <span>Privacy &amp; MIT Hygiene Lint</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={lintDir}
                    onChange={(e) => setLintDir(e.target.value)}
                    placeholder="/path/to/course-dir"
                    className="flex-1 rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleLintCourseDir()}
                    className="rounded-xl bg-[#1D1D1F] px-3.5 py-2 text-xs font-medium text-white hover:bg-black disabled:opacity-40 cursor-pointer"
                  >
                    Run Lint
                  </button>
                </div>
                {lintReport && (
                  <div
                    className={`rounded-lg p-2.5 text-xs ${
                      lintReport.passed
                        ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                        : 'bg-red-50 text-red-900 border border-red-200'
                    }`}
                  >
                    {lintReport.passed
                      ? `Passed (${lintReport.checkedFiles} files checked, 0 private artifacts).`
                      : `Failed: ${lintReport.violations.join('; ')}`}
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'pdf_calibrator' && (
            <form onSubmit={handleCalibratePdf} className="space-y-4">
              <div className="rounded-xl border border-[#0071E3]/15 bg-[#0071E3]/[0.04] px-3.5 py-2.5 text-xs text-[#3A3A3C] leading-relaxed">
                <strong className="text-[#1D1D1F]">What this is:</strong> Aligns page numbers when
                your local PDF textbook is a different edition than a course&apos;s citations. Pick
                the course, enter a page number from your PDF, and paste a paragraph from that page
                to compute the page offset automatically.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[#1D1D1F]">Course</label>
                  <select
                    value={pdfCourseId}
                    onChange={(e) => setPdfCourseId(e.target.value)}
                    className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  >
                    {courses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[#1D1D1F]">
                    Textbook Edition Label
                  </label>
                  <input
                    type="text"
                    value={editionLabel}
                    onChange={(e) => setEditionLabel(e.target.value)}
                    placeholder="e.g. Guyton 14th Ed (Spanish)"
                    className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-[#1D1D1F]">Page #</label>
                  <input
                    type="number"
                    min={1}
                    value={samplePageNumber}
                    onChange={(e) => setSamplePageNumber(e.target.value)}
                    className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-3 space-y-1">
                  <label className="text-xs font-medium text-[#1D1D1F]">
                    Sample Page Text (for anchor matching)
                  </label>
                  <textarea
                    value={samplePageText}
                    onChange={(e) => setSamplePageText(e.target.value)}
                    rows={4}
                    placeholder="Paste a paragraph from your edition's PDF page..."
                    className="w-full rounded-xl border border-black/[0.12] bg-[#FBFBFD] px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={
                    busy || !pdfCourseId || !editionLabel.trim() || !samplePageText.trim()
                  }
                  className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                >
                  {busy ? 'Calibrating...' : 'Calibrate Edition Offset'}
                </button>
              </div>

              {calibrationResult && (
                <div className="rounded-xl border border-black/[0.08] bg-[#FBFBFD] p-3.5 text-xs space-y-1.5">
                  <div className="font-semibold text-[#1D1D1F]">
                    Matched {calibrationResult.matchedAnchors} /{' '}
                    {calibrationResult.totalAnchors} anchors · Median Offset:{' '}
                    {calibrationResult.medianPageOffset >= 0 ? '+' : ''}
                    {calibrationResult.medianPageOffset} pages
                  </div>
                  {calibrationResult.anchorRemap.map((remap) => (
                    <div
                      key={remap.sourceId}
                      className="flex items-center justify-between text-[11px] text-[#424245]"
                    >
                      <span>{remap.sourceId}</span>
                      <span>
                        p.{remap.originalPage} &rarr; p.{remap.calibratedPage} (
                        {Math.round(remap.matchScore * 100)}%)
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
