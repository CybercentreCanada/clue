import { createRxDatabase, type RxJsonSchema } from 'rxdb';
import { getRxStorageMemory } from 'rxdb/plugins/storage-memory';
import { afterEach, expect, it, vi } from 'vitest';
import type { SelectorDocType } from './types';
import selectorSchema from './selector.schema.json';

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
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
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

afterEach(() => vi.unstubAllGlobals());

it('removes expired documents on live resync and after reconnecting with a checkpoint', async () => {
  vi.stubGlobal('XMLHttpRequest', TestStream);
  const { default: api } = await import('api');
  const { replicateSelectorCollection } = await import('./replication');
  const live = {
    id: 'expired',
    type: 'ipv4',
    value: '1.2.3.4',
    source: 'test',
    classification: 'TLP:CLEAR',
    count: 1,
    latency: 0,
    annotations: [],
    updated_at: 100,
    _deleted: false
  };
  let server = [live];
  vi.mocked(api.sync.get).mockImplementation(async (_collection, limit, id, timestamp, omitDeleted) =>
    server
      .filter(
        doc =>
          (doc.updated_at > timestamp || (doc.updated_at === timestamp && doc.id > id)) &&
          (!omitDeleted || !doc._deleted)
      )
      .slice(0, limit)
  );
  vi.mocked(api.sync.post).mockResolvedValue([]);

  const database = await createRxDatabase({ name: 'expiry-integration', storage: getRxStorageMemory() });
  await database.addCollections({
    selectors: { schema: { ...selectorSchema, keyCompression: false } as RxJsonSchema<SelectorDocType> }
  });
  const collection = database.collections.selectors;
  let replication = await replicateSelectorCollection('expiry-test', collection, {});
  try {
    await replication.start();
    await replication.awaitInitialReplication();
    await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).not.toBeNull());

    server = [{ ...live, updated_at: 101, _deleted: true }];
    TestStream.current.emit({ id: 1, documents: server, checkpoint: { id: 'expired', updated_at: 101 }, resync: true });
    await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).toBeNull());

    server = [{ ...live, updated_at: 102 }];
    TestStream.current.emit({ id: 2, documents: server, checkpoint: { id: 'expired', updated_at: 102 } });
    await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).not.toBeNull());
    await replication.cancel();

    server = [{ ...live, updated_at: 103, _deleted: true }];
    replication = await replicateSelectorCollection('expiry-test', collection, {});
    await replication.start();
    await replication.awaitInitialReplication();
    await vi.waitFor(async () => expect(await collection.findOne('expired').exec()).toBeNull());
    expect(api.sync.get).toHaveBeenCalledWith('selectors', 250, 'expired', 102, false, expect.anything());
  } finally {
    await replication.cancel();
    await database.close();
  }
});

it('adopts a server-assigned checkpoint after pushing a new document', async () => {
  vi.stubGlobal('XMLHttpRequest', TestStream);
  const { default: api } = await import('api');
  const { replicateSelectorCollection } = await import('./replication');
  vi.mocked(api.sync.get).mockResolvedValue([]);
  vi.mocked(api.sync.post).mockImplementation(async (_collection, rows) => [
    { ...rows[0].newDocumentState, updated_at: 101 }
  ]);

  const database = await createRxDatabase({ name: 'checkpoint-integration', storage: getRxStorageMemory() });
  await database.addCollections({
    selectors: { schema: { ...selectorSchema, keyCompression: false } as RxJsonSchema<SelectorDocType> }
  });
  const collection = database.collections.selectors;
  const replication = await replicateSelectorCollection('checkpoint-test', collection, {});
  try {
    await replication.start();
    await replication.awaitInitialReplication();
    await collection.insert({
      id: 'fresh',
      type: 'ipv4',
      value: '1.2.3.4',
      source: 'test',
      classification: 'TLP:CLEAR',
      count: 1,
      latency: 0,
      annotations: [],
      updated_at: 100,
      _deleted: false
    });
    await vi.waitFor(async () => {
      const doc = await collection.findOne('fresh').exec();
      expect(doc?.get('updated_at')).toBe(101);
    });
  } finally {
    await replication.cancel();
    await database.close();
  }
});
