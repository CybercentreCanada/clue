import type { PopoverProps, PopperProps, StackProps, TypographyProps } from '@mui/material';
import { CircularProgress, IconButton, Stack, Tooltip, useTheme } from '@mui/material';
import Iconified from 'lib/components/display/icons/Iconified';
import { ClueComponentContext } from 'lib/hooks/ClueComponentContext';
import { ClueGroupContext } from 'lib/hooks/ClueGroupContext';
import type { ShowInfoOptions } from 'lib/hooks/CluePopupContext';
import { CluePopupContext } from 'lib/hooks/CluePopupContext';
import { useClueEnrichSelector } from 'lib/hooks/selectors';
import useAnnotations from 'lib/hooks/useAnnotations';
import ActionIcon from 'lib/icons/Action';
import AssessmentIcon from 'lib/icons/Assessment';
import ContextIcon from 'lib/icons/Context';
import OpinionIcon from 'lib/icons/Opinion';
import FrequencyText from 'lib/text/Frequency';
import type EnrichmentProps from 'lib/types/EnrichmentProps';
import type { FC } from 'react';
import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { useContextSelector } from 'use-context-selector';

export interface EnrichedTypographyProps extends EnrichmentProps {
  slotProps?: {
    stack?: StackProps;
    popper?: PopperProps;
    popover?: Omit<PopoverProps, 'open'>;
  };
}

const EnrichedTypography: FC<EnrichedTypographyProps & TypographyProps> = ({
  type: _type,
  value,
  classification: _classification,
  contextIcon = false,
  counters = false,
  hideDetails = false,
  hideLoading = false,
  forceDetails = false,
  setForceDetails = null,
  useDetailsIcon = false,
  skipEnrichment = false,
  slotProps = {},
  children,
  ...otherProps
}) => {
  const translation = useContextSelector(ClueComponentContext, ctx => ctx?.i18next);
  if (!translation) throw new Error('EnrichedTypography requires ClueComponentProvider');
  const { t } = translation;
  const theme = useTheme();

  const anchorRef = useRef<HTMLDivElement>(null);

  const groupType = useContextSelector(ClueGroupContext, ctx => ctx?.type);
  const defaultClassification = useClueEnrichSelector(ctx => ctx.defaultClassification);

  const type = useMemo(() => _type ?? groupType, [_type, groupType]);
  const classification = useMemo(
    () => _classification ?? defaultClassification,
    [_classification, defaultClassification]
  );

  if (!type) {
    throw new Error('Type was not provided as a prop, and component is not used in a group context.');
  }

  const [annotations, loading] = useAnnotations(type, value, classification, { skipEnrichment });

  const popup = useContextSelector(CluePopupContext, state => state);
  if (!popup) throw new Error('EnrichedTypography requires CluePopupProvider');
  const { showInfo, closeInfo } = popup;

  const buildOptions = useCallback(() => {
    const options: ShowInfoOptions = {};
    if (setForceDetails) {
      options.onClose = () => setForceDetails(false);
    }

    if (slotProps?.popover) {
      options.popoverProps = slotProps.popover;
    }

    return options;
  }, [setForceDetails, slotProps.popover]);

  const clicker = useMemo(
    () =>
      !hideDetails || useDetailsIcon
        ? (e: React.MouseEvent<HTMLElement, MouseEvent>) => {
            if (anchorRef.current) {
              showInfo('details', anchorRef.current, { type, value, classification }, buildOptions());
            }
            otherProps.onClick?.(e);
            e.stopPropagation();
            e.preventDefault();
          }
        : otherProps.onClick,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hideDetails, useDetailsIcon, otherProps, type, value, classification]
  );

  useEffect(() => {
    if (forceDetails && anchorRef.current) {
      showInfo('details', anchorRef.current, { type, value, classification }, buildOptions());
    } else if (!forceDetails) {
      closeInfo('details', {
        type,
        value,
        classification
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classification, forceDetails, type, value]);

  return (
    <Stack
      ref={anchorRef}
      direction="row"
      spacing={1}
      alignItems="center"
      {...slotProps?.stack}
      className={`enriched-typography ${slotProps?.stack?.className ?? ''}`.trim()}
      sx={[
        {
          cursor: !loading && !hideDetails ? 'pointer' : 'inherit',
          borderBottom: '1px solid transparent',
          transition: theme.transitions.create(['border-bottom-color']),
          '&:hover': {
            borderBottomColor: !loading && !hideDetails ? theme.palette.primary.light : undefined
          }
        },
        ...(Array.isArray(slotProps?.stack?.sx) ? slotProps?.stack?.sx : [slotProps?.stack?.sx])
      ]}
      onClick={!useDetailsIcon ? clicker : undefined}
    >
      <AssessmentIcon
        ubiquitous
        value={{ type, value, classification }}
        annotations={annotations}
        counters={counters}
        disableTooltip={forceDetails}
      />
      <OpinionIcon
        ubiquitous
        value={{ type, value, classification }}
        annotations={annotations}
        counters={counters}
        disableTooltip={forceDetails}
      />
      <ContextIcon
        ubiquitous
        value={{ type, value, classification }}
        annotations={annotations}
        counters={counters}
        showExtraIcon={contextIcon}
        disableTooltip={forceDetails}
      />
      {children ?? (
        <FrequencyText id={`enriched-${type}-value`} {...otherProps} annotations={annotations} value={value} />
      )}
      <AssessmentIcon
        value={{ type, value, classification }}
        annotations={annotations}
        counters={counters}
        disableTooltip={forceDetails}
      />
      <OpinionIcon
        value={{ type, value, classification }}
        annotations={annotations}
        counters={counters}
        disableTooltip={forceDetails}
      />
      <ContextIcon
        value={{ type, value, classification }}
        annotations={annotations}
        counters={counters}
        showExtraIcon={contextIcon}
        disableTooltip={forceDetails}
      />
      <ActionIcon counters={counters} value={{ type, value, classification }} disableTooltip={forceDetails} />
      {loading && !hideLoading && <CircularProgress color="primary" size={18} />}
      {!loading && useDetailsIcon && (
        <Tooltip title={t('details.open')}>
          <IconButton size="small" onClick={clicker} sx={{ color: theme.palette.action.disabled }}>
            <Iconified icon="ic:outline-info" />
          </IconButton>
        </Tooltip>
      )}
    </Stack>
  );
};

export default memo(EnrichedTypography);
