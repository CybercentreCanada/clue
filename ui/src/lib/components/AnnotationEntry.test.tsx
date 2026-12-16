import { render, screen } from '@testing-library/react';
import { ClueConfigProvider } from 'lib/hooks/ClueConfigProvider';
import type { Annotation, WithExtra } from 'lib/types/lookup';
import { describe, expect, it, vi } from 'vitest';
import AnnotationEntry from './AnnotationEntry';

const makeAnnotation = (overrides: Partial<WithExtra<Annotation>> = {}): WithExtra<Annotation> => ({
  type: 'context',
  analytic: 'test-analytic',
  author: 'test-author',
  value: 'example value',
  confidence: 1,
  summary: 'summary',
  quantity: 1,
  ubiquitous: false,
  timestamp: '2026-01-01T00:00:00Z',
  latency: 10,
  classification: 'TLP:CLEAR',
  ...overrides
});

describe('AnnotationEntry', () => {
  it('applies shrink and wrapping styles to long unbroken analytic names and summaries', () => {
    const longAnalytic = 'analytic-' + 'z'.repeat(120);
    const longSummary = 's'.repeat(500);

    const { container } = render(
      <ClueConfigProvider config={{ configuration: {}, c12nDef: null } as any}>
        <AnnotationEntry annotation={makeAnnotation({ analytic: longAnalytic, summary: longSummary })} />
      </ClueConfigProvider>
    );

    const rootStack = container.firstElementChild as HTMLElement;
    expect(['0', '0px']).toContain(getComputedStyle(rootStack).minWidth);

    const analyticEl = screen.getByText(longAnalytic);
    expect(['anywhere', 'break-word']).toContain(getComputedStyle(analyticEl).overflowWrap);

    const summaryEl = screen.getByText(longSummary);
    expect(['anywhere', 'break-word']).toContain(getComputedStyle(summaryEl).overflowWrap);
  });

  it('renders multiline summaries with repeated lines without duplicate key warnings', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const repeatedSummary = 'Synthetic explanation\n'.repeat(40);

    render(
      <ClueConfigProvider config={{ configuration: {}, c12nDef: null } as any}>
        <AnnotationEntry annotation={makeAnnotation({ summary: repeatedSummary })} />
      </ClueConfigProvider>
    );

    expect(screen.getAllByText('Synthetic explanation')).toHaveLength(40);

    const duplicateKeyCalls = consoleErrorSpy.mock.calls.filter(call =>
      call.some(arg => typeof arg === 'string' && arg.includes('same key'))
    );
    expect(duplicateKeyCalls).toHaveLength(0);

    consoleErrorSpy.mockRestore();
  });
});
