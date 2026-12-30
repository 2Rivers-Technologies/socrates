import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  FileText,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  CoreRpcParams,
  CoreRpcResult,
  CourseCardSummary,
  QuestionFormat,
} from '@socrates/contracts';
import type { CoreRpcClientLike } from '../lib/core-client';

type AuthoringTab = 'authoring' | 'syllabus';

type PublishResult = CoreRpcResult<'authoring.publishDraft'>;
type ParsedCsvResult = CoreRpcResult<'syllabus.parseCsv'>;
type ImportResult = CoreRpcResult<'syllabus.importToCourse'>;
type PromptTemplateResult = CoreRpcResult<'syllabus.getPromptAndTemplate'>;

interface SourceInput {
  id: string;
  title: string;
  rawText: string;
  kind: 'user_note';
}

interface DraftWorkedExample {
  problem?: string;
  steps?: string[];
  finalAnswer?: string;
  fadedPrompt?: string;
}

interface DraftProposition {
  id?: string;
  kind?: string;
  statement?: string;
  correction?: string | null;
  sourceId?: string;
  locator?: string;
  excerpt?: string;
  matchScore?: number;
  verified?: boolean;
}

interface DraftConcept {
  id?: string;
  slug?: string;
  title?: string;
  summary?: string;
  targetLevel?: number;
  workedExample?: DraftWorkedExample;
  propositions?: DraftProposition[];
}

interface DraftEdge {
  fromConceptId?: string;
  toConceptId?: string;
  relation?: string;
  weight?: number;
}

interface DraftQuestion {
  id?: string;
  conceptId?: string;
  kind?: string;
  interactionType?: string;
  stem?: string;
  options?: string[];
  correctAnswer?: string;
  explanation?: string;
  sourceId?: string;
  sourceLocator?: string;
  sourceExcerpt?: string;
  matchScore?: number;
  verified?: boolean;
}

interface DraftLesson {
  lessonUuid?: string;
  order?: number;
  title?: string;
  relativePath?: string;
  conceptIds?: string[];
}

interface DraftShape {
  draftId?: string;
  courseSlug?: string;
  courseTitle?: string;
  domain?: string;
  defaultQuestionFormat?: string;
  generatedBy?: string;
  concepts?: DraftConcept[];
  edges?: DraftEdge[];
  questions?: DraftQuestion[];
  lessons?: DraftLesson[];
  stats?: {
    totalPropositions?: number;
    verifiedPropositions?: number;
    totalQuestions?: number;
    verifiedQuestions?: number;
    rejectedUnverifiedCount?: number;
    dagCyclesRemoved?: number;
  };
  [key: string]: unknown;
}

export interface CourseAuthoringModalProps {
  coreClient: CoreRpcClientLike;
  courses?: CourseCardSummary[];
  initialSource?: { title: string; text: string } | null;
  initialCourseId?: string;
  onClose: () => void;
  onCourseCreated?: (result?: PublishResult) => void | Promise<void>;
  onCoursesUpdated?: () => void | Promise<void>;
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'course'
  );
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function draftConcepts(draft: DraftShape): DraftConcept[] {
  return Array.isArray(draft.concepts) ? draft.concepts : [];
}

function draftEdges(draft: DraftShape): DraftEdge[] {
  return Array.isArray(draft.edges) ? draft.edges : [];
}

function draftQuestions(draft: DraftShape): DraftQuestion[] {
  return Array.isArray(draft.questions) ? draft.questions : [];
}

function draftLessons(draft: DraftShape): DraftLesson[] {
  return Array.isArray(draft.lessons) ? draft.lessons : [];
}

