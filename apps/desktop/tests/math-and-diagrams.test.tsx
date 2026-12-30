// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MarkdownContent } from '../src/renderer/src/lib/markdown';
import { LatexMath } from '../src/renderer/src/lib/latex-math';
import { RichStudyTextarea } from '../src/renderer/src/lib/writing-surface';
import { VisualizerFrame } from '../src/renderer/src/components/VisualizerFrame';
import { RiddledNotesView } from '../src/renderer/src/components/RiddledNotesView';
import type { CoreRpcClientLike } from '../src/renderer/src/lib/core-client';

const SAMPLE_SVG_B64 = btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g id="lv" data-label="Left Ventricle"><circle cx="50" cy="50" r="20"/></g></svg>',
);

const SAMPLE_STEP_B64 = btoa(
  JSON.stringify({
    title: 'Cardiac Cycle',
    subtitle: 'Pressure-Volume Walkthrough',
    steps: [
      {
        id: 's1',
        title: 'Filling',
        caption: 'Ventricle fills during diastole.',
        highlightNodeIds: ['a'],
      },
    ],
    nodes: [
      { id: 'a', label: 'Atrium', x: 20, y: 20 },
      { id: 'b', label: 'Ventricle', x: 240, y: 20 },
    ],
    edges: [{ from: 'a', to: 'b', label: 'flow' }],
  }),
);

describe('Native LaTeX MathML + Markdown upgrades', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders inline $...$ and display $$...$$ as native MathML without leaking raw $', () => {
    const { container } = render(
      <MarkdownContent
        markdown={[
          'Mass-energy relation $E = mc^2$ in one line.',
          '',
          '$$\\frac{\\partial L}{\\partial w} = 0$$',
        ].join('\n')}
      />,
    );

    const mathEls = container.querySelectorAll('math');
    expect(mathEls.length).toBe(2);
    expect(container.querySelector('msup')).toBeTruthy();
    expect(container.querySelector('mfrac')).toBeTruthy();

    expect(mathEls[0].getAttribute('aria-label')).toBe('E = mc^2');
    expect(mathEls[1].getAttribute('aria-label')).toBe(
      '\\frac{\\partial L}{\\partial w} = 0',
    );
    expect(mathEls[1].getAttribute('display')).toBe('block');

    expect(container.textContent).not.toContain('$');
    expect(container.textContent).not.toContain('\\frac');
  });

  it('supports fractions, roots, scripts, operators, Greek, mathbb, text and matrices', () => {
    const { container } = render(
      <div>
        <LatexMath
          display
          latex="\sum_{i=1}^{n} \sqrt[3]{\alpha_{i}} + \sqrt{x} + \mathbb{R} \to \infty \approx \frac{1}{2}"
        />
        <LatexMath
          display
          latex="\text{if } x \neq 0 \le 1 \ge -1 \pm \times \cdot \partial \nabla \prod_{k} k"
        />
        <LatexMath
          display
          latex="\begin{pmatrix} a & b \\ c & d \end{pmatrix}"
        />
        <LatexMath
          display
          latex="\begin{cases} x & \text{if } x > 0 \\ -x & \text{otherwise} \end{cases}"
        />
      </div>,
    );

    expect(container.querySelectorAll('math').length).toBe(4);
    expect(container.querySelectorAll('mfrac').length).toBeGreaterThanOrEqual(1);
    expect(container.querySelector('msqrt')).toBeTruthy();
    expect(container.querySelector('mroot')).toBeTruthy();
    expect(container.querySelectorAll('mtable').length).toBe(2);
    expect(container.querySelectorAll('mtd').length).toBeGreaterThanOrEqual(8);
    expect(container.querySelector('munderover')).toBeTruthy();
    expect(container.querySelector('mstyle[mathvariant="double-struck"]')).toBeTruthy();

    const text = container.textContent ?? '';
    expect(text).toContain('∑');
    expect(text).toContain('α');
    expect(text).toContain('∞');
    expect(text).toContain('≈');
    expect(text).toContain('≠');
    expect(text).toContain('≤');
    expect(text).toContain('≥');
    expect(text).toContain('±');
    expect(text).toContain('×');
    expect(text).toContain('·');
    expect(text).toContain('∂');
    expect(text).toContain('∇');
    expect(text).toContain('∏');
    expect(text).toContain('→');
    expect(text).toContain('if');
    expect(text).toContain('otherwise');
  });

  it('renders Markdown tables with thead/tbody and inline formatting/math in cells', () => {
    const { container } = render(
      <MarkdownContent
        markdown={[
          '| ECG Leads | Wall | Key Idea |',
          '| --- | :---: | ---: |',
          '| V1–V4 | Anterior | **ST elevation** |',
          '| II, III, aVF | Inferior | $\\Delta P^2$ |',
        ].join('\n')}
      />,
    );

    expect(container.querySelector('table')).toBeTruthy();
    expect(container.querySelector('thead')).toBeTruthy();
    expect(container.querySelector('tbody')).toBeTruthy();
    expect(container.querySelectorAll('thead th').length).toBe(3);
    expect(container.querySelectorAll('tbody tr').length).toBe(2);
    expect(screen.getByText('ECG Leads')).toBeTruthy();
    expect(screen.getByText('Anterior')).toBeTruthy();
    expect(screen.getByText('ST elevation').tagName).toBe('STRONG');
    expect(container.querySelector('tbody math')).toBeTruthy();
    expect(container.querySelector('tbody math msup')).toBeTruthy();
  });

  it('renders multi-alphabet and RTL strings cleanly with dir="auto" on paragraphs and list items', () => {
    const { container } = render(
      <MarkdownContent
        markdown={[
          'Привіт їжак єнот',
          '',
          'ΔP = Q · R',
          '',
          'مرحبا',
          '',
          '¿Qué tal? corazón',
          '',
          '- Ελληνικά',
          '- Українська ї є і ґ',
        ].join('\n')}
      />,
    );

    const paragraphs = Array.from(container.querySelectorAll('p'));
    expect(paragraphs.length).toBe(4);
    for (const p of paragraphs) {
      expect(p.getAttribute('dir')).toBe('auto');
    }
    const items = Array.from(container.querySelectorAll('li'));
    expect(items.length).toBe(2);
    for (const li of items) {
      expect(li.getAttribute('dir')).toBe('auto');
    }

    expect(container.textContent).toContain('Привіт їжак єнот');
    expect(container.textContent).toContain('ΔP = Q · R');
    expect(container.textContent).toContain('مرحبا');
    expect(container.textContent).toContain('¿Qué tal? corazón');
  });
});

