import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { app } from '../server.ts';

test('requires a verified account for app APIs while keeping health public', async (context) => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${baseUrl}/api/health`);
  const configuration = await fetch(`${baseUrl}/api/config/public`);
  const database = await fetch(`${baseUrl}/api/db/status`);

  assert.equal(health.status, 200);
  assert.equal(configuration.status, 401);
  assert.equal(database.status, 401);
});
