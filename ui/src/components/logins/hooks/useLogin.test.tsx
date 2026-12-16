import { act, renderHook } from '@testing-library/react';
import AppUserProvider from 'commons/components/app/providers/AppUserProvider';
import useAppUser from 'commons/components/app/hooks/useAppUser';
import ModalProvider from 'components/app/providers/ModalProvider';
import useMyModal from 'components/hooks/useMyModal';
import useMyUser, { type AuthenticatedUser } from 'components/hooks/useMyUser';
import { StorageKey } from 'lib/utils/constants';
import { SnackbarProvider } from 'notistack';
import type { PropsWithChildren } from 'react';
import { MemoryRouter } from 'react-router';
import { setStored } from 'utils/localStorage';
import { afterEach, describe, expect, it } from 'vitest';
import useLogin from './useLogin';

const Wrapper = ({ children }: PropsWithChildren) => {
  const user = useMyUser();
  return (
    <MemoryRouter initialEntries={['/login']}>
      <SnackbarProvider>
        <AppUserProvider service={user}>
          <ModalProvider>{children}</ModalProvider>
        </AppUserProvider>
      </SnackbarProvider>
    </MemoryRouter>
  );
};

describe('useLogin', () => {
  afterEach(() => localStorage.clear());

  it('accepts null name and preferred username claims from a stored JWT', () => {
    const claims = { name: null, preferred_username: null, groups: ['analysts'] };
    setStored(StorageKey.APP_TOKEN, `header.${btoa(JSON.stringify(claims))}.signature`);

    const { result } = renderHook(
      () => ({ login: useLogin(), user: useAppUser<AuthenticatedUser>(), modal: useMyModal() }),
      { wrapper: Wrapper }
    );
    act(() => result.current.login.getUser());

    expect(result.current.user.isReady()).toBe(true);
    expect(result.current.user.user).toEqual(claims);
    expect(result.current.modal.content).toBeNull();
  });

  it('retains mixed group claims and makes valid groups available for checks', () => {
    const claims = { name: 'Alex', groups: ['analysts', 42, null, { id: 'other' }] };
    setStored(StorageKey.APP_TOKEN, `header.${btoa(JSON.stringify(claims))}.signature`);

    const { result } = renderHook(
      () => ({ login: useLogin(), user: useAppUser<AuthenticatedUser>(), modal: useMyModal() }),
      { wrapper: Wrapper }
    );
    act(() => result.current.login.getUser());

    expect(result.current.user.isReady()).toBe(true);
    expect(result.current.user.user).toEqual(claims);
    expect(result.current.user.validateProps?.([{ prop: 'groups', value: ['analysts'] }])).toBe(true);
    expect(result.current.user.validateProps?.([{ prop: 'groups', value: ['administrators'] }])).toBe(false);
    expect(result.current.modal.content).toBeNull();
  });
});
