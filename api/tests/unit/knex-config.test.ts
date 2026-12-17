import { describe, expect, it } from 'vitest';
import { config } from '../../src/config';
import { createKnexConfig } from '../../src/db/knex';

type Mutable = { ssl: boolean; sslCa: string };
const db = config.db as unknown as Mutable;

describe('database TLS option', () => {
  it('stays plain when DB_SSL is off', () => {
    db.ssl = false;
    db.sslCa = '';
    const connection = createKnexConfig().connection as { ssl?: unknown };
    expect(connection.ssl).toBeUndefined();
  });

  it('requires a verified server certificate when DB_SSL is on', () => {
    db.ssl = true;
    db.sslCa = '';
    const connection = createKnexConfig().connection as { ssl?: unknown };
    expect(connection.ssl).toEqual({ rejectUnauthorized: true });
  });

  it('uses the given CA certificate when one is set', () => {
    db.ssl = true;
    db.sslCa = '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----';
    const connection = createKnexConfig().connection as { ssl?: { ca?: string; rejectUnauthorized?: boolean } };
    expect(connection.ssl?.ca).toContain('\n');
    expect(connection.ssl?.rejectUnauthorized).toBe(true);
    db.ssl = false;
    db.sslCa = '';
  });
});
