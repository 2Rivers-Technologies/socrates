// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreRpcMethod } from '@socrates/contracts';
import type { CoreRpcClientLike } from '../src/renderer/src/lib/core-client';
import { VisualizerFrame } from '../src/renderer/src/components/VisualizerFrame';
import { ImporterBackupModal } from '../src/renderer/src/components/ImporterBackupModal';
import { MarkdownContent } from '../src/renderer/src/lib/markdown';

afterEach(() => {
  cleanup();
  delete (window as unknown as Record<string, unknown>).socratesDesktop;
});

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

describe('UTF-8 Visualizer Decoding, Editorial Visual Block & Batch Importer UX', () => {
  it('decodes UTF-8 Spanish accents and em-dashes in interactive-schema without Latin-1 mojibake', () => {
    const schemaJson = JSON.stringify({
      mode: 'function_curve',
      title: 'Ley de Poiseuille: Flujo Coronario',
      subtitle: 'Comprueba cómo una estenosis del 50 % reduce el flujo.',
      expression: 'k * x^4',
      xDomain: [0.2, 1.0],
      yDomain: [0, 110],
      parameters: [
        {
          name: 'k',
          label: 'k — Presión de perfusión diastólica relativa (% del basal)',
          min: 40,
          max: 110,
          step: 5,
          defaultValue: 100,
          unit: '%',
        },
      ],
    });

    render(
      <VisualizerFrame
        kind="interactive-schema"
        title="poiseuille-flujo-coronario.schema.json"
        mimeType="application/json"
        payloadBase64={utf8ToBase64(schemaJson)}
      />,
    );

    expect(
      screen.getByText(/k — Presión de perfusión diastólica relativa \(% del basal\)/),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('PresiÃ³n');
    expect(document.body.textContent).not.toContain('diastÃ³lica');
  });

  it('renders right-sticky visual block full-width with formatted bullets when followed immediately by a heading', () => {
    const md = [
      ':::visual{align=right sticky=true title="Perla MIR — Dominancia y Perfusión Diastólica"}',
      '- **Dominancia derecha (85–90 %):** la CD origina la arteria descendente posterior.',
      '- **Flujo diastólico:** el 75–80 % ocurre en diástole.',
      ':::',
      '',
      '### Ley de Hagen-Poiseuille',
      '',
      'El flujo depende de la cuarta potencia del radio.',
    ].join('\n');

    const { container } = render(<MarkdownContent markdown={md} />);

    // Must NOT leave an empty left-hand column in a right-sticky grid
    expect(container.querySelector('[data-layout-align="right-sticky"]')).toBeNull();
    const fullWidthBlock = container.querySelector('[data-layout-align="center"]');
    expect(fullWidthBlock).toBeTruthy();
    expect(fullWidthBlock?.querySelectorAll('li').length).toBe(2);
    expect(fullWidthBlock?.textContent).toContain('Perla MIR — Dominancia y Perfusión Diastólica');
    expect(fullWidthBlock?.textContent).toContain('Dominancia derecha (85–90 %):');
  });

  it('renames MIR/JSONL to Question Bank (JSONL), shows concise instructions per tab, and displays multi-course batch import summary', async () => {
    const importCourseFolder = vi.fn(async () => ({
      cancelled: false,
      slug: 'mir-cardio-01',
      importedLessons: 36,
      importedConcepts: 49,
      importedQuestions: 165,
      totalCourses: 7,
      imported: [
        { slug: 'mir-cardio-01', importedLessons: 5, importedConcepts: 7, importedQuestions: 22 },
        { slug: 'mir-cardio-02', importedLessons: 6, importedConcepts: 7, importedQuestions: 25 },
      ],
      errors: [],
    }));
    (window as unknown as Record<string, unknown>).socratesDesktop = {
      importCourseFolder,
    };

    const callSpy = vi.fn(async (method: CoreRpcMethod) => {
      if (method === 'registry.listCatalog') {
        return { entries: [] };
      }
      return {};
    });
    const coreClient: CoreRpcClientLike = {
      call: callSpy as unknown as CoreRpcClientLike['call'],
    };

    const onCoursesUpdated = vi.fn();
    render(
      <ImporterBackupModal
        coreClient={coreClient}
        courses={[]}
        onClose={() => {}}
        onCoursesUpdated={onCoursesUpdated}
      />,
    );

    // Domain-agnostic tab label (no "MIR / JSONL Bank")
    expect(screen.queryByText(/MIR \/ JSONL Bank/i)).toBeNull();
    expect(screen.getByRole('button', { name: /Question Bank \(JSONL\)/i })).toBeTruthy();

    // Default tab is Course Packs & Backup with concise explanation & multi/parent folder button
    expect(screen.getByText(/What this is:/i)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: /Choose Course Folder\(s\) or Parent Folder/i }),
    );
    await waitFor(() => expect(importCourseFolder).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByText(/Imported 2 courses \(36 lessons, 49 concepts, 165 questions\)/i),
      ).toBeTruthy(),
    );

    // Every other tab also displays a short top explanation
    for (const tabLabel of [
      /Question Bank \(JSONL\)/i,
      /Anki Deck/i,
      /Community Registry/i,
      /PDF Edition Calibrator/i,
    ]) {
      fireEvent.click(screen.getByRole('button', { name: tabLabel }));
      expect(screen.getByText(/What this is:/i)).toBeTruthy();
    }
  });
});
