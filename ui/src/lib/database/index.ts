import throttle from 'lodash-es/throttle';
import { addRxPlugin, createRxDatabase, type RxJsonSchema } from 'rxdb';
import { RxDBJsonDumpPlugin } from 'rxdb/plugins/json-dump';
import { wrappedKeyCompressionStorage } from 'rxdb/plugins/key-compression';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageLocalstorage } from 'rxdb/plugins/storage-localstorage';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { RxDBUpdatePlugin } from 'rxdb/plugins/update';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';

import { REPLICATE } from 'lib/utils/constants';
import { RxDBStatePlugin } from 'rxdb/plugins/state';
import { REPLICATORS } from './globals';
import { replicateSelectorCollection } from './replication';
import selectorSchema from './selector.schema.json';
import statusSchema from './status.schema.json';
import type {
  ClueDatabase,
  ClueDatabaseCollections,
  DatabaseConfig,
  SelectorDocMethods,
  SelectorDocType,
  SelectorDocument,
  StatusCollection,
  StatusCollectionMethods,
  StatusDocMethods,
  StatusDocType,
  StatusDocument
} from './types';

const checkVitest = () => {
  try {
    return !!process?.env?.VITEST;
  } catch {
    return false;
  }
};
const IS_VITEST = checkVitest();

export const selectorMigrationStrategies = {
  1: (oldDoc: SelectorDocType) => oldDoc
};

const selectorMethods: SelectorDocMethods = {
  getAnnotations: function (this: SelectorDocument) {
    return this.annotations.map(annotation => ({
      ...annotation,
      latency: this.latency,
      classification: this.classification
    }));
  }
};

const statusMethods: StatusDocMethods = {
  toSelector: function (this: StatusDocument) {
    return {
      type: this.type,
      value: this.value,
      classification: this.classification
    };
  }
};

const queuedValues: StatusDocType[] = [];
const listeners: ((doc: StatusDocument[]) => void)[] = [];
const _process = throttle(
  async (_collection: StatusCollection) => {
    if (_collection.closed) {
      // eslint-disable-next-line no-console
      console.warn(_collection.name, 'is closed');
      return;
    }

    const _listeners = [...listeners];
    _collection
      .bulkInsert([...queuedValues])
      .then(({ success }) => _listeners.forEach(_listener => _listener(success)));

    queuedValues.length = 0;
    listeners.length = 0;
  },
  50,
  { leading: false, trailing: true }
);

const statusStatics: StatusCollectionMethods = {
  queueInsert: function (this: StatusCollection, value: StatusDocType) {
    const existingIndex = queuedValues.findIndex(v => v.id === value.id);
    if (existingIndex === -1) {
      queuedValues.push(value);
    } else {
      // Replace the existing queued value with the latest payload
      // to avoid inserting the same StatusDocType multiple times.
      // eslint-disable-next-line no-console
      console.debug(`Updating existing queued entry ${value.type}:${value.value}`);
      queuedValues[existingIndex] = value;
    }

    _process(this);

    return new Promise((res, rej) => {
      listeners.push(docs => {
        const result = docs.find(({ id }) => id === value.id);

        if (result) {
          res(result);
        } else {
          rej();
        }
      });
    });
  }
};

const buildDatabase = async (_config: DatabaseConfig = {}) => {
  const config: DatabaseConfig = {
    storageType: 'memory',
    testing: IS_VITEST,
    devMode: !import.meta.env.PROD,
    replicate: REPLICATE && !IS_VITEST,
    baseURL: undefined,
    getToken: undefined,
    ..._config
  };

  addRxPlugin(RxDBUpdatePlugin);
  addRxPlugin(RxDBJsonDumpPlugin);
  addRxPlugin(RxDBStatePlugin);
  addRxPlugin(RxDBMigrationSchemaPlugin);

  /* v8 ignore next 10 -- @preserve */
  if (config.devMode) {
    await import('rxdb/plugins/dev-mode').then(module => {
      addRxPlugin(module.RxDBDevModePlugin);

      if (config.testing) {
        module.disableWarnings();
      }
    });
  }

  const database: ClueDatabase = await createRxDatabase<ClueDatabaseCollections>({
    name: 'clue',

    /* v8 ignore next 7 -- @preserve */
    storage:
      config.storageType === 'memory'
        ? wrappedValidateAjvStorage({ storage: getRxStorageMemory() })
        : wrappedKeyCompressionStorage({
            storage: wrappedValidateAjvStorage({
              storage: getRxStorageLocalstorage({ localStorage: sessionStorage })
            })
          }),
    closeDuplicates: true,
    allowSlowCount: config.devMode
  });

  const resolvedSelectorSchema: RxJsonSchema<SelectorDocType> = {
    ...(selectorSchema as RxJsonSchema<SelectorDocType>),
    keyCompression: config.storageType !== 'memory'
  };
  const resolvedStatusSchema: RxJsonSchema<StatusDocType> = {
    ...(statusSchema as RxJsonSchema<StatusDocType>),
    keyCompression: config.storageType !== 'memory'
  };

  await database.addCollections({
    selectors: {
      schema: resolvedSelectorSchema,
      methods: selectorMethods,
      migrationStrategies: selectorMigrationStrategies
    },
    status: {
      schema: resolvedStatusSchema,
      methods: statusMethods,
      statics: statusStatics
    }
  });

  if (config.replicate) {
    const id = Date.now().toString();
    REPLICATORS[id] = await replicateSelectorCollection(id, database.selectors, config);
  }

  try {
    if (database.status && !database.status.closed) {
      await database.status.find({ selector: { status: 'in-progress' } }).remove();
    }
    /* v8 ignore next 3 @preserve*/
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn('Error on status wipe:', e);
  }

  return database;
};

export default buildDatabase;
