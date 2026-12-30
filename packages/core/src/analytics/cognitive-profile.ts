import fs from 'node:fs';
import path from 'node:path';
import type { LearningPatternsReport } from './learning-patterns.js';

export type PsychometricIndexKey = 'fsiq' | 'vci' | 'fri' | 'pri' | 'vsi' | 'wmi' | 'psi';

export interface PsychometricIndices {
  fsiq?: number;
  vci?: number;
  fri?: number;
  pri?: number;
  vsi?: number;
  wmi?: number;
  psi?: number;
}

export interface CognitiveProfileDocument {
  schemaVersion: 1;
  sourceInstrument: string;
  evaluatedAt?: string;
  importedAt: string;
  indices: PsychometricIndices;
  subtests: Record<string, number>;
  asymmetries: string[];
  clinicalNotes?: string;
  ignoredVarkWarning: boolean;
}

export type WorkedExampleStepGranularity = 'fine' | 'standard' | 'compact';
export type EntryModalityRamp =
  | 'concrete_visual_first'
  | 'verbal_definition_first'
  | 'dual_coding_balanced';

export interface AdaptiveLearningProfile {
  priorWeight: number;
  observedWeight: number;
  observedReviews: number;
  maxNovelElementsPerChunk: number;
  workedExampleStepGranularity: WorkedExampleStepGranularity;
  hintDelaySeconds: number;
  suppressSpeedPenalties: boolean;
  entryModalityRamp: EntryModalityRamp;
  rationale: string[];
  varkRejected: true;
}

export class InvalidPsychometricIndexError extends Error {
  readonly code = 'INVALID_PSYCHOMETRIC_INDEX';
  readonly index: string;
  readonly value: unknown;

  constructor(index: string, value: unknown, message?: string) {
    super(
      message ??
        `INVALID_PSYCHOMETRIC_INDEX: ${index} must be a finite number between 40 and 165 (got ${String(value)})`,
    );
    this.name = 'InvalidPsychometricIndexError';
    this.index = index;
    this.value = value;
  }
}

const INDEX_KEYS: PsychometricIndexKey[] = ['fsiq', 'vci', 'fri', 'pri', 'vsi', 'wmi', 'psi'];

const INDEX_LABELS: Record<PsychometricIndexKey, string> = {
  fsiq: 'Full Scale IQ (FSIQ)',
  vci: 'Verbal Comprehension Index (VCI)',
  fri: 'Fluid Reasoning Index (FRI)',
  pri: 'Perceptual Reasoning Index (PRI)',
  vsi: 'Visual Spatial Index (VSI)',
  wmi: 'Working Memory Index (WMI)',
  psi: 'Processing Speed Index (PSI)',
};

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const KEY_ALIASES: Record<PsychometricIndexKey, string[]> = {
  fsiq: [
    'fsiq',
    'fullscaleiq',
    'fullscaleiqfsiq',
    'fullscale',
    'fullscaleintelligence',
    'iq',
  ],
  vci: [
    'vci',
    'verbalcomprehension',
    'verbalcomprehensionindex',
    'verbalcomprehensionquotient',
  ],
  fri: [
    'fri',
    'fluidreasoning',
    'fluidreasoningindex',
    'fluidreasoningquotient',
  ],
  pri: [
    'pri',
    'perceptualreasoning',
    'perceptualreasoningindex',
    'perceptualreasoningquotient',
  ],
  vsi: [
    'vsi',
    'visualspatial',
    'visualspatialindex',
    'visualspatialreasoning',
    'visualspatialquotient',
  ],
  wmi: [
    'wmi',
    'workingmemory',
    'workingmemoryindex',
    'workingmemoryquotient',
  ],
  psi: [
    'psi',
    'processingspeed',
    'processingspeedindex',
    'processingspeedquotient',
  ],
};

const INDEX_KEY_LOOKUP = new Map<string, PsychometricIndexKey>();
for (const key of INDEX_KEYS) {
  for (const alias of KEY_ALIASES[key]) {
    INDEX_KEY_LOOKUP.set(alias, key);
  }
}

