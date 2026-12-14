import { httpServerHandler } from 'cloudflare:node';
import { neonConfig } from '@neondatabase/serverless';
import { app } from '../server.ts';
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
    const url = new URL(request.url);
    if (url.pathname.startsWith('/bridge/mt5/')) {
      return Response.json(
        {
          detail:
            "The Cloudflare Worker cannot access your computer's local MT5 bridge. Set the bridge URL in the app to http://127.0.0.1:8765 and run the MT5 bridge agent on this computer.",
        },
        { status: 410 }
      );
    }
    if (url.pathname.startsWith('/api/')) return express.fetch!(request as any, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
