import http from 'node:http';
import request from 'supertest';

vi.hoisted(() => {
  process.env.ADJUTOR_BASE_URL = 'http://127.0.0.1:4799/v2';
});

import { createApp } from '../../src/app';
import { checkKarma } from '../../src/integrations/adjutor/karma.client';
import { clock } from '../../src/lib/clock';
import { closeConnections, resetDatabase } from '../helpers/factories';

let mode: 'hang' | 'clear' = 'hang';
let hits = 0;
const server = http.createServer((_req, res) => {
  hits += 1;
  if (mode === 'hang') {
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ status: 'error', message: 'Identity not found', data: null }));
});

const app = createApp();

describe('Karma blacklist outage', () => {
  beforeAll(() => new Promise<void>((resolve) => server.listen(4799, '127.0.0.1', resolve)));
  beforeEach(async () => {
    hits = 0;
    mode = 'hang';
    await resetDatabase();
  });
  afterEach(() => clock.unfreeze());
  afterAll(async () => {
    server.close();
    await closeConnections();
  });

  it('answers signup within 5 seconds while Karma hangs', async () => {
    const started = Date.now();
    const res = await request(app).post('/auth/signup').send({
      firstName: 'Ada',
      lastName: 'Lagos',
      email: 'ada.lagos@example.ng',
      phone: '08031234567',
      password: 'Password123!',
    });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(5_000);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('KARMA_UNAVAILABLE');
  });

  it('does not reuse a Karma result older than one hour', async () => {
    mode = 'clear';
    clock.freeze(new Date('2026-01-01T10:00:00Z'));
    await checkKarma('ada.lagos@example.ng');
    expect(hits).toBe(1);

    await checkKarma('ada.lagos@example.ng');
    expect(hits).toBe(1);

    clock.freeze(new Date('2026-01-01T11:00:01Z'));
    await checkKarma('ada.lagos@example.ng');
    expect(hits).toBe(2);
  });
});