const RAW_INDEX_PATTERNS: Record<PsychometricIndexKey, string[]> = {
  fsiq: [
    'FSIQ',
    'Full[\\s-]*Scale\\s+IQ',
    'Full[\\s-]*Scale\\s+Intelligence',
  ],
  vci: [
    'VCI',
    'Verbal\\s+Comprehension(?:\\s+Index)?',
  ],
  fri: [
    'FRI',
    'Fluid\\s+Reasoning(?:\\s+Index)?',
  ],
  pri: [
    'PRI',
    'Perceptual\\s+Reasoning(?:\\s+Index)?',
  ],
  vsi: [
    'VSI',
    'Visual[\\s-]*Spatial(?:\\s+Index)?',
  ],
  wmi: [
    'WMI',
    'Working\\s+Memory(?:\\s+Index)?',
  ],
  psi: [
    'PSI',
    'Processing\\s+Speed(?:\\s+Index)?',
  ],
};

const SUBTEST_NAMES: string[] = [
  'Digit Span',
  'Matrix Reasoning',
  'Similarities',
  'Coding',
  'Symbol Search',
  'Block Design',
  'Vocabulary',
  'Information',
  'Comprehension',
  'Visual Puzzles',
  'Figure Weights',
  'Arithmetic',
  'Letter-Number Sequencing',
  'Picture Concepts',
  'Cancellation',
  'Object Assembly',
  'Picture Completion',
  'Word Reasoning',
  'Receptive Vocabulary',
  'Naming Speed Literacy',
  'Naming Speed Quantity',
  'Symbol Translation',
  'Story Recall',
  'Verbal Learning',
  'Design Memory',
  'Spatial Span',
];

function assertValidIndexScore(index: string, value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 40 || numeric > 165) {
    throw new InvalidPsychometricIndexError(index, value);
  }
  return Math.round(numeric);
}

export function validatePsychometricIndices(input: unknown): PsychometricIndices {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidPsychometricIndexError('indices', input, 'INVALID_PSYCHOMETRIC_INDEX: indices must be an object');
  }
  const result: PsychometricIndices = {};
  for (const [rawKey, rawValue] of Object.entries(input as Record<string, unknown>)) {
    if (rawValue === null || rawValue === undefined || rawValue === '') continue;
    const key = INDEX_KEY_LOOKUP.get(normalizeKey(rawKey));
    if (!key) continue;
    result[key] = assertValidIndexScore(key, rawValue);
  }
  return result;
}

const VARK_REGEXES: RegExp[] = [
  /\bvark\b/gi,
  /\bvisual\s+learner\b/gi,
  /\bauditory\s+learner\b/gi,
  /\bread(?:ing)?[\s/-]*writ(?:ing)?\s+learner\b/gi,
  /\bkinesthetic(?:\s+learner)?\b/gi,
  /\blearning\s+styles?\b/gi,
  /\b(?:visual|auditory|kinesthetic|read[\s/-]*write)\s+learning\s+style\b/gi,
];

function containsVarkLabel(text: string): boolean {
  for (const regex of VARK_REGEXES) {
    regex.lastIndex = 0;
    if (regex.test(text)) {
      regex.lastIndex = 0;
      return true;
    }
  }
  return false;
}

function sanitizeVarkText(text: string): string {
  let out = text;
  for (const regex of VARK_REGEXES) {
    regex.lastIndex = 0;
    out = out.replace(regex, ' ');
  }
  return out
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])\s*[,;:]+/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/^[\s,;:.!?-]+/, '')
    .trim();
}

function scanForVark(input: unknown): boolean {
  if (typeof input === 'string') return containsVarkLabel(input);
  if (Array.isArray(input)) return input.some((item) => scanForVark(item));
  if (input && typeof input === 'object') {
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      const normalizedKey = normalizeKey(key);
      if (normalizedKey === 'vark' || normalizedKey.includes('learningstyle')) {
        return true;
      }
      if (normalizedKey === 'ignoredvarkwarning') continue;
      if (scanForVark(value)) return true;
    }
  }
  return false;
}

