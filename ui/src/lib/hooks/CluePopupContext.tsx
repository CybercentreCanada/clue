import type { PopoverProps } from '@mui/material';
import AnnotationDetailPopover from 'lib/components/AnnotationDetailPopover';
import AnnotationPreview from 'lib/components/AnnotationPreview';
import { HIDE_EVENT_ID, SHOW_EVENT_ID } from 'lib/data/event';
import type { Annotation, Selector } from 'lib/types/lookup';
import { safeAddEventListener, safeDispatchEvent } from 'lib/utils/window';
import type { FC, PropsWithChildren } from 'react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createContext } from 'use-context-selector';

type PopupType = 'details' | 'actionResults' | Annotation['type'];

type PopupData = {
  id: number;
  type: PopupType;
  anchorEl: HTMLElement;
  selector: Selector;
  content: React.ReactNode | null;
  popoverProps: Omit<PopoverProps, 'open'>;
};

type PopupState = { status: 'closed' } | ({ status: 'open' } & PopupData) | ({ status: 'closing' } & PopupData);

export interface ShowInfoOptions {
  content?: React.ReactNode;
  onClose?: () => void;
  popoverProps?: Omit<PopoverProps, 'open'>;
}

export interface CluePopupContextType {
  showInfo: (type: PopupType, anchorEl: HTMLElement, value: Selector, options?: ShowInfoOptions) => void;

  closeInfo: (type: PopupType, value: Selector) => void;

  __detailsContent: React.ReactNode | null;
}

export interface PopupEventType {
  type: PopupType;
  value: Selector;
  anchorEl: HTMLElement;
  options?: ShowInfoOptions;
}

export const CluePopupContext = createContext<CluePopupContextType | null>(null);

export const CluePopupProvider: FC<PropsWithChildren> = ({ children }) => {
  const [popupState, setPopupState] = useState<PopupState>({ status: 'closed' });
  const nextPopupId = useRef(0);

  const externalOnClose = useRef<(() => void) | null>(null);

  const showInfo: CluePopupContextType['showInfo'] = useCallback((type, anchorEl, value, options) => {
    safeDispatchEvent(
      new CustomEvent(SHOW_EVENT_ID, {
        detail: {
          type,
          anchorEl,
          value,
          options
        }
      })
    );
  }, []);

  const closeInfo: CluePopupContextType['closeInfo'] = useCallback(
    (type, value) => {
      safeDispatchEvent(
        new CustomEvent(HIDE_EVENT_ID, {
          detail: {
            type,
            value
          }
        })
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleShowPopup = useCallback((event: CustomEvent<PopupEventType>) => {
    const { detail } = event;
    const options = detail.options;
    nextPopupId.current += 1;
    setPopupState({
      status: 'open',
      id: nextPopupId.current,
      type: detail.type,
      anchorEl: detail.anchorEl,
      selector: detail.value,
      content: options?.content ?? null,
      popoverProps: options?.popoverProps ?? {}
    });
    externalOnClose.current = options?.onClose ?? null;
  }, []);

  const handleHidePopup = useCallback(
    (event: CustomEvent<PopupEventType>) => {
      const { detail } = event;
      if (
        popupState.status === 'closed' ||
        detail.type !== popupState.type ||
        popupState.selector.type !== detail.value.type ||
        popupState.selector.value !== detail.value.value
      ) {
        return;
      }

      if (popupState.status === 'closing') return;

      setPopupState({ ...popupState, status: 'closing' });
      externalOnClose.current = null;
    },
    [popupState]
  );

  const finishPopupExit = useCallback((popupId: number) => {
    setPopupState(current => (current.status === 'closing' && current.id === popupId ? { status: 'closed' } : current));
  }, []);

  useEffect(() => {
    const cleanupShow = safeAddEventListener(SHOW_EVENT_ID, handleShowPopup);
    const cleanupHide = safeAddEventListener(HIDE_EVENT_ID, handleHidePopup);

    return () => {
      cleanupShow?.();
      cleanupHide?.();
    };
  }, [handleShowPopup, handleHidePopup]);

  const context = useMemo(
    () => ({
      showInfo,
      closeInfo,
      __detailsContent: popupState.status === 'closed' ? null : popupState.content
    }),
    [closeInfo, popupState, showInfo]
  );

  const activePopup = popupState.status === 'closed' ? null : popupState;
  const detailsTransitionProps = activePopup
    ? {
        ...activePopup.popoverProps.TransitionProps,
        onExited: (node: HTMLElement) => {
          activePopup.popoverProps.TransitionProps?.onExited?.(node);
          finishPopupExit(activePopup.id);
        }
      }
    : undefined;

  return (
    <CluePopupContext.Provider value={context}>
      {children}
      <AnnotationDetailPopover
        {...(activePopup?.popoverProps ?? {})}
        TransitionProps={detailsTransitionProps}
        anchorEl={activePopup?.anchorEl ?? null}
        open={activePopup?.status === 'open' && activePopup.type === 'details'}
        enrichRequest={activePopup?.selector ?? null}
        onClose={() => {
          if (externalOnClose.current) {
            externalOnClose.current();
          } else if (activePopup?.type === 'details') {
            closeInfo('details', activePopup.selector);
          }
        }}
      />
      {activePopup && activePopup.type !== 'details' && (
        <AnnotationPreview
          {...activePopup.popoverProps}
          anchorEl={activePopup.anchorEl}
          open={activePopup.status === 'open'}
          annotationType={activePopup.type}
          enrichRequest={activePopup.selector}
          onExited={() => finishPopupExit(activePopup.id)}
        />
      )}
    </CluePopupContext.Provider>
  );
};
