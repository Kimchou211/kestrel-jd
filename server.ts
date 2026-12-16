import express from 'express';
import { FULL_KNOWLEDGE_BASE_MARKDOWN } from './src/data/knowledgeBase.ts';
import { DEEP_REASONING_SYSTEM_PROMPT } from './src/data/systemPrompts.ts';
import {
  getDefaultLlmProvider,
  getLlmProviderStatuses,
  runStructuredLlmAnalysis,
} from './src/server/llmRouter.ts';
import {
  checkNeonConnection,
  deleteNeonJournal,
  insertNeonBacktest,
  isNeonConfigured,
  listNewsDashboard,
  listNeonJournal,
  listNeonSignals,
  upsertEconomicEvents,
  upsertNeonJournal,
  upsertNeonSignal,
} from './src/server/neonDb.ts';
import { createManualVerifiedEconomicEvent } from './src/server/newsSources.ts';
import {
  computeSnapshotFromCandles,
  generateMarketSnapshot,
  getActiveSession,
  roundPrice,
  runBacktestSimulation,
  STYLE_TIMEFRAMES,
  SYMBOL_SPECS,
} from './src/server/marketEngine.ts';
import { verifyFirebaseIdToken } from './src/server/firebaseAuth.ts';
import { proxyMt5BridgeRequest } from './src/server/mt5BridgeProxy.ts';
import { capTakeProfitDistances } from './src/server/targetLevels.ts';
import type {
  BacktestSimulationResult,
  CandleBar,
  DeepSignalResult,
  IntelligenceStageUpdate,
  JournalEntryRecord,
  LlmProviderId,
  MarketSnapshot,
  PublicRuntimeConfig,
  TradingStyle,
} from './src/types/trading.ts';
import type { NewsTag } from './src/types/news.ts';

const app = express();
app.use(express.json({ limit: '4mb' }));

const PUBLIC_API_PATHS = new Set(['/api/health']);
app.use('/api', async (req, res, next) => {
  const path = req.originalUrl.split('?')[0];
  if (PUBLIC_API_PATHS.has(path)) return next();

  const authStatus = await verifyFirebaseIdToken(req.get('Authorization'));
  if (authStatus === 'authenticated') return next();
  if (authStatus === 'unavailable') {
    return res.status(503).json({ error: 'Authentication verification is temporarily unavailable.' });
  }
  return res.status(401).json({ error: 'A verified Google or email account is required.' });
});

app.all(['/api/mt5-bridge', '/api/mt5-bridge/*'], async (req, res) => {
  const remoteAddress = req.socket.remoteAddress || '';
  if (
    remoteAddress !== '127.0.0.1' &&
    remoteAddress !== '::1' &&
    !remoteAddress.startsWith('::ffff:127.')
  ) {
    return res.status(403).json({ detail: 'The local MT5 proxy is only available on this computer.' });
  }
  const requestUrl = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
  const bridgeUrl = process.env.MT5_BRIDGE_URL?.trim() || 'http://127.0.0.1:8765';
  const response = await proxyMt5BridgeRequest(
    requestUrl,
    req.method,
    bridgeUrl,
    process.env.MT5_BRIDGE_TOKEN
  );
  res
    .status(response.status)
    .set('Cache-Control', 'no-store')
    .type('application/json')
    .send(await response.text());
});