function extractScoreFromText(text: string, index: PsychometricIndexKey): number | undefined {
  for (const labelPattern of RAW_INDEX_PATTERNS[index]) {
    const regex = new RegExp(
      `(?:^|[^A-Za-z0-9])(${labelPattern})(?:\\s*\\([A-Z]{2,6}\\))?\\s*(?:(?:index|score)\\s*)?(?:[:=]|is|of|-|–|—)?\\s*(\\d{2,3})\\b`,
      'i',
    );
    const match = regex.exec(text);
    if (!match) continue;
    const value = Number(match[2]);
    if (Number.isFinite(value)) {
      return assertValidIndexScore(index, value);
    }
  }
  return undefined;
}

function extractSubtestsFromText(text: string): Record<string, number> {
  const subtests: Record<string, number> = {};
  for (const name of SUBTEST_NAMES) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\?[\s-]+/g, '[\\s-]+');
    const regex = new RegExp(
      `(?:^|[^A-Za-z0-9])${escaped}\\b\\s*(?:\\([^)]*\\))?\\s*(?:[:=]|is|of)?\\s*(\\d{1,3})\\b`,
      'i',
    );
    const match = regex.exec(text);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 200) {
      subtests[name] = value;
    }
  }
  return subtests;
}

function parseSubtestsFromObject(raw: unknown): Record<string, number> {
  const result: Record<string, number> = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const numeric = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(numeric) && numeric >= 0 && numeric <= 200) {
      result[name] = numeric;
    }
  }
  return result;
}

function extractObjectValues(
  obj: Record<string, unknown>,
): { indicesSource: Record<string, unknown>; subtests: Record<string, number> } {
  const indicesSource: Record<string, unknown> = {};
  const nestedSub = obj.subtests ?? obj.subTests ?? obj.subtest_scores;
  const subtests = parseSubtestsFromObject(nestedSub);

  const nestedIndices =
    obj.indices ?? obj.psychometricIndices ?? obj.psychometric_indices;
  if (nestedIndices && typeof nestedIndices === 'object' && !Array.isArray(nestedIndices)) {
    Object.assign(indicesSource, nestedIndices as Record<string, unknown>);
  }

  for (const [key, value] of Object.entries(obj)) {
    const normalized = normalizeKey(key);
    if (INDEX_KEY_LOOKUP.has(normalized)) {
      indicesSource[key] = value;
      continue;
    }
    // Accept flat subtest keys such as "digit_span": 9
    if (
      value !== null &&
      typeof value !== 'object' &&
      SUBTEST_NAMES.some((name) => normalizeKey(name) === normalized)
    ) {
      const canonical = SUBTEST_NAMES.find((name) => normalizeKey(name) === normalized)!;
      const numeric = typeof value === 'number' ? value : Number(value);
      if (Number.isFinite(numeric) && numeric >= 0 && numeric <= 200) {
        subtests[canonical] = numeric;
      }
    }
  }
  return { indicesSource, subtests };
}

