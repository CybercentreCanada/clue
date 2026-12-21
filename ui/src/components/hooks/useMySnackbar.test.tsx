import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import useMySnackbar from './useMySnackbar';

const { enqueueSnackbar } = vi.hoisted(() => ({ enqueueSnackbar: vi.fn() }));

vi.mock('notistack', () => ({
  useSnackbar: () => ({ enqueueSnackbar, closeSnackbar: vi.fn() })
}));

it('allows a persistent notification without an automatic timeout', () => {
  const { result } = renderHook(() => useMySnackbar());

  act(() => result.current.showErrorMessage('Persistent error', null));

  expect(enqueueSnackbar).toHaveBeenCalledWith(
    'Persistent error',
    expect.objectContaining({ variant: 'error', autoHideDuration: null })
  );
});
