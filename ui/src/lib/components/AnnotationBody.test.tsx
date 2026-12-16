import { render, screen } from '@testing-library/react';
import type { Annotation, WithExtra } from 'lib/types/lookup';
import { describe, expect, it, vi } from 'vitest';
import AnnotationBody from './AnnotationBody';

const makeAnnotation = (overrides: Partial<WithExtra<Annotation>> = {}): WithExtra<Annotation> => ({
  type: 'context',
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

describe('AnnotationBody', () => {
  it('applies shrink and wrapping styles to long unbroken string values', () => {
    const longValue = 'x'.repeat(2000);
    const { container } = render(
      <AnnotationBody annotation={makeAnnotation({ type: 'mitigation', value: longValue })} />
    );

    const valueEl = screen.getByText(longValue);
    const valueStyle = getComputedStyle(valueEl);
    expect(['anywhere', 'break-word']).toContain(valueStyle.overflowWrap);

    const valueStack = valueEl.parentElement!;
    expect(['0', '0px']).toContain(getComputedStyle(valueStack).minWidth);

    const rootStack = container.firstElementChild as HTMLElement;
    expect(['0', '0px']).toContain(getComputedStyle(rootStack).minWidth);
  });

  it('renders multiline values with repeated lines without duplicate key warnings', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const multilineValue = 'Synthetic explanation\n'.repeat(40);

    render(<AnnotationBody annotation={makeAnnotation({ value: multilineValue })} />);

    const lines = screen.getAllByText('Synthetic explanation');
    expect(lines).toHaveLength(40);

    const duplicateKeyCalls = consoleErrorSpy.mock.calls.filter(call =>
      call.some(arg => typeof arg === 'string' && arg.includes('same key'))
    );
    expect(duplicateKeyCalls).toHaveLength(0);

    consoleErrorSpy.mockRestore();
  });
});