function detectInstrument(text: string, obj?: Record<string, unknown>): string {
  if (obj) {
    for (const key of ['sourceInstrument', 'source_instrument', 'instrument', 'testName', 'test_name']) {
      const value = obj[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  const match = text.match(
    /\b(WAIS-V|WAIS-IV|WAIS-III|WISC-V|WISC-IV|WPPSI-IV|NEPSY-II|Stanford-Binet(?:\s+V)?|neuropsych(?:ological)?\s+evaluation)\b/i,
  );
  if (match) {
    return match[1]!
      .replace(/neuropsych(?:ological)?\s+evaluation/i, 'Neuropsychological Evaluation')
      .toUpperCase();
  }
  return 'unknown';
}

function detectEvaluatedAt(text: string, obj?: Record<string, unknown>): string | undefined {
  if (obj) {
    for (const key of ['evaluatedAt', 'evaluated_at', 'evaluationDate', 'evaluation_date', 'assessmentDate', 'testDate', 'date']) {
      const value = obj[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        return value.trim();
      }
    }
  }
  const evaluatedOn = text.match(
    /(?:evaluated|assessed|tested)\s+(?:on|date)?\s*[:=-]?\s*([^\n;|]+)/i,
  );
  if (evaluatedOn) return evaluatedOn[1]!.trim();
  const labeled = text.match(
    /(?:evaluat(?:ed|ion)|assessment|testing|test)\s+date\s*[:=-]\s*([^\n;|]+)/i,
  );
  if (labeled) return labeled[1]!.trim();
  return undefined;
}

function computeAsymmetries(indices: PsychometricIndices): string[] {
  const asymmetries: string[] = [];

  const reasoning = indices.fri ?? indices.pri;
  if (reasoning !== undefined && indices.vci !== undefined) {
    const diff = reasoning - indices.vci;
    if (Math.abs(diff) >= 12) {
      const reasoningName = indices.fri !== undefined ? 'FRI' : 'PRI';
      asymmetries.push(
        `${reasoningName} ${reasoning} vs VCI ${indices.vci}: ${Math.abs(diff)}-point ${diff > 0 ? 'reasoning > verbal' : 'verbal > reasoning'} asymmetry (>= 12 points).`,
      );
    }
  }

  const baselineScores = [indices.fsiq, indices.vci, indices.fri, indices.pri].filter(
    (value): value is number => value !== undefined,
  );
  if (indices.wmi !== undefined && baselineScores.length > 0) {
    const reference = indices.fsiq ?? Math.max(...baselineScores);
    const diff = reference - indices.wmi;
    if (Math.abs(diff) >= 12) {
      asymmetries.push(
        `Working Memory Index (WMI) ${indices.wmi} ${diff > 0 ? 'lags' : 'exceeds'} general/verbal reasoning ${reference} by ${Math.abs(diff)} points (>= 12 points).`,
      );
    }
  }
  if (indices.psi !== undefined && baselineScores.length > 0) {
    const reference = indices.fsiq ?? Math.max(...baselineScores);
    const diff = reference - indices.psi;
    if (Math.abs(diff) >= 12) {
      asymmetries.push(
        `Processing Speed Index (PSI) ${indices.psi} ${diff > 0 ? 'lags' : 'exceeds'} general/verbal reasoning ${reference} by ${Math.abs(diff)} points (>= 12 points).`,
      );
    }
  }
  if (indices.vsi !== undefined && indices.vci !== undefined) {
    const diff = indices.vsi - indices.vci;
    if (Math.abs(diff) >= 12) {
      asymmetries.push(
        `Visual Spatial Index (VSI) ${indices.vsi} vs VCI ${indices.vci}: ${Math.abs(diff)}-point asymmetry (>= 12 points).`,
      );
    }
  }
  return asymmetries;
}

export function parsePsychiatricIqReport(
  input: string | Record<string, unknown>,
): CognitiveProfileDocument {
  const importedAtFallback = new Date().toISOString();
  let obj: Record<string, unknown> | null = null;
  let rawText = '';

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          obj = parsed as Record<string, unknown>;
        }
      } catch {
        obj = null;
      }
    }
    rawText = input;
  } else if (input && typeof input === 'object') {
    obj = input;
    rawText = JSON.stringify(input);
  } else {
    rawText = String(input ?? '');
  }

  const ignoredVarkWarning = scanForVark(input);

  let indices: PsychometricIndices = {};
  let subtests: Record<string, number> = {};

  if (obj) {
    const extracted = extractObjectValues(obj);
    const nestedIndices = validatePsychometricIndices(extracted.indicesSource);
    indices = nestedIndices;
    subtests = extracted.subtests;

    // Also fill any missing indices/subtests found in free-text notes within object
    const notesTextCandidates = [
      obj.clinicalNotes,
      obj.clinical_notes,
      obj.notes,
      obj.rawText,
      obj.raw_text,
      obj.reportText,
      obj.report_text,
      obj.text,
    ].filter((value): value is string => typeof value === 'string');

    if (notesTextCandidates.length > 0) {
      const combined = notesTextCandidates.join('\n');
      for (const key of INDEX_KEYS) {
        if (indices[key] === undefined) {
          const value = extractScoreFromText(combined, key);
          if (value !== undefined) indices[key] = value;
        }
      }
      const textSubtests = extractSubtestsFromText(combined);
      for (const [name, value] of Object.entries(textSubtests)) {
        if (subtests[name] === undefined) subtests[name] = value;
      }
    }
  } else {
    for (const key of INDEX_KEYS) {
      const value = extractScoreFromText(rawText, key);
      if (value !== undefined) indices[key] = value;
    }
    subtests = extractSubtestsFromText(rawText);
  }

  if (indices.fsiq !== undefined && !indices.vci && !indices.wmi && !indices.psi && !indices.fri && !indices.pri && !indices.vsi && Object.keys(subtests).length === 0) {
    // Still valid: a report may include only FSIQ.
  }

  const sourceInstrument = detectInstrument(rawText, obj ?? undefined);
  const evaluatedAt = detectEvaluatedAt(rawText, obj ?? undefined);

  let rawNotes: string | undefined;
  if (obj) {
    for (const key of ['clinicalNotes', 'clinical_notes', 'notes', 'summary', 'impression']) {
      const value = obj[key];
      if (typeof value === 'string' && value.trim().length > 0) {
        rawNotes = value;
        break;
      }
    }
  } else {
    const labeled = rawText.match(
      /(?:clinical\s+notes?|impression|summary|notes?)\s*[:=-]\s*([\s\S]+)$/i,
    );
    if (labeled) rawNotes = labeled[1]!.trim();
  }
  const clinicalNotes = rawNotes !== undefined ? sanitizeVarkText(rawNotes) : undefined;

  const importedAt =
    obj && typeof obj.importedAt === 'string' && obj.importedAt.trim().length > 0
      ? obj.importedAt.trim()
      : obj && typeof obj.imported_at === 'string' && obj.imported_at.trim().length > 0
        ? obj.imported_at.trim()
        : importedAtFallback;

  const asymmetries = computeAsymmetries(indices);

  const doc: CognitiveProfileDocument = {
    schemaVersion: 1,
    sourceInstrument,
    ...(evaluatedAt !== undefined ? { evaluatedAt } : {}),
    importedAt,
    indices,
    subtests,
    asymmetries,
    ...(clinicalNotes !== undefined && clinicalNotes.length > 0 ? { clinicalNotes } : {}),
    ignoredVarkWarning,
  };
  return doc;
}

