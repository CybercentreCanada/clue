import type { PopoverActions, PopoverProps } from '@mui/material';
import { Popover } from '@mui/material';
import type { Selector } from 'lib/types/lookup';
import type { FC } from 'react';
import React, { useEffect, useRef, useState } from 'react';
import AnnotationDetails from './AnnotationDetails';

/**
 * The Annotation Popover is for showing a permanent popover on click with interactivity. For showing data on hover, use Annotation Popper.
 */
const AnnotationDetailPopover: FC<
  {
    anchorEl: HTMLElement | null;
    enrichRequest: Selector | null;
    onClose: PopoverProps['onClose'];
    open: boolean;
  } & Omit<PopoverProps, 'open' | 'anchorEl'>
> = React.memo(({ anchorEl, enrichRequest, open, onClose, ...otherProps }) => {
  const actionRef = useRef<PopoverActions>(null);

  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!open || !enrichRequest) {
      setReady(false);
    }
  }, [open, enrichRequest]);

  return (
    <Popover
      anchorOrigin={{ horizontal: 'left', vertical: 'bottom' }}
      {...otherProps}
      action={actionRef}
      open={!!(open && anchorEl && enrichRequest && ready)}
      keepMounted={open}
      anchorEl={anchorEl}
      onClose={onClose}
      slotProps={{
        ...otherProps.slotProps,
        paper: {
          ...otherProps.slotProps?.paper,
          sx: [
            {
              maxHeight: 'min(600px, 95vh)',
              overflowY: 'auto',
              maxWidth: '500px',
              width: '100%',
              zIndex: anchorEl?.computedStyleMap?.().get('z-index')?.toString() || 2
            }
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
      {enrichRequest && (
        <AnnotationDetails
          enrichRequest={enrichRequest}
          setReady={setReady}
          updatePosition={() => actionRef.current?.updatePosition()}
        />
      )}
    </Popover>
  );
});

export default AnnotationDetailPopover;
