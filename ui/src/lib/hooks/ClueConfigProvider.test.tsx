import { act, renderHook, waitFor } from '@testing-library/react';
import api from 'api';
import type { PropsWithChildren } from 'react';
import { MOCK_RESPONSES } from '../../tests/server-handlers';
import { ClueConfigProvider } from './ClueConfigProvider';
import { ClueEnrichProvider } from './ClueEnrichContext';
import useClueConfig from './useClueConfig';

vi.mock('api', { spy: true });

describe('configuration state', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('distinguishes a pending config from a loaded config', async () => {
    vi.spyOn(api.configs, 'getResult').mockResolvedValue({ kind: 'success', value: MOCK_RESPONSES['/api/v1/configs'] });
    const Wrapper = ({ children }: PropsWithChildren) => (
      <ClueConfigProvider>
        <ClueEnrichProvider ready>{children}</ClueEnrichProvider>
      </ClueConfigProvider>
    );
    const { result } = renderHook(() => useClueConfig(), { wrapper: Wrapper });

    expect(result.current.status).toBe('pending');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.config).toEqual(MOCK_RESPONSES['/api/v1/configs']);
  });

  it.each(['missing-response', 'unauthenticated'] as const)(
    'retains the existing config when the request is %s',
    async kind => {
      const request = vi.spyOn(api.configs, 'getResult').mockResolvedValue({ kind });
      const Wrapper = ({ children }: PropsWithChildren) => (
        <ClueConfigProvider config={MOCK_RESPONSES['/api/v1/configs']}>
          <ClueEnrichProvider ready>{children}</ClueEnrichProvider>
        </ClueConfigProvider>
      );
      const { result } = renderHook(() => useClueConfig(), { wrapper: Wrapper });

      await waitFor(() => expect(request).toHaveBeenCalledOnce());
      await act(async () => {
        await request.mock.results[0].value;
      });
      expect(result.current.status).toBe('ready');
      expect(result.current.config).toEqual(MOCK_RESPONSES['/api/v1/configs']);
    }
  );
});
