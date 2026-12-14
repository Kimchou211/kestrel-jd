import { Pool } from '@neondatabase/serverless';
import type { BacktestSimulationResult, DeepSignalResult, JournalEntryRecord } from '../types/trading.ts';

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
      status = EXCLUDED.status,
      payload = EXCLUDED.payload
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
