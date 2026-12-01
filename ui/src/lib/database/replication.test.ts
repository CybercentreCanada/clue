import type { AxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { ClueReplicationError } from './errors';
import type { Checkpoint } from './sync';
import type { DatabaseConfig, SelectorCollection, SelectorDocType } from './types';

// ── Mocks ────────────────────────────────────────────────────────────────────

vi.mock('api', () => {
  const sync = {
    get: vi.fn(),
    post: vi.fn()
  };
  return {
    default: { sync },
    joinAllUri: (...parts: string[]) => parts.filter(Boolean).join('/')
  };
});

vi.mock('api/sync', () => ({
  uri: () => '/api/v1/sync'
}));

vi.mock('lodash-es', () => ({
  last: <T>(arr: T[]): T | undefined => arr[arr.length - 1]
}));

// Capture the config passed to replicateRxCollection so we can invoke handlers manually.
let capturedConfig: any = null;
const mockErrorSubject = { subscribe: vi.fn() };

vi.mock('rxdb/plugins/replication', () => ({
  replicateRxCollection: vi.fn((config: any) => {
    capturedConfig = config;
    return {
      error$: mockErrorSubject,
      isStoppedOrPaused: vi.fn(() => false),
      start: vi.fn(async () => {
        capturedConfig.pull.stream$.subscribe();
      })
    };
  })
}));

// ── Lazy imports (must come after vi.mock) ───────────────────────────────────

const getApi = async () => (await import('api')).default;
const getReplicate = async () => (await import('rxdb/plugins/replication')).replicateRxCollection as Mock;
const getReplicateSelectorCollection = async () => (await import('./replication')).replicateSelectorCollection;

// ── Helpers ──────────────────────────────────────────────────────────────────

const buildMockCollection = (overrides: Partial<SelectorCollection> = {}): SelectorCollection =>
  ({
    name: 'selectors',
    closed: false,
    synced: false,
    onClose: [] as (() => void)[],
    ...overrides
  }) as unknown as SelectorCollection;

const buildMockConfig = (overrides: Partial<DatabaseConfig> = {}): DatabaseConfig => ({
  baseURL: 'http://localhost:5000',
  getToken: () => 'test-token',
  ...overrides
});

const buildSelectorDoc = (
  id: string,
  updatedAt = Date.now()
): SelectorDocType & { updated_at: number; _deleted: boolean } => ({
  id,
  source: 'test',
  type: 'ip',
  value: '1.2.3.4',
  classification: 'TLP:WHITE',
  count: 1,
  latency: 50,
  annotations: [],
  updated_at: updatedAt,
  _deleted: false
});

const DUMMY_ID = 'dummy id';

// ── Suite ────────────────────────────────────────────────────────────────────

describe('replicateSelectorCollection', () => {
  let api: Awaited<ReturnType<typeof getApi>>;
  let replicateRxCollectionMock: Mock;
  let replicateSelectorCollection: Awaited<ReturnType<typeof getReplicateSelectorCollection>>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    capturedConfig = null;

    api = await getApi();
    replicateRxCollectionMock = await getReplicate();
    replicateSelectorCollection = await getReplicateSelectorCollection();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // ── Setup ────────────────────────────────────────────────────────────────

  describe('Setup', () => {
    it('should call replicateRxCollection with the correct options', async () => {
      const collection = buildMockCollection();
      await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());

      expect(replicateRxCollectionMock).toHaveBeenCalledTimes(1);

      const opts = capturedConfig;
      expect(opts.collection).toBe(collection);
      expect(opts.replicationIdentifier).toBe('clue-replication-selectors');
      expect(opts.autoStart).toBe(false);
      expect(opts.live).toBe(true);
      expect(opts.retryTime).toBe(10000);
      expect(opts.waitForLeadership).toBe(false);
    });

    it('should set correct batch sizes', async () => {
      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());

      expect(capturedConfig.push.batchSize).toBe(50);
      expect(capturedConfig.pull.batchSize).toBe(250);
    });

    it('should use the configured pull batch size', async () => {
      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig({ pullBatchSize: 100 }));

      expect(capturedConfig.pull.batchSize).toBe(100);
    });

    it('should subscribe to the error stream', async () => {
      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());

      expect(mockErrorSubject.subscribe).toHaveBeenCalledWith(expect.any(Function));
    });

    it('should use collection name in replication identifier', async () => {
      const collection = buildMockCollection({ name: 'custom-collection' } as any);
      await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());

      expect(capturedConfig.replicationIdentifier).toBe('clue-replication-custom-collection');
    });
  });

  // ── Push handler ─────────────────────────────────────────────────────────

  describe('Push handler', () => {
    it('should call api.sync.post with correct arguments', async () => {
      const docs = [{ newDocumentState: buildSelectorDoc('push-1') }];
      const config = buildMockConfig();
      vi.mocked(api.sync.post).mockResolvedValueOnce([]);

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      const result = await capturedConfig.push.handler(docs);

      expect(api.sync.post).toHaveBeenCalledWith(
        'selectors',
        docs,
        expect.objectContaining({
          baseURL: 'http://localhost:5000',
          headers: expect.objectContaining({ Authorization: 'Bearer test-token' })
        })
      );
      expect(result).toEqual([]);
    });

    it('should include authorization header from config.getToken', async () => {
      vi.mocked(api.sync.post).mockResolvedValueOnce([]);
      const config = buildMockConfig({ getToken: () => 'my-secret-token' });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.push.handler([]);

      const calledConfig = vi.mocked(api.sync.post).mock.calls[0][2] as AxiosRequestConfig;
      expect(calledConfig.headers!.Authorization).toBe('Bearer my-secret-token');
    });

    it('should not include authorization header when getToken is undefined', async () => {
      vi.mocked(api.sync.post).mockResolvedValueOnce([]);
      const config = buildMockConfig({ getToken: undefined });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.push.handler([]);

      const calledConfig = vi.mocked(api.sync.post).mock.calls[0][2] as AxiosRequestConfig;
      expect(calledConfig.headers!.Authorization).toBeUndefined();
    });

    it('should reject before setup when getToken returns a falsey token', async () => {
      const config = buildMockConfig({ getToken: () => '' });

      await expect(replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config)).rejects.toThrow(
        'getToken must return a token when configured'
      );
      expect(api.sync.post).not.toHaveBeenCalled();
    });

    it('should apply onNetworkCall transform to request config', async () => {
      vi.mocked(api.sync.post).mockResolvedValueOnce([]);
      const config = buildMockConfig({
        onNetworkCall: (cfg: AxiosRequestConfig) => ({ ...cfg, timeout: 9999 })
      });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.push.handler([]);

      const calledConfig = vi.mocked(api.sync.post).mock.calls[0][2] as AxiosRequestConfig;
      expect(calledConfig.timeout).toBe(9999);
    });
  });

  // ── Pull handler ─────────────────────────────────────────────────────────

  describe('Pull handler', () => {
    it('should call api.sync.get with null id and 0 timestamp when no checkpoint', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await capturedConfig.pull.handler(null);

      expect(api.sync.get).toHaveBeenCalledWith(
        'selectors',
        250,
        null,
        0,
        true,
        expect.objectContaining({ baseURL: 'http://localhost:5000' })
      );
    });

    it('should call api.sync.get with checkpoint values when checkpoint provided', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);
      const checkpoint: Checkpoint = { id: 'abc-123', last_updated: 1700000000 };

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await capturedConfig.pull.handler(checkpoint);

      expect(api.sync.get).toHaveBeenCalledWith(
        'selectors',
        250,
        'abc-123',
        1700000000,
        false,
        expect.objectContaining({ baseURL: 'http://localhost:5000' })
      );
    });

    it('should include authorization header from config.getToken', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);
      const config = buildMockConfig({ getToken: () => 'pull-token' });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.pull.handler(null);

      const calledConfig = vi.mocked(api.sync.get).mock.calls[0][5] as AxiosRequestConfig;
      expect(calledConfig.headers!.Authorization).toBe('Bearer pull-token');
    });

    it('should reject before setup when getToken returns a falsey token', async () => {
      const config = buildMockConfig({ getToken: () => '' });

      await expect(replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config)).rejects.toThrow(
        'getToken must return a token when configured'
      );
      expect(api.sync.get).not.toHaveBeenCalled();
    });

    it('should apply onNetworkCall transform to request config', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);
      const config = buildMockConfig({
        onNetworkCall: (cfg: AxiosRequestConfig) => ({ ...cfg, withCredentials: true })
      });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.pull.handler(null);

      const calledConfig = vi.mocked(api.sync.get).mock.calls[0][5] as AxiosRequestConfig;
      expect(calledConfig.withCredentials).toBe(true);
    });

    it('should return null checkpoint when result is empty', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      const result = await capturedConfig.pull.handler(null);

      expect(result).toEqual({ documents: [], checkpoint: null });
    });

    it('should return checkpoint from last result document', async () => {
      const docs = [buildSelectorDoc('doc-1', 1000), buildSelectorDoc('doc-2', 2000)];
      vi.mocked(api.sync.get).mockResolvedValueOnce(docs);

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      const result = await capturedConfig.pull.handler(null);

      expect(result).toEqual({
        documents: docs,
        checkpoint: { id: 'doc-2', last_updated: 2000 }
      });
    });

    it('should set collection.synced to true when result length < PULL_BATCH_SIZE', async () => {
      const collection = buildMockCollection();
      vi.mocked(api.sync.get).mockResolvedValueOnce([buildSelectorDoc('doc-1')]);

      await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      await capturedConfig.pull.handler(null);

      expect(collection.synced).toBe(true);
    });

    it('should not set collection.synced when result length equals PULL_BATCH_SIZE', async () => {
      const collection = buildMockCollection();
      const docs = Array.from({ length: 250 }, (_, i) => buildSelectorDoc(`doc-${i}`));
      vi.mocked(api.sync.get).mockResolvedValueOnce(docs);

      await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      await capturedConfig.pull.handler(null);

      expect(collection.synced).toBe(false);
    });

    it('should use the configured pull batch size for the request limit and sync completion', async () => {
      const collection = buildMockCollection();
      const docs = Array.from({ length: 1000 }, (_, i) => buildSelectorDoc(`doc-${i}`));
      vi.mocked(api.sync.get).mockResolvedValueOnce(docs);

      await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig({ pullBatchSize: 1000 }));
      await capturedConfig.pull.handler(null);

      expect(capturedConfig.pull.batchSize).toBe(1000);
      expect(api.sync.get).toHaveBeenCalledWith('selectors', 1000, null, 0, true, expect.any(Object));
      expect(collection.synced).toBe(false);
    });
  });

  // ── Stream (SSE via XMLHttpRequest) ──────────────────────────────────────

  describe('Stream', () => {
    let xhrInstances: any[];

    beforeEach(() => {
      vi.clearAllTimers();

      xhrInstances = [];

      const MockXHR: any = vi.fn(function MockXHRConstructor() {
        const instance = {
          open: vi.fn(),
          send: vi.fn(),
          abort: vi.fn(),
          setRequestHeader: vi.fn(),
          responseText: '',
          status: 200,
          readyState: 3,
          onload: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onprogress: null as (() => void) | null
        };
        xhrInstances.push(instance);
        return instance;
      });

      vi.stubGlobal('XMLHttpRequest', MockXHR);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('should not open a stream until replication starts', async () => {
      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());

      expect(xhrInstances).toHaveLength(0);
    });

    it('should open connection without auth header when getToken is undefined', async () => {
      const replication = await replicateSelectorCollection(
        DUMMY_ID,
        buildMockCollection(),
        buildMockConfig({ getToken: undefined })
      );
      await replication.start();

      expect(xhrInstances).toHaveLength(1);
      const xhr = xhrInstances[0];
      expect(xhr.setRequestHeader).not.toHaveBeenCalledWith('Authorization', expect.any(String));
    });

    it('should reject without opening a stream when getToken returns a falsey token', async () => {
      const config = buildMockConfig({ getToken: () => '' });

      await expect(replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config)).rejects.toThrow(
        'getToken must return a token when configured'
      );
      expect(xhrInstances).toHaveLength(0);
      expect(api.sync.get).not.toHaveBeenCalled();
      expect(api.sync.post).not.toHaveBeenCalled();
    });

    it('should open connection with correct URL and auth header', async () => {
      const replication = await replicateSelectorCollection(
        DUMMY_ID,
        buildMockCollection({ name: 'selectors' } as any),
        buildMockConfig()
      );
      await replication.start();

      expect(xhrInstances).toHaveLength(1);
      const xhr = xhrInstances[0];
      expect(xhr.open).toHaveBeenCalledWith('GET', 'http://localhost:5000/api/v1/sync/selectors/stream', true);
      expect(xhr.setRequestHeader).toHaveBeenCalledWith('Accept', 'text/event-stream');
      expect(xhr.setRequestHeader).toHaveBeenCalledWith('Authorization', 'Bearer test-token');
      expect(xhr.send).toHaveBeenCalled();
    });

    it('should register an abort handler on collection.onClose', async () => {
      const collection = buildMockCollection();

      const replication = await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      await replication.start();

      expect(collection.onClose.length).toBeGreaterThan(1);

      const xhr = xhrInstances[0];
      // Trigger the close handler
      (collection.onClose as (() => void)[])[1]();
      expect(xhr.abort).toHaveBeenCalled();
    });

    it('should reconnect on load event', async () => {
      const collection = buildMockCollection();

      const replication = await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      await replication.start();

      expect(xhrInstances).toHaveLength(1);
      const xhr = xhrInstances[0];

      // Trigger the load event (connection ended)
      xhr.onload?.();

      // Advance through reconnect timeout
      await vi.advanceTimersByTimeAsync(1000);

      // Should have opened a second connection
      expect(xhrInstances).toHaveLength(2);
    });

    it('should reconnect on error event', async () => {
      const collection = buildMockCollection();

      const replication = await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      await replication.start();

      expect(xhrInstances).toHaveLength(1);
      const xhr = xhrInstances[0];

      xhr.onerror?.();

      await vi.advanceTimersByTimeAsync(1000);

      expect(xhrInstances).toHaveLength(2);
    });

    it('should report a typed 401 once and stop when the callback declines recovery', async () => {
      const onReplicationError = vi.fn((_error: ClueReplicationError) => false);
      const config = buildMockConfig({ onReplicationError });
      const collection = buildMockCollection({ synced: true });
      await replicateSelectorCollection(DUMMY_ID, collection, config);
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      const xhr = xhrInstances[0];
      xhr.status = 401;
      xhr.responseText = '{"message":"private response body"}\n';
      xhr.onprogress?.();
      xhr.readyState = 4;
      xhr.onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      const error = onReplicationError.mock.calls[0]![0];
      expect(error).toBeInstanceOf(ClueReplicationError);
      expect(error).toMatchObject({
        name: 'ClueReplicationError',
        status: 401,
        url: 'http://localhost:5000/api/v1/sync/selectors/stream',
        collection: 'selectors'
      });
      expect(error.message).not.toContain('test-token');
      expect(JSON.stringify(error)).not.toContain('private response body');
      expect(emitted).toEqual([]);

      await vi.advanceTimersByTimeAsync(120000);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should safely report a 401 to the console and stop when no callback is configured', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await replication.start();

      xhrInstances[0].status = 401;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError.mock.calls[0][0]).toBeInstanceOf(ClueReplicationError);
      await vi.advanceTimersByTimeAsync(120000);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should stop after a rejected 401 callback without an unhandled rejection', async () => {
      const onReplicationError = vi.fn(() => Promise.reject(new Error('refresh failed')));
      const replication = await replicateSelectorCollection(
        DUMMY_ID,
        buildMockCollection(),
        buildMockConfig({ onReplicationError })
      );
      await replication.start();

      xhrInstances[0].status = 401;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(120000);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should stop after a throwing 401 callback', async () => {
      const onReplicationError = vi.fn(() => {
        throw new Error('refresh failed');
      });
      const replication = await replicateSelectorCollection(
        DUMMY_ID,
        buildMockCollection(),
        buildMockConfig({ onReplicationError })
      );
      await replication.start();

      xhrInstances[0].status = 401;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(120000);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should not resume after a 401 when the callback leaves the token unchanged', async () => {
      const onReplicationError = vi.fn((_error: ClueReplicationError) => true);
      const config = buildMockConfig({ onReplicationError });
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await replication.start();

      xhrInstances[0].status = 401;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should not resume after a 401 when no nonempty token is available', async () => {
      const onReplicationError = vi.fn(() => true);
      const config = buildMockConfig({ getToken: undefined, onReplicationError });
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await replication.start();

      xhrInstances[0].status = 401;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should immediately resume a 401 stream with a refreshed nonempty token', async () => {
      let token = 'expired-token';
      const onReplicationError = vi.fn(() => {
        token = 'refreshed-token';
        return true;
      });
      const config = buildMockConfig({ getToken: () => token, onReplicationError });
      const collection = buildMockCollection();
      await replicateSelectorCollection(DUMMY_ID, collection, config);
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      xhrInstances[0].status = 401;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      expect(xhrInstances).toHaveLength(2);
      expect(xhrInstances[1].setRequestHeader).toHaveBeenCalledWith('Authorization', 'Bearer refreshed-token');
      expect(emitted).toEqual([]);
    });

    it.each([{ subsequentToken: 'expired-token' }, { subsequentToken: '' }])(
      'should use the validated refreshed token instead of rereading a subsequent $subsequentToken token',
      async ({ subsequentToken }) => {
        const getToken = vi
          .fn()
          .mockReturnValueOnce('expired-token')
          .mockReturnValueOnce('expired-token')
          .mockReturnValueOnce('refreshed-token')
          .mockReturnValueOnce(subsequentToken);
        const onReplicationError = vi.fn((_error: ClueReplicationError) => true);
        const replication = await replicateSelectorCollection(
          DUMMY_ID,
          buildMockCollection(),
          buildMockConfig({ getToken, onReplicationError })
        );
        await replication.start();

        xhrInstances[0].status = 401;
        xhrInstances[0].onload?.();
        await vi.advanceTimersByTimeAsync(0);

        expect(getToken).toHaveBeenCalledTimes(3);
        expect(xhrInstances).toHaveLength(2);
        expect(xhrInstances[1].setRequestHeader).toHaveBeenCalledWith('Authorization', 'Bearer refreshed-token');
      }
    );

    it('should emit exactly one RESYNC after pending 401 recovery succeeds on a synced collection', async () => {
      let resolveRecovery: ((value: boolean) => void) | undefined;
      let token = 'expired-token';
      const onReplicationError = vi.fn(
        () =>
          new Promise<boolean>(resolve => {
            resolveRecovery = resolve;
          })
      );
      const collection = buildMockCollection({ synced: true });
      await replicateSelectorCollection(
        DUMMY_ID,
        collection,
        buildMockConfig({ getToken: () => token, onReplicationError })
      );
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      const xhr = xhrInstances[0];
      xhr.status = 401;
      xhr.onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(emitted).toEqual([]);
      expect(xhrInstances).toHaveLength(1);

      token = 'refreshed-token';
      resolveRecovery?.(true);
      await vi.advanceTimersByTimeAsync(0);

      expect(xhrInstances).toHaveLength(2);
      expect(xhrInstances[1].setRequestHeader).toHaveBeenCalledWith('Authorization', 'Bearer refreshed-token');
      expect(emitted).toEqual(['RESYNC']);

      xhr.onload?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(emitted).toEqual(['RESYNC']);
    });

    it('should stop after a 403 and surface the terminal HTTP failure once', async () => {
      const onReplicationError = vi.fn((_error: ClueReplicationError) => true);
      const replication = await replicateSelectorCollection(
        DUMMY_ID,
        buildMockCollection(),
        buildMockConfig({ onReplicationError })
      );
      await replication.start();

      xhrInstances[0].status = 403;
      xhrInstances[0].onprogress?.();
      xhrInstances[0].readyState = 4;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      expect(onReplicationError.mock.calls[0]![0]).toMatchObject({ status: 403 });
      await vi.advanceTimersByTimeAsync(120000);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should ignore a 500 response body and keep exponential backoff', async () => {
      const onReplicationError = vi.fn(() => false);
      const collection = buildMockCollection();
      await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig({ onReplicationError }));
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      const errorBody = JSON.stringify({
        id: 500,
        documents: [buildSelectorDoc('must-not-be-emitted')],
        checkpoint: { id: 'must-not-be-emitted', last_updated: 500 }
      });
      xhrInstances[0].status = 500;
      xhrInstances[0].responseText = `${errorBody}\n`;
      xhrInstances[0].onprogress?.();
      xhrInstances[0].readyState = 4;
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(0);

      expect(onReplicationError).toHaveBeenCalledTimes(1);
      expect(emitted).toEqual([]);
      await vi.advanceTimersByTimeAsync(999);
      expect(xhrInstances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(xhrInstances).toHaveLength(2);

      xhrInstances[1].status = 0;
      xhrInstances[1].onerror?.();
      await vi.advanceTimersByTimeAsync(1999);
      expect(xhrInstances).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(xhrInstances).toHaveLength(3);
    });

    it('should not reconnect after closing while a 401 recovery callback is pending', async () => {
      let resolveRecovery: ((value: boolean) => void) | undefined;
      let token = 'expired-token';
      const onReplicationError = vi.fn(
        () =>
          new Promise<boolean>(resolve => {
            resolveRecovery = resolve;
          })
      );
      const collection = buildMockCollection();
      collection.synced = true;
      await replicateSelectorCollection(
        DUMMY_ID,
        collection,
        buildMockConfig({ getToken: () => token, onReplicationError })
      );
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      const xhr = xhrInstances[0];
      xhr.status = 401;
      xhr.onload?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(onReplicationError).toHaveBeenCalledTimes(1);

      collection.closed = true as any;
      (collection.onClose as (() => void)[]).forEach(handler => handler());
      token = 'refreshed-token';
      resolveRecovery?.(true);
      await vi.advanceTimersByTimeAsync(0);

      expect(xhr.abort).toHaveBeenCalledTimes(1);
      expect(xhrInstances).toHaveLength(1);
      expect(emitted).toEqual([]);
    });

    it('should not reconnect when collection is closed', async () => {
      const collection = buildMockCollection();

      const replication = await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      await replication.start();

      const xhr = xhrInstances[0];

      // Close the collection before triggering reconnect
      collection.closed = true as any;
      xhr.onload?.();

      await vi.advanceTimersByTimeAsync(1000);

      // Should NOT have opened another connection
      expect(xhrInstances).toHaveLength(1);
    });

    it('should use exponential backoff for reconnections capped at 60 seconds', async () => {
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await replication.start();

      // First connection
      expect(xhrInstances).toHaveLength(1);

      // Trigger load with initial timeout=1000
      xhrInstances[0].onload?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(xhrInstances).toHaveLength(2);

      // Second reconnect should double: 2000ms
      xhrInstances[1].onload?.();
      await vi.advanceTimersByTimeAsync(1999);
      expect(xhrInstances).toHaveLength(2); // not yet
      await vi.advanceTimersByTimeAsync(1);
      expect(xhrInstances).toHaveLength(3);

      // Third reconnect: 4000ms
      xhrInstances[2].onload?.();
      await vi.advanceTimersByTimeAsync(3999);
      expect(xhrInstances).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(xhrInstances).toHaveLength(4);

      for (const delay of [8000, 16000, 32000, 60000, 60000]) {
        const previousConnectionCount = xhrInstances.length;
        xhrInstances[previousConnectionCount - 1].onload?.();
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(xhrInstances).toHaveLength(previousConnectionCount);
        await vi.advanceTimersByTimeAsync(1);
        expect(xhrInstances).toHaveLength(previousConnectionCount + 1);
      }
    });

    it('should clear a pending retry when the collection closes', async () => {
      const collection = buildMockCollection();
      const replication = await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      await replication.start();

      const xhr = xhrInstances[0];
      xhr.onerror?.();
      collection.closed = true as any;
      (collection.onClose as (() => void)[]).forEach(handler => handler());

      await vi.advanceTimersByTimeAsync(120000);
      expect(xhr.abort).toHaveBeenCalledTimes(1);
      expect(xhrInstances).toHaveLength(1);
    });

    it('should parse and emit events from progress data', async () => {
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await replication.start();

      const xhr = xhrInstances[0];
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));
      const event = {
        id: 1,
        documents: [buildSelectorDoc('stream-1')],
        checkpoint: { id: 'stream-1', last_updated: 1000 }
      };

      xhr.responseText = JSON.stringify(event) + '\n';
      xhr.onprogress?.();

      expect(emitted).toEqual([event]);

      // The same event ID is ignored on later progress notifications.
      xhr.onprogress?.();
      expect(emitted).toEqual([event]);
    });

    it('should request a pull for an expiry notification instead of advancing the stream checkpoint', async () => {
      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      const tombstone = { ...buildSelectorDoc('expired', 1200), _deleted: true };
      xhrInstances[0].responseText =
        JSON.stringify({
          id: 1,
          documents: [tombstone],
          checkpoint: { id: 'expired', updated_at: 1200 },
          resync: true
        }) + '\n';
      xhrInstances[0].onprogress?.();

      expect(emitted).toEqual(['RESYNC']);
    });

    it('should normalize the server checkpoint wire shape and reset backoff for valid events', async () => {
      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      xhrInstances[0].onerror?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(xhrInstances).toHaveLength(2);

      const serverEvent = {
        id: 73,
        documents: [buildSelectorDoc('server-wire-doc', 1200)],
        checkpoint: { id: 'server-wire-doc', updated_at: 1200 }
      };
      const wireLine = JSON.stringify(serverEvent);
      xhrInstances[1].responseText = `${wireLine}\n${wireLine}\n`;
      xhrInstances[1].onprogress?.();

      expect(emitted).toEqual([
        {
          ...serverEvent,
          checkpoint: { id: 'server-wire-doc', last_updated: 1200 }
        }
      ]);

      xhrInstances[1].onerror?.();
      await vi.advanceTimersByTimeAsync(999);
      expect(xhrInstances).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(xhrInstances).toHaveLength(3);
    });

    it('should deduplicate events with the same id', async () => {
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await replication.start();

      const xhr = xhrInstances[0];
      const emitted: unknown[] = [];
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      const event1 = JSON.stringify({
        id: 42,
        documents: [buildSelectorDoc('dup-1')],
        checkpoint: { id: 'dup-1', last_updated: 1000 }
      });

      // Send the same event twice in the same response
      xhr.responseText = event1 + '\n' + event1 + '\n';
      xhr.onprogress?.();

      expect(emitted).toHaveLength(1);
    });

    it('should handle malformed JSON gracefully', async () => {
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await replication.start();

      const xhr = xhrInstances[0];
      xhr.responseText = 'not-valid-json\n';

      // Should not throw
      expect(() => xhr.onprogress?.()).not.toThrow();
    });

    it('should ignore null and malformed stream records without resetting backoff or blocking retry', async () => {
      const emitted: unknown[] = [];
      const collection = buildMockCollection();
      await replicateSelectorCollection(DUMMY_ID, collection, buildMockConfig());
      capturedConfig.pull.stream$.subscribe((event: unknown) => emitted.push(event));

      xhrInstances[0].onerror?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(xhrInstances).toHaveLength(2);

      const malformedRecords = [
        'null',
        '[]',
        '"not an event"',
        '{"id":1,"documents":{},"checkpoint":null}',
        '{"id":1,"documents":[],"checkpoint":{"id":"missing-timestamp"}}',
        '{"id":1,"documents":[]}'
      ];
      const xhr = xhrInstances[1];
      xhr.responseText = `${malformedRecords.join('\n')}\n`;

      expect(() => xhr.onprogress?.()).not.toThrow();
      expect(emitted).toEqual([]);
      xhr.readyState = 4;
      expect(() => xhr.onload?.()).not.toThrow();
      expect(emitted).toEqual([]);

      await vi.advanceTimersByTimeAsync(1999);
      expect(xhrInstances).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(xhrInstances).toHaveLength(3);
    });

    it('should reset timeout to 1000ms when data is received', async () => {
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await replication.start();

      const xhr = xhrInstances[0];

      // Trigger error to increase timeout
      xhr.onerror?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(xhrInstances).toHaveLength(2);

      // Now, simulate data arriving on the second connection (resets timeout)
      const event = JSON.stringify({
        id: 99,
        documents: [],
        checkpoint: null
      });
      xhrInstances[1].responseText = event + '\n';
      xhrInstances[1].onprogress?.();

      // Trigger another error - timeout should be reset to 1000ms
      xhrInstances[1].onerror?.();
      await vi.advanceTimersByTimeAsync(1000);
      expect(xhrInstances).toHaveLength(3);
    });

    it('should only process new text on progress', async () => {
      const replication = await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), buildMockConfig());
      await replication.start();

      const xhr = xhrInstances[0];

      const event1 = JSON.stringify({
        id: 1,
        documents: [buildSelectorDoc('inc-1')],
        checkpoint: { id: 'inc-1', last_updated: 1000 }
      });
      const event2 = JSON.stringify({
        id: 2,
        documents: [buildSelectorDoc('inc-2')],
        checkpoint: { id: 'inc-2', last_updated: 2000 }
      });

      // First chunk
      xhr.responseText = event1 + '\n';
      xhr.onprogress?.();

      // Second chunk appended (XHR responseText grows)
      xhr.responseText = event1 + '\n' + event2 + '\n';
      xhr.onprogress?.();

      // Both events processed without error (incremental parsing worked)
    });
  });

  // ── buildRequestConfig (integration through handlers) ────────────────────

  describe('buildRequestConfig', () => {
    it('should set baseURL from config', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);
      const config = buildMockConfig({ baseURL: 'https://custom.api.com' });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.pull.handler(null);

      const calledConfig = vi.mocked(api.sync.get).mock.calls[0][5] as AxiosRequestConfig;
      expect(calledConfig.baseURL).toBe('https://custom.api.com');
    });

    it('should handle missing getToken gracefully', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);
      const config = buildMockConfig({ getToken: undefined });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.pull.handler(null);

      const calledConfig = vi.mocked(api.sync.get).mock.calls[0][5] as AxiosRequestConfig;
      expect(calledConfig.headers).toBeDefined();
      expect(calledConfig.headers!.Authorization).toBeUndefined();
    });

    it('should handle missing onNetworkCall gracefully', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);
      const config = buildMockConfig({ onNetworkCall: undefined });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);
      await capturedConfig.pull.handler(null);

      const calledConfig = vi.mocked(api.sync.get).mock.calls[0][5] as AxiosRequestConfig;
      expect(calledConfig.baseURL).toBe('http://localhost:5000');
    });

    it('should produce identical config for push and pull', async () => {
      vi.mocked(api.sync.get).mockResolvedValueOnce([]);
      vi.mocked(api.sync.post).mockResolvedValueOnce([]);
      const config = buildMockConfig({
        getToken: () => 'shared-token',
        onNetworkCall: (cfg: AxiosRequestConfig) => ({ ...cfg, timeout: 5000 })
      });

      await replicateSelectorCollection(DUMMY_ID, buildMockCollection(), config);

      await capturedConfig.pull.handler(null);
      await capturedConfig.push.handler([]);

      const pullConfig = vi.mocked(api.sync.get).mock.calls[0][5] as AxiosRequestConfig;
      const pushConfig = vi.mocked(api.sync.post).mock.calls[0][2] as AxiosRequestConfig;

      expect(pullConfig.baseURL).toBe(pushConfig.baseURL);
      expect(pullConfig.headers!.Authorization).toBe(pushConfig.headers!.Authorization);
      expect(pullConfig.timeout).toBe(pushConfig.timeout);
    });
  });
});
