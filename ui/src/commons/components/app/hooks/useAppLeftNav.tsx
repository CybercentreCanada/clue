import { AppLeftNavContext } from 'commons/components/app/providers/AppLeftNavProvider';
import { useContext } from 'react';

export default function useAppLeftNav() {
  const context = useContext(AppLeftNavContext);
  if (!context) throw new Error('useAppLeftNav must be used within AppLeftNavProvider');
  return context;
}
