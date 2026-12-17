import type { CluePopupContextType } from 'lib/hooks/CluePopupContext';

export const requirePopupContext = (state: CluePopupContextType | null): CluePopupContextType => {
  if (!state) throw new Error('CluePopupProvider is required');
  return state;
};
