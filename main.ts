// Hybrid BTC scalp bot for make.fun btc-race-4h-20261129-1500.
//
// Two sleeves in one long-only position:
//   - Core (50% of equity): a deadband EMA trend rider. EMA(12) vs EMA(50);
//     when the gap (fast-slow)/slow is above +0.2% the core is in, when it
//     falls below -0.2% the core is out. This rides the day's big moves and
//     is where the money comes from.
//   - Ladder (up to 50% of equity, $100 rungs): a momentum ladder on the
//     3-bar return, trend-filtered by EMA(60). It trades often so the entry
//     clears the race's 20-trade bar in any 4-hour window.
//   - Pace floor: one trade per 8 bars once the indicators are warm. When
//     the bot is behind that pace it forces a $100 leg, so even a flat
//     stretch banks the 20 trades the race requires.
//
// One order per bar, $100 rungs, long only, deterministic. Money is BigInt
// in USDC raw units (6 decimals); momentum and EMAs use raw closes as
// floats (ratios cancel the scale), like the kit baselines.

import { runBars, type BarsState } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const STEP = 100_000_000n; // $100 per rung (the minimum notional)
const CORE_FRAC_NUM = 1n; // core is 1/2 of equity
const CORE_FRAC_DEN = 2n;
const LADDER_CAP = 500_000_000n; // ladder sleeve caps at $500
const FAST_BARS = 12;
const SLOW_BARS = 50;
const TREND_BARS = 60;
const DEADBAND = 0.002; // +0.2% / -0.2%
const LOOKBACK = 3;
const UP_BPS = 3;
const DN_BPS = -8;
const MAX_SLIPPAGE_BPS = 100;
// Trade-pace floor: the race needs >=20 trades per 4h (240 bars), so aim
// for one trade per 8 bars once the indicators are warm. When the bot is
// behind that pace it forces a $100 round-trip leg (buy if there is room,
// otherwise sell) so a flat stretch can never starve the trade count.
const PACE_BARS = 8;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}
function emaStep(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
}

const fast: Ema = { span: FAST_BARS, warm: [], value: null };
const slow: Ema = { span: SLOW_BARS, warm: [], value: null };
const trend: Ema = { span: TREND_BARS, warm: [], value: null };
const closes: number[] = [];
let ladder = 0n; // ladder sleeve target, in quote units
let coreTarget = 0n; // core sleeve target, persists across bars (0 until first signal)
let decisionBars = 0; // bars since the indicators warmed up
let tradesMade = 0; // orders this bot has placed

function sellOrder(state: BarsState, bar: { c: string }, val: bigint) {
  const held = state.positions.get(SYMBOL);
  const price = BigInt(bar.c);
  let qty = (val * 10_000_000n + price - 1n) / price; // round up, stay >= min notional
  if (qty <= 0n) return null;
  if (held !== undefined && qty > held.qty) qty = held.qty;
  if (state.value(SYMBOL, qty) < STEP && held !== undefined && qty < held.qty) return null;
  return { side: 'sell' as const, symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

await runBars({
  onBatch(state: BarsState) {
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    emaStep(fast, close);
    emaStep(slow, close);
    emaStep(trend, close);
    if (fast.value === null || slow.value === null || trend.value === null) return [];
    if (closes.length <= LOOKBACK) return [];

    const gap = (fast.value - slow.value) / slow.value;
    const eq = state.equity;
    decisionBars += 1;
    const core = gap > DEADBAND
      ? (eq * CORE_FRAC_NUM) / CORE_FRAC_DEN
      : gap < -DEADBAND
        ? 0n
        : null; // neutral gap: hold the current core (do not flip on noise)
    // Track the core target across bars; `coreTarget` persists.
    if (core !== null) coreTarget = core;

    const prev = closes[closes.length - 1 - LOOKBACK];
    const retBps = (close / prev - 1) * 10000;
    if (retBps > UP_BPS && close >= trend.value && ladder < LADDER_CAP) {
      ladder += STEP;
      if (ladder > LADDER_CAP) ladder = LADDER_CAP;
    } else if (retBps < DN_BPS && ladder > 0n) {
      ladder -= STEP;
      if (ladder < 0n) ladder = 0n;
    }

    let desired = coreTarget + ladder;
    if (desired > eq) desired = eq;
    const held = state.positions.get(SYMBOL);
    const posVal = held === undefined ? 0n : state.value(SYMBOL, held.qty);

    if (posVal < desired - 50_000_000n) {
      let amt = STEP;
      const room = desired - posVal;
      if (amt > room) amt = room;
      if (amt > state.cash) amt = state.cash;
      if (amt >= STEP) {
        tradesMade += 1;
        return [{ side: 'buy' as const, symbol: SYMBOL, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    } else if (posVal > desired + 50_000_000n) {
      let val = STEP;
      const excess = posVal - desired;
      if (val > excess) val = excess;
      if (val >= STEP) {
        const order = sellOrder(state, bar, val);
        if (order !== null) {
          tradesMade += 1;
          return [order];
        }
      }
    }
    // Pace floor: if no signal trade fired and we are behind one trade
    // per PACE_BARS, force a $100 leg so flat stretches still bank trades.
    if (tradesMade < decisionBars / PACE_BARS - 1) {
      if (posVal < (eq * 9n) / 10n && state.cash >= STEP) {
        tradesMade += 1;
        return [{ side: 'buy' as const, symbol: SYMBOL, notional_quote_units: STEP, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      if (posVal >= STEP) {
        const order = sellOrder(state, bar, STEP);
        if (order !== null) {
          tradesMade += 1;
          return [order];
        }
      }
    }
    return [];
  },
});
