import { Button } from '@mui/material';
import { useClueComponentSelector, useClueEnrichSelector } from 'lib/hooks/selectors';

const RetryFailedEnrichments = () => {
  const enrichFailedEnrichments = useClueEnrichSelector(ctx => ctx.enrichFailedEnrichments);
  const translation = useClueComponentSelector(ctx => ctx.i18next);
  const { t } = translation;

  return <Button onClick={enrichFailedEnrichments}>{t('retry.enrich')}</Button>;
};

export default RetryFailedEnrichments;
