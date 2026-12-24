import {
  FilmStoryboardSchema,
  type FilmStoryboard,
  type FilmStylePreset,
  type PostVideoGateQuestion,
  type StoryboardBeat,
  type StoryboardLayerKind,
} from '@socrates/contracts';
import { getFilmStylePreset, type FilmStylePresetDefinition } from './styles.js';

export interface StoryboardCitationInput {
  sourceId: string;
  locator: string;
  excerpt: string;
}

export interface CompileStoryboardInput {
  storyboardId?: string;
  courseId: string;
  lessonUuid?: string | null;
  title: string;
  markdown: string;
  stylePreset?: FilmStylePreset;
  includeCinematicHook?: boolean;
  citations?: StoryboardCitationInput[];
}

export interface StoryboardCostEstimate {
  totalCloudUsd: number;
  codeOnlyBeats: number;
  paidBeats: number;
  requiresConfirmation: boolean;
}

export interface RemotionBeatPlan {
  beatId: string;
  title: string;
  layerKind: StoryboardLayerKind;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
  durationSec: number;
  narration: string;
  visualDirective: string;
  pauseForCheck: boolean;
  citationSourceId: string | null;
  estimatedCostUsd: number;
}

export interface RemotionRenderPlan {
  storyboardId: string;
  courseId: string;
  lessonUuid: string | null;
  title: string;
  fps: 30;
  resolution: '1920x1080';
  width: 1920;
  height: 1080;
  stylePreset: FilmStylePreset;
  styleTokens: FilmStylePresetDefinition;
  totalDurationSec: number;
  totalFrames: number;
  beats: RemotionBeatPlan[];
  audioNarrationScript: {
    totalDurationSec: number;
    segments: Array<{
      beatId: string;
      startSec: number;
      endSec: number;
      text: string;
    }>;
  };
  layerDirectives: Array<{
    beatId: string;
    layerKind: StoryboardLayerKind;
    directive: string;
    costUsd: number;
  }>;
  verificationGateCount: number;
}

interface ParsedSection {
  heading: string;
  body: string;
  keyClaim: string;
}

const DEFAULT_CINEMATIC_HOOK_COST_USD = 0.18;
const REMOTION_FPS = 30;

function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\$\$?([^$]+)\$\$?/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~>#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFirstSentence(text: string, fallback: string): string {
  const cleaned = stripMarkdown(text);
  if (!cleaned) return fallback;
  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
  return sentences[0] ?? cleaned.slice(0, 180);
}