describe('VisualizerFrame inline 2D diagrams vs separate 3D studio', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders layered-svg seamlessly inline with subtle border, zoom controls/hint and fullscreen', () => {
    const { container } = render(
      <VisualizerFrame
        kind="layered-svg"
        title="Heart Wall Layers"
        mimeType="image/svg+xml"
        payloadBase64={SAMPLE_SVG_B64}
      />,
    );

    expect(screen.getByText('Heart Wall Layers')).toBeTruthy();

    const shell = container.firstElementChild as HTMLElement;
    expect(shell.className).toContain('border-black/[0.08]');
    expect(shell.className).not.toContain('apple-card');

    expect(screen.getByText('Scroll or +/- to zoom')).toBeTruthy();
    const frame = screen.getByTitle('Heart Wall Layers');
    expect(frame.className).toContain('bg-transparent');

    const zoomIn = screen.getByRole('button', { name: 'Zoom in' });
    const zoomOut = screen.getByRole('button', { name: 'Zoom out' });
    const reset = screen.getByRole('button', { name: 'Reset zoom' });
    expect(reset.textContent).toBe('100%');

    fireEvent.click(zoomIn);
    expect(reset.textContent).toBe('125%');
    expect(frame.style.transform).toContain('scale(1.25)');

    fireEvent.click(zoomOut);
    fireEvent.click(zoomOut);
    expect(reset.textContent).toBe('75%');

    fireEvent.click(reset);
    expect(reset.textContent).toBe('100%');

    const fullscreenBtn = screen.getByRole('button', { name: /Expand fullscreen overlay/i });
    fireEvent.click(fullscreenBtn);
    expect(
      screen.getByRole('dialog', { name: /Heart Wall Layers — Expanded Studio View/i }),
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders step-diagram inline with subtle chrome, steps and zoom controls', () => {
    render(
      <VisualizerFrame
        kind="step-diagram"
        title="Cardiac Cycle Steps"
        mimeType="application/json"
        payloadBase64={SAMPLE_STEP_B64}
      />,
    );

    expect(screen.getByText('Cardiac Cycle Steps')).toBeTruthy();
    expect(screen.getByText('Scroll or +/- to zoom')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zoom in' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Zoom out' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Expand fullscreen overlay/i })).toBeTruthy();
  });

  it('keeps three-cad in its separate dark 3D studio sub-screen without inline 2D controls', () => {
    const sample3dB64 = btoa(
      JSON.stringify({
        title: 'Anatomical Human Heart',
        preset: 'anatomical_heart',
        animationKind: 'cardiac_cycle',
      }),
    );

    render(
      <VisualizerFrame
        kind="three-cad"
        title="Interactive 3D Heart"
        mimeType="application/json"
        payloadBase64={sample3dB64}
      />,
    );

    expect(screen.getByText('3D WebGL PBR')).toBeTruthy();
    expect(screen.queryByText('Scroll or +/- to zoom')).toBeNull();
    expect(screen.getByRole('button', { name: /X-Ray/i })).toBeTruthy();
    const frame = screen.getByTitle('Interactive 3D Heart');
    expect(frame.className).toContain('bg-[#0A0E17]');

    fireEvent.click(screen.getByRole('button', { name: /Expand fullscreen overlay/i }));
    const dialog = screen.getByRole('dialog', { name: /Interactive 3D Heart — Expanded Studio View/i });
    expect(dialog.className).toContain('bg-[#0A0E17]');
    expect(screen.getByRole('group', { name: /3D render mode/i })).toBeTruthy();
    expect(screen.getByRole('group', { name: /Camera angle presets/i })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('RichStudyTextarea math & multi-alphabet writing surface', () => {
  afterEach(() => {
    cleanup();
  });

  const ControlledEditor: React.FC<{ initial?: string }> = ({ initial = '' }) => {
    const [value, setValue] = useState(initial);
    return (
      <RichStudyTextarea
        value={value}
        onChange={setValue}
        ariaLabel="Study notes"
        rows={8}
        defaultPreviewOpen={false}
      />
    );
  };

  it('inserts math templates and Greek/Cyrillic/Spanish symbols from the compact palette', () => {
    render(<ControlledEditor />);
    const textarea = screen.getByLabelText('Study notes') as HTMLTextAreaElement;
    expect(textarea.getAttribute('dir')).toBe('auto');

    fireEvent.click(screen.getByRole('button', { name: /Insert math & symbols/i }));
    const palette = screen.getByRole('dialog', {
      name: /Math & multi-alphabet symbol palette/i,
    });
    expect(within(palette).getByText('Math')).toBeTruthy();
    expect(within(palette).getByText('Greek')).toBeTruthy();
    expect(within(palette).getByText('Cyrillic / Ukrainian')).toBeTruthy();
    expect(within(palette).getByText('Accents / Spanish')).toBeTruthy();

    fireEvent.click(within(palette).getByRole('button', { name: '\\frac{}{}' }));
    expect(textarea.value).toBe('\\frac{}{}');

    fireEvent.click(within(palette).getByRole('button', { name: 'α' }));
    fireEvent.click(within(palette).getByRole('button', { name: 'ї' }));
    fireEvent.click(within(palette).getByRole('button', { name: 'ñ' }));
    expect(textarea.value).toBe('\\frac{}{}αїñ');
  });

  it('toggles live preview rendering inline math and multi-alphabet Markdown', () => {
    render(<ControlledEditor initial={'Привіт $E = mc^2$\n\n| A | B |\n| --- | --- |\n| α | Δ |'} />);

    const textarea = screen.getByLabelText('Study notes');
    expect(textarea.getAttribute('dir')).toBe('auto');

    expect(screen.queryByTestId('rich-study-preview')).toBeNull();
    const toggle = screen.getByRole('button', { name: /Toggle live preview/i });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    const preview = screen.getByTestId('rich-study-preview');
    expect(preview.getAttribute('dir')).toBe('auto');
    expect(preview.querySelector('math')).toBeTruthy();
    expect(preview.querySelector('table')).toBeTruthy();
    expect(preview.textContent).toContain('Привіт');
    expect(preview.textContent).toContain('α');
  });

  it('is wired into RiddledNotesView with symbol insertion and live preview', async () => {
    const coreClient: CoreRpcClientLike = {
      call: (async (method: string) => {
        if (method === 'notes.list') return { notes: [] };
        throw new Error(`Unexpected method: ${method}`);
      }) as CoreRpcClientLike['call'],
    };

    render(<RiddledNotesView coreClient={coreClient} />);

    const textarea = (await screen.findByLabelText(
      'Riddled note content',
    )) as HTMLTextAreaElement;
    expect(textarea.getAttribute('dir')).toBe('auto');

    fireEvent.click(screen.getByRole('button', { name: /Insert math & symbols/i }));
    fireEvent.click(screen.getByRole('button', { name: 'ї' }));
    fireEvent.click(screen.getByRole('button', { name: 'x^{}' }));
    expect(textarea.value).toBe('їx^{}');

    fireEvent.click(screen.getByRole('button', { name: /Toggle live preview/i }));
    const preview = screen.getByTestId('rich-study-preview');
    expect(preview.textContent).toContain('ї');
  });
});
