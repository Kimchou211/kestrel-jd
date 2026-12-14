// cTrader Open API (JSON over WebSocket) client. One Durable Object keeps one shared connection.
import { DurableObject } from 'cloudflare:workers';

export interface CtraderEnv {
  CTRADER_CLIENT_ID?: string;
  CTRADER_CLIENT_SECRET?: string;
  CTRADER_ACCESS_TOKEN?: string;
  CTRADER_REFRESH_TOKEN?: string;
  CTRADER_ACCOUNT_ID?: string; // ctidTraderAccountId, optional
  CTRADER_ENV?: string; // "demo" (default) or "live"
  CTRADER_SYMBOL_SUFFIX?: string;
  CTRADER_WS_URL?: string; // override for local testing
}

const PERIODS: Record<string, [id: number, seconds: number, maxDays: number]> = {
  M1: [1, 60, 3], M5: [5, 300, 30], M15: [7, 900, 30], H1: [9, 3600, 200],
  H4: [10, 14400, 360], D1: [12, 86400, 360], W1: [13, 604800, 360],
};

export interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }
interface SymbolInfo { id: number; name: string; digits: number }
interface Spot { bid?: number; ask?: number; time: number }
type Pending = { resolve: (p: any) => void; reject: (e: Error) => void; timer: number };

const clean = (s: string) => s.replace(/[^a-z0-9]/gi, '').toUpperCase();

export class CtraderSession extends DurableObject<CtraderEnv> {
  private ws: WebSocket | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<string, Pending>();
  private seq = 0;
  private heartbeat: any = null;
  private lastUsed = 0;
  private account: any = null;
  private names: { symbolId: number; symbolName: string }[] = [];
  private symbols = new Map<string, SymbolInfo>();
  private spots = new Map<number, Spot>();
  private spotWaiters = new Map<number, (() => void)[]>();
  private bars = new Map<string, { at: number; data: Candle[] }>();
  private historyGate: Promise<unknown> = Promise.resolve();