function parseMarkdownSections(title: string, markdown: string): ParsedSection[] {
  const lines = markdown.split(/\r?\n/);
  const sections: Array<{ heading: string; lines: string[] }> = [];
  let current: { heading: string; lines: string[] } | null = null;

  for (const rawLine of lines) {
    const hMatch = rawLine.match(/^#{2,3}\s+(.+)$/);
    if (hMatch) {
      if (current && current.lines.some((l) => l.trim().length > 0)) {
        sections.push(current);
      }
      current = { heading: stripMarkdown(hMatch[1]), lines: [] };
      continue;
    }

    // Skip top-level H1 before any content if it just introduces the lesson title
    if ((!current || current.lines.every((l) => l.trim().length === 0)) && /^#\s+/.test(rawLine)) {
      continue;
    }

    if (!current) {
      if (rawLine.trim().length === 0) {
        continue;
      }
      current = { heading: title, lines: [] };
    }
    current.lines.push(rawLine);
  }

  if (current) {
    sections.push(current);
  }

  const normalized = sections
    .map((sec) => {
      const body = stripMarkdown(sec.lines.join(' '));
      return {
        heading: sec.heading || title,
        body,
        keyClaim: extractFirstSentence(body, `${sec.heading || title} core mechanism`),
      };
    })
    .filter((sec) => sec.body.length > 0 || sec.heading !== title);

  if (normalized.length === 0) {
    const fallbackBody = stripMarkdown(markdown) || title;
    return [
      {
        heading: title,
        body: fallbackBody,
        keyClaim: extractFirstSentence(fallbackBody, title),
      },
    ];
  }

  return normalized;
}

function selectDeterministicLayer(heading: string, body: string): StoryboardLayerKind {
  const combined = `${heading} ${body}`.toLowerCase();

  const mathMatches =
    (
      combined.match(
        /\b(equation|equations|math|matrix|matrices|vector|vectors|gradient|loss|softmax|attention|transformer|eigen|calculus|integral|derivative|theorem|proof|formula|variance|probability|bayes|logarithm|norm|rms)\b/g,
      ) ?? []
    ).length + (/\$\$?[^$]+\$\$?/.test(body) ? 2 : 0);

  const threeDMatches = (
    combined.match(
      /\b(3d|heart|cardiac|ventricle|atrium|aorta|valve|coronary|anatomy|thorax|organ|cutaway|cad|mesh|blender|glb|step|geometry|flythrough|mitral|tricuspid|myocardium)\b/g,
    ) ?? []
  ).length;

  const voxMapMatches = (
    combined.match(
      /\b(map|geography|demographic|demographics|population|populations|region|regional|country|continent|migration|epidemiology|epidemiological|incidence|prevalence|global|choropleth|chart|timeline|cohort|fertility|mortality)\b/g,
    ) ?? []
  ).length;

  const parallaxMatches = (
    combined.match(/\b(parallax|scene|landscape|era|atmosphere|depth|layer|historical)\b/g) ?? []
  ).length;

  const scores: Array<{ kind: StoryboardLayerKind; score: number }> = [
    { kind: 'manim-math', score: mathMatches },
    { kind: 'threejs-flythrough', score: threeDMatches },
    { kind: 'vox-map', score: voxMapMatches },
    { kind: 'png-25d-parallax', score: parallaxMatches },
  ];

  scores.sort((a, b) => b.score - a.score);
  if (scores[0].score > 0) {
    return scores[0].kind;
  }

  // Default $0 deterministic diagram walkthrough
  return 'layered-svg-walkthrough';
}

function buildVisualDirective(
  layerKind: StoryboardLayerKind,
  heading: string,
  style: FilmStylePresetDefinition,
  citation?: StoryboardCitationInput,
): string {
  const citationNote = citation ? ` [Grounded: ${citation.sourceId} @ ${citation.locator}]` : '';
  switch (layerKind) {
    case 'manim-math':
      return `[${style.label} | ${style.motion.transitionStyle}] Render step-by-step Manim vector derivation for "${heading}" using accent ${style.palette.primaryAccent} on ${style.palette.background}.${citationNote}`;
    case 'threejs-flythrough':
      return `[${style.label} | ${style.motion.transitionStyle}] Interactive Three.js 3D cutaway flythrough highlighting "${heading}" with ${style.motion.calloutStyle} callouts.${citationNote}`;
    case 'vox-map':
      return `[${style.label} | ${style.motion.transitionStyle}] Animated Vox-style map/chart data callout for "${heading}" using palette ${style.palette.primaryAccent}/${style.palette.secondaryAccent}.${citationNote}`;
    case 'png-25d-parallax':
      return `[${style.label} | ${style.motion.transitionStyle}] 2.5D multi-layer RGBA parallax pan illustrating "${heading}".${citationNote}`;
    case 'cinematic-hook':
      return `[${style.label} | Cloud Hook] 6s generative establishing hook introducing "${heading}" before transitioning to deterministic code layers.${citationNote}`;
    case 'layered-svg-walkthrough':
    default:
      return `[${style.label} | ${style.motion.transitionStyle}] Layered SVG schematic walkthrough of "${heading}" with progressive ${style.motion.calloutStyle} annotations.${citationNote}`;
  }
}

function estimateBeatDurationSec(narration: string): number {
  const words = narration.split(/\s+/).filter(Boolean).length;
  const raw = Math.round(words / 2.3);
  return Math.max(8, Math.min(45, raw || 10));
}

function findMatchingCitation(
  section: ParsedSection,
  index: number,
  citations: StoryboardCitationInput[],
): StoryboardCitationInput | undefined {
  if (citations.length === 0) return undefined;
  const hay = `${section.heading} ${section.body}`.toLowerCase();
  const matched = citations.find((c) => {
    const tokens = c.excerpt
      .toLowerCase()
      .split(/\W+/)
      .filter((t) => t.length >= 5);
    return tokens.some((tok) => hay.includes(tok));
  });
  return matched ?? citations[index % citations.length];
}

function buildVerificationGate(
  title: string,
  sections: ParsedSection[],
  citations: StoryboardCitationInput[],
): PostVideoGateQuestion[] {
  const questions: PostVideoGateQuestion[] = [];

  for (let i = 0; i < sections.length && questions.length < 4; i++) {
    const sec = sections[i];
    const cit = findMatchingCitation(sec, i, citations);
    const citationSuffix = cit ? ` (Source: ${cit.sourceId}, ${cit.locator})` : '';
    const correctOption = sec.keyClaim;

    const distractors = [
      `It asserts that "${sec.heading}" operates independently of any underlying mechanism or evidence.`,
      `It concludes that "${sec.heading}" can be skipped without affecting mastery of ${title}.`,
      `It claims "${sec.heading}" is purely decorative and contradicts the primary lesson source.`,
    ];

    questions.push({
      id: `gate-q${i + 1}`,
      prompt: `In the section "${sec.heading}", which statement accurately reflects the verified lesson explanation?`,
      options: [correctOption, ...distractors],
      correctIndex: 0,
      explanation: `Correct: ${sec.keyClaim}${citationSuffix}`,
    });
  }

  // Ensure at least 3 anti-illusion questions even for short single-section lessons
  let synthIdx = 1;
  while (questions.length < 3) {
    const sec = sections[questions.length % sections.length];
    const cit = citations[questions.length % Math.max(1, citations.length)];
    if (cit && questions.length === 1) {
      questions.push({
        id: `gate-q${questions.length + 1}`,
        prompt: `Which source-grounded detail from ${cit.locator} supports "${sec.heading}"?`,
        options: [
          `This concept is ungrounded and has no supporting citation in ${title}.`,
          cit.excerpt,
          `The video replaces active recall so source verification is unnecessary.`,
          `Only visual style presets determine whether a claim is accurate.`,
        ],
        correctIndex: 1,
        explanation: `Grounded in ${cit.sourceId} (${cit.locator}): "${cit.excerpt}"`,
      });
    } else {
      questions.push({
        id: `gate-q${questions.length + 1}`,
        prompt: `After watching "${title}" (Check ${synthIdx}), what is required before mastery is unlocked?`,
        options: [
          `Demonstrating active comprehension of "${sec.heading}": ${sec.keyClaim}`,
          `Simply letting the video play to the final frame without answering.`,
          `Memorizing the color palette without understanding "${sec.heading}".`,
          `Skipping verification whenever a diagram is shown.`,
        ],
        correctIndex: 0,
        explanation: `Watching a video does not equal mastery; you must verify understanding of "${sec.heading}".`,
      });
      synthIdx++;
    }
  }

  return questions;
}

function slugifyId(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'storyboard'
  );
}

