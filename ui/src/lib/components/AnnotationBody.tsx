import { Icon } from '@iconify/react';
import { Box, Chip, Stack, Typography } from '@mui/material';
import type { Annotation, WithExtra } from 'lib/types/lookup';
import type { FC } from 'react';
import { memo, useMemo } from 'react';

/**
 * The Annotation Popover is for showing a permanent popover on click with interactivity. For showing data on hover, use Annotation Popper.
 */
const AnnotationBody: FC<{
  annotation: WithExtra<Annotation>;
}> = ({ annotation }) => {
  const icon = useMemo(() => {
    if (annotation.type === 'assessment') {
      return ['trivial', 'recon', 'attempt', 'compromise', 'mitigated'].includes(annotation.value as string)
        ? 'healthicons:hazardous'
        : 'fluent-mdl2:ribbon-solid';
    }

    if (annotation.type === 'opinion') {
      return annotation.value === 'benign'
        ? 'mdi:shield-check'
        : annotation.value === 'suspicious'
          ? 'mdi:warning-outline'
          : annotation.value === 'obscure'
            ? 'bi:eye-slash-fill'
            : 'mdi:warning-decagram';
    }

    return null;
  }, [annotation.type, annotation.value]);

  if (annotation.type === 'assessment') {
    return (
      <Box sx={{ minWidth: 0, maxWidth: '100%' }}>
        <Chip
          size="small"
          icon={<Icon icon={icon} />}
          color={
            ['trivial', 'recon', 'attempt', 'compromise', 'mitigated'].includes(annotation.value as string)
              ? 'error'
              : 'success'
          }
          label={`${annotation.type}: ${annotation.value}`}
          sx={{ textTransform: 'capitalize', maxWidth: '100%' }}
        />
      </Box>
    );
  }

  if (annotation.type === 'opinion') {
    return (
      <Box sx={{ minWidth: 0, maxWidth: '100%' }}>
        <Chip
          size="small"
          icon={<Icon icon={icon} />}
          color={
            {
              benign: 'success' as const,
              suspicious: 'warning' as const,
              obscure: 'error' as const,
              malicious: 'error' as const
            }[annotation.value]
          }
          label={`${annotation.type}: ${annotation.value}`}
          sx={{ textTransform: 'capitalize', maxWidth: '100%' }}
        />
      </Box>
    );
  }

  return (
    <Stack direction="row" alignItems="flex-start" spacing={0.5} sx={{ minWidth: 0 }}>
      {annotation.icon && (
        <Icon
          icon={annotation.icon}
          style={{ flexShrink: 0, marginTop: '2px', filter: 'drop-shadow(0px 0px 1px rgb(0 0 0 / 0.4))' }}
        />
      )}
      {annotation.type !== 'context' && (
        <Typography variant="body2" sx={{ textTransform: 'capitalize', flexShrink: 0 }}>
          {annotation.type}:
        </Typography>
      )}
      {typeof annotation.value !== 'string' ? (
        <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
          {annotation.value}
        </Typography>
      ) : (
        <Stack spacing={0.5} sx={{ minWidth: 0, flex: 1 }}>
          {annotation.value.split('\n').map((line, lineIndex) => (
            <Typography
              variant="body2"
              // eslint-disable-next-line react/no-array-index-key
              key={`${lineIndex}-${line}`}
              sx={{ minWidth: 0, overflowWrap: 'anywhere', wordBreak: 'break-word' }}
            >
              {line}
            </Typography>
          ))}
        </Stack>
      )}
    </Stack>
  );
};

export default memo(AnnotationBody);
