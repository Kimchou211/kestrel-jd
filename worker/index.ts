import { httpServerHandler } from 'cloudflare:node';
import { neonConfig } from '@neondatabase/serverless';
import { app } from '../server.ts';
import { verifyFirebaseIdToken } from '../src/server/firebaseAuth.ts';
import { proxyMt5BridgeRequest } from '../src/server/mt5BridgeProxy.ts';
import { runNewsScheduler } from '../src/server/newsScheduler.ts';
import { CtraderSession, type CtraderEnv } from './ctrader.ts';
import { RateLimitDurableObject } from './rateLimit.ts';

export { CtraderSession };
export { RateLimitDurableObject };

interface Env extends CtraderEnv {
  ASSETS: Fetcher;
  CTRADER: DurableObjectNamespace<CtraderSession>;
  RATE_LIMITER: DurableObjectNamespace<RateLimitDurableObject>;
  MT5_TUNNEL_URL?: string;
  MT5_BRIDGE_TOKEN?: string;
  MT5_SYMBOL_SUFFIX?: string;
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
    ctx.waitUntil(
      runNewsScheduler({
        mt5TunnelUrl: env.MT5_TUNNEL_URL,
        mt5BridgeToken: env.MT5_BRIDGE_TOKEN,
        mt5SymbolSuffix: env.MT5_SYMBOL_SUFFIX,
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
    if (url.pathname === '/api/mt5-bridge' || url.pathname.startsWith('/api/mt5-bridge/')) {
      const authStatus = await verifyFirebaseIdToken(request.headers.get('Authorization') || undefined);
      if (authStatus !== 'authenticated') {
        return Response.json(
          {
            error: authStatus === 'unavailable'
              ? 'Authentication verification is temporarily unavailable.'
              : 'A verified Google or email account is required.',
          },
          {
            status: authStatus === 'unavailable' ? 503 : 401,
            headers: { 'Cache-Control': 'no-store' },
          }
        );
      }
      return proxyMt5BridgeRequest(
        request.url,
        request.method,
        env.MT5_TUNNEL_URL,
        env.MT5_BRIDGE_TOKEN,
        true
      );
    }
    if (url.pathname.startsWith('/bridge/mt5/')) {
      return Response.json(
        {
          detail: 'This legacy MT5 bridge route is no longer available. Use the secured /api/mt5-bridge route.',
        },
        { status: 410 }
      );
    }
    if (url.pathname.startsWith('/api/')) return express.fetch!(request as any, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
