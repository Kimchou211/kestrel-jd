import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { proxyMt5BridgeRequest } from '../src/server/mt5BridgeProxy.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('connect forwards the server token but never returns account details', async () => {
  let upstreamRequest: { url: string; headers: Headers; body: BodyInit | null | undefined } | undefined;
  globalThis.fetch = (async (input, init) => {
    upstreamRequest = {
      url: String(input),
      headers: new Headers(init?.headers),
      body: init?.body,
    };
    return Response.json({
      connected: true,
      terminalName: 'MetaTrader 5',
      terminalBuild: 5000,
      terminalPath: 'C:\\private\\terminal64.exe',
      accountLogin: 123456,
      accountServer: 'PrivateBroker',
      balance: 10000,
      equity: 12000,
    });
  }) as typeof fetch;

  const response = await proxyMt5BridgeRequest(
    'https://kestrel-jd.krenkinchou.workers.dev/api/mt5-bridge/mt5/connect',
    'POST',
    'https://random.trycloudflare.com',
    'test-secret',
    true
  );
  const payload = await response.json() as Record<string, unknown>;

  assert.equal(response.status, 200);
  assert.deepEqual(payload, {
    connected: true,
    terminalName: 'MetaTrader 5',
    terminalBuild: 5000,
  });
  assert.equal(upstreamRequest?.headers.get('authorization'), 'Bearer test-secret');
  assert.equal(upstreamRequest?.body, '{}');
  assert.equal(new URL(upstreamRequest!.url).hostname, 'random.trycloudflare.com');
});

test('market proxy strips private query parameters and filters response fields', async () => {
  let upstreamUrl = '';
  globalThis.fetch = (async (input) => {
    upstreamUrl = String(input);
    return Response.json({
      symbol: 'XAUUSD',
      mt5Symbol: 'XAUUSD.raw',
      timeframe: 'M5',
      digits: 2,
      point: 0.01,
      bid: 2300,
      ask: 2300.1,
      accountLogin: 123456,
      candles: [{ time: 1, open: 2, high: 3, low: 1, close: 2.5, volume: 4, accountServer: 'private' }],
    });
  }) as typeof fetch;

  const response = await proxyMt5BridgeRequest(
    'https://kestrel-jd.krenkinchou.workers.dev/api/mt5-bridge/mt5/market/XAUUSD?timeframe=M5&bars=140&suffix=.raw&terminal_path=C%3A%5Cprivate&login=123456',
    'GET',
    'https://random.trycloudflare.com',
    'test-secret',
    true
  );
  const payload = await response.json() as Record<string, unknown>;
  const forwardedUrl = new URL(upstreamUrl);

  assert.equal(response.status, 200);
  assert.equal(forwardedUrl.searchParams.get('timeframe'), 'M5');
  assert.equal(forwardedUrl.searchParams.get('bars'), '140');
  assert.equal(forwardedUrl.searchParams.get('suffix'), '.raw');
  assert.equal(forwardedUrl.searchParams.has('terminal_path'), false);
  assert.equal(forwardedUrl.searchParams.has('login'), false);
  assert.equal('accountLogin' in payload, false);
  assert.deepEqual(payload.candles, [{ time: 1, open: 2, high: 3, low: 1, close: 2.5, volume: 4 }]);
});

test('rejects invalid market limits and missing credentials without contacting the bridge', async () => {
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return Response.json({});
  }) as typeof fetch;

  const invalidBars = await proxyMt5BridgeRequest(
    'https://app.example/api/mt5-bridge/mt5/market/XAUUSD?bars=501',
    'GET',
    'https://random.trycloudflare.com',
    'test-secret',
    true
  );
  const missingToken = await proxyMt5BridgeRequest(
    'https://app.example/api/mt5-bridge/mt5/connect',
    'POST',
    'https://random.trycloudflare.com',
    '',
    true
  );

  assert.equal(invalidBars.status, 400);
  assert.equal(missingToken.status, 503);
  assert.equal(fetchCalled, false);
});