function profilePath(dataDir: string): string {
  return path.join(dataDir, 'private', 'cognitive_profile.json');
}

export function saveCognitiveProfile(
  dataDir: string,
  profile: CognitiveProfileDocument,
): { path: string } {
  const privateDir = path.join(dataDir, 'private');
  fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    fs.chmodSync(privateDir, 0o700);
  }
  const targetPath = profilePath(dataDir);
  const sanitizedNotes =
    profile.clinicalNotes !== undefined ? sanitizeVarkText(profile.clinicalNotes) : undefined;
  const ignoredVarkWarning =
    profile.ignoredVarkWarning ||
    scanForVark(profile.clinicalNotes ?? '') ||
    scanForVark(profile as unknown as Record<string, unknown>);
  const sanitized: CognitiveProfileDocument = {
    schemaVersion: 1,
    sourceInstrument: profile.sourceInstrument || 'unknown',
    ...(profile.evaluatedAt !== undefined ? { evaluatedAt: profile.evaluatedAt } : {}),
    importedAt: profile.importedAt || new Date().toISOString(),
    indices: validatePsychometricIndices(profile.indices),
    subtests: parseSubtestsFromObject(profile.subtests),
    asymmetries: Array.isArray(profile.asymmetries) ? profile.asymmetries : [],
    ...(sanitizedNotes !== undefined && sanitizedNotes.length > 0
      ? { clinicalNotes: sanitizedNotes }
      : {}),
    ignoredVarkWarning,
  };
  fs.writeFileSync(targetPath, JSON.stringify(sanitized, null, 2), { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    fs.chmodSync(targetPath, 0o600);
  }
  return { path: targetPath };
}

