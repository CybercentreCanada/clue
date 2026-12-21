import { hget, joinUri } from 'api';
import { uri as parentUri } from 'api/lookup';
import type { AxiosRequestConfig } from 'axios';
import type { TypesResponse } from 'lib/types/lookup';

export const uri = () => {
  return joinUri(parentUri(), 'types');
};

export const get = (config?: AxiosRequestConfig): Promise<TypesResponse | null | undefined> => {
  return hget(uri(), null, config);
};
