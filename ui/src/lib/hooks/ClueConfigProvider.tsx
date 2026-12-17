import type { ApiType } from 'lib/types/config';
import type { FC, PropsWithChildren } from 'react';
import { createContext, useMemo, useState } from 'react';

export type ClueConfigContextProps = { config?: ApiType };

type PendingConfig = { configuration: null; c12nDef: null };

export type ClueConfigContextType = {
  setConfig: (config: ApiType) => void;
} & ({ status: 'pending'; config: PendingConfig } | { status: 'ready'; config: ApiType });

export const ClueConfigContext = createContext<ClueConfigContextType | null>(null);

export const ClueConfigProvider: FC<PropsWithChildren<ClueConfigContextProps>> = ({ children, config: _config }) => {
  const [config, setConfig] = useState<ApiType | null>(_config ?? null);

  const context = useMemo<ClueConfigContextType>(
    () =>
      config
        ? { status: 'ready', config, setConfig }
        : { status: 'pending', config: { configuration: null, c12nDef: null }, setConfig },
    [config]
  );

  return <ClueConfigContext.Provider value={context}>{children}</ClueConfigContext.Provider>;
};
