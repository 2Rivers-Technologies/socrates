import type { FilmStylePreset } from '@socrates/contracts';

export interface FilmStylePresetDefinition {
  id: FilmStylePreset;
  label: string;
  description: string;
  palette: {
    background: string;
    surface: string;
    ink: string;
    mutedInk: string;
    primaryAccent: string;
    secondaryAccent: string;
    highlightAccent: string;
    border: string;
  };
  typography: {
    headlineFont: string;
    bodyFont: string;
    monoFont: string;
    headlineWeight: number;
  };
  motion: {
    transitionStyle: 'crisp_card_slide' | 'geometric_morph' | 'anatomical_cutaway_focus';
    transitionDurationMs: number;
    pacing: 'editorial_brisk' | 'manim_deliberate' | 'clinical_steady';
    calloutStyle: 'vox_map_chart_callout' | 'math_vector_highlight' | 'leader_line_callout';
  };
}

export const FILM_STYLE_PRESETS: Record<FilmStylePreset, FilmStylePresetDefinition> = {
  vox_editorial: {
    id: 'vox_editorial',
    label: 'Vox Editorial',
    description:
      'Warm cream and charcoal palette with editorial serif headlines, crisp card transitions, and Vox-style map and chart callouts.',
    palette: {
      background: '#FAF6EE',
      surface: '#F2EBD9',
      ink: '#1F2421',
      mutedInk: '#6E6A63',
      primaryAccent: '#E05A47',
      secondaryAccent: '#2A6F97',
      highlightAccent: '#F2B705',
      border: '#DDD5C3',
    },
    typography: {
      headlineFont: '"Newsreader", "Georgia", serif',
      bodyFont: '"Inter", system-ui, -apple-system, sans-serif',
      monoFont: '"JetBrains Mono", monospace',
      headlineWeight: 700,
    },
    motion: {
      transitionStyle: 'crisp_card_slide',
      transitionDurationMs: 360,
      pacing: 'editorial_brisk',
      calloutStyle: 'vox_map_chart_callout',
    },
  },
  '3blue1brown': {
    id: '3blue1brown',
    label: '3Blue1Brown',
    description:
      'Deep slate blackboard canvas with cyan, gold, and coral math vector highlights, smooth geometric morph transitions, and Manim-inspired pacing.',
    palette: {
      background: '#0E1117',
      surface: '#161B22',
      ink: '#F0F6FC',
      mutedInk: '#8B949E',
      primaryAccent: '#58C4DD',
      secondaryAccent: '#F4D03F',
      highlightAccent: '#FC6255',
      border: '#30363D',
    },
    typography: {
      headlineFont: '"CMU Serif", "Latin Modern Roman", "Georgia", serif',
      bodyFont: '"Inter", system-ui, -apple-system, sans-serif',
      monoFont: '"JetBrains Mono", monospace',
      headlineWeight: 600,
    },
    motion: {
      transitionStyle: 'geometric_morph',
      transitionDurationMs: 650,
      pacing: 'manim_deliberate',
      calloutStyle: 'math_vector_highlight',
    },
  },
  medical_atlas: {
    id: 'medical_atlas',
    label: 'Medical Atlas',
    description:
      'Clinical white/bone canvas with arterial crimson, venous cobalt, and nerve amber color coding, crisp anatomical leader lines, and cutaway focus beats.',
    palette: {
      background: '#F9F8F4',
      surface: '#EFECE6',
      ink: '#1A202C',
      mutedInk: '#5A6577',
      primaryAccent: '#C53030',
      secondaryAccent: '#2B6CB0',
      highlightAccent: '#D69E2E',
      border: '#D6D1C7',
    },
    typography: {
      headlineFont: '"Source Serif 4", "Georgia", serif',
      bodyFont: '"IBM Plex Sans", "Inter", system-ui, sans-serif',
      monoFont: '"IBM Plex Mono", monospace',
      headlineWeight: 700,
    },
    motion: {
      transitionStyle: 'anatomical_cutaway_focus',
      transitionDurationMs: 480,
      pacing: 'clinical_steady',
      calloutStyle: 'leader_line_callout',
    },
  },
};

export function getFilmStylePreset(id: FilmStylePreset): FilmStylePresetDefinition {
  const preset = FILM_STYLE_PRESETS[id];
  if (!preset) {
    throw new Error(`Unknown film style preset: ${String(id)}`);
  }
  return preset;
}
