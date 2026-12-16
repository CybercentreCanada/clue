import { act, render, screen, waitFor } from '@testing-library/react';
import buildDatabase from 'lib/database';
import { ClueActionContext } from 'lib/hooks/ClueActionContext';
import { ClueComponentContext } from 'lib/hooks/ClueComponentContext';
import { ClueConfigProvider } from 'lib/hooks/ClueConfigProvider';
import { ClueDatabaseContext } from 'lib/hooks/ClueDatabaseContext';
import { ClueEnrichContext } from 'lib/hooks/ClueEnrichContext';
import { createContext } from 'react';
import { v4 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import AnnotationDetailPopover from './AnnotationDetailPopover';

vi.mock('lib/hooks/CluePopupContext', () => ({
  CluePopupContext: createContext({
    showInfo: vi.fn(),
    closeInfo: vi.fn(),
    __detailsContent: null
  })
}));

describe('AnnotationDetailPopover', () => {
  let database: Awaited<ReturnType<typeof buildDatabase>>;

  beforeAll(async () => {
    database = await buildDatabase({ devMode: false, storageType: 'memory' });
  });

  afterAll(async () => {
    await database?.close();
  });

  it('constrains popover paper width within viewport margins and hides horizontal overflow', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(
      <ClueComponentContext.Provider value={{ i18next: { t: (key: string) => key } as any }}>
        <ClueConfigProvider config={{ configuration: {}, c12nDef: null } as any}>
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
              <ClueActionContext.Provider
                value={
                  {
                    availableActions: {},
                    refreshActions: vi.fn(),
                    executeAction: vi.fn(),
                    loading: false
                  } as any
                }
              >
                <AnnotationDetailPopover
                  anchorEl={anchor}
                  enrichRequest={{ type: 'domain', value: 'example.com', classification: 'TLP:CLEAR' }}
                  open
                  onClose={vi.fn()}
                />
              </ClueActionContext.Provider>
            </ClueEnrichContext.Provider>
          </ClueDatabaseContext.Provider>
        </ClueConfigProvider>
      </ClueComponentContext.Provider>
    );

    const paper = await waitFor(() => {
      const el = document.querySelector('.MuiPopover-paper') as HTMLElement | null;
      expect(el).not.toBeNull();
      return el!;
    });

    const style = getComputedStyle(paper);
    expect(style.maxWidth).toBe('min(500px, calc(100% - 32px))');
    expect(style.overflowX).toBe('hidden');
    expect(style.overflowY).toBe('auto');

    anchor.remove();
  });

  it('preserves caller paper slotProps.sx alongside viewport constraints', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(
      <ClueComponentContext.Provider value={{ i18next: { t: (key: string) => key } as any }}>
        <ClueConfigProvider config={{ configuration: {}, c12nDef: null } as any}>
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
              <ClueActionContext.Provider
                value={
                  {
                    availableActions: {},
                    refreshActions: vi.fn(),
                    executeAction: vi.fn(),
                    loading: false
                  } as any
                }
              >
                <AnnotationDetailPopover
                  anchorEl={anchor}
                  enrichRequest={{ type: 'domain', value: 'reposition.example.com', classification: 'TLP:CLEAR' }}
                  open
                  onClose={vi.fn()}
                  slotProps={{ paper: { sx: { backgroundColor: 'rgb(1, 2, 3)' } } }}
                />
              </ClueActionContext.Provider>
            </ClueEnrichContext.Provider>
          </ClueDatabaseContext.Provider>
        </ClueConfigProvider>
      </ClueComponentContext.Provider>
    );

    await screen.findByText('Clue');

    const paper = document.querySelector('.MuiPopover-paper') as HTMLElement;
    const style = getComputedStyle(paper);
    expect(style.backgroundColor).toBe('rgb(1, 2, 3)');
    expect(style.maxWidth).toBe('min(500px, calc(100% - 32px))');
    expect(style.overflowX).toBe('hidden');

    anchor.remove();
  });

  it('preserves reading scroll position when additional plugin results arrive while open', async () => {
    const targetValue = 'streaming.example.com';
    const longValue = 'x'.repeat(2000);

    await act(async () => {
      await database.selectors.insert({
        id: uuid(),
        type: 'domain',
        value: targetValue,
        source: 'plugin-initial',
        classification: 'TLP:CLEAR',
        count: 1,
        latency: 10,
        annotations: [
          {
            type: 'context',
            analytic: 'plugin-initial',
            value: longValue,
            summary: 'Synthetic explanation\n'.repeat(40),
            confidence: 1,
            quantity: 1,
            ubiquitous: false
          }
        ]
      });
    });

    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(
      <ClueComponentContext.Provider value={{ i18next: { t: (key: string) => key } as any }}>
        <ClueConfigProvider config={{ configuration: {}, c12nDef: null } as any}>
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
              <ClueActionContext.Provider
                value={
                  {
                    availableActions: {},
                    refreshActions: vi.fn(),
                    executeAction: vi.fn(),
                    loading: false
                  } as any
                }
              >
                <AnnotationDetailPopover
                  anchorEl={anchor}
                  enrichRequest={{ type: 'domain', value: targetValue, classification: 'TLP:CLEAR' }}
                  open
                  onClose={vi.fn()}
                />
              </ClueActionContext.Provider>
            </ClueEnrichContext.Provider>
          </ClueDatabaseContext.Provider>
        </ClueConfigProvider>
      </ClueComponentContext.Provider>
    );

    await screen.findByText(longValue);
    const paper = document.querySelector('.MuiPopover-paper') as HTMLElement;
    paper.scrollTop = 150;

    for (const [idx, type] of (['opinion', 'assessment', 'frequency', 'mitigation'] as const).entries()) {
      await act(async () => {
        await database.selectors.insert({
          id: uuid(),
          type: 'domain',
          value: targetValue,
          source: `plugin-${idx}`,
          classification: 'TLP:CLEAR',
          count: 1,
          latency: 15,
          annotations: [
            {
              type,
              analytic: `plugin-${idx}-analytic`,
              value:
                type === 'opinion'
                  ? 'malicious'
                  : type === 'assessment'
                    ? 'compromise'
                    : type === 'frequency'
                      ? 12
                      : 'y'.repeat(1500),
              summary: `Additional ${type} explanation`,
              confidence: 0.9,
              quantity: 1,
              ubiquitous: false
            }
          ]
        });
      });
    }

    await screen.findByText('Additional mitigation explanation');
    expect(paper.scrollTop).toBe(150);

    anchor.remove();
  });
});
