import type { ClueActionContextType } from 'lib/hooks/ClueActionContext';
import { ClueActionContext } from 'lib/hooks/ClueActionContext';
import type { ClueComponentContextType } from 'lib/hooks/ClueComponentContext';
import { ClueComponentContext } from 'lib/hooks/ClueComponentContext';
import { ClueEnrichContext } from 'lib/hooks/ClueEnrichContext';
import type { ClueEnrichContextType } from 'lib/hooks/ClueEnrichContextType';
import type { ClueFetcherContextType } from 'lib/hooks/ClueFetcherContext';
import { ClueFetcherContext } from 'lib/hooks/ClueFetcherContext';
import { useContextSelector } from 'use-context-selector';

export const useClueFetcherSelector = <Selected,>(selector: (value: ClueFetcherContextType) => Selected): Selected => {
  return useContextSelector(ClueFetcherContext, value => {
    if (!value) throw new Error('useClueFetcherSelector requires ClueFetcherProvider');
    return selector(value);
  });
};

export const useClueActionsSelector = <Selected,>(selector: (value: ClueActionContextType) => Selected): Selected => {
  return useContextSelector(ClueActionContext, value => {
    if (!value) throw new Error('useClueActionsSelector requires ClueActionProvider');
    return selector(value);
  });
};

export const useClueEnrichSelector = <Selected,>(selector: (value: ClueEnrichContextType) => Selected): Selected => {
  return useContextSelector(ClueEnrichContext, value => {
    if (!value) throw new Error('useClueEnrichSelector requires ClueEnrichProvider');
    return selector(value);
  });
};

export const useClueComponentSelector = <Selected,>(
  selector: (value: ClueComponentContextType) => Selected
): Selected => {
  return useContextSelector(ClueComponentContext, value => {
    if (!value) throw new Error('useClueComponentSelector requires ClueComponentProvider');
    return selector(value);
  });
};
