import { hget, hpost, joinUri } from 'api';
import { uri as parentUri } from 'api/auth';
import { MY_LOCAL_STORAGE_PREFIX, StorageKey } from 'lib/utils/constants';
import type { ClueUser } from 'models/entities/ClueUser';

export type PostLoginBody = {
  user?: string;
  password?: string;
  refresh_token?: string | null;
  provider?: string | null;
};

export type LoginResponse = {
  app_token?: string;
  refresh_token?: string;
  provider?: string;
  user?: ClueUser;
};

export const uri = (searchParams?: URLSearchParams) => {
  return joinUri(parentUri(), 'login', searchParams);
};

export const post = (body: PostLoginBody): Promise<LoginResponse | null | undefined> => {
  return hpost(uri(), body);
};

export const get = (search: URLSearchParams): Promise<LoginResponse | null | undefined> => {
  const nonce = localStorage.getItem(`${MY_LOCAL_STORAGE_PREFIX}.${StorageKey.LOGIN_NONCE}`);

  if (nonce) {
    search.set('nonce', JSON.parse(nonce));
    localStorage.removeItem(`${MY_LOCAL_STORAGE_PREFIX}.${StorageKey.LOGIN_NONCE}`);
  }

  return hget(uri(), search);
};
