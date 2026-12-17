import { hfetchResult, hget, joinUri, uri as parentUri } from 'api';
import type { AxiosRequestConfig } from 'axios';
import type { ApiType } from 'lib/types/config';

const uri = () => {
  return joinUri(parentUri(), 'configs');
};

const get = (config?: AxiosRequestConfig): Promise<ApiType | null | undefined> => {
  return hget(uri(), null, config);
};

const getResult = (config?: AxiosRequestConfig) => hfetchResult<ApiType>(uri(), 'get', null, null, config);

export { get, getResult, uri };
