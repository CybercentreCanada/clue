import type { AppUserService, AppUserValidatedProp } from 'commons/components/app/AppUserService';
import difference from 'lodash-es/difference';
import { useCallback, useMemo, useState } from 'react';

// Login retains only these fields from the response or JWT.
export type AuthenticatedUser = {
  [key: string]: unknown;
  name?: unknown;
  groups?: unknown;
  preferred_username?: unknown;
};

// Application specific hook that will provide configuration to commons [useUser] hook.
const useMyUser = (): AppUserService<AuthenticatedUser> => {
  const [user, setUser] = useState<AuthenticatedUser | null>(null);

  const isReady = useCallback(() => !!user, [user]);

  const validateProps = useCallback(
    (props: AppUserValidatedProp[]) => {
      if (props === undefined) return true;
      if (!user) return false;

      return props.every((propDef: AppUserValidatedProp) => {
        const value = user[propDef.prop];
        if (Array.isArray(value)) {
          return difference(propDef.value, value).length <= 0;
        } else {
          return value === propDef.value;
        }
      });
    },
    [user]
  );

  // We memoize the user config object to prevent unnecessary updates to user provider value.
  return useMemo(
    () => ({
      user,
      setUser,
      isReady,
      validateProps
    }),
    [user, setUser, isReady, validateProps]
  );
};

export default useMyUser;
