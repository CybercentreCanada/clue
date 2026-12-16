import { useContext } from 'react';
import { AppQuickSearchContext } from '../providers/AppQuickSearchProvider';

//
export default function useAppQuickSearch() {
  const context = useContext(AppQuickSearchContext);
  if (!context) throw new Error('useAppQuickSearch must be used within AppQuickSearchProvider');
  return context;
}