export function compileLessonStoryboard(input: CompileStoryboardInput): FilmStoryboard {
  const stylePreset: FilmStylePreset = input.stylePreset ?? 'vox_editorial';
  const style = getFilmStylePreset(stylePreset);
  const includeCinematicHook = input.includeCinematicHook === true;
  const citations = input.citations ?? [];

  const sections = parseMarkdownSections(input.title, input.markdown);
  const beats: StoryboardBeat[] = [];

  if (includeCinematicHook) {
    const leadCitation = citations[0];
    beats.push({
      beatId: 'beat-0-hook',
      title: `${input.title} — Opening Hook`,
      durationSec: 6,
      layerKind: 'cinematic-hook',
      narration: `Let's step into ${input.title} and see why this mechanism matters before we break down every part.`,
      visualDirective: buildVisualDirective('cinematic-hook', input.title, style, leadCitation),
      pauseForCheck: false,
      citationSourceId: leadCitation?.sourceId ?? null,
      estimatedCostUsd: DEFAULT_CINEMATIC_HOOK_COST_USD,
    });
  }

  sections.forEach((sec, idx) => {
    const layerKind = selectDeterministicLayer(sec.heading, sec.body);
    const citation = findMatchingCitation(sec, idx, citations);
    const narration = sec.body || sec.keyClaim;
    const durationSec = estimateBeatDurationSec(narration);
    const isCheckpoint = idx === sections.length - 1 || (idx + 1) % 2 === 0;

    beats.push({
      beatId: `beat-${idx + 1}`,
      title: sec.heading,
      durationSec,
      layerKind,
      narration,
      visualDirective: buildVisualDirective(layerKind, sec.heading, style, citation),
      pauseForCheck: isCheckpoint,
      citationSourceId: citation?.sourceId ?? null,
      estimatedCostUsd: 0,
    });
  });

  const totalDurationSec = beats.reduce((sum, b) => sum + b.durationSec, 0);
  const estimatedCloudCostUsd = Number(
    beats.reduce((sum, b) => sum + b.estimatedCostUsd, 0).toFixed(4),
  );
  const requiresCostConfirmation = estimatedCloudCostUsd > 0;

  const verificationGate = buildVerificationGate(input.title, sections, citations);

  const storyboard: FilmStoryboard = {
    storyboardId: input.storyboardId ?? `sb-${slugifyId(input.courseId)}-${slugifyId(input.title)}`,
    courseId: input.courseId,
    lessonUuid: input.lessonUuid ?? null,
    title: input.title,
    stylePreset,
    totalDurationSec,
    beats,
    verificationGate,
    estimatedCloudCostUsd,
    requiresCostConfirmation,
  };

  return FilmStoryboardSchema.parse(storyboard);
}

