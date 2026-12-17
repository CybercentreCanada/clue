import type { JSONSchema7 } from 'json-schema';

export interface ActionContextInformation {
  url?: string;
  timestamp?: string;
  language?: string;
  [key: string]: any;
}

export interface ActionDefinition {
  accept_multiple?: boolean;
  action_icon?: string;
  classification: string;
  extra_schema?: JSON;
  format?: string;
  id: string;
  name: string;
  params: JSONSchema7;
  summary?: string;
  supported_types?: string[];
}

interface ActionResultFields<T> {
  summary?: string;
  output?: T;
  format?: string;
  link?: string;
  done?: boolean;
  task_id?: string;
}

export type ActionResult<T = any> =
  | (ActionResultFields<T> & { outcome: 'success'; format: string })
  | (ActionResultFields<T> & { outcome: 'failure' })
  | (ActionResultFields<T> & { outcome: 'pending'; task_id: string });

export type ActionDefinitionsResponse = { [type: string]: ActionDefinition };
