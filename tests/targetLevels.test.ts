import assert from 'node:assert/strict';
import test from 'node:test';
import { capTakeProfitDistances } from '../src/server/targetLevels.ts';

test('caps distant buy targets while preserving nearer structural objectives', () => {
  const capped = capTakeProfitDistances('BUY', {
    entry: 2000,
    stopLoss: 1990,
    takeProfit1: 2040,
    takeProfit2: 2080,
  }, 0.1, 2, true);

  assert.equal(capped.takeProfit1, 2018);
  assert.equal(capped.takeProfit2, 2025);
  assert.ok(capped.takeProfit1 < 2040);
  assert.ok(capped.takeProfit2 < 2080);

  const nearer = capTakeProfitDistances('BUY', {
    entry: 2000,
    stopLoss: 1990,
    takeProfit1: 2012,
    takeProfit2: 2020,
  }, 0.1, 2, true);
  assert.equal(nearer.takeProfit1, 2012);
  assert.equal(nearer.takeProfit2, 2020);
});

test('caps sell targets toward entry and uses smaller non-strict caps', () => {
  const strictSell = capTakeProfitDistances('SELL', {
    entry: 2000,
    stopLoss: 2010,
    takeProfit1: 1960,
    takeProfit2: 1920,
  }, 0.1, 2, true);
  assert.equal(strictSell.takeProfit1, 1982);
  assert.equal(strictSell.takeProfit2, 1975);

  const normalBuy = capTakeProfitDistances('BUY', {
    entry: 2000,
    stopLoss: 1990,
    takeProfit1: 2040,
    takeProfit2: 2080,
  }, 0.1, 2, false);
  assert.equal(normalBuy.takeProfit1, 2015);
  assert.equal(normalBuy.takeProfit2, 2020);
});

test('keeps strict-mode TP1 at or above the existing 1.8R gate after price rounding', () => {
  const levels = capTakeProfitDistances('BUY', {
    entry: 2000,
    stopLoss: 1990.03,
    takeProfit1: 2050,
    takeProfit2: 2080,
  }, 0.1, 2, true);

  assert.ok((levels.takeProfit1 - levels.entry) / (levels.entry - levels.stopLoss) >= 1.8);
  assert.ok(levels.takeProfit2 > levels.takeProfit1);
});

test('leaves invalid or no-trade target geometry unchanged for normal validation', () => {
  const levels = {
    entry: 2000,
    stopLoss: 1990,
    takeProfit1: 1995,
    takeProfit2: 2010,
  };
  assert.deepEqual(capTakeProfitDistances('BUY', levels, 0.1, 2, true), levels);
  assert.deepEqual(capTakeProfitDistances('NO_TRADE', levels, 0.1, 2, true), levels);
});