export function estimateStoryboardCost(storyboard: FilmStoryboard): StoryboardCostEstimate {
  let total = 0;
  let codeOnlyBeats = 0;
  let paidBeats = 0;

  for (const beat of storyboard.beats) {
    const cost = beat.estimatedCostUsd ?? 0;
    total += cost;
    if (cost > 0 || beat.layerKind === 'cinematic-hook') {
      paidBeats++;
    } else {
      codeOnlyBeats++;
    }
  }

  const totalCloudUsd = Number(total.toFixed(4));
  return {
    totalCloudUsd,
    codeOnlyBeats,
    paidBeats,
    requiresConfirmation: totalCloudUsd > 0 || storyboard.requiresCostConfirmation,
  };
}

export function exportRemotionRenderPlan(storyboard: FilmStoryboard): RemotionRenderPlan {
  const parsed = FilmStoryboardSchema.parse(storyboard);
  const styleTokens = getFilmStylePreset(parsed.stylePreset);

  let cursorFrame = 0;
  let cursorSec = 0;

  const beats: RemotionBeatPlan[] = [];
  const segments: RemotionRenderPlan['audioNarrationScript']['segments'] = [];
  const layerDirectives: RemotionRenderPlan['layerDirectives'] = [];

  for (const beat of parsed.beats) {
    const durationFrames = Math.max(1, Math.round(beat.durationSec * REMOTION_FPS));
    const startFrame = cursorFrame;
    const endFrame = startFrame + durationFrames;

    beats.push({
      beatId: beat.beatId,
      title: beat.title,
      layerKind: beat.layerKind,
      startFrame,
      endFrame,
      durationFrames,
      durationSec: beat.durationSec,
      narration: beat.narration,
      visualDirective: beat.visualDirective,
      pauseForCheck: beat.pauseForCheck ?? false,
      citationSourceId: beat.citationSourceId ?? null,
      estimatedCostUsd: beat.estimatedCostUsd ?? 0,
    });

    segments.push({
      beatId: beat.beatId,
      startSec: cursorSec,
      endSec: cursorSec + beat.durationSec,
      text: beat.narration,
    });

    layerDirectives.push({
      beatId: beat.beatId,
      layerKind: beat.layerKind,
      directive: beat.visualDirective,
      costUsd: beat.estimatedCostUsd ?? 0,
    });

    cursorFrame = endFrame;
    cursorSec += beat.durationSec;
  }

  return {
    storyboardId: parsed.storyboardId,
    courseId: parsed.courseId,
    lessonUuid: parsed.lessonUuid ?? null,
    title: parsed.title,
    fps: REMOTION_FPS,
    resolution: '1920x1080',
    width: 1920,
    height: 1080,
    stylePreset: parsed.stylePreset,
    styleTokens,
    totalDurationSec: parsed.totalDurationSec,
    totalFrames: cursorFrame,
    beats,
    audioNarrationScript: {
      totalDurationSec: parsed.totalDurationSec,
      segments,
    },
    layerDirectives,
    verificationGateCount: parsed.verificationGate.length,
  };
}
