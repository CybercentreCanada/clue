import { AppLayoutContext } from 'commons/components/app/providers/AppLayoutProvider';
import { useContext } from 'react';

export default function useAppLayout() {
  const context = useContext(AppLayoutContext);
  if (!context) throw new Error('useAppLayout must be used within AppLayoutProvider');
  return context;
}
