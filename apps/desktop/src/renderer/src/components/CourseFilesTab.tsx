import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  FolderOpen,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import type { CourseCardSummary, CourseFileEntry } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

export interface CourseFilesTabProps {
  coreClient: CoreRpcClientLike;
  course: CourseCardSummary;
  onOpenAuthoringWithSource?: (title: string, text: string) => void;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatModified(iso: string): string {
  if (!iso) return '—';
  return iso.replace('T', ' ').slice(0, 16);
}

export const CourseFilesTab: React.FC<CourseFilesTabProps> = ({
  coreClient,
  course,
  onOpenAuthoringWithSource,
}) => {
  const [files, setFiles] = useState<CourseFileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [noteName, setNoteName] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [indexedExcerpts, setIndexedExcerpts] = useState<Record<string, string>>({});

  const loadFiles = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await coreClient.call('courseFiles.list', { courseId: course.id });
      setFiles(res.files);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [coreClient, course.id]);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  const handleAddNote = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const rawName = noteName.trim() || 'note.md';
      const fileName = rawName.toLowerCase().endsWith('.md') ? rawName : `${rawName}.md`;
      const content = noteContent;
      const added = await coreClient.call('courseFiles.add', {
        courseId: course.id,
        fileName,
        contentBase64: utf8ToBase64(content),
        subfolder: 'notes',
      });
      setFiles((prev) => [
        ...prev.filter((f) => f.relativePath !== added.relativePath),
        added,
      ]);
      setNoteName('');
      setNoteContent('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFileInputChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const selected = Array.from(e.target.files ?? []);
    if (selected.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      for (let i = 0; i < selected.length; i += 1) {
        const file = selected[i]!;
        setUploadProgress(`Uploading ${i + 1}/${selected.length}: ${file.name}`);
        const contentBase64 = await readFileAsBase64(file);
        const added = await coreClient.call('courseFiles.add', {
          courseId: course.id,
          fileName: file.name,
          contentBase64,
        });
        setFiles((prev) => [
          ...prev.filter((f) => f.relativePath !== added.relativePath),
          added,
        ]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadProgress(null);
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleDelete = async (file: CourseFileEntry): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await coreClient.call('courseFiles.delete', {
        courseId: course.id,
        relativePath: file.relativePath,
      });
      setFiles((prev) => prev.filter((f) => f.relativePath !== file.relativePath));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleIndex = async (file: CourseFileEntry): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const res = await coreClient.call('courseFiles.indexToSource', {
        courseId: course.id,
        relativePath: file.relativePath,
      });
      setFiles((prev) =>
        prev.map((f) =>
          f.relativePath === file.relativePath
            ? { ...f, indexedSourceId: res.sourceId }
            : f,
        ),
      );
      if (res.excerpt) {
        setIndexedExcerpts((prev) => ({ ...prev, [file.relativePath]: res.excerpt ?? '' }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Course Files</h1>
          <p className="text-sm text-[#6E6E73]">
            {course.title} · {course.domain}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadFiles()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Strict privacy banner */}
      <div className="flex items-start gap-2.5 rounded-xl border border-amber-200/70 bg-amber-50 px-4 py-3 text-xs text-amber-900">
        <Lock className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          Private Course Folder (private/course-files/) — excluded from shareable course exports.
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
        >
          {error}
        </div>
      )}

      {/* Upload + Quick Note creation */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="apple-card rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-sm font-semibold">Add Files</h2>
          </div>
          <p className="text-[11px] text-[#6E6E73]">
            Supports PDFs, images, slides, markdown/notes, and 3D models (.glb / .step).
          </p>
          <input
            type="file"
            multiple
            aria-label="Upload course files"
            disabled={busy}
            onChange={(e) => void handleFileInputChange(e)}
            className="block w-full text-xs text-[#424245] file:mr-3 file:rounded-lg file:border-0 file:bg-[#0071E3] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-white hover:file:bg-[#0077ED] cursor-pointer"
          />
          {uploadProgress && (
            <div className="text-[11px] text-[#0071E3]">{uploadProgress}</div>
          )}
        </div>

        <form
          onSubmit={(e) => void handleAddNote(e)}
          className="apple-card rounded-2xl p-5 space-y-3"
        >
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-[#0071E3]" />
            <h2 className="text-sm font-semibold">Quick Note (.md)</h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              aria-label="Note file name"
              value={noteName}
              onChange={(e) => setNoteName(e.target.value)}
              placeholder="study-notes.md"
              className="rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
            />
            <div className="text-[11px] text-[#6E6E73] self-center">
              Saves into private/course-files/{course.id}/notes/
            </div>
          </div>
          <textarea
            aria-label="Note content"
            value={noteContent}
            onChange={(e) => setNoteContent(e.target.value)}
            rows={3}
            placeholder="Write your note content here..."
            className="w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
          />
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1D1D1F] px-4 py-2 text-xs font-semibold text-white hover:bg-black disabled:opacity-50 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Note File (.md)</span>
          </button>
        </form>
      </div>

      {/* Files list */}
      <div className="apple-card rounded-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-black/[0.06] px-5 py-3">
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-[#6E6E73]" />
            <h2 className="text-sm font-semibold">Private Files ({files.length})</h2>
          </div>
        </div>

        {loading && files.length === 0 ? (
          <div className="p-6 text-xs text-[#6E6E73]">Loading course files…</div>
        ) : files.length === 0 ? (
          <div className="p-6 text-xs text-[#6E6E73]">
            No private course files yet. Upload materials or create a quick note above.
          </div>
        ) : (
          <div className="divide-y divide-black/[0.05]">
            {files.map((file) => {
              const isIndexed = Boolean(file.indexedSourceId);
              const excerpt = indexedExcerpts[file.relativePath];
              return (
                <div
                  key={file.relativePath}
                  data-testid={`course-file-${file.relativePath}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-[#1D1D1F]">
                        {file.fileName}
                      </span>
                      <span className="rounded-full bg-black/[0.05] px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[#424245]">
                        {file.category}
                      </span>
                      {isIndexed && (
                        <span
                          data-testid="indexed-badge"
                          className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          Indexed
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#6E6E73]">
                      <span>{formatBytes(file.sizeBytes)}</span>
                      <span title={file.modifiedAt}>{formatModified(file.modifiedAt)}</span>
                      <span title={file.sha256}>SHA-256 {file.sha256.slice(0, 8)}…</span>
                      <span className="truncate">{file.relativePath}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isIndexed ? (
                      <button
                        type="button"
                        onClick={() => void handleIndex(file)}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#0071E3]/30 bg-[#0071E3]/5 px-3 py-1.5 text-[11px] font-semibold text-[#0071E3] hover:bg-[#0071E3]/10 disabled:opacity-50 cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        <span>Index into Course Sources</span>
                      </button>
                    ) : (
                      onOpenAuthoringWithSource && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenAuthoringWithSource(
                              file.fileName,
                              excerpt || `Indexed private source: ${file.fileName}`,
                            )
                          }
                          className="rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-[11px] font-medium text-[#424245] hover:bg-black/[0.03] cursor-pointer"
                        >
                          Use in Course Authoring
                        </button>
                      )
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDelete(file)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default CourseFilesTab;
