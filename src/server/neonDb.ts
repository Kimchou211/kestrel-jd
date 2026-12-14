import { Pool } from '@neondatabase/serverless';
import type { BacktestSimulationResult, DeepSignalResult, JournalEntryRecord } from '../types/trading.ts';
import type {
  EconomicEvent,
  EconomicEventWithAnalyses,
  EventAnalysisRecord,
  NewsDashboardResponse,
  NewsSourceStatus,
  NewsTag,
  OfficialNewsItem,
} from '../types/news.ts';

let poolInstance: Pool | null = null;
let schemaInitialized = false;

export function getNeonConnectionString(): string {
  return (process.env.NEON_DATABASE_URL || process.env.DATABASE_URL || '').trim();
}

export function isNeonConfigured(): boolean {
  const conn = getNeonConnectionString();
  return Boolean(conn && (conn.startsWith('postgres://') || conn.startsWith('postgresql://')));
}

function getPool(): Pool | null {
  if (!isNeonConfigured()) return null;
  if (!poolInstance) {
    poolInstance = new Pool({ connectionString: getNeonConnectionString() });
  }
  return poolInstance;
}

export async function ensureNeonSchema(): Promise<boolean> {
  const pool = getPool();
  if (!pool) return false;
  if (schemaInitialized) return true;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kestrel_signals (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      style TEXT NOT NULL,
      primary_timeframe TEXT NOT NULL,
      direction TEXT NOT NULL,
      confidence INTEGER NOT NULL,
      high_conviction BOOLEAN NOT NULL DEFAULT FALSE,
      conviction_label TEXT NOT NULL DEFAULT '',
      session TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      stop_loss DOUBLE PRECISION NOT NULL,
      take_profit_1 DOUBLE PRECISION NOT NULL,
      take_profit_2 DOUBLE PRECISION NOT NULL,
      invalidation DOUBLE PRECISION NOT NULL,
      risk_reward DOUBLE PRECISION NOT NULL,
      pip_stop DOUBLE PRECISION NOT NULL,
      llm_provider TEXT NOT NULL DEFAULT 'gemini',
      llm_model TEXT NOT NULL DEFAULT '',
      payload JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kestrel_journal_entries (
      id TEXT PRIMARY KEY,
      signal_id TEXT,
      symbol TEXT NOT NULL,
      direction TEXT NOT NULL,
      style TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      exit_price DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION NOT NULL,
      take_profit DOUBLE PRECISION NOT NULL,
      lot_size DOUBLE PRECISION NOT NULL,
      outcome TEXT NOT NULL DEFAULT 'OPEN',
      pnl_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
      r_multiple DOUBLE PRECISION NOT NULL DEFAULT 0,
      bbma_sequence TEXT,
      ict_confluence TEXT,
      notes TEXT,
      lessons_learned TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kestrel_backtest_runs (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      style TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      lookback_days INTEGER NOT NULL,
      strict_mode BOOLEAN NOT NULL,
      total_trades INTEGER NOT NULL,
      win_rate DOUBLE PRECISION NOT NULL,
      profit_factor DOUBLE PRECISION NOT NULL,
      net_r DOUBLE PRECISION NOT NULL,
      max_drawdown_r DOUBLE PRECISION NOT NULL,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kestrel_news_items (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      external_id TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL,
      published_at TIMESTAMPTZ NOT NULL,
      tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      impact TEXT NOT NULL CHECK (impact IN ('high', 'medium', 'low')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (source_id, external_id)
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS kestrel_news_items_published_at_idx
    ON kestrel_news_items (published_at DESC)
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS kestrel_news_items_tags_idx
    ON kestrel_news_items USING GIN (tags)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kestrel_economic_events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_url TEXT NOT NULL,
      scheduled_at TIMESTAMPTZ NOT NULL,
      time_zone TEXT NOT NULL,
      time_basis TEXT NOT NULL CHECK (time_basis IN ('official_source', 'standard_release_time')),
      impact TEXT NOT NULL CHECK (impact IN ('high', 'medium', 'low')),
      tags TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      forecast TEXT,
      previous TEXT,
      actual TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS kestrel_economic_events_scheduled_at_idx
    ON kestrel_economic_events (scheduled_at)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kestrel_news_source_sync (
      source_id TEXT PRIMARY KEY,
      source_name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('news', 'calendar')),
      last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_success_at TIMESTAMPTZ,
      last_error TEXT,
      records_ingested INTEGER NOT NULL DEFAULT 0,
      next_sync_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kestrel_event_analyses (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES kestrel_economic_events(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
      signal_payload JSONB,
      error TEXT,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ,
      UNIQUE (event_id, symbol)
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS kestrel_event_analyses_event_id_idx
    ON kestrel_event_analyses (event_id)
  `);

  schemaInitialized = true;
  return true;
}

export async function checkNeonConnection(): Promise<{ configured: boolean; connected: boolean; error?: string }> {
  if (!isNeonConfigured()) {
    return { configured: false, connected: false };
  }
  try {
    const ok = await ensureNeonSchema();
    const pool = getPool();
    if (!ok || !pool) return { configured: true, connected: false };
    await pool.query('SELECT 1');
    return { configured: true, connected: true };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      error: err instanceof Error ? err.message : 'Neon connection failed',
    };
  }
}

export async function upsertNeonSignal(signal: DeepSignalResult): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;

  await pool.query(
    `
    INSERT INTO kestrel_signals (
      id, symbol, style, primary_timeframe, direction, confidence, high_conviction,
      conviction_label, session, entry_price, stop_loss, take_profit_1, take_profit_2,
      invalidation, risk_reward, pip_stop, llm_provider, llm_model, payload, status, created_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10, $11, $12, $13,
      $14, $15, $16, $17, $18, $19::jsonb, $20, $21::timestamptz
    )
    ON CONFLICT (id) DO UPDATE SET
      status = CASE
        WHEN kestrel_signals.status IN ('HIT_TP', 'HIT_SL', 'CLOSED', 'INVALIDATED', 'ARCHIVED')
          THEN kestrel_signals.status
        ELSE EXCLUDED.status
      END,
      payload = CASE
        WHEN kestrel_signals.status IN ('HIT_TP', 'HIT_SL', 'CLOSED', 'INVALIDATED', 'ARCHIVED')
          THEN kestrel_signals.payload
        ELSE EXCLUDED.payload
      END
    `,
    [
      signal.id,
      signal.symbol,
      signal.style,
      signal.primaryTimeframe,
      signal.direction,
      signal.confidence,
      signal.highConviction,
      signal.convictionLabel,
      signal.session,
      signal.entry,
      signal.stopLoss,
      signal.takeProfit1,
      signal.takeProfit2,
      signal.invalidation,
      signal.riskReward,
      signal.pipStop,
      signal.llmProvider || 'gemini',
      signal.llmModel || '',
      JSON.stringify(signal),
      signal.status,
      signal.createdAt || new Date().toISOString(),
    ]
  );
}

export async function listNeonSignals(limitCount = 15): Promise<DeepSignalResult[]> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return [];

  const res = await pool.query(
    'SELECT payload FROM kestrel_signals ORDER BY created_at DESC LIMIT $1',
    [Math.max(1, Math.min(50, limitCount))]
  );
  return res.rows.map((r) => r.payload as DeepSignalResult);
}

export async function listNeonJournal(limitCount = 50): Promise<JournalEntryRecord[]> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return [];

  const res = await pool.query(
    `
    SELECT
      id,
      signal_id AS "signalId",
      symbol,
      direction,
      style,
      entry_price AS "entryPrice",
      exit_price AS "exitPrice",
      stop_loss AS "stopLoss",
      take_profit AS "takeProfit",
      lot_size AS "lotSize",
      outcome,
      pnl_usd AS "pnlUsd",
      r_multiple AS "rMultiple",
      bbma_sequence AS "bbmaSequence",
      ict_confluence AS "ictConfluence",
      notes,
      lessons_learned AS "lessonsLearned",
      created_at AS "createdAt",
      updated_at AS "updatedAt"
    FROM kestrel_journal_entries
    ORDER BY created_at DESC
    LIMIT $1
    `,
    [Math.max(1, Math.min(100, limitCount))]
  );
  return res.rows.map((r) => ({
    ...r,
    createdAt: new Date(r.createdAt).toISOString(),
    updatedAt: new Date(r.updatedAt).toISOString(),
  })) as JournalEntryRecord[];
}

export async function upsertNeonJournal(entry: JournalEntryRecord): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;

  await pool.query(
    `
    INSERT INTO kestrel_journal_entries (
      id, signal_id, symbol, direction, style, entry_price, exit_price,
      stop_loss, take_profit, lot_size, outcome, pnl_usd, r_multiple,
      bbma_sequence, ict_confluence, notes, lessons_learned, created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7,
      $8, $9, $10, $11, $12, $13,
      $14, $15, $16, $17, $18::timestamptz, $19::timestamptz
    )
    ON CONFLICT (id) DO UPDATE SET
      exit_price = EXCLUDED.exit_price,
      outcome = EXCLUDED.outcome,
      pnl_usd = EXCLUDED.pnl_usd,
      r_multiple = EXCLUDED.r_multiple,
      notes = EXCLUDED.notes,
      lessons_learned = EXCLUDED.lessons_learned,
      updated_at = NOW()
    `,
    [
      entry.id,
      entry.signalId || null,
      entry.symbol,
      entry.direction,
      entry.style,
      entry.entryPrice,
      entry.exitPrice ?? null,
      entry.stopLoss,
      entry.takeProfit,
      entry.lotSize,
      entry.outcome,
      entry.pnlUsd,
      entry.rMultiple,
      entry.bbmaSequence || null,
      entry.ictConfluence || null,
      entry.notes || null,
      entry.lessonsLearned || null,
      entry.createdAt || new Date().toISOString(),
      entry.updatedAt || new Date().toISOString(),
    ]
  );
}

export async function deleteNeonJournal(id: string): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;

  await pool.query('DELETE FROM kestrel_journal_entries WHERE id = $1', [id]);
}

export async function insertNeonBacktest(run: BacktestSimulationResult): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;

  await pool.query(
    `
    INSERT INTO kestrel_backtest_runs (
      id, symbol, style, timeframe, lookback_days, strict_mode,
      total_trades, win_rate, profit_factor, net_r, max_drawdown_r, payload
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
    ON CONFLICT (id) DO NOTHING
    `,
    [
      run.id,
      run.symbol,
      run.style,
      run.timeframe,
      run.lookbackDays,
      run.strictMode,
      run.totalTrades,
      run.winRate,
      run.profitFactor,
      run.netR,
      run.maxDrawdownR,
      JSON.stringify(run),
    ]
  );
}

export async function upsertOfficialNewsItems(items: OfficialNewsItem[]): Promise<number> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool || items.length === 0) return 0;

  const values: unknown[] = [];
  const rows = items.map((item, index) => {
    const offset = index * 10;
    values.push(
      item.id,
      item.sourceId,
      item.sourceName,
      item.externalId,
      item.title,
      item.summary,
      item.url,
      item.publishedAt,
      item.tags,
      item.impact
    );
    const start = offset + 1;
    return `($${start}, $${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}, $${start + 6}, $${start + 7}::timestamptz, $${start + 8}::text[], $${start + 9})`;
  });

  await pool.query(
    `
    INSERT INTO kestrel_news_items (
      id, source_id, source_name, external_id, title, summary, url, published_at, tags, impact
    ) VALUES ${rows.join(', ')}
    ON CONFLICT (source_id, external_id) DO UPDATE SET
      title = EXCLUDED.title,
      summary = EXCLUDED.summary,
      url = EXCLUDED.url,
      published_at = EXCLUDED.published_at,
      tags = EXCLUDED.tags,
      impact = EXCLUDED.impact
    `,
    values
  );
  return items.length;
}

export async function listOfficialNews(options: {
  tag?: NewsTag;
  highImpactOnly?: boolean;
  limit?: number;
} = {}): Promise<OfficialNewsItem[]> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return [];

  const result = await pool.query(
    `
    SELECT
      id,
      source_id AS "sourceId",
      source_name AS "sourceName",
      external_id AS "externalId",
      title,
      summary,
      url,
      published_at AS "publishedAt",
      tags,
      impact
    FROM kestrel_news_items
    WHERE ($1::text IS NULL OR $1 = ANY(tags))
      AND (NOT $2::boolean OR impact = 'high')
    ORDER BY published_at DESC
    LIMIT $3
    `,
    [
      options.tag || null,
      Boolean(options.highImpactOnly),
      Math.max(1, Math.min(100, options.limit ?? 50)),
    ]
  );
  return result.rows.map((row) => ({
    ...row,
    publishedAt: new Date(row.publishedAt).toISOString(),
    tags: row.tags as NewsTag[],
  })) as OfficialNewsItem[];
}

export async function upsertEconomicEvents(events: EconomicEvent[]): Promise<number> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool || events.length === 0) return 0;

  const values: unknown[] = [];
  const rows = events.map((event, index) => {
    const offset = index * 13;
    values.push(
      event.id,
      event.title,
      event.sourceId,
      event.sourceName,
      event.sourceUrl,
      event.scheduledAt,
      event.timeZone,
      event.timeBasis,
      event.impact,
      event.tags,
      event.forecast,
      event.previous,
      event.actual
    );
    const start = offset + 1;
    return `($${start}, $${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5}::timestamptz, $${start + 6}, $${start + 7}, $${start + 8}, $${start + 9}::text[], $${start + 10}, $${start + 11}, $${start + 12})`;
  });

  await pool.query(
    `
    INSERT INTO kestrel_economic_events (
      id, title, source_id, source_name, source_url, scheduled_at, time_zone,
      time_basis, impact, tags, forecast, previous, actual
    ) VALUES ${rows.join(', ')}
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      source_id = EXCLUDED.source_id,
      source_name = EXCLUDED.source_name,
      source_url = EXCLUDED.source_url,
      scheduled_at = EXCLUDED.scheduled_at,
      time_zone = EXCLUDED.time_zone,
      time_basis = EXCLUDED.time_basis,
      impact = EXCLUDED.impact,
      tags = EXCLUDED.tags,
      forecast = EXCLUDED.forecast,
      previous = EXCLUDED.previous,
      actual = EXCLUDED.actual,
      updated_at = NOW()
    `,
    values
  );
  return events.length;
}

export async function listEconomicEvents(): Promise<EconomicEventWithAnalyses[]> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return [];

  const result = await pool.query(
    `
    SELECT
      e.id,
      e.title,
      e.source_id AS "sourceId",
      e.source_name AS "sourceName",
      e.source_url AS "sourceUrl",
      e.scheduled_at AS "scheduledAt",
      e.time_zone AS "timeZone",
      e.time_basis AS "timeBasis",
      e.impact,
      e.tags,
      e.forecast,
      e.previous,
      e.actual,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'symbol', a.symbol,
            'status', a.status,
            'signal', a.signal_payload,
            'error', a.error,
            'startedAt', a.started_at,
            'completedAt', a.completed_at
          ) ORDER BY a.started_at DESC
        ) FILTER (WHERE a.id IS NOT NULL),
        '[]'::jsonb
      ) AS analyses
    FROM kestrel_economic_events e
    LEFT JOIN kestrel_event_analyses a ON a.event_id = e.id
    WHERE e.scheduled_at >= NOW() - INTERVAL '1 day'
      AND e.scheduled_at <= NOW() + INTERVAL '90 days'
    GROUP BY e.id
    ORDER BY e.scheduled_at ASC
    LIMIT 100
    `
  );

  return result.rows.map((row) => ({
    ...row,
    scheduledAt: new Date(row.scheduledAt).toISOString(),
    tags: row.tags as NewsTag[],
    analyses: (row.analyses as Array<Record<string, unknown>>).map((analysis) => ({
      ...analysis,
      startedAt: new Date(String(analysis.startedAt)).toISOString(),
      completedAt: analysis.completedAt
        ? new Date(String(analysis.completedAt)).toISOString()
        : null,
    })) as EventAnalysisRecord[],
  })) as EconomicEventWithAnalyses[];
}

export async function listEventsDueForAnalysis(now: Date): Promise<EconomicEvent[]> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return [];

  const result = await pool.query(
    `
    SELECT
      id,
      title,
      source_id AS "sourceId",
      source_name AS "sourceName",
      source_url AS "sourceUrl",
      scheduled_at AS "scheduledAt",
      time_zone AS "timeZone",
      time_basis AS "timeBasis",
      impact,
      tags,
      forecast,
      previous,
      actual
    FROM kestrel_economic_events
    WHERE impact = 'high'
      AND scheduled_at >= $1::timestamptz + INTERVAL '8 minutes'
      AND scheduled_at <= $1::timestamptz + INTERVAL '10 minutes'
    ORDER BY scheduled_at ASC
    LIMIT 20
    `,
    [now.toISOString()]
  );
  return result.rows.map((row) => ({
    ...row,
    scheduledAt: new Date(row.scheduledAt).toISOString(),
    tags: row.tags as NewsTag[],
  })) as EconomicEvent[];
}

export async function listNewsSourceStatuses(): Promise<NewsSourceStatus[]> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return [];

  const result = await pool.query(
    `
    SELECT
      source_id AS "sourceId",
      source_name AS "sourceName",
      category,
      last_attempt_at AS "lastAttemptAt",
      last_success_at AS "lastSuccessAt",
      last_error AS "lastError",
      records_ingested AS "recordsIngested"
    FROM kestrel_news_source_sync
    ORDER BY category, source_name
    `
  );
  return result.rows.map((row) => ({
    ...row,
    lastAttemptAt: row.lastAttemptAt ? new Date(row.lastAttemptAt).toISOString() : null,
    lastSuccessAt: row.lastSuccessAt ? new Date(row.lastSuccessAt).toISOString() : null,
  })) as NewsSourceStatus[];
}

export async function claimNewsSourceSync(input: {
  sourceId: string;
  sourceName: string;
  category: 'news' | 'calendar';
  intervalMs: number;
}): Promise<boolean> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return false;

  const result = await pool.query(
    `
    INSERT INTO kestrel_news_source_sync (
      source_id, source_name, category, last_attempt_at, next_sync_at
    ) VALUES ($1, $2, $3, NOW(), NOW() + ($4::bigint * INTERVAL '1 millisecond'))
    ON CONFLICT (source_id) DO UPDATE SET
      source_name = EXCLUDED.source_name,
      category = EXCLUDED.category,
      last_attempt_at = NOW(),
      next_sync_at = NOW() + ($4::bigint * INTERVAL '1 millisecond')
    WHERE kestrel_news_source_sync.next_sync_at <= NOW()
      OR kestrel_news_source_sync.last_attempt_at < NOW() - INTERVAL '15 minutes'
    RETURNING source_id
    `,
    [input.sourceId, input.sourceName, input.category, input.intervalMs]
  );
  return result.rows.length > 0;
}

export async function completeNewsSourceSync(sourceId: string, recordsIngested: number): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;
  await pool.query(
    `
    UPDATE kestrel_news_source_sync
    SET last_success_at = NOW(), last_error = NULL, records_ingested = $2
    WHERE source_id = $1
    `,
    [sourceId, recordsIngested]
  );
}

export async function failNewsSourceSync(sourceId: string, error: string): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;
  await pool.query(
    `
    UPDATE kestrel_news_source_sync
    SET last_error = $2, next_sync_at = NOW() + INTERVAL '5 minutes'
    WHERE source_id = $1
    `,
    [sourceId, error.slice(0, 500)]
  );
}

export async function claimEventAnalysis(eventId: string, symbol: string): Promise<boolean> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return false;

  const id = `${eventId}:${symbol}`;
  const result = await pool.query(
    `
    INSERT INTO kestrel_event_analyses (id, event_id, symbol, status)
    VALUES ($1, $2, $3, 'running')
    ON CONFLICT (event_id, symbol) DO NOTHING
    RETURNING id
    `,
    [id, eventId, symbol]
  );
  return result.rows.length > 0;
}

export async function completeEventAnalysis(
  eventId: string,
  symbol: string,
  signal: DeepSignalResult
): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;
  await pool.query(
    `
    UPDATE kestrel_event_analyses
    SET status = 'completed', signal_payload = $3::jsonb, error = NULL, completed_at = NOW()
    WHERE event_id = $1 AND symbol = $2
    `,
    [eventId, symbol, JSON.stringify(signal)]
  );
}

export async function failEventAnalysis(eventId: string, symbol: string, error: string): Promise<void> {
  const ready = await ensureNeonSchema();
  const pool = getPool();
  if (!ready || !pool) return;
  await pool.query(
    `
    UPDATE kestrel_event_analyses
    SET status = 'failed', error = $3, completed_at = NOW()
    WHERE event_id = $1 AND symbol = $2
    `,
    [eventId, symbol, error.slice(0, 1000)]
  );
}

export async function listNewsDashboard(options: {
  tag?: NewsTag;
  highImpactOnly?: boolean;
} = {}): Promise<NewsDashboardResponse> {
  await ensureNeonSchema();
  const [items, events, sources] = await Promise.all([
    listOfficialNews({ ...options, limit: 75 }),
    listEconomicEvents(),
    listNewsSourceStatuses(),
  ]);
  return { items, events, sources };
}