  private reset(reason: string) {
    const ws = this.ws;
    this.ws = null;
    this.ready = null;
    clearInterval(this.heartbeat);
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(reason)); }
    this.pending.clear();
    this.symbols.clear();
    this.spots.clear();
    this.bars.clear();
    try { ws?.close(); } catch { /* already closed */ }
  }

  private send(payloadType: number, payload: object): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws) return reject(new Error('cTrader is not connected.'));
      const clientMsgId = `k${++this.seq}`;
      const timer = setTimeout(() => {
        this.pending.delete(clientMsgId);
        reject(new Error('cTrader did not answer in time.'));
      }, 10000) as unknown as number;
      this.pending.set(clientMsgId, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ clientMsgId, payloadType, payload }));
    });
  }

  private onMessage(raw: string) {
    const msg = JSON.parse(raw);
    const p = msg.payload || {};
    if (msg.payloadType === 2131) { // spot event
      const id = Number(p.symbolId);
      const spot = this.spots.get(id) || { time: 0 };
      if (p.bid) spot.bid = Number(p.bid) / 1e5;
      if (p.ask) spot.ask = Number(p.ask) / 1e5;
      spot.time = Number(p.timestamp) || Date.now();
      this.spots.set(id, spot);
      if (spot.bid && spot.ask) this.spotWaiters.get(id)?.splice(0).forEach((f) => f());
      return;
    }
    if (msg.payloadType === 2147 || msg.payloadType === 2148 || msg.payloadType === 2164) {
      return this.reset('cTrader ended the session. Retrying will reconnect.');
    }
    const waiting = this.pending.get(msg.clientMsgId);
    if (!waiting) return;
    this.pending.delete(msg.clientMsgId);
    clearTimeout(waiting.timer);
    if (msg.payloadType === 2142 || msg.payloadType === 50) {
      waiting.reject(new Error(`cTrader: ${p.errorCode} ${p.description || ''}`.trim()));
    } else waiting.resolve(p);
  }

  private ensureOpen(): Promise<void> {
    this.lastUsed = Date.now();
    this.ready ??= this.open().catch((e) => { this.reset(e.message); throw e; });
    return this.ready;
  }

  private async open() {
    const env = this.env;
    if (!env.CTRADER_CLIENT_ID || !env.CTRADER_CLIENT_SECRET || !env.CTRADER_ACCESS_TOKEN) {
      throw new Error('Set CTRADER_CLIENT_ID, CTRADER_CLIENT_SECRET and CTRADER_ACCESS_TOKEN as Cloudflare secrets.');
    }
    const live = (env.CTRADER_ENV || 'demo').trim().toLowerCase() === 'live';
    const ws = new WebSocket(env.CTRADER_WS_URL || `wss://${live ? 'live' : 'demo'}.ctraderapi.com:5036`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Could not reach cTrader (timeout).')), 10000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not reach cTrader.')); });
    });
    this.ws = ws;
    ws.addEventListener('message', (e) => this.onMessage(String(e.data)));
    ws.addEventListener('close', () => { if (this.ws === ws) this.reset('cTrader connection closed.'); });
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastUsed > 5 * 60000) return this.reset('Idle.');
      this.ws?.send(JSON.stringify({ payloadType: 51, payload: {} }));
    }, 10000);

    await this.send(2100, { clientId: env.CTRADER_CLIENT_ID, clientSecret: env.CTRADER_CLIENT_SECRET });

    // Refreshed tokens live in storage. A newly set secret replaces them.
    const saved = await this.ctx.storage.get<{ seed: string; access: string; refresh?: string }>('tokens');
    let tokens = saved?.seed === env.CTRADER_ACCESS_TOKEN
      ? saved
      : { seed: env.CTRADER_ACCESS_TOKEN, access: env.CTRADER_ACCESS_TOKEN, refresh: env.CTRADER_REFRESH_TOKEN };
    let accounts: any;
    try {
      accounts = await this.send(2149, { accessToken: tokens.access });
    } catch (error) {
      if (!tokens.refresh) throw error;
      const next = await this.send(2173, { refreshToken: tokens.refresh });
      tokens = { seed: tokens.seed, access: next.accessToken, refresh: next.refreshToken };
      await this.ctx.storage.put('tokens', tokens);
      accounts = await this.send(2149, { accessToken: tokens.access });
    }
    const list: any[] = accounts.ctidTraderAccount || [];
    this.account = list.find((a) => env.CTRADER_ACCOUNT_ID
      ? String(a.ctidTraderAccountId) === env.CTRADER_ACCOUNT_ID.trim()
      : Boolean(a.isLive) === live);
    if (!this.account) throw new Error(`No ${live ? 'live' : 'demo'} cTrader account is linked to this token.`);
    const ctidTraderAccountId = Number(this.account.ctidTraderAccountId);
    await this.send(2102, { ctidTraderAccountId, accessToken: tokens.access });
    this.names = (await this.send(2114, { ctidTraderAccountId })).symbol || [];
  }

  private get accountId() { return Number(this.account.ctidTraderAccountId); }

  private async symbol(requested: string, suffix = ''): Promise<SymbolInfo> {
    const wanted = clean(requested);
    const full = wanted + clean(suffix || this.env.CTRADER_SYMBOL_SUFFIX || '');
    const cached = this.symbols.get(full);
    if (cached) return cached;
    const match = this.names.find((s) => clean(s.symbolName) === full)
      || this.names.find((s) => clean(s.symbolName) === wanted);
    if (!match) throw new Error(`Symbol ${requested} was not found at your cTrader broker. Set the symbol suffix if it has one.`);
    const id = Number(match.symbolId);
    const detail = await this.send(2116, { ctidTraderAccountId: this.accountId, symbolId: [id] });
    const info = { id, name: match.symbolName, digits: Number(detail.symbol?.[0]?.digits ?? 5) };
    const first = new Promise<void>((resolve) => {
      this.spotWaiters.set(id, [...(this.spotWaiters.get(id) || []), resolve]);
      setTimeout(resolve, 4000);
    });
    try {
      await this.send(2127, { ctidTraderAccountId: this.accountId, symbolId: [id], subscribeToSpotTimestamp: true });
    } catch (e) {
      if (!(e as Error).message.includes('ALREADY_SUBSCRIBED')) throw e;
    }
    await first;
    this.symbols.set(full, info);
    return info;
  }

  // cTrader limits history requests, so they are spaced out and cached briefly.
  private async history(info: SymbolInfo, timeframe: string, count: number): Promise<Candle[]> {
    const key = `${info.id}:${timeframe}:${count}`;
    const hit = this.bars.get(key);
    if (hit && Date.now() - hit.at < 10000) return hit.data;
    const [period, seconds, maxDays] = PERIODS[timeframe];
    const run = this.historyGate.then(async () => {
      const to = Date.now();
      const span = Math.min(maxDays * 86400e3, count * seconds * 3000 + 7 * 86400e3);
      const res = await this.send(2137, {
        ctidTraderAccountId: this.accountId, symbolId: info.id, period, count,
        fromTimestamp: Math.floor(to - span), toTimestamp: to,
      });
      await new Promise((r) => setTimeout(r, 220));
      return res;
    });
    this.historyGate = run.catch(() => undefined);
    const res: any = await run;
    const price = (v: number) => Number((v / 1e5).toFixed(info.digits));
    const data: Candle[] = (res.trendbar || []).map((b: any) => {
      const low = Number(b.low);
      return {
        time: Number(b.utcTimestampInMinutes) * 60,
        open: price(low + Number(b.deltaOpen || 0)),
        high: price(low + Number(b.deltaHigh || 0)),
        low: price(low),
        close: price(low + Number(b.deltaClose || 0)),
        volume: Number(b.volume || 0),
      };
    }).sort((a: Candle, b: Candle) => a.time - b.time).slice(-count);
    this.bars.set(key, { at: Date.now(), data });
    return data;
  }

  private async read(symbol: string, timeframe: string, count: number, suffix: string) {
    const tf = PERIODS[timeframe] ? timeframe : 'M15';
    const info = await this.symbol(symbol, suffix);
    const candles = (await this.history(info, tf, count)).map((c) => ({ ...c }));
    if (!candles.length) throw new Error(`cTrader returned no ${tf} candles for ${symbol}.`);
    const spot = this.spots.get(info.id);
    const last = candles[candles.length - 1];
    const bid = Number((spot?.bid ?? last.close).toFixed(info.digits));
    const ask = Number((spot?.ask ?? bid).toFixed(info.digits));
    // Apply the live price to the forming candle (create it if history lacks it).
    const seconds = PERIODS[tf][1];
    if (spot?.bid && spot.time / 1000 >= last.time) {
      const steps = Math.floor((spot.time / 1000 - last.time) / seconds);
      if (steps > 0) {
        candles.push({ time: last.time + steps * seconds, open: bid, high: bid, low: bid, close: bid, volume: 0 });
        if (candles.length > count) candles.shift();
      } else {
        last.close = bid;
        last.high = Math.max(last.high, bid);
        last.low = Math.min(last.low, bid);
      }
    }
    return { info, candles, bid, ask, timeframe: tf };
  }

  // RPC methods return {error} instead of throwing, so the message reaches the browser.
  async status() {
    try {
      await this.ensureOpen();
      const { trader } = await this.send(2121, { ctidTraderAccountId: this.accountId });
      const balance = Number(trader?.balance || 0) / 10 ** Number(trader?.moneyDigits ?? 2);
      return {
        connected: true, terminalName: 'cTrader Open API', terminalBuild: 0,
        company: String(trader?.brokerName || this.account.brokerTitleShort || 'cTrader'),
        accountLogin: Number(this.account.traderLogin || 0),
        accountServer: this.account.isLive ? 'cTrader Live' : 'cTrader Demo',
        balance, equity: balance, currency: '',
      };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  async market(symbol: string, timeframe: string, count: number, suffix: string) {
    try {
      await this.ensureOpen();
      const r = await this.read(symbol, timeframe, count, suffix);
      return {
        data: {
          symbol, mt5Symbol: r.info.name, timeframe: r.timeframe, digits: r.info.digits,
          point: 10 ** -r.info.digits, bid: r.bid, ask: r.ask, candles: r.candles,
        },
      };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }

  async quotes(wanted: string[]) {
    try {
      await this.ensureOpen();
      const items = [];
      for (const symbol of wanted) {
        try {
          const r = await this.read(symbol, 'M15', 30, '');
          const prev = r.candles[Math.max(0, r.candles.length - 12)];
          items.push({ symbol, bid: r.bid, ask: r.ask, digits: r.info.digits,
            changePct: Math.round(((r.bid - prev.close) / prev.close) * 10000) / 100 });
        } catch { /* broker does not offer this symbol */ }
      }
      return { items };
    } catch (e) {
      return { items: [], error: (e as Error).message };
    }
  }
}
