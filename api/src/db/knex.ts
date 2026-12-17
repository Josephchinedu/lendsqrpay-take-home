import knex, { Knex } from 'knex';
import { config } from '../config';

// Hosted MySQL providers require TLS. A CA certificate is used when one is given,
// so the server certificate is checked. Without DB_SSL the connection stays plain.
function sslOption(): Knex.MySql2ConnectionConfig['ssl'] {
  if (!config.db.ssl) return undefined;
  return config.db.sslCa ? { ca: config.db.sslCa, rejectUnauthorized: true } : { rejectUnauthorized: true };
}

export function createKnexConfig(overrides: Partial<Knex.MySql2ConnectionConfig> = {}): Knex.Config {
  return {
    client: 'mysql2',
    connection: {
      host: config.db.host,
      port: config.db.port,
      user: config.db.user,
      password: config.db.password,
      database: config.db.database,
      timezone: 'Z',
      decimalNumbers: true,
      supportBigNumbers: true,
      charset: 'utf8mb4',
      allowPublicKeyRetrieval: !config.isProduction,
      ssl: sslOption(),
      ...overrides,
    } as Knex.MySql2ConnectionConfig,
    pool: config.db.pool,
    acquireConnectionTimeout: 10000,
  };
}

export const db = knex(createKnexConfig());

export type Executor = Knex | Knex.Transaction;
