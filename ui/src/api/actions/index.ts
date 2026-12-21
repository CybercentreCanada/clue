import { hget, hpost, joinUri, uri as parentUri } from 'api';
import * as status from 'api/actions/status';
import type { AxiosRequestConfig } from 'axios';
import type { ActionContextInformation, ActionDefinitionsResponse, ActionResult } from 'lib/types/action';
import type { Selector } from 'lib/types/lookup';
import isNil from 'lodash-es/isNil';

export const uri = () => {
  return joinUri(parentUri(), 'actions');
};

const get = (config?: AxiosRequestConfig): Promise<ActionDefinitionsResponse | null | undefined> => {
  return hget(uri(), null, config);
};

const post = (
  actionId: string,
  selectors: Selector | Selector[],
  params: { [index: string]: any },
  context: ActionContextInformation | null,
  options: {
    timeout?: number | null;
  } = { timeout: null },
  config?: AxiosRequestConfig
): Promise<ActionResult | null | undefined> => {
  const searchParams: string[] = [];

  if (!isNil(options.timeout)) {
    searchParams.push(`max_timeout=${options.timeout}`);
  }

  const payload = { ...params };
  if (!Array.isArray(selectors)) {
    payload.selector = selectors;
    payload.selectors = [];
  } else if (selectors.length < 2) {
    payload.selector = selectors[0];
    payload.selectors = [];
  } else {
    payload.selectors = selectors;
  }

  payload.context = context ?? null;

  return hpost(
    joinUri(
      joinUri(uri(), 'execute'),
      actionId.replace('.', '/'),
      searchParams.length > 0 ? new URLSearchParams(searchParams.join('&')) : null
    ),
    payload,
    config
  );
};

export { get, post, status };
