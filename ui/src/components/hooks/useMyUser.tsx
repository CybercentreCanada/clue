import type { AppUserService, AppUserValidatedProp } from 'commons/components/app/AppUserService';
import difference from 'lodash-es/difference';
import { useCallback, useMemo, useState } from 'react';

// Claims read from login responses and JWT payloads are untrusted until normalized.
export type RawLoginClaims = Record<string, unknown>;

export type AuthenticatedUser = {
  [key: string]: unknown;
  name?: unknown;
  groups?: unknown;
  preferred_username?: unknown;
};

/** A typed view of identity and group claims; raw group claims remain available on the user. */
export type AuthenticatedClaims = {
  name: string | null | undefined;
  preferredUsername: string | null | undefined;
  groups: string[];
};

const isRawLoginClaims = (claims: unknown): claims is RawLoginClaims =>
  typeof claims === 'object' && claims !== null && !Array.isArray(claims);

const asNullableString = (value: unknown): string | null | undefined =>
  typeof value === 'string' || value === null ? value : undefined;

const asStringGroups = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((group: unknown): group is string => typeof group === 'string') : [];

export const selectLoginClaims = (claims: unknown): AuthenticatedUser | null => {
  if (!isRawLoginClaims(claims)) return null;

  const user: AuthenticatedUser = {};
  for (const key of ['name', 'preferred_username', 'groups'] as const) {
    if (Object.prototype.hasOwnProperty.call(claims, key)) user[key] = claims[key];
  }
  return user;
};

export const getAuthenticatedClaims = (user: AuthenticatedUser): AuthenticatedClaims => ({
  name: asNullableString(user.name),
  preferredUsername: asNullableString(user.preferred_username),
  groups: asStringGroups(user.groups)
});

// Application specific hook that will provide configuration to commons [useUser] hook.
const useMyUser = (): AppUserService<AuthenticatedUser> => {
  const [user, setUser] = useState<AuthenticatedUser | null>(null);
  const claims = useMemo(() => (user ? getAuthenticatedClaims(user) : null), [user]);

  const isReady = useCallback(() => !!user, [user]);

  const validateProps = useCallback(
    (props: AppUserValidatedProp[]) => {
      if (props === undefined) return true;
      if (!user) return false;

      return props.every((propDef: AppUserValidatedProp) => {
        if (propDef.prop === 'groups') {
          const requestedGroups: unknown = propDef.value;
          return (
            Array.isArray(requestedGroups) &&
            requestedGroups.every(
              (group: unknown) => typeof group === 'string' && (claims?.groups ?? []).includes(group)
            )
          );
        }
        if (propDef.prop === 'name' || propDef.prop === 'preferred_username') {
          const value = propDef.prop === 'name' ? claims?.name : claims?.preferredUsername;
          return value !== undefined && value === propDef.value;
        }
        const value = user[propDef.prop];
        if (Array.isArray(value)) {
          return difference(propDef.value, value).length <= 0;
        } else {
          return value === propDef.value;
        }
      });
    },
    [claims, user]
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
