import { Icon } from '@iconify/react';
import type { PopperProps } from '@mui/material';
import { Divider, Fade, Paper, Popper, Stack, Typography, useTheme } from '@mui/material';
import { CluePopupContext } from 'lib/hooks/CluePopupContext';
import useAnnotations from 'lib/hooks/useAnnotations';
import type { Annotation, Selector } from 'lib/types/lookup';
import { twitterShort } from 'lib/utils/utils';
import type { FC } from 'react';
import { useCallback, useEffect, useMemo } from 'react';
import { useContextSelector } from 'use-context-selector';

type AnnotationPreviewType = Annotation['type'] | 'actionResults';
type AnnotationPreviewProps = {
  annotationType: AnnotationPreviewType | 'details' | null;
  anchorEl: HTMLElement | null;
  enrichRequest: Selector | null;
  open: boolean;
  onExited?: () => void;
} & Omit<PopperProps, 'open' | 'anchorEl'>;

/**
 * The Annotation Preview is for showing a temporary popper on hover.
 */
const ActiveAnnotationPreview: FC<
  Omit<AnnotationPreviewProps, 'annotationType' | 'anchorEl' | 'enrichRequest'> & {
    annotationType: AnnotationPreviewType;
    anchorEl: HTMLElement;
    enrichRequest: Selector;
  }
> = ({ annotationType, anchorEl, enrichRequest, open, onExited, ...otherProps }) => {
  const theme = useTheme();

  const _detailsContent = useContextSelector(CluePopupContext, state => state?.__detailsContent);

  const [annotations] = useAnnotations(enrichRequest.type, enrichRequest.value, enrichRequest.classification);
  const filteredAnnotations = useMemo(
    () =>
      annotationType === 'actionResults' ? [] : annotations.filter(annotation => annotation.type === annotationType),
    [annotationType, annotations]
  );
  const hasContent = filteredAnnotations.length > 0 || !!_detailsContent;

  useEffect(() => {
    if (!open && !hasContent) onExited?.();
  }, [hasContent, onExited, open]);

  const getZIndex = useCallback((_anchorEl: Element | null): string => {
    if (!_anchorEl) return '2';
    try {
      const zIndex = parseInt(window.getComputedStyle(_anchorEl, null).getPropertyValue('z-index'));
      if (isNaN(zIndex)) {
        return getZIndex(_anchorEl.parentElement);
      }

      return (zIndex + 2).toString();
    } catch {
      return '2';
    }
  }, []);

  if (!hasContent) return null;

  return (
    <Popper
      {...otherProps}
      open={open || !!onExited}
      anchorEl={anchorEl}
      placement="bottom-start"
      sx={[{ zIndex: getZIndex(anchorEl) }, ...(Array.isArray(otherProps.sx) ? otherProps.sx : [otherProps.sx])]}
    >
      <Fade in={open} onExited={onExited}>
        <Paper sx={{ overflowY: 'auto', maxWidth: '500px', boxShadow: theme.shadows[2] }}>
          <Stack direction="column" sx={{ p: 1 }} spacing={1} divider={<Divider orientation="horizontal" />}>
            {_detailsContent ??
              filteredAnnotations.map(annotation => (
                <Stack
                  key={
                    `${annotation.analytic}` +
                    annotation.author +
                    annotation.value +
                    annotation.link +
                    annotation.summary +
                    annotation.timestamp
                  }
                  direction="column"
                  spacing={1}
                >
                  <Stack direction="row" spacing={1} alignItems="center">
                    {annotation.analytic_icon && (
                      <Icon
                        icon={annotation.analytic_icon}
                        style={{ filter: 'drop-shadow(0px 0px 1px rgb(0 0 0 / 0.4))' }}
                      />
                    )}
                    <Typography variant="body1" sx={{ textTransform: 'capitalize' }}>
                      {annotation.analytic ?? annotation.author}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      ({annotation.timestamp ? twitterShort(annotation.timestamp) : '?'})
                    </Typography>
                  </Stack>
                  <Typography variant="body2">{annotation.summary}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {annotation.value}
                  </Typography>
                </Stack>
              ))}
          </Stack>
        </Paper>
      </Fade>
    </Popper>
  );
};

const AnnotationPreview: FC<AnnotationPreviewProps> = ({ annotationType, anchorEl, enrichRequest, ...props }) => {
  if (!annotationType || annotationType === 'details' || !anchorEl || !enrichRequest) return null;
  return (
    <ActiveAnnotationPreview
      {...props}
      annotationType={annotationType}
      anchorEl={anchorEl}
      enrichRequest={enrichRequest}
    />
  );
};

export default AnnotationPreview;