export const CourseAuthoringModal: React.FC<CourseAuthoringModalProps> = ({
  coreClient,
  courses = [],
  initialSource,
  initialCourseId,
  onClose,
  onCourseCreated,
  onCoursesUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<AuthoringTab>('authoring');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // --- TTM Authoring Studio state ---
  const [courseTitle, setCourseTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [domain, setDomain] = useState(courses[0]?.domain ?? 'Medicine');
  const [defaultQuestionFormat, setDefaultQuestionFormat] =
    useState<QuestionFormat>('mixed');
  const [sources, setSources] = useState<SourceInput[]>(() => [
    initialSource
      ? {
          id: 'source-1',
          title: initialSource.title || 'Pasted Notes',
          rawText: initialSource.text || '',
          kind: 'user_note',
        }
      : { id: 'source-1', title: 'Pasted Notes', rawText: '', kind: 'user_note' },
  ]);
  const [compiling, setCompiling] = useState(false);
  const [draft, setDraft] = useState<DraftShape | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<PublishResult | null>(null);

  // --- Syllabus Import state ---
  const [selectedCourseId, setSelectedCourseId] = useState(
    initialCourseId ?? courses[0]?.id ?? '',
  );
  const [promptData, setPromptData] = useState<PromptTemplateResult | null>(null);
  const [promptLoading, setPromptLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [csvText, setCsvText] = useState('');
  const [parsedCsv, setParsedCsv] = useState<ParsedCsvResult | null>(null);
  const [validatingCsv, setValidatingCsv] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  useEffect(() => {
    if (activeTab !== 'syllabus') return;
    let cancelled = false;
    setPromptLoading(true);
    coreClient
      .call('syllabus.getPromptAndTemplate', {
        ...(courseTitle.trim() ? { courseTitle: courseTitle.trim() } : {}),
      })
      .then((res) => {
        if (!cancelled) setPromptData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setPromptLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, coreClient]);

  const handleTitleChange = (value: string): void => {
    setCourseTitle(value);
    if (!slugTouched) {
      setSlug(slugify(value));
    }
  };

  const updateSource = (index: number, patch: Partial<SourceInput>): void => {
    setSources((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const addSource = (): void => {
    setSources((prev) => [
      ...prev,
      {
        id: `source-${prev.length + 1}`,
        title: `Source ${prev.length + 1}`,
        rawText: '',
        kind: 'user_note',
      },
    ]);
  };

  const removeSource = (index: number): void => {
    setSources((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  const handleCompileDraft = async (): Promise<void> => {
    setErrorMsg(null);
    setStatusMsg(null);
    setPublishResult(null);
    if (!courseTitle.trim()) {
      setErrorMsg('Course title is required.');
      return;
    }
    const finalSlug = (slug.trim() || slugify(courseTitle)).slice(0, 64);
    const validSources = sources
      .filter((s) => s.rawText.trim().length > 0)
      .map((s, i) => ({
        title: s.title.trim() || `Source ${i + 1}`,
        rawText: s.rawText,
        kind: 'user_note' as const,
      }));
    if (validSources.length === 0) {
      setErrorMsg('Add at least one source with notes or pasted text.');
      return;
    }
    setCompiling(true);
    try {
      const res = await coreClient.call('authoring.compileDraft', {
        courseSlug: finalSlug,
        courseTitle: courseTitle.trim(),
        domain: domain.trim() || 'General',
        defaultQuestionFormat,
        sources: validSources,
      });
      setDraft(res as DraftShape);
      setSlug(finalSlug);
      setStatusMsg('Structured course draft compiled. Review and edit below before publishing.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCompiling(false);
    }
  };

  const updateConcept = (index: number, patch: Partial<DraftConcept>): void => {
    setDraft((prev) => {
      if (!prev) return prev;
      const concepts = draftConcepts(prev).map((c, i) =>
        i === index ? { ...c, ...patch } : c,
      );
      return { ...prev, concepts };
    });
  };

  const updatePropositionStatement = (
    conceptIndex: number,
    propIndex: number,
    statement: string,
  ): void => {
    setDraft((prev) => {
      if (!prev) return prev;
      const concepts = draftConcepts(prev).map((c, i) => {
        if (i !== conceptIndex) return c;
        const propositions = (c.propositions ?? []).map((p, j) =>
          j === propIndex ? { ...p, statement } : p,
        );
        return { ...c, propositions };
      });
      return { ...prev, concepts };
    });
  };

  const handlePublishDraft = async (): Promise<void> => {
    if (!draft) return;
    setPublishing(true);
    setErrorMsg(null);
    try {
      const res = await coreClient.call('authoring.publishDraft', {
        draft: draft as unknown as CoreRpcParams<'authoring.publishDraft'>['draft'],
      });
      setPublishResult(res);
      setStatusMsg(
        `Published "${courseTitle.trim() || asString(draft.courseTitle, 'Course')}" — ${res.importedConcepts} concepts, ${res.importedQuestions} questions, ${res.importedLessons} lessons.`,
      );
      await onCourseCreated?.(res);
      await onCoursesUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishing(false);
    }
  };

  const handleCopyPrompt = async (): Promise<void> => {
    const text = promptData?.copyablePrompt ?? '';
    setCopied(true);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard permission may be unavailable in some environments; feedback still shows.
    }
  };

  const handleValidateCsv = async (): Promise<void> => {
    if (!csvText.trim()) {
      setErrorMsg('Paste a syllabus CSV first.');
      return;
    }
    setErrorMsg(null);
    setImportResult(null);
    setValidatingCsv(true);
    try {
      const res = await coreClient.call('syllabus.parseCsv', { csvText });
      setParsedCsv(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setValidatingCsv(false);
    }
  };

  const handleImportSyllabus = async (): Promise<void> => {
    if (!selectedCourseId) {
      setErrorMsg('Select a target course before importing.');
      return;
    }
    if (!csvText.trim()) {
      setErrorMsg('Paste a syllabus CSV first.');
      return;
    }
    setErrorMsg(null);
    setImportingCsv(true);
    try {
      const res = await coreClient.call('syllabus.importToCourse', {
        courseId: selectedCourseId,
        csvText,
      });
      setImportResult(res);
      setStatusMsg(`Imported ${res.entries.length} syllabus entries into ${res.sourceTitle}.`);
      await onCoursesUpdated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setImportingCsv(false);
    }
  };

  const conceptTitleById = new Map<string, string>();
  if (draft) {
    for (const concept of draftConcepts(draft)) {
      if (concept.id) {
        conceptTitleById.set(concept.id, concept.title || concept.id);
      }
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/30 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Course Authoring Studio"
        className="apple-card rounded-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden shadow-2xl flex flex-col"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-black/[0.06] px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-[#1D1D1F]">
              Course Authoring Studio
            </h2>
            <p className="text-[11px] text-[#6E6E73]">
              TTM structured course builder + syllabus CSV importer
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-[#6E6E73] hover:bg-black/[0.05] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 2-Tab Strip */}
        <div className="flex flex-wrap items-center gap-1 border-b border-black/[0.06] bg-[#FBFBFD] px-6 py-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('authoring');
              setErrorMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'authoring'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <Wand2 className="h-3.5 w-3.5" />
            <span>TTM Course Authoring Studio</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('syllabus');
              setErrorMsg(null);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
              activeTab === 'syllabus'
                ? 'bg-[#1D1D1F] text-white'
                : 'text-[#6E6E73] hover:bg-black/[0.05]'
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            <span>Syllabus / Schedule Import</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700"
            >
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div
              role="status"
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800"
            >
              {statusMsg}
            </div>
          )}

          {activeTab === 'authoring' ? (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="authoring-course-title"
                    className="block text-[11px] font-medium text-[#6E6E73]"
                  >
                    Course Title
                  </label>
                  <input
                    id="authoring-course-title"
                    aria-label="Course Title"
                    value={courseTitle}
                    onChange={(e) => handleTitleChange(e.target.value)}
                    placeholder="e.g. Cardiac Physiology Foundations"
                    className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="authoring-course-slug"
                    className="block text-[11px] font-medium text-[#6E6E73]"
                  >
                    Slug
                  </label>
                  <input
                    id="authoring-course-slug"
                    aria-label="Course Slug"
                    value={slug}
                    onChange={(e) => {
                      setSlugTouched(true);
                      setSlug(e.target.value);
                    }}
                    placeholder="cardiac-physiology-foundations"
                    className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor="authoring-domain"
                    className="block text-[11px] font-medium text-[#6E6E73]"
                  >
                    Domain
                  </label>
                  <input
                    id="authoring-domain"
                    aria-label="Domain"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="Medicine"
                    className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="authoring-question-format"
                    className="block text-[11px] font-medium text-[#6E6E73]"
                  >
                    Default Question Format
                  </label>
                  <select
                    id="authoring-question-format"
                    aria-label="Default Question Format"
                    value={defaultQuestionFormat}
                    onChange={(e) =>
                      setDefaultQuestionFormat(e.target.value as QuestionFormat)
                    }
                    className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
                  >
                    <option value="mixed">mixed</option>
                    <option value="mcq_primary">mcq_primary (MIR)</option>
                  </select>
                </div>
              </div>

              {/* Source materials */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">Source Materials</h3>
                  <button
                    type="button"
                    onClick={addSource}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/[0.1] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#424245] hover:bg-black/[0.03] cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Another Source</span>
                  </button>
                </div>
                {sources.map((source, index) => (
                  <div
                    key={source.id}
                    className="rounded-xl border border-black/[0.07] bg-black/[0.015] p-3 space-y-2"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        aria-label={`Source ${index + 1} Title`}
                        value={source.title}
                        onChange={(e) => updateSource(index, { title: e.target.value })}
                        placeholder={`Source ${index + 1} title`}
                        className="flex-1 rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-xs"
                      />
                      {sources.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeSource(index)}
                          aria-label={`Remove source ${index + 1}`}
                          className="rounded-lg p-1.5 text-[#6E6E73] hover:bg-red-50 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <textarea
                      aria-label={`Source ${index + 1} Text`}
                      value={source.rawText}
                      onChange={(e) => updateSource(index, { rawText: e.target.value })}
                      rows={4}
                      placeholder="Paste notes, textbook excerpts, or an outline..."
                      className="w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
                    />
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCompileDraft()}
                  disabled={compiling}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    {compiling ? 'Compiling Draft…' : 'Compile Structured Course Draft'}
                  </span>
                </button>
                <span className="text-[11px] text-[#6E6E73]">
                  Works deterministically offline too.
                </span>
              </div>

              {draft && (
                <div data-testid="draft-review-panel" className="space-y-4 border-t border-black/[0.07] pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold">Draft Review &amp; Edit</h3>
                      <p className="text-[11px] text-[#6E6E73]">
                        {asString(draft.generatedBy, 'deterministic_ttm')} ·{' '}
                        {draftConcepts(draft).length} concepts · {draftQuestions(draft).length}{' '}
                        questions
                      </p>
                    </div>
                    {draft.stats && (
                      <div className="flex flex-wrap gap-1.5 text-[10px]">
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700">
                          {draft.stats.verifiedPropositions ?? 0}/
                          {draft.stats.totalPropositions ?? 0} propositions verified
                        </span>
                        <span className="rounded-full bg-black/[0.05] px-2 py-0.5 font-medium text-[#424245]">
                          {draft.stats.verifiedQuestions ?? 0}/
                          {draft.stats.totalQuestions ?? 0} questions verified
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Concepts */}
                  <div className="space-y-3">
                    {draftConcepts(draft).map((concept, conceptIndex) => (
                      <div
                        key={concept.id ?? conceptIndex}
                        data-testid={`draft-concept-${conceptIndex}`}
                        className="rounded-xl border border-black/[0.08] bg-white p-4 space-y-3"
                      >
                        <div className="space-y-1">
                          <h4 className="text-sm font-semibold text-[#1D1D1F]">
                            {concept.title || `Concept ${conceptIndex + 1}`}
                          </h4>
                          {concept.summary && (
                            <p className="text-[11px] text-[#6E6E73]">{concept.summary}</p>
                          )}
                          <div>
                            <label
                              htmlFor={`concept-title-${conceptIndex}`}
                              className="block text-[10px] font-medium uppercase tracking-wide text-[#6E6E73]"
                            >
                              Concept {conceptIndex + 1} Title
                            </label>
                            <input
                              id={`concept-title-${conceptIndex}`}
                              aria-label={`Concept ${conceptIndex + 1} Title`}
                              value={concept.title ?? ''}
                              onChange={(e) =>
                                updateConcept(conceptIndex, { title: e.target.value })
                              }
                              className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-1.5 text-xs"
                            />
                          </div>
                        </div>

                        {concept.workedExample && (
                          <div className="rounded-lg bg-black/[0.025] p-3 space-y-1.5 text-[11px]">
                            <div className="font-semibold text-[#1D1D1F]">
                              Worked Example: {concept.workedExample.problem}
                            </div>
                            {Array.isArray(concept.workedExample.steps) &&
                              concept.workedExample.steps.length > 0 && (
                                <ol className="list-decimal pl-4 space-y-0.5 text-[#424245]">
                                  {concept.workedExample.steps.map((step, stepIdx) => (
                                    <li key={`${stepIdx}-${step}`}>{step}</li>
                                  ))}
                                </ol>
                              )}
                            {concept.workedExample.finalAnswer && (
                              <div className="text-[#1D1D1F]">
                                Final answer: {concept.workedExample.finalAnswer}
                              </div>
                            )}
                            {concept.workedExample.fadedPrompt && (
                              <div className="text-[#6E6E73]">
                                Faded prompt: {concept.workedExample.fadedPrompt}
                              </div>
                            )}
                          </div>
                        )}

                        {(concept.propositions ?? []).length > 0 && (
                          <div className="space-y-2">
                            <div className="text-[10px] font-medium uppercase tracking-wide text-[#6E6E73]">
                              Verified Propositions
                            </div>
                            {(concept.propositions ?? []).map((prop, propIndex) => {
                              const score =
                                typeof prop.matchScore === 'number'
                                  ? `${Math.round(prop.matchScore * 100)}% (${prop.matchScore.toFixed(2)})`
                                  : '—';
                              return (
                                <div
                                  key={prop.id ?? propIndex}
                                  className="rounded-lg border border-black/[0.06] p-2.5 space-y-1.5"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs text-[#1D1D1F]">
                                      {prop.statement}
                                    </span>
                                    <span
                                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                        prop.verified
                                          ? 'bg-emerald-50 text-emerald-700'
                                          : 'bg-amber-50 text-amber-800'
                                      }`}
                                    >
                                      {prop.verified ? 'Verified' : 'Unverified'}
                                    </span>
                                    <span className="rounded-full bg-black/[0.05] px-1.5 py-0.5 text-[10px] text-[#424245]">
                                      Grounding {score}
                                    </span>
                                  </div>
                                  <textarea
                                    aria-label={`Proposition ${conceptIndex + 1}.${propIndex + 1} Statement`}
                                    value={prop.statement ?? ''}
                                    onChange={(e) =>
                                      updatePropositionStatement(
                                        conceptIndex,
                                        propIndex,
                                        e.target.value,
                                      )
                                    }
                                    rows={2}
                                    className="w-full rounded-lg border border-black/[0.12] bg-white px-2.5 py-1.5 text-[11px]"
                                  />
                                  {(prop.locator || prop.excerpt) && (
                                    <div className="text-[10px] text-[#6E6E73]">
                                      {prop.locator ? `${prop.locator}: ` : ''}
                                      {prop.excerpt}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Prerequisite DAG edges */}
                  {draftEdges(draft).length > 0 && (
                    <div className="rounded-xl border border-black/[0.08] bg-white p-4 space-y-2">
                      <h3 className="text-sm font-semibold">Prerequisite DAG</h3>
                      <ul className="space-y-1 text-[11px] text-[#424245]">
                        {draftEdges(draft).map((edge, idx) => {
                          const fromId = edge.fromConceptId ?? '';
                          const toId = edge.toConceptId ?? '';
                          const fromLabel = conceptTitleById.get(fromId) ?? fromId;
                          const toLabel = conceptTitleById.get(toId) ?? toId;
                          return (
                            <li key={`${fromId}-${toId}-${idx}`} className="flex items-center gap-1.5">
                              <span className="font-medium text-[#1D1D1F]">{fromLabel}</span>
                              <span>→</span>
                              <span className="font-medium text-[#1D1D1F]">{toLabel}</span>
                              <span className="rounded bg-black/[0.05] px-1.5 py-0.5 text-[10px]">
                                {edge.relation ?? 'requires'}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {/* Cited MCQs */}
                  {draftQuestions(draft).length > 0 && (
                    <div className="rounded-xl border border-black/[0.08] bg-white p-4 space-y-3">
                      <h3 className="text-sm font-semibold">Cited MCQs</h3>
                      <div className="space-y-2.5">
                        {draftQuestions(draft).map((question, idx) => (
                          <div
                            key={question.id ?? idx}
                            className="rounded-lg border border-black/[0.06] p-3 space-y-1.5 text-[11px]"
                          >
                            <div className="font-medium text-[#1D1D1F]">
                              {question.stem}
                            </div>
                            {Array.isArray(question.options) && question.options.length > 0 && (
                              <ul className="space-y-0.5 text-[#424245]">
                                {question.options.map((opt) => (
                                  <li
                                    key={opt}
                                    className={
                                      opt === question.correctAnswer
                                        ? 'font-medium text-emerald-700'
                                        : ''
                                    }
                                  >
                                    {opt === question.correctAnswer ? '✓ ' : '· '}
                                    {opt}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {question.explanation && (
                              <div className="text-[#6E6E73]">{question.explanation}</div>
                            )}
                            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                              {question.kind && (
                                <span className="rounded-full bg-black/[0.05] px-1.5 py-0.5">
                                  {question.kind}
                                </span>
                              )}
                              {typeof question.matchScore === 'number' && (
                                <span className="rounded-full bg-black/[0.05] px-1.5 py-0.5">
                                  Grounding {Math.round(question.matchScore * 100)}%
                                </span>
                              )}
                              {question.sourceLocator && (
                                <span className="text-[#6E6E73]">
                                  {question.sourceLocator}
                                </span>
                              )}
                            </div>
                            {question.sourceExcerpt && (
                              <div className="text-[10px] italic text-[#6E6E73]">
                                “{question.sourceExcerpt}”
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {draftLessons(draft).length > 0 && (
                    <div className="rounded-xl border border-black/[0.08] bg-white p-4 space-y-2">
                      <h3 className="text-sm font-semibold">
                        Lessons ({draftLessons(draft).length})
                      </h3>
                      <ul className="space-y-1 text-[11px] text-[#424245]">
                        {draftLessons(draft).map((lesson, idx) => (
                          <li key={lesson.lessonUuid ?? idx}>
                            {lesson.order ?? idx + 1}. {lesson.title}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handlePublishDraft()}
                      disabled={publishing}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#1D1D1F] px-4 py-2.5 text-xs font-semibold text-white hover:bg-black disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>
                        {publishing ? 'Publishing…' : 'Approve & Publish Course'}
                      </span>
                    </button>
                    {publishResult && (
                      <span className="text-[11px] text-emerald-700">
                        Installed as {publishResult.slug} (v{publishResult.contentVersion})
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-5">
              <div>
                <label
                  htmlFor="syllabus-target-course"
                  className="block text-[11px] font-medium text-[#6E6E73]"
                >
                  Target Course
                </label>
                <select
                  id="syllabus-target-course"
                  aria-label="Target Course"
                  value={selectedCourseId}
                  onChange={(e) => setSelectedCourseId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-black/[0.12] bg-white px-3 py-2 text-xs"
                >
                  {courses.length === 0 && (
                    <option value="">No courses available</option>
                  )}
                  {courses.map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">1-Click Copyable Prompt</h3>
                  <button
                    type="button"
                    onClick={() => void handleCopyPrompt()}
                    disabled={!promptData}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        <span>Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy Prompt for Browser AI</span>
                      </>
                    )}
                  </button>
                </div>
                {promptLoading ? (
                  <div className="text-xs text-[#6E6E73]">Loading prompt…</div>
                ) : (
                  <pre
                    data-testid="syllabus-prompt"
                    className="max-h-52 overflow-auto whitespace-pre-wrap rounded-xl border border-black/[0.08] bg-black/[0.025] p-3 text-[11px] text-[#424245]"
                  >
                    {promptData?.copyablePrompt ?? 'Prompt unavailable.'}
                  </pre>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Syllabus CSV</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCsvText(promptData?.csvTemplate ?? '')}
                      disabled={!promptData}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.1] bg-white px-3 py-1.5 text-[11px] font-medium text-[#424245] hover:bg-black/[0.03] disabled:opacity-50 cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      <span>Load CSV Template</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleValidateCsv()}
                      disabled={validatingCsv || !csvText.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D1D1F] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-black disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>{validatingCsv ? 'Validating…' : 'Validate CSV'}</span>
                    </button>
                  </div>
                </div>
                <textarea
                  aria-label="Syllabus CSV"
                  value={csvText}
                  onChange={(e) => {
                    setCsvText(e.target.value);
                    setParsedCsv(null);
                    setImportResult(null);
                  }}
                  rows={7}
                  placeholder="Paste syllabus CSV here..."
                  className="w-full rounded-xl border border-black/[0.12] bg-white px-3 py-2 text-[11px] font-mono"
                />
              </div>

              {parsedCsv && (
                <div
                  data-testid="csv-validation-preview"
                  className="rounded-xl border border-black/[0.08] bg-white p-4 space-y-3"
                >
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
                    <div className="rounded-lg bg-black/[0.025] px-3 py-2">
                      <div className="text-[#6E6E73]">Parsed rows</div>
                      <div className="text-sm font-semibold">{parsedCsv.entries.length}</div>
                    </div>
                    <div className="rounded-lg bg-black/[0.025] px-3 py-2">
                      <div className="text-[#6E6E73]">Total Study Hours</div>
                      <div className="text-sm font-semibold">{parsedCsv.totalHours}</div>
                    </div>
                    <div className="rounded-lg bg-black/[0.025] px-3 py-2">
                      <div className="text-[#6E6E73]">Total Exam Weight</div>
                      <div className="text-sm font-semibold">{parsedCsv.totalExamWeight}</div>
                    </div>
                    <div className="rounded-lg bg-black/[0.025] px-3 py-2">
                      <div className="text-[#6E6E73]">Detected Exam Date</div>
                      <div className="text-sm font-semibold">
                        {parsedCsv.detectedExamDate ?? 'none'}
                      </div>
                    </div>
                  </div>

                  {parsedCsv.errors.length > 0 && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 space-y-1">
                      {parsedCsv.errors.map((err, idx) => (
                        <div key={`${err.line}-${idx}`} className="text-[11px] text-amber-900">
                          Line {err.line}: {err.message}
                        </div>
                      ))}
                    </div>
                  )}

                  {parsedCsv.entries.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-[11px]">
                        <thead className="text-[#6E6E73]">
                          <tr>
                            <th className="py-1.5 pr-2 font-medium">Week</th>
                            <th className="py-1.5 pr-2 font-medium">Date</th>
                            <th className="py-1.5 pr-2 font-medium">Topic</th>
                            <th className="py-1.5 pr-2 font-medium">Subtopics</th>
                            <th className="py-1.5 pr-2 font-medium">Hours</th>
                            <th className="py-1.5 pr-2 font-medium">Exam Weight</th>
                            <th className="py-1.5 font-medium">Reading</th>
                          </tr>
                        </thead>
                        <tbody>
                          {parsedCsv.entries.map((entry, idx) => (
                            <tr key={`${entry.week}-${idx}`} className="border-t border-black/[0.05]">
                              <td className="py-1.5 pr-2">{entry.week}</td>
                              <td className="py-1.5 pr-2">{entry.date ?? '—'}</td>
                              <td className="py-1.5 pr-2 font-medium text-[#1D1D1F]">
                                {entry.topic}
                              </td>
                              <td className="py-1.5 pr-2">{entry.subtopics.join(', ')}</td>
                              <td className="py-1.5 pr-2">{entry.hoursEstimate}</td>
                              <td className="py-1.5 pr-2">{entry.examWeight}</td>
                              <td className="py-1.5">{entry.readingRef ?? '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleImportSyllabus()}
                      disabled={importingCsv || !selectedCourseId}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#0071E3] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0077ED] disabled:opacity-50 cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>{importingCsv ? 'Importing…' : 'Import into Course'}</span>
                    </button>
                    {importResult && (
                      <span className="text-[11px] text-emerald-700">
                        Imported {importResult.entries.length} entries ·{' '}
                        {importResult.totalHours}h · exam date{' '}
                        {importResult.examDate ?? importResult.detectedExamDate ?? 'none'}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CourseAuthoringModal;