export async function runIntelligencePipeline(
  input: {
    symbol?: string;
    style?: TradingStyle;
    strictMode?: boolean;
    llmProvider?: LlmProviderId;
    mt5TerminalPath?: string;
    journalLessons?: string[];
    liveMt5Snapshots?: MarketSnapshot[];
    macroEventContext?: string;
  },
  onStage?: (event: IntelligenceStageUpdate) => void
): Promise<{ signal: DeepSignalResult; snapshot: MarketSnapshot }> {
  const {
    symbol = 'XAUUSD',
    style = 'Intraday',
    strictMode = true,
    llmProvider,
    mt5TerminalPath = process.env.MT5_TERMINAL_PATH || '',
    journalLessons = [],
    liveMt5Snapshots,
    macroEventContext,
  } = input;

  const validStyle: TradingStyle = ['Scalping', 'Intraday', 'Swing'].includes(style) ? style : 'Intraday';
  const tfs = STYLE_TIMEFRAMES[validStyle];
  const spec = SYMBOL_SPECS[symbol] || SYMBOL_SPECS.XAUUSD;
  if (!liveMt5Snapshots) {
    throw new Error('Live MT5 data is required for analysis. Connect the MT5 bridge; demo prices cannot produce signals.');
  }
  const liveSnapshotsByTimeframe = new Map(
    liveMt5Snapshots.map((snapshot) => [snapshot.timeframe, snapshot])
  );
  const intervalSeconds: Record<string, number> = {
    M5: 300,
    M15: 900,
    H1: 3600,
    H4: 14400,
    D1: 86400,
  };
  if (
    tfs.some((timeframe) => {
      const snapshot = liveSnapshotsByTimeframe.get(timeframe);
      const interval = intervalSeconds[timeframe];
      const lastClosed = snapshot?.candles[snapshot.candles.length - 2];
      if (
        !snapshot?.mt5TerminalState.connected ||
        snapshot.symbol.toUpperCase() !== spec.symbol ||
        snapshot.candles.length < 30 ||
        !Number.isFinite(snapshot.atr) ||
        snapshot.atr <= 0 ||
        !Number.isFinite(snapshot.bid) ||
        !Number.isFinite(snapshot.ask) ||
        snapshot.bid <= 0 ||
        snapshot.ask < snapshot.bid ||
        !interval ||
        !lastClosed ||
        snapshot.candles.some((candle, index) => {
          const previous = snapshot.candles[index - 1];
          return (
            !Number.isFinite(candle.time) ||
            !Number.isFinite(candle.open) ||
            !Number.isFinite(candle.high) ||
            !Number.isFinite(candle.low) ||
            !Number.isFinite(candle.close) ||
            candle.low > Math.min(candle.open, candle.close) ||
            candle.high < Math.max(candle.open, candle.close) ||
            candle.high < candle.low ||
            Boolean(previous && candle.time <= previous.time)
          );
        })
      ) {
        return true;
      }

      const closedAt = lastClosed.time + interval;
      const staleAfterSeconds = interval * 2 + 120;
      const nowSeconds = Date.now() / 1000;
      return closedAt > nowSeconds + 60 || nowSeconds - closedAt > staleAfterSeconds;
    })
  ) {
    throw new Error(
      `Live MT5 data is missing, invalid, or stale for ${tfs.join(', ')}. Refresh the bridge and try again.`
    );
  }
  const liveQuotes = tfs.map((timeframe) => liveSnapshotsByTimeframe.get(timeframe)!);
  const quoteTolerance = Math.max(
    liveSnapshotsByTimeframe.get(tfs[2])!.atr * 0.1,
    spec.pipSize * 5
  );
  if (Math.max(...liveQuotes.map((snapshot) => snapshot.bid)) - Math.min(...liveQuotes.map((snapshot) => snapshot.bid)) > quoteTolerance) {
    throw new Error('MT5 quotes changed too much while loading timeframes. Refresh and rerun analysis.');
  }

  // STAGE 1: WAKE
  onStage?.({
    stage: 'wake',
    status: 'active',
    summary: `Waking intelligence desk for ${spec.symbol} (${validStyle})...`,
    detail: `Synchronizing ${tfs.join(' / ')} feeds and loading journal calibration memory.`,
    timestamp: Date.now(),
  });

  const htfSnapshot = liveSnapshotsByTimeframe.get(tfs[0])!;
  const mtfSnapshot = liveSnapshotsByTimeframe.get(tfs[1])!;
  const ltfSnapshot = liveSnapshotsByTimeframe.get(tfs[2])!;

  const lessonsCount = Array.isArray(journalLessons) ? journalLessons.length : 0;

  onStage?.({
    stage: 'wake',
    status: 'done',
    summary: `${ltfSnapshot.session} session locked · ${tfs.join('/')} active`,
    detail: ltfSnapshot.mt5TerminalState.connected
      ? `MT5 Terminal verified (${ltfSnapshot.mt5TerminalState.terminalPath}) · ${lessonsCount} journal lessons loaded`
      : `Live MT5 data unavailable · ${lessonsCount} journal lessons loaded`,
    timestamp: Date.now(),
  });

  // STAGE 2: SCAN
  onStage?.({
    stage: 'scan',
    status: 'active',
    summary: `Scanning ${tfs.join(', ')} for ICT arrays & BBMA sequences...`,
    detail: `Evaluating BSL/SSL sweeps, FVGs, OTE (0.618–0.786), and MA5/MA10 + BB20 alignment.`,
    timestamp: Date.now(),
  });

  const summarizeCandles = (snap: MarketSnapshot) => {
    const lastClosedIndex = Math.max(0, snap.candles.length - 2);
    const recent = snap.candles.slice(Math.max(0, lastClosedIndex - 59), lastClosedIndex + 1);
    const idx = lastClosedIndex;
    const bbmaNow = {
      upperBB: snap.bbmaSeries.upperBB[idx]?.value,
      midBB: snap.bbmaSeries.midBB[idx]?.value,
      lowerBB: snap.bbmaSeries.lowerBB[idx]?.value,
      ma5High: snap.bbmaSeries.ma5High[idx]?.value,
      ma5Low: snap.bbmaSeries.ma5Low[idx]?.value,
      ma10High: snap.bbmaSeries.ma10High[idx]?.value,
      ma10Low: snap.bbmaSeries.ma10Low[idx]?.value,
    };
    return {
      timeframe: snap.timeframe,
      source: snap.mt5TerminalState.connected
        ? `MT5 Terminal (${snap.mt5TerminalState.terminalPath})`
        : 'Synthetic/demo feed (not broker market data)',
      currentBid: snap.bid,
      currentAsk: snap.ask,
      lastClosedCandle: recent[recent.length - 1],
      atr: snap.atr,
      bbmaIndicators: bbmaNow,
      volumeNote: snap.mt5TerminalState.connected
        ? 'Candle volume is MT5 tick volume, not centralized traded volume or order-book delta.'
        : 'Synthetic demo volume; do not infer real order flow.',
      closedOHLC: recent.map((c) => ({
        o: c.open,
        h: c.high,
        l: c.low,
        c: c.close,
        v: c.volume,
      })),
    };
  };

  onStage?.({
    stage: 'scan',
    status: 'done',
    summary: `Loaded closed-candle evidence for ${tfs.join(' / ')}`,
    detail: ltfSnapshot.mt5TerminalState.connected
      ? 'Using MT5 candles and computed BBMA indicators; candidate ICT structures are assessed from OHLC.'
      : 'Using synthetic demo candles. Connect MT5 for analysis of broker market data.',
    timestamp: Date.now(),
  });

  const selectedProvider: LlmProviderId = llmProvider || getDefaultLlmProvider();
  const providerMeta = getLlmProviderStatuses().find((p) => p.id === selectedProvider);

  // STAGE 3: DEBATE (Selected Multi-LLM Deep Reasoning + Adversarial Bull vs Bear Debate)
  onStage?.({
    stage: 'debate',
    status: 'active',
    summary: `Running ${providerMeta?.label || selectedProvider} (${providerMeta?.model || 'model'}) Bull vs. Bear audit...`,
    detail: strictMode
      ? 'Testing ICT vs. BBMA alignment against 72% Strict Mode conviction gate.'
      : 'Synthesizing confluence score, invalidation level, and alternative scenario.',
    timestamp: Date.now(),
  });

  const lessonsText =
    Array.isArray(journalLessons) && journalLessons.length > 0
      ? journalLessons.slice(0, 8).map((l, i) => `${i + 1}. ${l}`).join('\n')
      : 'No prior closed journal lessons available.';

  const analysisPrompt = `Analyze the supplied market data for ${spec.symbol} (${spec.displayName}), Trading Style: ${validStyle}, Strict Mode: ${strictMode ? 'ENABLED (72% confidence and 1:1.8 R:R minimum)' : 'DISABLED (do not apply numeric confidence or R:R thresholds)'}.
Current Session: ${ltfSnapshot.session}
Data Feed Source: ${ltfSnapshot.mt5TerminalState.connected ? `MetaTrader 5 broker candles (${ltfSnapshot.mt5TerminalState.terminalPath})` : 'SYNTHETIC DEMO DATA — not live market prices'}
Current Bid/Ask: ${ltfSnapshot.bid} / ${ltfSnapshot.ask} (Spread: ${ltfSnapshot.spreadPips} pips, PipSize: ${spec.pipSize}, Digits: ${spec.digits})
${macroEventContext ? `\nMACRO EVENT CONTEXT:\n${macroEventContext}\n` : ''}

KNOWLEDGE BASE RULES (RAG CONTEXT):
${FULL_KNOWLEDGE_BASE_MARKDOWN}

SELF-LEARNING JOURNAL LESSONS FROM TRADER HISTORY:
${lessonsText}

MULTI-TIMEFRAME LIVE TELEMETRY:
- HTF (${tfs[0]}): ${JSON.stringify(summarizeCandles(htfSnapshot))}
- MTF (${tfs[1]}): ${JSON.stringify(summarizeCandles(mtfSnapshot))}
- LTF (${tfs[2]}): ${JSON.stringify(summarizeCandles(ltfSnapshot))}

DECISION REQUIREMENTS:
1. Compare ICT and BBMA independently; do not require both to agree. Select primaryStrategy as ICT, BBMA, ICT+BBMA (only when both confirm the same direction), or NONE.
2. Provide BUY/SELL when either playbook has a valid, observable trigger, coherent timeframe context, and defined stop/target. Do not mark NO_TRADE merely because the unselected playbook is unconfirmed.
3. Use NO_TRADE only when neither playbook qualifies, the candles are inadequate, or material evidence invalidates the candidate. Name the missing confirmation in executiveThesis and invalidationReason.
4. Do not treat the currently forming candle as confirmation. The closedOHLC arrays contain the latest closed bars; currentBid/currentAsk are live reference prices.
5. ICT/BBMA candidate markers and zones are not supplied as verified facts. Derive claims from the supplied closed OHLC and BBMA values; never invent levels, sweeps, FVGs, MSS, or sequence stages.
6. Market structure: keep HTF bias, MTF structure, and LTF trigger distinct. If a valid candidate is a countertrend setup, identify that risk rather than automatically rejecting it.
7. Give realistic levels near ${ltfSnapshot.bid}, to ${spec.digits} decimal places. Choose TP1 at the nearest reasonable opposing liquidity/structure objective and TP2 at the next objective; avoid distant full-range draws when nearer structure exists. TP1 should generally be near 1.5R (up to 1.8R in Strict Mode), and TP2 should generally be near 2R (up to 2.5R in Strict Mode), subject to visible market structure. If no reasonable target exists, explain the limitation rather than inventing a level. For BUY require stopLoss < entry < takeProfit1 < takeProfit2 and invalidation <= stopLoss; for SELL reverse the inequalities.
8. Explain the best opposing case in debateTranscript. List only material contradictions that invalidate or weaken the selected playbook; do not call an unqualified secondary playbook a contradiction.
9. Apply the numeric 72% confidence and 1:1.8 R:R gates only when Strict Mode is ENABLED. Never increase confidence or invent a setup just to produce a trade.`;

  const llmResult = await runStructuredLlmAnalysis({
    provider: selectedProvider,
    systemInstruction: DEEP_REASONING_SYSTEM_PROMPT,
    prompt: analysisPrompt,
  });

  const parsed = JSON.parse(llmResult.rawJson);
  const clampedConfidence = Math.max(0, Math.min(100, Math.round(Number(parsed.confidence) || 0)));
  const validDirections = ['BUY', 'SELL', 'NO_TRADE'] as const;
  if (!validDirections.includes(parsed.direction)) {
    throw new Error('Analysis model returned an invalid direction; rerun the analysis.');
  }
  const validStrategies = ['ICT', 'BBMA', 'ICT+BBMA', 'NONE'] as const;
  if (!validStrategies.includes(parsed.primaryStrategy)) {
    throw new Error('Analysis model returned an invalid primaryStrategy; rerun the analysis.');
  }

  let finalDirection = parsed.direction as DeepSignalResult['direction'];
  let finalHighConviction = Boolean(parsed.highConviction) && clampedConfidence >= 78;
  let finalConvictionLabel =
    parsed.convictionLabel || (finalHighConviction ? 'High Conviction Setup' : 'Qualified Setup');

  const rawParsedLevels = {
    entry: Number(parsed.entry),
    stopLoss: Number(parsed.stopLoss),
    takeProfit1: Number(parsed.takeProfit1),
    takeProfit2: Number(parsed.takeProfit2),
    invalidation: Number(parsed.invalidation),
  };
  const parsedLevels = {
    ...rawParsedLevels,
    ...capTakeProfitDistances(
      finalDirection,
      rawParsedLevels,
      spec.pipSize,
      spec.digits,
      strictMode
    ),
  };
  const levelsAreFiniteAndPositive = Object.values(parsedLevels).every(
    (price) => Number.isFinite(price) && price > 0
  );
  const levelsAreOrdered =
    finalDirection === 'BUY'
      ? parsedLevels.stopLoss < parsedLevels.entry &&
        parsedLevels.entry < parsedLevels.takeProfit1 &&
        parsedLevels.takeProfit1 < parsedLevels.takeProfit2 &&
        parsedLevels.invalidation <= parsedLevels.stopLoss
      : finalDirection === 'SELL'
        ? parsedLevels.stopLoss > parsedLevels.entry &&
          parsedLevels.entry > parsedLevels.takeProfit1 &&
          parsedLevels.takeProfit1 > parsedLevels.takeProfit2 &&
          parsedLevels.invalidation >= parsedLevels.stopLoss
        : true;
  const maximumEntryDistance = Math.max(ltfSnapshot.atr * 2, spec.pipSize * 50);
  let executionValidationMessage: string | undefined;
  if (finalDirection !== 'NO_TRADE') {
    if (!levelsAreFiniteAndPositive || !levelsAreOrdered) {
      executionValidationMessage = 'The AI returned invalid or directionally inconsistent price levels. No trade levels are published.';
    } else if (Math.abs(parsedLevels.entry - ltfSnapshot.bid) > maximumEntryDistance) {
      executionValidationMessage = `The AI entry (${parsedLevels.entry}) is too far from the live MT5 price (${ltfSnapshot.bid}); the proposed signal was rejected.`;
    }
    if (executionValidationMessage) {
      finalDirection = 'NO_TRADE';
      finalHighConviction = false;
      finalConvictionLabel = 'Rejected: price validation failed';
    }
  }

  const stopDistance = levelsAreFiniteAndPositive
    ? Math.abs(parsedLevels.entry - parsedLevels.stopLoss)
    : 0;
  const calculatedRiskReward =
    stopDistance > 0
      ? Math.abs(parsedLevels.takeProfit1 - parsedLevels.entry) / stopDistance
      : 0;
  if (
    finalDirection !== 'NO_TRADE' &&
    strictMode &&
    (clampedConfidence < 72 || calculatedRiskReward < 1.8)
  ) {
    finalDirection = 'NO_TRADE';
    finalHighConviction = false;
    finalConvictionLabel = 'Stand Aside — Strict Filter (< 72% Gate)';
    executionValidationMessage =
      clampedConfidence < 72
        ? `Strict Mode requires at least 72% confidence; this setup scored ${clampedConfidence}%.`
        : `Strict Mode requires at least 1:1.8 R:R; the price levels calculate to 1:${calculatedRiskReward.toFixed(2)}.`;
  }

  const hasPublishedTradeLevels = finalDirection !== 'NO_TRADE';
  const pipStop = hasPublishedTradeLevels
    ? Math.max(1, Math.round((stopDistance / spec.pipSize) * 10) / 10)
    : 0;

  const result: DeepSignalResult = {
    id: `sig_${symbol}_${Date.now()}`,
    symbol: spec.symbol,
    style: validStyle,
    primaryTimeframe: tfs[2],
    timeframesAnalyzed: tfs,
    llmProvider: llmResult.provider,
    llmModel: llmResult.model,
    direction: finalDirection,
    primaryStrategy: parsed.primaryStrategy,
    referencePrice: ltfSnapshot.bid,
    executionValidationMessage,
    confidence: clampedConfidence,
    highConviction: finalHighConviction,
    convictionLabel: finalConvictionLabel,
    session: parsed.session || ltfSnapshot.session,
    entry: hasPublishedTradeLevels ? Number(parsedLevels.entry.toFixed(spec.digits)) : ltfSnapshot.bid,
    stopLoss: hasPublishedTradeLevels ? Number(parsedLevels.stopLoss.toFixed(spec.digits)) : 0,
    takeProfit1: hasPublishedTradeLevels ? Number(parsedLevels.takeProfit1.toFixed(spec.digits)) : 0,
    takeProfit2: hasPublishedTradeLevels ? Number(parsedLevels.takeProfit2.toFixed(spec.digits)) : 0,
    invalidation: hasPublishedTradeLevels ? Number(parsedLevels.invalidation.toFixed(spec.digits)) : 0,
    riskReward: hasPublishedTradeLevels ? Math.round(calculatedRiskReward * 100) / 100 : 0,
    pipStop,
    ictAnalysis: parsed.ictAnalysis,
    bbmaAnalysis: parsed.bbmaAnalysis,
    orderFlow: parsed.orderFlow,
    debateTranscript: parsed.debateTranscript,
    timeframeBreakdown: parsed.timeframeBreakdown,
    contradictions: Array.isArray(parsed.contradictions) ? parsed.contradictions : [],
    cautionTags: Array.isArray(parsed.cautionTags) ? parsed.cautionTags : [],
    alternativeScenario: parsed.alternativeScenario,
    invalidationReason: executionValidationMessage || parsed.invalidationReason,
    executiveThesis: executionValidationMessage
      ? `${executionValidationMessage} Live reference price: ${ltfSnapshot.bid}.`
      : parsed.executiveThesis,
    selfLearningApplied: parsed.selfLearningApplied,
    status: 'ACTIVE',
    createdAt: new Date().toISOString(),
    markers: ltfSnapshot.detectedMarkers,
    zones: ltfSnapshot.detectedZones,
  };

  if (isNeonConfigured()) {
    try {
      await upsertNeonSignal(result);
    } catch (dbErr) {
      console.error('Neon signal persistence warning:', dbErr);
    }
  }

  onStage?.({
    stage: 'debate',
    status: 'done',
    summary: `${providerMeta?.label || llmResult.provider} adjudicated at ${clampedConfidence}% (${result.contradictions.length} contradictions)`,
    detail: result.debateTranscript.riskOfficerVerdict,
    timestamp: Date.now(),
  });

  // STAGE 4: PUBLISHED
  onStage?.({
    stage: 'published',
    status: 'done',
    summary:
      result.direction === 'NO_TRADE'
        ? `Published Verdict: Stand Aside (${result.confidence}% < Strict Gate)`
        : `Published ${result.direction} Signal · Entry ${result.entry} · R:R 1:${result.riskReward}`,
    detail: `${result.convictionLabel} · Engine: ${llmResult.model}`,
    timestamp: Date.now(),
  });

  return { signal: result, snapshot: ltfSnapshot };
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.get('/api/config/public', async (_req, res) => {
  const neon = await checkNeonConnection();
  const payload: PublicRuntimeConfig = {
    defaultProvider: getDefaultLlmProvider(),
    providers: getLlmProviderStatuses(),
    database: {
      provider: neon.connected ? 'neon' : 'firestore_local',
      neonConfigured: neon.configured,
      neonConnected: neon.connected,
      envHint: 'NEON_DATABASE_URL',
    },
    mt5Defaults: {
      terminalPath: '',
      bridgeUrl: '/api/mt5-bridge',
      accountServer: '',
      symbolSuffix: process.env.MT5_SYMBOL_SUFFIX || '',
    },
    deskDefaults: {
      strictMode: (process.env.DEFAULT_STRICT_MODE || 'true').toLowerCase() !== 'false',
      accountBalance: Math.max(100, Number(process.env.DEFAULT_ACCOUNT_BALANCE) || 25000),
      riskPerTradePct: Math.max(0.1, Number(process.env.DEFAULT_RISK_PER_TRADE_PCT) || 1.0),
    },
    telegramConfigured: Boolean(
      (process.env.TELEGRAM_BOT_TOKEN || '').trim() && (process.env.TELEGRAM_CHAT_ID || '').trim()
    ),
  };
  res.json(payload);
});

app.get('/api/db/status', async (_req, res) => {
  const status = await checkNeonConnection();
  res.json(status);
});

app.post('/api/news/manual-event', async (req, res) => {
  if (!isNeonConfigured()) {
    return res.status(503).json({ error: 'Neon is required to store a verified manual event.' });
  }
  let event;
  try {
    event = createManualVerifiedEconomicEvent(req.body);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid verified event details.';
    return res.status(400).json({ error: message });
  }
  try {
    await upsertEconomicEvents([event]);
    res.status(201).json({ event });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save the verified event.';
    res.status(500).json({ error: message });
  }
});

app.get('/api/news', async (req, res) => {
  const allowedTags = new Set<string>([
    'Gold',
    'BTC',
    'Fed',
    'Inflation',
    'Employment',
    'Regulation',
    'Macro',
  ]);
  const rawTag = req.query.tag;
  const highImpact = req.query.highImpact;
  if (
    (rawTag !== undefined && (typeof rawTag !== 'string' || !allowedTags.has(rawTag))) ||
    (highImpact !== undefined && highImpact !== 'true' && highImpact !== 'false')
  ) {
    return res.status(400).json({ error: 'Unsupported news filter.' });
  }
  if (!isNeonConfigured()) {
    return res.status(503).json({ error: 'Neon is required to store and load the shared news feed.' });
  }

  try {
    const data = await listNewsDashboard({
      tag: typeof rawTag === 'string' ? rawTag as NewsTag : undefined,
      highImpactOnly: highImpact === 'true',
    });
    res.set('Cache-Control', 'no-store').json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to load news and calendar data.';
    res.status(500).json({ error: message });
  }
});

app.get('/api/db/signals', async (_req, res) => {
  try {
    const signals = await listNeonSignals(15);
    res.json({ items: signals });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load Neon signals.' });
  }
});

app.post('/api/db/signals', async (req, res) => {
  try {
    const signal = req.body as DeepSignalResult;
    if (!signal?.id || !signal?.symbol) {
      return res.status(400).json({ error: 'Valid signal payload is required.' });
    }
    await upsertNeonSignal(signal);
    res.json({ saved: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save Neon signal.' });
  }
});

app.get('/api/db/journal', async (_req, res) => {
  try {
    const entries = await listNeonJournal(50);
    res.json({ items: entries });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load Neon journal.' });
  }
});

app.post('/api/db/journal', async (req, res) => {
  try {
    const entry = req.body as JournalEntryRecord;
    if (!entry?.id || !entry?.symbol) {
      return res.status(400).json({ error: 'Valid journal entry is required.' });
    }
    await upsertNeonJournal(entry);
    res.json({ saved: true, entry });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save Neon journal entry.' });
  }
});

app.delete('/api/db/journal/:id', async (req, res) => {
  try {
    await deleteNeonJournal(req.params.id);
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete Neon journal entry.' });
  }
});

app.post('/api/db/backtests', async (req, res) => {
  try {
    const run = req.body as BacktestSimulationResult;
    if (!run?.id || !run?.symbol) {
      return res.status(400).json({ error: 'Valid backtest run is required.' });
    }
    await insertNeonBacktest(run);
    res.json({ saved: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save Neon backtest.' });
  }
});

app.get('/api/watchlist', (_req, res) => {
  const items = Object.keys(SYMBOL_SPECS).map((sym) => {
    const snap = generateMarketSnapshot(sym, 'Intraday', 'M15');
    const prev = snap.candles[Math.max(0, snap.candles.length - 12)];
    const changePct = prev ? ((snap.bid - prev.close) / prev.close) * 100 : 0;
    return {
      symbol: snap.symbol,
      displayName: snap.displayName,
      category: snap.category,
      bid: snap.bid,
      ask: snap.ask,
      digits: snap.digits,
      spreadPips: snap.spreadPips,
      changePct: Math.round(changePct * 100) / 100,
      session: snap.session,
    };
  });
  res.json({ session: getActiveSession(), items });
});

app.get('/api/market/:symbol', (req, res) => {
  const symbol = (req.params.symbol || 'XAUUSD').toUpperCase();
  const style = (req.query.style as TradingStyle) || 'Intraday';
  const timeframe = req.query.timeframe as string | undefined;
  const mt5Path = req.query.mt5Path as string | undefined;

  const snapshot = generateMarketSnapshot(symbol, style, timeframe, mt5Path);
  res.json(snapshot);
});

app.post('/api/mt5/enrich', (req, res) => {
  try {
    const { symbol, timeframe, candles, mt5TerminalPath, mt5Server, bid, ask } = req.body as {
      symbol: string;
      timeframe: string;
      candles: CandleBar[];
      mt5TerminalPath?: string;
      mt5Server?: string;
      bid?: number;
      ask?: number;
    };
    if (!Array.isArray(candles) || candles.length === 0) {
      return res.status(400).json({ error: 'MT5 candles array is required.' });
    }
    const snapshot = computeSnapshotFromCandles({
      symbol: (symbol || 'XAUUSD').toUpperCase(),
      timeframe: timeframe || 'M15',
      candles,
      mt5TerminalPath,
      mt5Connected: true,
      mt5Server: mt5Server || 'MT5 Local Bridge',
      bidOverride: bid,
      askOverride: ask,
    });
    res.json(snapshot);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to enrich MT5 data' });
  }
});

app.get('/api/market-stream/:symbol', (req, res) => {
  const symbol = (req.params.symbol || 'XAUUSD').toUpperCase();
  const style = (req.query.style as TradingStyle) || 'Intraday';
  const timeframe = (req.query.timeframe as string) || STYLE_TIMEFRAMES[style][2];
  const spec = SYMBOL_SPECS[symbol] || SYMBOL_SPECS.XAUUSD;

  const snap = generateMarketSnapshot(symbol, style, timeframe);
  const lastCandle = { ...snap.candles[snap.candles.length - 1] };

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let currentClose = lastCandle.close;
  const tickStep = spec.volatility * 0.08;

  const timer = setInterval(() => {
    const delta = (Math.random() - 0.49) * tickStep;
    currentClose = roundPrice(currentClose + delta, spec.digits);
    lastCandle.close = currentClose;
    lastCandle.high = roundPrice(Math.max(lastCandle.high, currentClose), spec.digits);
    lastCandle.low = roundPrice(Math.min(lastCandle.low, currentClose), spec.digits);
    lastCandle.volume += Math.floor(Math.random() * 6 + 1);

    const spreadAbs = spec.spreadPips * spec.pipSize;
    const bid = currentClose;
    const ask = roundPrice(bid + spreadAbs, spec.digits);

    res.write(
      `data: ${JSON.stringify({
        symbol: spec.symbol,
        bid,
        ask,
        candle: lastCandle,
        timestamp: Date.now(),
      })}\n\n`
    );
  }, 1000);

  req.on('close', () => {
    clearInterval(timer);
    res.end();
  });
});

app.post('/api/analyze', async (req, res) => {
  try {
    const data = await runIntelligencePipeline(req.body || {});
    res.json(data);
  } catch (error: unknown) {
    console.error('Deep analysis error:', error);
    const message = error instanceof Error ? error.message : 'Failed to execute AI deep analysis.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/analyze-stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, payload: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const result = await runIntelligencePipeline(req.body || {}, (stageUpdate) => {
      sendEvent('stage', stageUpdate);
    });
    sendEvent('result', result);
  } catch (error: unknown) {
    console.error('Stream analysis error:', error);
    const message = error instanceof Error ? error.message : 'Failed to execute AI deep analysis.';
    sendEvent('error', { error: message });
  } finally {
    res.end();
  }
});

app.post('/api/backtest', (req, res) => {
  try {
    const {
      symbol = 'XAUUSD',
      style = 'Intraday',
      timeframe = 'M15',
      lookbackDays = 60,
      strictMode = true,
    } = req.body;

    const result = runBacktestSimulation({
      symbol: String(symbol).toUpperCase(),
      style,
      timeframe,
      lookbackDays: Math.min(365, Math.max(14, Number(lookbackDays) || 60)),
      strictMode: Boolean(strictMode),
    });

    res.json(result);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Backtest simulation failed.';
    res.status(500).json({ error: message });
  }
});

app.post('/api/alerts/telegram', async (req, res) => {
  try {
    const { botToken, chatId, signal } = req.body as {
      botToken?: string;
      chatId?: string;
      signal?: DeepSignalResult;
    };
    if (!signal) {
      return res.status(400).json({ error: 'Signal payload is required.' });
    }
    if (signal.direction === 'NO_TRADE') {
      return res.status(400).json({ error: 'Cannot send an alert: the latest analysis has no actionable trade.' });
    }

    const requiredValues = [
      signal.entry,
      signal.stopLoss,
      signal.takeProfit1,
      signal.takeProfit2,
      signal.confidence,
      signal.riskReward,
    ];
    if (!requiredValues.every(Number.isFinite)) {
      return res.status(400).json({ error: 'Cannot send an alert: the analysis is missing valid trade levels.' });
    }

    const effectiveToken = (botToken || process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const effectiveChatId = (chatId || process.env.TELEGRAM_CHAT_ID || '').trim();

    const text = [
      `${signal.direction === 'BUY' ? '🟢' : '🔴'} KESTREL DESK · ${signal.direction} DESK`,
      `${signal.symbol} · ${signal.primaryTimeframe} · ${signal.style} · ${signal.session}`,
      `Engine: ${signal.llmModel || signal.llmProvider || 'Gemini 4'} · Conviction: ${signal.confidence}% (${signal.convictionLabel})`,
      `✅ Entry: ${signal.entry} | ❌ SL: ${signal.stopLoss} | ✅ TP1: ${signal.takeProfit1} | ✅ TP2: ${signal.takeProfit2}`,
      `❌ Invalidation: ${signal.invalidation} | R:R 1:${signal.riskReward}`,
    ].join('\n');

    if (effectiveToken && effectiveChatId) {
      const tgResp = await fetch(`https://api.telegram.org/bot${effectiveToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: effectiveChatId, text }),
      });
      const tgData = await tgResp.json();
      if (!tgResp.ok) {
        return res.status(400).json({ error: tgData?.description || 'Telegram API rejected request.' });
      }
      return res.json({ delivered: true, preview: text });
    }

    return res.json({
      delivered: false,
      reason: 'Set TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID in .env (or Alert Settings) to dispatch live message.',
      preview: text,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to dispatch alert.';
    res.status(500).json({ error: message });
  }
});

// Started by server.local.ts (Node) or worker/index.ts (Cloudflare).
export { app };
