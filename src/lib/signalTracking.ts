import type { DeepSignalResult } from '../types/trading';

export interface SignalQuote {
  bid: number;
  ask: number;
}

function hasValidLevels(signal: DeepSignalResult): boolean {
  if (signal.direction === 'BUY') {
    return signal.stopLoss < signal.entry &&
      signal.entry < signal.takeProfit1 &&
      signal.takeProfit1 <= signal.takeProfit2;
  }
  if (signal.direction === 'SELL') {
    return signal.stopLoss > signal.entry &&
      signal.entry > signal.takeProfit1 &&
      signal.takeProfit1 >= signal.takeProfit2;
  }
  return false;
}

function isValidQuote(quote: SignalQuote): boolean {
  return Number.isFinite(quote.bid) &&
    Number.isFinite(quote.ask) &&
    quote.bid > 0 &&
    quote.ask >= quote.bid;
}

export function updateSignalFromQuote(
  signal: DeepSignalResult,
  quote: SignalQuote,
  timestamp: string
): DeepSignalResult {
  if (signal.status !== 'ACTIVE' || !hasValidLevels(signal) || !isValidQuote(quote)) {
    return signal;
  }

  const isBuy = signal.direction === 'BUY';
  let updated = signal;
  if (!signal.entryHitAt) {
    const entryTouched = isBuy ? quote.ask <= signal.entry : quote.bid >= signal.entry;
    if (!entryTouched) return signal;
    updated = { ...updated, entryHitAt: timestamp };
  }

  const exitPrice = isBuy ? quote.bid : quote.ask;
  const stopHit = isBuy ? exitPrice <= signal.stopLoss : exitPrice >= signal.stopLoss;
  if (stopHit) {
    return {
      ...updated,
      status: 'HIT_SL',
      slHitAt: timestamp,
      closedAt: timestamp,
      closePrice: exitPrice,
      closeReason: 'SL',
    };
  }

  const tp1Hit = isBuy ? exitPrice >= signal.takeProfit1 : exitPrice <= signal.takeProfit1;
  const tp2Hit = isBuy ? exitPrice >= signal.takeProfit2 : exitPrice <= signal.takeProfit2;
  if (tp2Hit) {
    return {
      ...updated,
      status: 'HIT_TP',
      tp1HitAt: updated.tp1HitAt || timestamp,
      tp2HitAt: timestamp,
      closedAt: timestamp,
      closePrice: exitPrice,
      closeReason: 'TP2',
    };
  }
  if (tp1Hit && !updated.tp1HitAt) {
    updated = { ...updated, tp1HitAt: timestamp };
  }
  return updated;
}

export function closeSignalManually(
  signal: DeepSignalResult,
  quote: SignalQuote | undefined,
  timestamp: string
): DeepSignalResult {
  if (signal.status !== 'ACTIVE') return signal;
  const closePrice = quote && isValidQuote(quote)
    ? signal.direction === 'BUY'
      ? quote.bid
      : signal.direction === 'SELL'
        ? quote.ask
        : undefined
    : undefined;

  return {
    ...signal,
    status: 'CLOSED',
    closedAt: timestamp,
    ...(closePrice === undefined ? {} : { closePrice }),
    closeReason: 'MANUAL',
  };
}
