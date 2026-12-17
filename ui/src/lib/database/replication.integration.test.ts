import api from 'api';
import { addRxPlugin, createRxDatabase, type RxJsonSchema } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { selectorMigrationStrategies } from './index';
import { replicateSelectorCollection } from './replication';
import selectorSchema from './selector.schema.json';
import type { SelectorCollection, SelectorDocType } from './types';

addRxPlugin(RxDBMigrationSchemaPlugin);

vi.mock('api', () => ({
  default: { sync: { get: vi.fn(), post: vi.fn() } },
  joinAllUri: (...parts: string[]) => parts.filter(Boolean).join('/')
}));
vi.mock('api/sync', () => ({ uri: () => '/api/v1/sync' }));

class TestStream {
  static current: TestStream;
  status = 200;
  responseText = '';
  onprogress: (() => void) | null = null;
  constructor() {
    TestStream.current = this;
  }
  open() {}
  setRequestHeader() {}
  send() {}
  abort() {}
  emit(event: unknown) {
    this.responseText += JSON.stringify(event) + '\n';
    this.onprogress?.();
  }
}

const makeDoc = (id: string, updated_at = 100, _deleted = false) => ({
  id,
  type: 'ipv4',
  value: '1.2.3.4',
  source: 'test',
  classification: 'TLP:CLEAR',
  count: 1,
  latency: 0,
  annotations: [],
  updated_at,
  _deleted
});

const cleanups: Array<() => Promise<unknown>> = [];

const setupDb = async (name: string) => {
  const database = await createRxDatabase<{ selectors: SelectorCollection }>({ name, storage: getRxStorageMemory() });
  cleanups.push(() => database.close());
  await database.addCollections({
    selectors: {
      schema: { ...selectorSchema, keyCompression: false } as RxJsonSchema<SelectorDocType>,
      migrationStrategies: selectorMigrationStrategies
    }
  });
  return database.collections.selectors;
};

const startReplication = async (id: string, collection: Awaited<ReturnType<typeof setupDb>>) => {
  const replication = await replicateSelectorCollection(id, collection, {});
  cleanups.push(() => replication.cancel());
  await replication.start();
  await replication.awaitInitialReplication();
  return replication;
};

beforeEach(() => vi.stubGlobal('XMLHttpRequest', TestStream));

afterEach(async () => {
  while (cleanups.length) {
    await cleanups.pop()?.();
  }
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('removes expired documents on live resync and after reconnecting with a checkpoint', async () => {
  const live = makeDoc('expired');
  let server = [live];
  vi.mocked(api.sync.get).mockImplementation(async (_collection, limit, id, timestamp, omitDeleted) =>
    server
      .filter(
        doc =>
          (doc.updated_at > (timestamp ?? 0) || (doc.updated_at === (timestamp ?? 0) && doc.id > (id ?? ''))) &&
          (!omitDeleted || !doc._deleted)
      )
      .slice(0, limit)
  );
  vi.mocked(api.sync.post).mockResolvedValue([]);

  const collection = await setupDb('expiry-integration');
  const replication = await startReplication('expiry-test', collection);
  await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).not.toBeNull());

  server = [{ ...live, updated_at: 101, _deleted: true }];
  TestStream.current.emit({ id: 1, documents: server, checkpoint: { id: 'expired', updated_at: 101 }, resync: true });
  await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).toBeNull());
  expect(api.sync.get).toHaveBeenCalledWith('selectors', 250, 'expired', 100, false, expect.anything());

  server = [{ ...live, updated_at: 102 }];
  TestStream.current.emit({ id: 2, documents: server, checkpoint: { id: 'expired', updated_at: 102 } });
  await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).not.toBeNull());
  await replication.cancel();

  server = [{ ...live, updated_at: 103, _deleted: true }];
  await startReplication('expiry-test', collection);
  await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).toBeNull());
  expect(api.sync.get).toHaveBeenCalledWith('selectors', 250, 'expired', 102, false, expect.anything());
});

it('adopts a server-assigned checkpoint after pushing a new document', async () => {
  vi.mocked(api.sync.get).mockResolvedValue([]);
  vi.mocked(api.sync.post).mockImplementation(async (_collection, rows) => [
    { ...rows[0].newDocumentState, updated_at: 101 }
  ]);

  const collection = await setupDb('checkpoint-integration');
  await startReplication('checkpoint-test', collection);
  await collection.insert(makeDoc('fresh'));
  await vi.waitFor(async () => expect((await collection.findOne('fresh').exec())?.get('updated_at')).toBe(101));
});
