import {
  claimEventAnalysis,
  claimNewsSourceSync,
  completeEventAnalysis,
  completeNewsSourceSync,
  ensureNeonSchema,
  failEventAnalysis,
  failNewsSourceSync,
  isNeonConfigured,
  listEventsDueForAnalysis,
  upsertEconomicEvents,
  upsertOfficialNewsItems,
} from './neonDb.ts';
import {
  computeSnapshotFromCandles,
  STYLE_TIMEFRAMES,
} from './marketEngine.ts';
import {
  FEDERAL_RESERVE_RSS,
  parseBeaReleaseSchedule,
  parseFedFomcCalendar,
  isWithinPreEventWindow,
  parseOfficialRss,
  SEC_RSS,
} from './newsSources.ts';
import type { CandleBar, MarketSnapshot } from '../types/trading.ts';
import type { EconomicEvent } from '../types/news.ts';
import type { RssSource } from './newsSources.ts';
import { runIntelligencePipeline } from '../../server.ts';

const NEWS_REFRESH_INTERVAL_MS = 60_000;
const CALENDAR_REFRESH_INTERVAL_MS = 6 * 60 * 60_000;
const FED_CALENDAR_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const BEA_SCHEDULE_URL = 'https://apps.bea.gov/API/signup/release_dates.json';
const SCHEDULED_SYMBOLS = ['XAUUSD', 'BTCUSD'] as const;
const MARKET_DATA_BARS = 140;
const REQUEST_TIMEOUT_MS = 15_000;

export interface NewsSchedulerEnvironment {
  getMarket: (
    symbol: string,
    timeframe: string,
    count: number
  ) => Promise<SchedulerMarketPayload>;
}

interface SourceDefinition {
  id: string;
  name: string;
  category: 'news' | 'calendar';
  intervalMs: number;
  sync: () => Promise<number>;
}

export interface SchedulerMarketPayload {
  candles: CandleBar[];
  bid: number;
  ask: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected source synchronization error.';
}

async function fetchText(url: string, accept: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      Accept: accept,
      'User-Agent': 'Kestrel Desk official-source sync',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: 'manual',
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`Official source returned an unexpected redirect (${response.status}).`);
  }
  if (!response.ok) throw new Error(`Official source responded with HTTP ${response.status}.`);

  const contentLength = Number(response.headers.get('Content-Length') || 0);
  if (contentLength > 4_000_000) throw new Error('Official source response exceeded the 4 MB limit.');
  const body = await response.text();
  if (body.length > 4_000_000) throw new Error('Official source response exceeded the 4 MB limit.');
  return body;
}

function newsFeedSource(source: RssSource): SourceDefinition {
  return {
    id: source.id,
    name: source.name,
    category: 'news',
    intervalMs: NEWS_REFRESH_INTERVAL_MS,
    sync: async () => {
      const xml = await fetchText(source.feedUrl, 'application/rss+xml, application/xml, text/xml;q=0.9');
      const items = parseOfficialRss(xml, source);
      return upsertOfficialNewsItems(items);
    },
  };
}

function calendarSource(input: {
  id: string;
  name: string;
  sync: () => Promise<EconomicEvent[]>;
}): SourceDefinition {
  return {
    id: input.id,
    name: input.name,
    category: 'calendar',
    intervalMs: CALENDAR_REFRESH_INTERVAL_MS,
    sync: async () => upsertEconomicEvents(await input.sync()),
  };
}

function sourceDefinitions(): SourceDefinition[] {
  return [
    newsFeedSource(FEDERAL_RESERVE_RSS),
    newsFeedSource(SEC_RSS),
    calendarSource({
      id: 'fed-fomc-calendar',
      name: 'Federal Reserve FOMC calendar',
      sync: async () => {
        const html = await fetchText(FED_CALENDAR_URL, 'text/html');
        return parseFedFomcCalendar(html);
      },
    }),
    calendarSource({
      id: 'bea-release-schedule',
      name: 'U.S. Bureau of Economic Analysis release schedule',
      sync: async () => {
        const json = await fetchText(BEA_SCHEDULE_URL, 'application/json');
        return parseBeaReleaseSchedule(json);
      },
    }),
  ];
}

