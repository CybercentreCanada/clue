import { act, render, screen } from '@testing-library/react';
import buildDatabase from 'lib/database';
import { ClueDatabaseContext } from 'lib/hooks/ClueDatabaseContext';
import { ClueEnrichContext } from 'lib/hooks/ClueEnrichContext';
import { CluePopupContext } from 'lib/hooks/CluePopupContext';
import { v4 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import AnnotationPreview from './AnnotationPreview';

describe('AnnotationPreview', () => {
  let database: Awaited<ReturnType<typeof buildDatabase>>;

  beforeAll(async () => {
    database = await buildDatabase({ devMode: false, storageType: 'memory' });
  });

  afterAll(async () => {
    await database?.close();
  });

  it('bounds preview paper within viewport and wraps long annotation content', async () => {
    const longValue = 'x'.repeat(2000);
    const longSummary = 'Synthetic explanation\n'.repeat(40);
    const longAnalytic = 'analytic-' + 'z'.repeat(120);

    await act(async () => {
      await database.selectors.insert({
        id: uuid(),
        type: 'domain',
        value: 'preview.example.com',
        source: 'plugin-preview',
        classification: 'TLP:CLEAR',
        count: 1,
        latency: 15,
        annotations: [
          {
            type: 'context',
            analytic: longAnalytic,
            author: 'plugin-preview',
            value: longValue,
            summary: longSummary,
            confidence: 1,
            quantity: 1,
            ubiquitous: false,
            timestamp: '2026-01-01T00:00:00Z'
          }
        ]
      });
    });

    const anchor = document.createElement('span');
    document.body.appendChild(anchor);

    render(
      <ClueDatabaseContext.Provider value={database}>
        <ClueEnrichContext.Provider
          value={
            {
              defaultClassification: 'TLP:CLEAR',
              ready: true,
              availableSources: [],
              queueEnrich: vi.fn(),
              enrich: vi.fn()
            } as any
          }
        >
          <CluePopupContext.Provider
            value={{
              showInfo: vi.fn(),
              closeInfo: vi.fn(),
              __detailsContent: null
            }}
          >
            <AnnotationPreview
              annotationType="context"
              anchorEl={anchor}
              enrichRequest={{ type: 'domain', value: 'preview.example.com', classification: 'TLP:CLEAR' }}
              open
            />
          </CluePopupContext.Provider>
        </ClueEnrichContext.Provider>
      </ClueDatabaseContext.Provider>
    );

    const valueEl = await screen.findByText(longValue);
    const paper = valueEl.closest('.MuiPaper-root') as HTMLElement;
    const paperStyle = getComputedStyle(paper);

    expect(paperStyle.maxWidth).toBe('min(500px, calc(100vw - 32px))');
    expect(paperStyle.maxHeight).toBe('min(600px, 95vh)');
    expect(paperStyle.overflowX).toBe('hidden');
    expect(paperStyle.overflowY).toBe('auto');

    expect(['anywhere', 'break-word']).toContain(getComputedStyle(valueEl).overflowWrap);
    expect(['anywhere', 'break-word']).toContain(getComputedStyle(screen.getByText(longAnalytic)).overflowWrap);

    anchor.remove();
  });
});
