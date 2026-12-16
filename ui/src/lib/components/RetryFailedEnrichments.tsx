import { Button } from '@mui/material';
import { ClueComponentContext } from 'lib/hooks/ClueComponentContext';
import { useClueEnrichSelector } from 'lib/hooks/selectors';
import { useContextSelector } from 'use-context-selector';

const RetryFailedEnrichments = () => {
  const enrichFailedEnrichments = useClueEnrichSelector(ctx => ctx.enrichFailedEnrichments);
  const translation = useContextSelector(ClueComponentContext, ctx => ctx?.i18next);
  if (!translation) throw new Error('RetryFailedEnrichments requires ClueComponentProvider');
  const { t } = translation;

  return <Button onClick={enrichFailedEnrichments}>{t('retry.enrich')}</Button>;
};

export default RetryFailedEnrichments;
