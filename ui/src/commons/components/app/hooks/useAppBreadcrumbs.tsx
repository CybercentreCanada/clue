import { AppBreadcrumbsContext } from 'commons/components/app/providers/AppBreadcrumbsProvider';
import { useContext } from 'react';

//
export default function useAppBreadcrumbs() {
  const context = useContext(AppBreadcrumbsContext);
  if (!context) throw new Error('useAppBreadcrumbs must be used within AppBreadcrumbsProvider');
  return context;
}
