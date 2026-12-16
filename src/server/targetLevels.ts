import type { SignalDirection } from '../types/trading.ts';

export interface TargetLevels {
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
}

export function capTakeProfitDistances(
  direction: SignalDirection,
  levels: TargetLevels,
  pipSize: number,
  digits: number,
  strictMode: boolean
): TargetLevels {
  if (
    (direction !== 'BUY' && direction !== 'SELL') ||
    !Object.values(levels).every((price) => Number.isFinite(price) && price > 0) ||
    !Number.isFinite(pipSize) ||
    pipSize <= 0 ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 10
  ) {
    return levels;
  }

  const isBuy = direction === 'BUY';
  const stopDistance = Math.abs(levels.entry - levels.stopLoss);
  const tp1Distance = isBuy
    ? levels.takeProfit1 - levels.entry
    : levels.entry - levels.takeProfit1;
  const tp2Distance = isBuy
    ? levels.takeProfit2 - levels.entry
    : levels.entry - levels.takeProfit2;
  if (stopDistance <= 0 || tp1Distance <= 0 || tp2Distance <= tp1Distance) {
    return levels;
  }

  const tp1MaxR = strictMode ? 1.8 : 1.5;
  const tp2MaxR = strictMode ? 2.5 : 2;
  const tp1MaxDistance = Math.max(stopDistance * tp1MaxR, pipSize);
  const tp2MaxDistance = Math.max(stopDistance * tp2MaxR, tp1MaxDistance + pipSize);
  const factor = 10 ** digits;

  const capTarget = (
    target: number,
    maxDistance: number,
    preserveStrictMinimum = false
  ): number => {
    const distance = isBuy ? target - levels.entry : levels.entry - target;
    if (distance <= maxDistance) return target;
    const capped = levels.entry + (isBuy ? maxDistance : -maxDistance);
    const roundAwayFromEntry = preserveStrictMinimum && strictMode;
    const rounded = isBuy
      ? roundAwayFromEntry ? Math.ceil(capped * factor) : Math.floor(capped * factor)
      : roundAwayFromEntry ? Math.floor(capped * factor) : Math.ceil(capped * factor);
    return rounded / factor;
  };

  return {
    ...levels,
    takeProfit1: capTarget(levels.takeProfit1, tp1MaxDistance, true),
    takeProfit2: capTarget(levels.takeProfit2, tp2MaxDistance),
  };
}
