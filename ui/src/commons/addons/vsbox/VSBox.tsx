import { Stack, StackProps } from '@mui/material';
import useAppBar from 'commons/components/app/hooks/useAppBar';
import useAppBarHeight from 'commons/components/app/hooks/useAppBarHeight';
import { createContext, useLayoutEffect, useMemo, useRef, useState } from 'react';

type VSBoxProps = Omit<StackProps, 'top'> & {
  top?: number;
};

type VSBoxState = {
  header?: Element | null;
  content?: Element | null;
  top: number;
  scrollTop: number;
};

export const VSBoxContext = createContext<{ state: VSBoxState; setState?: (state: VSBoxState) => void }>({
  state: { top: 0, scrollTop: 0 }
});

export default function VSBox({ top, children, ...stackProps }: VSBoxProps) {
  const ref = useRef<HTMLDivElement>(null);
  const appbarHeight = useAppBarHeight();
  const { autoHide } = useAppBar();
  const [state, setState] = useState<VSBoxState>({ top: top ?? 0, scrollTop: top ?? 0 });

  useLayoutEffect(() => {
    // const tableHeader = content?.querySelector(':first-child[data-tuitable]') as HTMLDivElement;
    const header = ref.current?.querySelector('[data-vsbox-header]');
    const content = ref.current?.querySelector('[data-vsbox-content]');

    // Explicit top or appbar height.
    const _top = top !== undefined && top !== null ? top : autoHide ? 0 : appbarHeight;

    // We compute scroll top value on demand in order to ensure the
    //  header element is fully rendered.
    const _scrollTop = _top + (header instanceof HTMLElement ? header.offsetHeight : 0);

    setState({ top: _top, scrollTop: _scrollTop, header, content });
  }, [top, appbarHeight, autoHide]);

  const _value = useMemo(() => ({ state, setState }), [state]);

  return (
    <VSBoxContext.Provider value={_value}>
      <Stack id="vs-box" ref={ref} height="fit-content" {...stackProps}>
        {children}
      </Stack>
    </VSBoxContext.Provider>
  );
}