async function syncSource(source: SourceDefinition): Promise<void> {
  const claimed = await claimNewsSourceSync({
    sourceId: source.id,
    sourceName: source.name,
    category: source.category,
    intervalMs: source.intervalMs,
  });
  if (!claimed) return;

  try {
    const recordsIngested = await source.sync();
    await completeNewsSourceSync(source.id, recordsIngested);
  } catch (error) {
    const message = errorMessage(error);
    console.error(`News source sync failed (${source.id}): ${message}`);
    await failNewsSourceSync(source.id, message);
  }
}

async function fetchLiveSnapshots(
  symbol: string,
  environment: NewsSchedulerEnvironment
): Promise<MarketSnapshot[]> {
  const timeframes = STYLE_TIMEFRAMES.Intraday;
  const snapshots = await Promise.all(timeframes.map(async (timeframe) => {
    const payload = await environment.getMarket(symbol, timeframe, MARKET_DATA_BARS);
    if (!payload || payload.candles.length < 30) {
      throw new Error(`cTrader did not return valid ${timeframe} candles for ${symbol}.`);
    }

    return computeSnapshotFromCandles({
      symbol,
      timeframe,
      candles: payload.candles,
      feedConnected: true,
      feedProvider: 'cTrader Open API',
      feedEnvironment: 'Shared account',
      bidOverride: payload.bid,
      askOverride: payload.ask,
    });
  }));
  return snapshots;
}

function macroContext(event: EconomicEvent): string {
  return [
    `Scheduled event: ${event.title}.`,
    `Official scheduled time: ${event.scheduledAt} (${event.timeZone}; ${event.timeBasis}).`,
    'This is a pre-release USD-macro context assessment combined with live XAUUSD/BTCUSD price structure; do not predict the unreleased data or assume the event itself implies a direction.',
    'Forecast, previous, and actual values are unavailable from these free official sources; do not invent or infer them.',
    'Assess buy-side and sell-side liquidity separately. Name a sweep only when the supplied closed candles show it, and require displacement/MSS or another existing strict ICT/BBMA confirmation before a directional decision.',
    'Do not claim USD index, yields, inflation expectations, consensus, or cross-asset reactions unless those values are explicitly supplied.',
    'Return BUY or SELL only when the supplied live, closed-candle ICT/BBMA evidence meets the existing strict rules; otherwise return NO_TRADE rather than forcing a binary call.',
    'This result is informational only. Do not execute or imply that an order was placed.',
  ].join(' ');
}

async function analyzeEventSymbol(
  event: EconomicEvent,
  symbol: typeof SCHEDULED_SYMBOLS[number],
  environment: NewsSchedulerEnvironment
): Promise<void> {
  const claimed = await claimEventAnalysis(event.id, symbol);
  if (!claimed) return;

  try {
    const liveMarketSnapshots = await fetchLiveSnapshots(symbol, environment);
    const result = await runIntelligencePipeline({
      symbol,
      style: 'Intraday',
      strictMode: true,
      liveMarketSnapshots,
      macroEventContext: macroContext(event),
    });
    await completeEventAnalysis(event.id, symbol, result.signal);
  } catch (error) {
    const message = errorMessage(error);
    console.error(`Scheduled event analysis failed (${event.id}, ${symbol}): ${message}`);
    await failEventAnalysis(event.id, symbol, message);
  }
}

async function analyzeDueEvents(environment: NewsSchedulerEnvironment, now: Date): Promise<void> {
  const events = await listEventsDueForAnalysis(now);
  for (const event of events) {
    if (
      event.impact !== 'high' ||
      !isWithinPreEventWindow(event.scheduledAt, now.getTime())
    ) {
      continue;
    }
    await Promise.all(
      SCHEDULED_SYMBOLS.map((symbol) => analyzeEventSymbol(event, symbol, environment))
    );
  }
}

export async function runNewsScheduler(
  environment: NewsSchedulerEnvironment,
  now = new Date()
): Promise<void> {
  if (!isNeonConfigured()) {
    throw new Error('NEON_DATABASE_URL is required for persistent news and event analysis.');
  }
  const schemaReady = await ensureNeonSchema();
  if (!schemaReady) {
    throw new Error('Neon schema could not be initialized for news and event analysis.');
  }

  await Promise.all(sourceDefinitions().map(syncSource));
  await analyzeDueEvents(environment, now);
}
