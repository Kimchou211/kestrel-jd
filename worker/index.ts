import { httpServerHandler } from 'cloudflare:node';
import { neonConfig } from '@neondatabase/serverless';
import { app } from '../server.ts';
import { getActiveSession, SYMBOL_SPECS } from '../src/server/marketEngine.ts';
import { CtraderSession, type CtraderEnv } from './ctrader.ts';

export { CtraderSession };

interface Env extends CtraderEnv {
  ASSETS: Fetcher;
  CTRADER: DurableObjectNamespace<CtraderSession>;
}

// Workers cannot reuse sockets between requests, so Neon queries go over HTTPS.
neonConfig.poolQueryViaFetch = true;

app.listen(3000);
const express = httpServerHandler({ port: 3000 });

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Point the existing MT5 settings at the cTrader bridge below.
    process.env.MT5_BRIDGE_URL = '/bridge';
    process.env.MT5_TERMINAL_PATH = 'cTrader Open API';

    const url = new URL(request.url);
    const session = () => env.CTRADER.get(env.CTRADER.idFromName('main'));

    if (url.pathname === '/bridge/health') return Response.json({ status: 'ok', source: 'ctrader' });
    if (url.pathname === '/bridge/mt5/connect') {
      const result: any = await session().status();
      return result.error ? Response.json({ detail: result.error }, { status: 502 }) : Response.json(result);
    }
    const market = url.pathname.match(/^\/bridge\/mt5\/market\/([^/]+)$/);
    if (market) {
      const bars = Math.min(500, Math.max(30, Number(url.searchParams.get('bars')) || 140));
      const result: any = await session().market(
        decodeURIComponent(market[1]).toUpperCase(),
        url.searchParams.get('timeframe') || 'M15',
        bars,
        url.searchParams.get('suffix') || ''
      );
      return result.error ? Response.json({ detail: result.error }, { status: 502 }) : Response.json(result.data);
    }
    if (url.pathname === '/api/watchlist') {
      const { items }: any = await session().quotes(Object.keys(SYMBOL_SPECS));
      const activeSession = getActiveSession();
      return Response.json({
        session: activeSession,
        items: items.map((item: any) => {
          const spec = SYMBOL_SPECS[item.symbol];
          return {
            ...item, displayName: spec.displayName, category: spec.category, session: activeSession,
            spreadPips: Math.round(((item.ask - item.bid) / spec.pipSize) * 10) / 10,
          };
        }),
      });
    }
    if (url.pathname.startsWith('/api/')) return express.fetch!(request as any, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
