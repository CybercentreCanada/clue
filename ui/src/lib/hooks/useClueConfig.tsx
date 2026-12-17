import { ClueConfigContext } from 'lib/hooks/ClueConfigProvider';
import { useContext } from 'react';

const useClueConfig = () => {
  const context = useContext(ClueConfigContext);
  if (!context) throw new Error('useClueConfig requires ClueConfigProvider');
  return context;
};

export default useClueConfig;
