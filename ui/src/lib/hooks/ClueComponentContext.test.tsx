import { render, screen } from '@testing-library/react';
import type { useTranslation } from 'react-i18next';
import { renderToStaticMarkup } from 'react-dom/server';
import { useClueComponentSelector } from './selectors';
import { ClueComponentProvider } from './ClueComponentContext';

const { mockUseTranslation } = vi.hoisted(() => ({ mockUseTranslation: vi.fn() }));

vi.mock('react-i18next', async importOriginal => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return { ...actual, useTranslation: mockUseTranslation };
});

const createTranslation = (source: string): ReturnType<typeof useTranslation> =>
  ({ t: (key: string) => `${source}:${key}`, i18n: { language: 'en' } }) as unknown as ReturnType<
    typeof useTranslation
  >;

const TranslationOutput = () => {
  const translation = useClueComponentSelector(context => context.i18next);
  return <span>{translation.t('probe')}</span>;
};

describe('ClueComponentProvider i18n', () => {
  beforeEach(() => {
    mockUseTranslation.mockReset();
  });

  it('uses the supplied i18n value without calling useTranslation', () => {
    const suppliedTranslation = createTranslation('supplied');

    render(
      <ClueComponentProvider i18next={suppliedTranslation}>
        <TranslationOutput />
      </ClueComponentProvider>
    );

    expect(screen.getByText('supplied:probe')).toBeInTheDocument();
    expect(mockUseTranslation).not.toHaveBeenCalled();
  });

  it('uses the default i18n value when none is supplied', () => {
    mockUseTranslation.mockReturnValue(createTranslation('default'));

    render(
      <ClueComponentProvider>
        <TranslationOutput />
      </ClueComponentProvider>
    );

    expect(screen.getByText('default:probe')).toBeInTheDocument();
    expect(mockUseTranslation).toHaveBeenCalledOnce();
  });

  it('throws a clear error when the component provider is missing', () => {
    expect(() => renderToStaticMarkup(<TranslationOutput />)).toThrow(
      'useClueComponentSelector requires ClueComponentProvider'
    );
  });
});
