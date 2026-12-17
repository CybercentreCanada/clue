import buildDatabase from 'lib/database';
import type { ClueDatabase, DatabaseConfig } from 'lib/database/types';
import type { FC, PropsWithChildren } from 'react';
import { createContext, useEffect, useRef, useState } from 'react';

/**
 * Context properties for the Clue Database.
 *
 * Provides access to the Clue database instance, configuration, and authentication utilities
 * for interacting with the Clue API.
 *
 * @property {ClueDatabase} [database] - The Clue database instance. Optional, may be undefined
 * if the database is not yet initialized.
 *
 * @property {DatabaseConfig} [databaseConfig] - Configuration settings for the database connection.
 * Optional, may be undefined if configuration has not been loaded.
 *
 * @example
 * ```tsx
 * const contextProps: ClueDatabaseContextProps = {
 *   database: myDatabaseInstance,
 *   databaseConfig: myConfig
 * };
 * ```
 */
export interface ClueDatabaseContextProps {
  /**
   * The Clue Database instance used for data operations and queries. Optional.
   */
  database?: ClueDatabase | null;

  /**
   * Configuration settings for the database connection and behavior.
   * Optional - may be undefined if using default database configuration.
   */
  databaseConfig?: DatabaseConfig;

  /**
   * Get an access token for the clue API. Used during replication. Must be a stable reference.
   *
   * @returns An access token valid for use with the clue API, or null if unavailable.
   * Replication requires a token when this callback is configured.
   */
  getToken?: () => string | null;

  /**
   * The base URL that refers to the clue API. leaving this empty will forward requests to the current origin.
   */
  baseURL?: string;
}

export type ClueDatabaseContextType = ClueDatabase;

export const ClueDatabaseContext = createContext<ClueDatabaseContextType | null | undefined>(null);

export const ClueDatabaseProvider: FC<PropsWithChildren<ClueDatabaseContextProps>> = ({
  children,
  database: _database,
  databaseConfig,
  getToken,
  baseURL
}) => {
  const [database, setDatabase] = useState<ClueDatabase>();

  // Keep a ref to the latest getToken so the build effect doesn't need it as a
  // reactive dependency. Without this, an inline (unstable) getToken at the
  // call-site would re-trigger the effect on every parent render, building a
  // new database instance each time.
  const getTokenRef = useRef(getToken);
  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  useEffect(() => {
    if (_database) {
      setDatabase(_database);
    }
  }, [_database]);

  useEffect(() => {
    let cancelled = false;
    if (_database === undefined) {
      // eslint-disable-next-line no-console
      console.warn('It is heavily suggested to initialize the database outside of the React component tree.');
      const getToken = getTokenRef.current;
      const requireToken = getToken
        ? () => {
            const token = getToken();
            if (!token) throw new Error('getToken must return a token when configured');
            return token;
          }
        : undefined;
      buildDatabase({ baseURL, ...databaseConfig, getToken: requireToken })
        .then(_db => {
          if (!cancelled) {
            setDatabase(_db);
          }
        })
        .catch(error => {
          if (!cancelled) {
            // eslint-disable-next-line no-console
            console.warn('Error initializing database:', error);
          }
        });

      return () => {
        cancelled = true;
      };
    }
    // getToken is intentionally omitted from deps — reads from getTokenRef instead.
  }, [_database, baseURL, databaseConfig]);

  return <ClueDatabaseContext.Provider value={database}>{children}</ClueDatabaseContext.Provider>;
};
