import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import buildDatabase from 'lib/database';
import { ClueActionContext } from 'lib/hooks/ClueActionContext';
import { ClueComponentContext } from 'lib/hooks/ClueComponentContext';
import { ClueConfigProvider } from 'lib/hooks/ClueConfigProvider';
import { ClueDatabaseProvider } from 'lib/hooks/ClueDatabaseContext';
import { ClueEnrichContext } from 'lib/hooks/ClueEnrichContext';
import { createContext, useState } from 'react';
import { v4 as uuid } from 'uuid';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import AnnotationDetails from './AnnotationDetails';

vi.mock('lib/hooks/CluePopupContext', () => ({
  CluePopupContext: createContext({
    showInfo: vi.fn(),
    closeInfo: vi.fn(),
    __detailsContent: null
  })
}));

describe('AnnotationDetails', () => {
  let database: Awaited<ReturnType<typeof buildDatabase>>;

  beforeAll(async () => {
    database = await buildDatabase({ devMode: false, storageType: 'memory' });
  });

  afterAll(async () => {
    await database?.close();
  });

  const renderDetails = (ui: React.ReactElement) =>
    render(
      <ClueComponentContext.Provider value={{ i18next: { t: (key: string) => key } as any }}>
        <ClueConfigProvider config={{ configuration: {}, c12nDef: null } as any}>
          <ClueDatabaseProvider database={database}>
            <ClueEnrichContext.Provider
              value={
                {
                  defaultClassification: 'TLP:CLEAR',
                  ready: true,
                  availableSources: ['plugin-a'],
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
                {ui}
              </ClueActionContext.Provider>
            </ClueEnrichContext.Provider>
          </ClueDatabaseProvider>
        </ClueConfigProvider>
      </ClueComponentContext.Provider>
    );

  it('wraps filter chips and constrains root width with minWidth: 0', async () => {
    await act(async () => {
      await database.selectors.insert({
        id: '02-' + uuid(),
        type: 'domain',
        value: 'wrap-test.example.com',
        source: 'plugin-a',
        classification: 'TLP:CLEAR',
        count: 1,
        latency: 10,
        annotations: [
          {
            type: 'context',
            analytic: 'plugin-a',
            value: 'x'.repeat(2000),
            summary: 'Synthetic explanation',
            confidence: 1,
            quantity: 1,
            ubiquitous: false
          }
        ]
      });
    });

    const { container } = renderDetails(
      <AnnotationDetails
        enrichRequest={{ type: 'domain', value: 'wrap-test.example.com', classification: 'TLP:CLEAR' }}
      />
    );

    const allChip = await screen.findByText(/all:/i);
    const chipContainer = allChip.closest('.MuiStack-root')!;
    expect(getComputedStyle(chipContainer).flexWrap).toBe('wrap');

    const rootStack = container.firstElementChild as HTMLElement;
    expect(['0', '0px']).toContain(getComputedStyle(rootStack).minWidth);
  });

  it('preserves accordion state when a new annotation type arrives before an existing type', async () => {
    const user = userEvent.setup();
    const targetValue = 'order-test.example.com';

    await act(async () => {
      await database.selectors.insert({
        id: 'zz-' + uuid(),
        type: 'domain',
        value: targetValue,
        source: 'plugin-context',
        classification: 'TLP:CLEAR',
        count: 1,
        latency: 10,
        annotations: [
          {
            type: 'context',
            analytic: 'plugin-context',
            value: 'context-body-text',
            summary: 'context summary',
            confidence: 1,
            quantity: 1,
            ubiquitous: false
          }
        ]
      });
    });

    renderDetails(
      <AnnotationDetails enrichRequest={{ type: 'domain', value: targetValue, classification: 'TLP:CLEAR' }} />
    );

    const contextSummary = await screen.findByRole('button', { name: /^context$/i });
    expect(contextSummary).toHaveAttribute('aria-expanded', 'true');

    // Collapse the context accordion
    await user.click(contextSummary);
    await waitFor(() => {
      expect(contextSummary).toHaveAttribute('aria-expanded', 'false');
    });

    // Insert an opinion annotation whose RxDB id sorts BEFORE the context doc
    await act(async () => {
      await database.selectors.insert({
        id: 'aa-' + uuid(),
        type: 'domain',
        value: targetValue,
        source: 'plugin-opinion',
        classification: 'TLP:CLEAR',
        count: 1,
        latency: 10,
        annotations: [
          {
            type: 'opinion',
            analytic: 'plugin-opinion',
            value: 'malicious',
            summary: 'opinion summary',
            confidence: 1,
            quantity: 1,
            ubiquitous: false
          }
        ]
      });
    });

    const opinionSummary = await screen.findByRole('button', { name: /^opinion$/i });
    const updatedContextSummary = screen.getByRole('button', { name: /^context$/i });

    expect(opinionSummary).toHaveAttribute('aria-expanded', 'true');
    expect(updatedContextSummary).toHaveAttribute('aria-expanded', 'false');
  });

  it('does not re-run updatePosition when parent re-renders with unchanged annotations', async () => {
    const updatePosition = vi.fn();
    const setReady = vi.fn();
    const enrichRequest = { type: 'domain', value: 'stable-test.example.com', classification: 'TLP:CLEAR' };

    await act(async () => {
      await database.selectors.insert({
        id: 'st-' + uuid(),
        type: 'domain',
        value: 'stable-test.example.com',
        source: 'plugin-stable',
        classification: 'TLP:CLEAR',
        count: 1,
        latency: 10,
        annotations: [
          {
            type: 'context',
            analytic: 'plugin-stable',
            value: 'stable-value',
            summary: 'stable summary',
            confidence: 1,
            quantity: 1,
            ubiquitous: false
          }
        ]
      });
    });

    const Wrapper = () => {
      const [count, setCount] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setCount(c => c + 1)}>
            rerender-{count}
          </button>
          <AnnotationDetails enrichRequest={enrichRequest} setReady={setReady} updatePosition={updatePosition} />
        </>
      );
    };

    renderDetails(<Wrapper />);

    await screen.findByText('stable-value');
    const callsAfterMount = updatePosition.mock.calls.length;

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /rerender-0/ }));
    expect(screen.getByRole('button', { name: /rerender-1/ })).toBeInTheDocument();
    expect(updatePosition.mock.calls.length).toBe(callsAfterMount);
  });
});
