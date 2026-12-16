import { useContext } from 'react';
import { AppSwitcherContext } from '../providers/AppSwitcherProvider';

export default function useAppSwitcher() {
  const context = useContext(AppSwitcherContext);
  if (!context) throw new Error('useAppSwitcher must be used within AppSwitcherProvider');
  return context;
}
