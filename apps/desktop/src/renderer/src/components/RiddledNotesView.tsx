import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Plus, Save, Sparkles } from 'lucide-react';
import type { CoreRpcResult, MarginThread } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';
import { RichStudyTextarea } from '../lib/writing-surface';
import { MarginRail } from './MarginRail';

type NoteSummary = CoreRpcResult<'notes.list'>['notes'][number];

export interface RiddledNotesViewProps {
  coreClient: CoreRpcClientLike;
}

export const RiddledNotesView: React.FC<RiddledNotesViewProps> = ({ coreClient }) => {
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [title, setTitle] = useState('Untitled Note');
  const [contentMd, setContentMd] = useState('');
  const [threads, setThreads] = useState<MarginThread[]>([]);
  const [orphanedCount, setOrphanedCount] = useState(0);
  const [selectedQuote, setSelectedQuote] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const loadNote = useCallback(
    async (noteId: string) => {
      setError(null);
      try {
        const [noteData, marginData] = await Promise.all([
          coreClient.call('notes.read', { noteId }),
          coreClient.call('margins.list', {
            targetType: 'riddled_note',
            targetId: noteId,
          }),
        ]);
        setActiveNoteId(noteData.noteId);
        setTitle(noteData.title);
        setContentMd(noteData.contentMd);
        setThreads(marginData.threads);
        setOrphanedCount(marginData.orphanedCount);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [coreClient],
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    coreClient
      .call('notes.list', {})
      .then((res) => {
        if (cancelled) return;
        setNotes(res.notes);
        if (res.notes.length > 0) {
          void loadNote(res.notes[0].noteId);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [coreClient, loadNote]);

  const handleNewNote = (): void => {
    setActiveNoteId(null);
    setTitle('Untitled Note');
    setContentMd('');
    setThreads([]);
    setOrphanedCount(0);
    setSelectedQuote('');
  };

  const handleSave = async (): Promise<void> => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await coreClient.call('notes.save', {
        noteId: activeNoteId ?? undefined,
        title: title.trim() || 'Untitled Note',
        contentMd,
      });
      setActiveNoteId(saved.noteId);
      setNotes((prev) => {
        const exists = prev.some((n) => n.noteId === saved.noteId);
        if (exists) {
          return prev.map((n) =>
            n.noteId === saved.noteId
              ? { noteId: saved.noteId, title: saved.title, updatedAt: saved.updatedAt }
              : n,
          );
        }
        return [
          { noteId: saved.noteId, title: saved.title, updatedAt: saved.updatedAt },
          ...prev,
        ];
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const captureTextareaSelection = (): string => {
    const el = textareaRef.current;
    if (el && el.selectionStart !== el.selectionEnd) {
      const text = el.value.slice(el.selectionStart, el.selectionEnd).trim();
      if (text) {
        setSelectedQuote(text);
        return text;
      }
    }
    const winSel = window.getSelection()?.toString().trim() ?? '';
    if (winSel) {
      setSelectedQuote(winSel);
    }
    return winSel;
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[230px_minmax(0,1fr)_330px] gap-6 items-start">
      {/* Left Note List */}
      <aside className="apple-card rounded-2xl p-3 space-y-2">
        <div className="flex items-center justify-between px-1.5 py-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-[#6E6E73]">
            Riddled Notes
          </span>
          <button
            type="button"
            onClick={handleNewNote}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0071E3] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#0077ED] cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            <span>New Note</span>
          </button>
        </div>

        {loading ? (
          <div className="p-3 text-xs text-[#6E6E73]">Loading notes...</div>
        ) : notes.length === 0 ? (
          <div className="p-3 text-xs text-[#6E6E73]">
            Start writing on a blank page — your prose is never mutated.
          </div>
        ) : (
          <div className="space-y-1">
            {notes.map((n) => (
              <button
                key={n.noteId}
                type="button"
                onClick={() => void loadNote(n.noteId)}
                className={`w-full flex items-center gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                  n.noteId === activeNoteId
                    ? 'bg-[#0071E3]/10 text-[#0071E3] font-medium'
                    : 'text-[#1D1D1F] hover:bg-black/[0.035]'
                }`}
              >
                <FileText className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{n.title}</span>
              </button>
            ))}
          </div>
        )}
      </aside>

      {/* Center Distraction-Free Markdown Editor */}
      <section className="apple-card rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-3 border-b border-black/[0.06] pb-3">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Note title..."
            aria-label="Note title"
            dir="auto"
            className="flex-1 text-lg font-semibold text-[#1D1D1F] bg-transparent focus:outline-none"
          />

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={captureTextareaSelection}
              className="inline-flex items-center gap-1 rounded-xl border border-black/[0.1] bg-white px-3 py-1.5 text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.03] cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#0071E3]" />
              <span>Explain in Context</span>
            </button>

            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1D1D1F] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-black disabled:opacity-50 cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{saving ? 'Saving...' : savedNotice ? 'Saved' : 'Save'}</span>
            </button>
          </div>
        </div>

        {error && <p className="text-xs text-red-600">{error}</p>}

        <RichStudyTextarea
          ref={textareaRef}
          value={contentMd}
          onChange={setContentMd}
          onMouseUp={captureTextareaSelection}
          placeholder="Write freely in Markdown, LaTeX math ($...$), or any alphabet. Highlight any phrase and click 'Explain in Context' to spawn a margin thread..."
          rows={18}
          ariaLabel="Riddled note content"
        />
      </section>

      {/* Right Persistent Riddled Margin Panel */}
      <aside className="sticky top-20">
        {activeNoteId ? (
          <MarginRail
            coreClient={coreClient}
            targetType="riddled_note"
            targetId={activeNoteId}
            threads={threads}
            orphanedCount={orphanedCount}
            selectedQuote={selectedQuote}
            onCaptureSelection={captureTextareaSelection}
            surroundingContext={contentMd.slice(0, 600)}
            onThreadsChange={(nextThreads, nextOrphaned) => {
              setThreads(nextThreads);
              setOrphanedCount(nextOrphaned);
            }}
          />
        ) : (
          <div className="apple-card rounded-2xl p-5 text-xs text-[#6E6E73] leading-relaxed">
            Save your note once to anchor branching Riddled Margin threads alongside your writing.
          </div>
        )}
      </aside>
    </div>
  );
};