export function loadCognitiveProfile(dataDir: string): CognitiveProfileDocument | null {
  const targetPath = profilePath(dataDir);
  if (!fs.existsSync(targetPath)) return null;
  const raw = fs.readFileSync(targetPath, 'utf8');
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const indices = validatePsychometricIndices(parsed.indices ?? {});
  const subtests = parseSubtestsFromObject(parsed.subtests);
  return {
    schemaVersion: 1,
    sourceInstrument:
      typeof parsed.sourceInstrument === 'string' ? parsed.sourceInstrument : 'unknown',
    ...(typeof parsed.evaluatedAt === 'string' ? { evaluatedAt: parsed.evaluatedAt } : {}),
    importedAt:
      typeof parsed.importedAt === 'string' ? parsed.importedAt : new Date().toISOString(),
    indices,
    subtests,
    asymmetries: Array.isArray(parsed.asymmetries)
      ? parsed.asymmetries.filter((item): item is string => typeof item === 'string')
      : [],
    ...(typeof parsed.clinicalNotes === 'string'
      ? { clinicalNotes: sanitizeVarkText(parsed.clinicalNotes) }
      : {}),
    ignoredVarkWarning: parsed.ignoredVarkWarning === true,
  };
}

export function deleteCognitiveProfile(dataDir: string): { deleted: boolean } {
  const targetPath = profilePath(dataDir);
  if (!fs.existsSync(targetPath)) return { deleted: false };
  fs.unlinkSync(targetPath);
  return { deleted: true };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function wmiChunkPrior(wmi: number | undefined): {
  chunk: number;
  granularity: WorkedExampleStepGranularity;
  label: string;
} {
  if (wmi === undefined) {
    return { chunk: 4, granularity: 'standard', label: 'default (no WMI supplied)' };
  }
  if (wmi < 90) {
    return { chunk: 2, granularity: 'fine', label: `WMI ${wmi} < 90` };
  }
  if (wmi <= 104) {
    return { chunk: 3, granularity: 'standard', label: `WMI ${wmi} in 90-104` };
  }
  if (wmi <= 119) {
    return { chunk: 4, granularity: 'standard', label: `WMI ${wmi} in 105-119` };
  }
  return { chunk: 5, granularity: 'compact', label: `WMI ${wmi} >= 120` };
}

function psiHintPrior(psi: number | undefined): { hintDelay: number; label: string } {
  if (psi === undefined) {
    return { hintDelay: 15, label: 'default hint delay (no PSI supplied)' };
  }
  if (psi < 95) {
    return { hintDelay: 25, label: `PSI ${psi} < 95` };
  }
  if (psi <= 110) {
    return { hintDelay: 15, label: `PSI ${psi} in 95-110` };
  }
  return { hintDelay: 10, label: `PSI ${psi} > 110` };
}

function modalityRampFromObserved(modality: string): EntryModalityRamp {
  if (
    modality === 'concrete_visual_first' ||
    modality === 'verbal_definition_first' ||
    modality === 'dual_coding_balanced'
  ) {
    return modality;
  }
  if (/visual|3d|point_identify|curve_match|diagram|image|diagram/i.test(modality)) {
    return 'concrete_visual_first';
  }
  if (/verbal|short_answer|socratic|dynamic_recall|reading|text/i.test(modality)) {
    return 'verbal_definition_first';
  }
  return 'dual_coding_balanced';
}

export function computeAdaptiveLearningProfile(input: {
  cognitiveProfile: CognitiveProfileDocument | null;
  patterns: LearningPatternsReport | null;
  bayesianPriorStrength?: number;
}): AdaptiveLearningProfile {
  const { cognitiveProfile, patterns } = input;
  const k =
    input.bayesianPriorStrength !== undefined && Number.isFinite(input.bayesianPriorStrength) && input.bayesianPriorStrength > 0
      ? input.bayesianPriorStrength
      : 40;
  const n = patterns?.overview.totalReviews ?? 0;
  const priorWeight = cognitiveProfile ? k / (k + n) : 0;
  const observedWeight = cognitiveProfile ? n / (k + n) : n > 0 ? 1 : 0;

  const rationale: string[] = [
    'VARK learning-styles labels are rejected; adaptation uses validated psychometric indices (WMI, PSI, VCI, FRI/PRI) blended with observed review behavior.',
  ];

  // ---- WMI prior -> chunk size & step granularity ----
  const wmiValue = cognitiveProfile?.indices.wmi ?? cognitiveProfile?.indices.fsiq;
  const chunkPrior = wmiChunkPrior(wmiValue);
  let chunk = chunkPrior.chunk;
  let granularity = chunkPrior.granularity;
  if (cognitiveProfile) {
    rationale.push(
      `Prior chunk-size ${chunkPrior.chunk} and ${chunkPrior.granularity} step granularity from ${chunkPrior.label}.`,
    );
  } else {
    rationale.push('No cognitive profile supplied; default chunk size 4 with standard step granularity.');
  }

  // ---- PSI prior -> hint delay & speed penalty suppression ----
  const psiValue = cognitiveProfile?.indices.psi;
  const hintPrior = psiHintPrior(psiValue);
  let hintDelaySeconds = hintPrior.hintDelay;

  const baselineScores = cognitiveProfile
    ? [
        cognitiveProfile.indices.fsiq,
        cognitiveProfile.indices.vci,
        cognitiveProfile.indices.fri,
        cognitiveProfile.indices.pri,
      ].filter((value): value is number => value !== undefined)
    : [];
  const baselineReference = baselineScores.length > 0 ? Math.max(...baselineScores) : undefined;
  const priorSuppressSpeed =
    psiValue !== undefined &&
    baselineReference !== undefined &&
    baselineReference - psiValue >= 12;
  let suppressSpeedPenalties = priorSuppressSpeed;
  if (cognitiveProfile) {
    rationale.push(
      `Prior hint delay ${hintPrior.hintDelay}s from ${hintPrior.label}${priorSuppressSpeed ? `; PSI ${psiValue} lags reasoning baseline ${baselineReference} by >= 12 points so speed penalties are suppressed.` : '.'}`,
    );
  }

  // ---- VCI vs FRI/PRI prior -> entry modality ramp ----
  let entryModalityRamp: EntryModalityRamp = 'dual_coding_balanced';
  if (cognitiveProfile) {
    const vci = cognitiveProfile.indices.vci;
    const reasoning = cognitiveProfile.indices.fri ?? cognitiveProfile.indices.pri;
    if (vci !== undefined && reasoning !== undefined) {
      if (reasoning - vci >= 10) {
        entryModalityRamp = 'concrete_visual_first';
        rationale.push(
          `Entry ramp concrete_visual_first because FRI/PRI ${reasoning} exceeds VCI ${vci} by >= 10 points.`,
        );
      } else if (vci - reasoning >= 10) {
        entryModalityRamp = 'verbal_definition_first';
        rationale.push(
          `Entry ramp verbal_definition_first because VCI ${vci} exceeds FRI/PRI ${reasoning} by >= 10 points.`,
        );
      } else {
        entryModalityRamp = 'dual_coding_balanced';
        rationale.push(
          `Entry ramp dual_coding_balanced because VCI ${vci} and FRI/PRI ${reasoning} differ by < 10 points.`,
        );
      }
    } else {
      rationale.push('Entry ramp dual_coding_balanced (missing VCI or FRI/PRI for asymmetry prior).');
    }
  }

  // ---- Observed patterns blending ----
  if (patterns && n > 0) {
    const accuracy = patterns.overview.overallAccuracyPct;
    const meanResponseMs = patterns.overview.meanResponseMs;

    // Observed chunk size based on accuracy
    let observedChunk: number;
    if (accuracy < 65) observedChunk = 2;
    else if (accuracy < 78) observedChunk = 3;
    else if (accuracy < 90) observedChunk = 4;
    else observedChunk = 5;

    if (accuracy < 65) {
      rationale.push(`Observed accuracy ${accuracy}% (<65%) reduces novel elements per chunk.`);
    }

    if (cognitiveProfile) {
      const blendedChunk = Math.round(
        chunkPrior.chunk * priorWeight + observedChunk * observedWeight,
      );
      chunk = clamp(blendedChunk, 2, 6);
    } else {
      chunk = clamp(observedChunk, 2, 6);
    }

    // Observed step granularity based on accuracy
    const observedGranularity: WorkedExampleStepGranularity =
      accuracy < 65 ? 'fine' : accuracy >= 90 ? 'compact' : 'standard';
    if (!cognitiveProfile || observedWeight > priorWeight) {
      granularity = observedGranularity;
    }

    // Observed hint delay based on response speed
    let observedHintDelay = 15;
    if (meanResponseMs >= 20_000) observedHintDelay = 30;
    else if (meanResponseMs >= 12_000) observedHintDelay = 25;
    else if (meanResponseMs >= 6_000) observedHintDelay = 18;
    else if (meanResponseMs > 0 && meanResponseMs <= 3_000) observedHintDelay = 10;

    if (cognitiveProfile) {
      const blendedHint = Math.round(
        hintPrior.hintDelay * priorWeight + observedHintDelay * observedWeight,
      );
      hintDelaySeconds = clamp(blendedHint, 5, 45);
      if (meanResponseMs >= 12_000) {
        rationale.push(
          `Observed mean response time ${Math.round(meanResponseMs)}ms is slow; blended hint delay is ${hintDelaySeconds}s.`,
        );
      }
    } else {
      hintDelaySeconds = clamp(observedHintDelay, 5, 45);
    }

    // Observed speed-penalty suppression
    const observedSuppressSpeed = meanResponseMs >= 12_000 || accuracy < 65;
    if (!cognitiveProfile) {
      suppressSpeedPenalties = observedSuppressSpeed;
    } else if (observedWeight > priorWeight) {
      suppressSpeedPenalties = observedSuppressSpeed;
    } else {
      suppressSpeedPenalties = priorSuppressSpeed || observedSuppressSpeed;
    }

    // Observed modality ROI
    const topModality = patterns.modalityRoi[0];
    const secondModality = patterns.modalityRoi[1];
    if (topModality && topModality.attempts > 0) {
      const stronglyFavored =
        !secondModality ||
        secondModality.attempts === 0 ||
        topModality.roiScore >= secondModality.roiScore * 1.25 ||
        topModality.accuracyPct - secondModality.accuracyPct >= 15;
      if (stronglyFavored) {
        const observedRamp = modalityRampFromObserved(topModality.modality);
        if (!cognitiveProfile || observedWeight >= 0.5 || observedRamp === entryModalityRamp) {
          entryModalityRamp = observedRamp;
          rationale.push(
            `Observed modality ROI strongly favors ${topModality.modality} (${topModality.accuracyPct}% accuracy); entry ramp updated to ${entryModalityRamp}.`,
          );
        } else {
          rationale.push(
            `Observed modality ${topModality.modality} is favored but prior weight (${priorWeight.toFixed(2)}) still dominates (${observedWeight.toFixed(2)} observed); keeping ${entryModalityRamp}.`,
          );
        }
      }
    }

    rationale.push(
      `Bayesian blend: priorWeight=${priorWeight.toFixed(4)}, observedWeight=${observedWeight.toFixed(4)}, observedReviews=${n}.`,
    );
  } else {
    rationale.push('No observed review patterns yet; using psychometric priors only.');
  }

  return {
    priorWeight: Number(priorWeight.toFixed(4)),
    observedWeight: Number(observedWeight.toFixed(4)),
    observedReviews: n,
    maxNovelElementsPerChunk: chunk,
    workedExampleStepGranularity: granularity,
    hintDelaySeconds,
    suppressSpeedPenalties,
    entryModalityRamp,
    rationale,
    varkRejected: true,
  };
}
