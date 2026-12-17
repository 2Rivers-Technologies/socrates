import React, { useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  FileJson,
  FolderInput,
  FolderOutput,
  Layers,
  X,
} from 'lucide-react';
import type { CourseCardSummary } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

type ModalTab = 'mir' | 'anki' | 'pack_backup';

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
  const [activeTab, setActiveTab] = useState<ModalTab>('mir');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // MIR JSONL state
  const [mirCourseId, setMirCourseId] = useState<string>(courses[0]?.id ?? '');
  const [mirJsonl, setMirJsonl] = useState('');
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

  const clearFeedback = (): void => {
    setStatusMsg(null);
    setErrorMsg(null);
  };

  const handleImportMir = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!mirJsonl.trim()) return;
    setBusy(true);
    clearFeedback();
    try {
      const res = await coreClient.call('importers.importMirJsonl', {
        courseId: mirCourseId || undefined,
        jsonlText: mirJsonl,
        confirmOfficialKey,
      });
      setStatusMsg(
        `Imported ${res.importedCount} MIR questions (${res.createdCardsCount} FSRS cards created, ${res.skippedCount} skipped).`,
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
    if (!importFolderDir.trim()) return;
    setBusy(true);
    clearFeedback();
    try {
      const res = await coreClient.call('courses.importFolder', {
        sourceDir: importFolderDir.trim(),
      });
      setStatusMsg(
        `Imported "${res.slug}" (${res.importedLessons} lessons, ${res.importedConcepts} concepts, ${res.importedQuestions} questions).`,
      );
      await onCoursesUpdated();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExportCourseFolder = async (): Promise<void> => {
    if (!exportCourseId || !exportTargetDir.trim()) return;
    setBusy(true);
    clearFeedback();
    try {
      const res = await coreClient.call('courses.exportFolder', {
        courseId: exportCourseId,
        targetDir: exportTargetDir.trim(),
      });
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
    if (!backupCloudDir.trim()) return;
    setBusy(true);
    clearFeedback();
    try {
      const res = await coreClient.call('backup.runNow', {
        targetCloudDir: backupCloudDir.trim(),
      });
      setStatusMsg(
        `Snapshot saved to ${res.snapshotPath} (${res.bytes.toLocaleString()} bytes in ${res.durationMs}ms).`,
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

        {/* 3-Tab Strip */}
        <div className="flex items-center gap-1 border-b border-black/[0.06] bg-[#FBFBFD] px-6 py-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('mir');
              clearFeedback();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'mir'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <FileJson className="h-3.5 w-3.5" />
            <span>MIR / JSONL Bank</span>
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
            <span>Course Pack &amp; Cloud Backup</span>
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

          {activeTab === 'mir' && (
            <form onSubmit={handleImportMir} className="space-y-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-[#1D1D1F]">Target Course (Optional)</label>
                <select
                  value={mirCourseId}
                  onChange={(e) => setMirCourseId(e.target.value)}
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
                <label className="text-xs font-medium text-[#1D1D1F]">MIR JSONL Lines</label>
                <textarea
                  value={mirJsonl}
                  onChange={(e) => setMirJsonl(e.target.value)}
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
                <span>Confirm official key (marks imported items as human_confirmed for FSRS)</span>
              </label>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy || !mirJsonl.trim()}
                  className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                >
                  {busy ? 'Importing...' : 'Import MIR JSONL'}
                </button>
              </div>
            </form>
          )}

          {activeTab === 'anki' && (
            <form onSubmit={handleImportAnki} className="space-y-4">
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
              {/* Import Course Pack */}
              <div className="rounded-xl border border-black/[0.08] p-4 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#1D1D1F]">
                  <FolderInput className="h-3.5 w-3.5 text-[#0071E3]" />
                  <span>Import Shareable Course Pack Folder</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={importFolderDir}
                    onChange={(e) => setImportFolderDir(e.target.value)}
                    placeholder="/path/to/course-pack"
                    className="flex-1 rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-xs focus:border-[#0071E3] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy || !importFolderDir.trim()}
                    onClick={() => void handleImportCourseFolder()}
                    className="rounded-xl bg-[#1D1D1F] px-3.5 py-2 text-xs font-medium text-white hover:bg-black disabled:opacity-40 cursor-pointer"
                  >
                    Import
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
                      disabled={busy || !exportCourseId || !exportTargetDir.trim()}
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
                    disabled={busy || !backupCloudDir.trim()}
                    onClick={() => void handleRunBackup()}
                    className="rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0077ED] disabled:opacity-40 cursor-pointer"
                  >
                    Backup Now
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
