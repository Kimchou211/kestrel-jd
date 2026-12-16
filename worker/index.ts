import { httpServerHandler } from 'cloudflare:node';
import { neonConfig } from '@neondatabase/serverless';
import { app } from '../server.ts';
import { verifyFirebaseIdToken } from '../src/server/firebaseAuth.ts';
import { runNewsScheduler } from '../src/server/newsScheduler.ts';
import { getActiveSession, SYMBOL_SPECS } from '../src/server/marketEngine.ts';
import { CtraderSession, type CtraderEnv } from './ctrader.ts';
import { RateLimitDurableObject } from './rateLimit.ts';

export { CtraderSession };
export { RateLimitDurableObject };

interface Env extends CtraderEnv {
  ASSETS: Fetcher;
  CTRADER: DurableObjectNamespace<CtraderSession>;
  RATE_LIMITER: DurableObjectNamespace<RateLimitDurableObject>;
}

function authFailure(status: 'unauthenticated' | 'unavailable'): Response {
  return Response.json(
    {
      error: status === 'unavailable'
        ? 'Authentication verification is temporarily unavailable.'
        : 'A verified Google or email account is required.',
    },
    {
      status: status === 'unavailable' ? 503 : 401,
      headers: { 'Cache-Control': 'no-store' },
    }
  );
}

// Workers cannot reuse sockets between requests, so Neon queries go over HTTPS.
neonConfig.poolQueryViaFetch = true;

app.listen(3000);
const express = httpServerHandler({ port: 3000 });

export default {
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    const cTrader = env.CTRADER.get(env.CTRADER.idFromName('shared-market-feed'));
    ctx.waitUntil(
      runNewsScheduler({
        getMarket: async (symbol, timeframe, count) => {
          const result = await cTrader.market(symbol, timeframe, count, '');
          if (!result.data) throw new Error(result.error || 'cTrader market data is unavailable.');
          return result.data;
        },
      }).catch((error: unknown) => {
        console.error(
          'News and economic event scheduler failed:',
          error instanceof Error ? error.message : 'Unexpected scheduler failure.'
        );
      })
    );
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.pathname === '/api/ctrader/status' ||
      url.pathname === '/api/ctrader/market' ||
      url.pathname === '/api/watchlist'
    ) {
      const authStatus = await verifyFirebaseIdToken(request.headers.get('Authorization') || undefined);
      if (authStatus !== 'authenticated') return authFailure(authStatus);
      if (request.method !== 'GET') {
        return Response.json({ error: 'Only GET is supported.' }, { status: 405 });
      }

      const cTrader = env.CTRADER.get(env.CTRADER.idFromName('shared-market-feed'));
      if (url.pathname === '/api/ctrader/status') {
        const status = await cTrader.status();
        return Response.json(status, {
          status: status.connected ? 200 : 503,
          headers: { 'Cache-Control': 'no-store' },
        });
      }

      if (url.pathname === '/api/watchlist') {
        const result = await cTrader.quotes(Object.keys(SYMBOL_SPECS));
        if (result.error) {
          return Response.json({ error: result.error }, {
            status: 503,
            headers: { 'Cache-Control': 'no-store' },
          });
        }
        const specs = SYMBOL_SPECS;
        const items = result.items.map((quote) => {
          const spec = specs[quote.symbol];
          return {
            ...quote,
            displayName: spec?.displayName || quote.symbol,
            category: spec?.category || 'FX Major',
            spreadPips: spec
              ? Math.round(((quote.ask - quote.bid) / spec.pipSize) * 10) / 10
              : 0,
            session: getActiveSession(),
          };
        });
        return Response.json({ session: getActiveSession(), items }, {
          headers: { 'Cache-Control': 'no-store' },
        });
      }

      const symbol = url.searchParams.get('symbol') || '';
      const timeframe = url.searchParams.get('timeframe') || 'M15';
      const count = Number(url.searchParams.get('bars') || 140);
      if (!/^[A-Za-z0-9._-]{1,24}$/.test(symbol)) {
        return Response.json({ error: 'A valid symbol is required.' }, { status: 400 });
      }
      if (!Object.hasOwn(SYMBOL_SPECS, symbol.toUpperCase())) {
        return Response.json({ error: 'Unsupported market symbol.' }, { status: 400 });
      }
      if (!['M1', 'M5', 'M15', 'H1', 'H4', 'D1', 'W1'].includes(timeframe)) {
        return Response.json({ error: 'Unsupported timeframe.' }, { status: 400 });
      }
      if (!Number.isInteger(count) || ![1, 140].includes(count)) {
        return Response.json({ error: 'bars must be 1 or 140.' }, { status: 400 });
      }
      const result = await cTrader.market(symbol, timeframe, count, '');
      if (!result.data) {
        return Response.json({ error: result.error || 'cTrader market data is unavailable.' }, {
          status: 503,
          headers: { 'Cache-Control': 'no-store' },
        });
      }
      return Response.json(result.data, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (
      url.pathname === '/api/mt5-bridge' ||
      url.pathname.startsWith('/api/mt5-bridge/') ||
      url.pathname.startsWith('/bridge/mt5/')
    ) {
      return Response.json(
        {
          detail: 'The MT5 bridge has been retired. Use the cTrader Open API market feed.',
        },
        { status: 410 }
      );
    }
    if (url.pathname.startsWith('/api/')) return express.fetch!(request as any, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
