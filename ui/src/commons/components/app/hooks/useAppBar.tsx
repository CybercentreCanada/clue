import { useContext } from 'react';
import { AppBarContext } from '../providers/AppBarProvider';

export default function useAppBar() {
  const context = useContext(AppBarContext);
  if (!context) throw new Error('useAppBar must be used within AppBarProvider');
  return context;
}
