import type { PopoverActions, PopoverProps } from '@mui/material';
import { Popover } from '@mui/material';
import type { Selector } from 'lib/types/lookup';
import type { FC } from 'react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import AnnotationDetails from './AnnotationDetails';

/**
 * The Annotation Popover is for showing a permanent popover on click with interactivity. For showing data on hover, use Annotation Popper.
 */
const AnnotationDetailPopover: FC<
  {
    anchorEl: HTMLElement;
    enrichRequest: Selector;
    onClose: PopoverProps['onClose'];
    open: boolean;
  } & Omit<PopoverProps, 'open'>
> = React.memo(({ anchorEl, enrichRequest, open, onClose, ...otherProps }) => {
  const actionRef = useRef<PopoverActions>();

  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open) {
      setReady(false);
    }
  }, [open]);

  const updatePosition = useCallback(() => {
    actionRef.current?.updatePosition();
  }, []);

  const paperSlotProps =
    otherProps.slotProps?.paper && typeof otherProps.slotProps.paper === 'object'
      ? otherProps.slotProps.paper
      : undefined;

  return (
    <Popover
      anchorOrigin={{ horizontal: 'left', vertical: 'bottom' }}
      {...otherProps}
      action={actionRef}
      open={!!(open && ready)}
      keepMounted={open}
      anchorEl={anchorEl}
      onClose={onClose}
      slotProps={{
        ...otherProps.slotProps,
        paper: {
          ...paperSlotProps,
          sx: [
            {
              maxHeight: 'min(600px, 95vh, calc(100% - 32px))',
              overflowY: 'auto',
              overflowX: 'hidden',
              maxWidth: 'min(500px, calc(100% - 32px))',
              width: '100%',
              zIndex: anchorEl?.computedStyleMap?.().get('z-index')?.toString() || 2
            },
            ...(Array.isArray(paperSlotProps?.sx) ? paperSlotProps.sx : [paperSlotProps?.sx])
          ]
        }
      }}
      onClick={e => {
        // Avoid preventing default when the click originates from a link so that
        // anchors inside the popover navigate normally on left-click.
        const linkEl = e.target instanceof Element ? e.target.closest('a[href]') : null;
        if (!linkEl) {
          e.preventDefault();
        }
        e.stopPropagation();

        otherProps.onClick?.(e);
      }}
    >
      <AnnotationDetails enrichRequest={enrichRequest} setReady={setReady} updatePosition={updatePosition} />
    </Popover>
  );
});

export default AnnotationDetailPopover;
