import type { ClueActionContextType } from 'lib/hooks/ClueActionContext';
import { ClueActionContext } from 'lib/hooks/ClueActionContext';
import { useContext } from 'use-context-selector';

const useClueActions = (): ClueActionContextType => {
  const context = useContext(ClueActionContext);
  if (!context) throw new Error('useClueActions requires ClueActionProvider');
  return context;
};

export default useClueActions;
