import { useContext } from 'use-context-selector';
import { ClueEnrichContext } from './ClueEnrichContext';
import type { ClueEnrichContextType } from './ClueEnrichContextType';

const useClue = (): ClueEnrichContextType => {
  const context = useContext(ClueEnrichContext);
  if (!context) throw new Error('useClue requires ClueEnrichProvider');
  return context;
};

export default useClue;
