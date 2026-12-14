import assert from 'node:assert/strict';
import test from 'node:test';
import type { DeepSignalResult } from '../src/types/trading.ts';
import { closeSignalManually, updateSignalFromQuote } from '../src/lib/signalTracking.ts';

const buySignal = (): DeepSignalResult => ({
  id: 'signal-1',
  symbol: 'XAUUSD',
  style: 'Intraday',
  primaryTimeframe: 'M15',
  timeframesAnalyzed: ['M15'],
  direction: 'BUY',
  primaryStrategy: 'ICT',
  referencePrice: 2000,
  confidence: 80,
  highConviction: false,
  convictionLabel: 'High',
  session: 'London',
  entry: 2000,
  stopLoss: 1990,
  takeProfit1: 2010,
  takeProfit2: 2020,
  invalidation: 1990,
  riskReward: 2,
  pipStop: 100,
  ictAnalysis: {
    liquidityDraw: '',
    sweepDetected: '',
    displacement: '',
    mssOrBos: '',
    activeArray: '',
    oteZone: '',
    inducementStatus: '',
    premiumDiscount: '',
  },
  bbmaAnalysis: {
    currentStage: '',
    sequenceProgress: '',
    ma5Ma10Alignment: '',
    midBbPosition: '',
    momentumState: '',
  },
  orderFlow: { bias: '', absorptionSignal: '', keyLevels: [] },
  debateTranscript: { bullThesis: '', bearCounter: '', riskOfficerVerdict: '' },
  timeframeBreakdown: [],
  contradictions: [],
  cautionTags: [],
  alternativeScenario: '',
  invalidationReason: '',
  executiveThesis: '',
  selfLearningApplied: '',
  status: 'ACTIVE',
  createdAt: '2026-12-14T00:00:00.000Z',
  markers: [],
  zones: [],
});

test('requires entry touch before tracking a target', () => {
  const signal = buySignal();
  assert.equal(updateSignalFromQuote(signal, { bid: 2011, ask: 2012 }, 't1'), signal);

  const entered = updateSignalFromQuote(signal, { bid: 1999, ask: 2000 }, 't2');
  assert.equal(entered.entryHitAt, 't2');
  assert.equal(entered.status, 'ACTIVE');
  assert.equal(entered.tp1HitAt, undefined);
});

test('tracks TP1 without closing, then closes at TP2', () => {
  const entered = updateSignalFromQuote(buySignal(), { bid: 1999, ask: 2000 }, 'entry');
  const tp1 = updateSignalFromQuote(entered, { bid: 2010, ask: 2011 }, 'tp1');
  assert.equal(tp1.status, 'ACTIVE');
  assert.equal(tp1.tp1HitAt, 'tp1');

  const tp2 = updateSignalFromQuote(tp1, { bid: 2020, ask: 2021 }, 'tp2');
  assert.equal(tp2.status, 'HIT_TP');
  assert.equal(tp2.tp1HitAt, 'tp1');
  assert.equal(tp2.tp2HitAt, 'tp2');
  assert.equal(tp2.closeReason, 'TP2');
});

test('closes at SL after entry and allows manual close without an order', () => {
  const entered = updateSignalFromQuote(buySignal(), { bid: 1999, ask: 2000 }, 'entry');
  const stopped = updateSignalFromQuote(entered, { bid: 1990, ask: 1991 }, 'sl');
  assert.equal(stopped.status, 'HIT_SL');
  assert.equal(stopped.slHitAt, 'sl');
  assert.equal(stopped.closeReason, 'SL');

  const closed = closeSignalManually(entered, { bid: 1998, ask: 1999 }, 'manual');
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.closePrice, 1998);
  assert.equal(closed.closeReason, 'MANUAL');
});

test('tracks a sell signal using ask prices for exits', () => {
  const signal = {
    ...buySignal(),
    direction: 'SELL' as const,
    stopLoss: 2010,
    takeProfit1: 1990,
    takeProfit2: 1980,
  };
  const entered = updateSignalFromQuote(signal, { bid: 2000, ask: 2001 }, 'entry');
  assert.equal(entered.entryHitAt, 'entry');

  const tp1 = updateSignalFromQuote(entered, { bid: 1989, ask: 1990 }, 'tp1');
  assert.equal(tp1.tp1HitAt, 'tp1');
  assert.equal(tp1.status, 'ACTIVE');

  const stopped = updateSignalFromQuote(tp1, { bid: 2010, ask: 2011 }, 'sl');
  assert.equal(stopped.status, 'HIT_SL');
  assert.equal(stopped.closePrice, 2011);
});

test('ignores malformed levels and invalid quotes', () => {
  const signal = buySignal();
  const malformedSignal = { ...signal, takeProfit2: 2005 };
  assert.equal(
    updateSignalFromQuote(malformedSignal, { bid: 2010, ask: 2011 }, 't1'),
    malformedSignal
  );
  assert.equal(
    updateSignalFromQuote(signal, { bid: Number.NaN, ask: 1 }, 't2'),
    signal
  );
});
