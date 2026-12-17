import { hget, hpost, joinAllUri, joinUri, uri as parentUri } from 'api';
import * as status from 'api/fetchers/status';
import type { AxiosRequestConfig } from 'axios';
import type { FetcherDefinitionsResponse, FetcherResult } from 'lib/types/fetcher';
import type { Selector } from 'lib/types/lookup';

const uri = () => {
  return joinUri(parentUri(), 'fetchers');
};
const get = (config?: AxiosRequestConfig): Promise<FetcherDefinitionsResponse | null | undefined> => {
  return hget(uri(), null, config);
};

const post = (
  fetcherId: string,
  selector: Selector,
  config?: AxiosRequestConfig
): Promise<FetcherResult | null | undefined> => {
  return hpost(joinAllUri(uri(), fetcherId.replace('.', '/')), selector, config);
};

export { get, post, status, uri };
