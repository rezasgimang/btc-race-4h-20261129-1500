# BTC 4h scalp bot — make.fun btc-race-4h-20261129-1500

A long-only trading bot for the make.fun BTC scalp race: it trades Coinbase
Wrapped BTC (cbBTC) against USDC on 1-minute bars, starting from $1,000 of
paper money. Entry for the `btc-race-4h-20261129-1500` competition.

## Strategy

Three parts in one long-only position, one order per bar, $100 rungs:

- **Trend core (50% of equity).** A deadband EMA rider: EMA(12) vs EMA(50).
  When the gap `(fast - slow) / slow` is above +0.2% the core is in; when it
  falls below -0.2% the core is out. This rides the day's big moves and is
  where most of the profit comes from.
- **Momentum ladder (up to $500).** A ladder on the 3-bar return,
  trend-filtered by EMA(60): it steps up $100 on a +3 bps 3-bar move above
  the trend and steps down $100 on a -8 bps move. It trades often.
- **Pace floor (1 trade per 8 bars).** The race requires at least 20 trades
  in 4 hours. Once the indicators are warm, if the bot is behind one trade
  per 8 bars it forces a $100 leg (buy if there is room, otherwise sell), so
  even a flat stretch banks the trades the race requires.

Deterministic, standard library only, no network, no wall clock, no files
outside the repo. The `vendor/makefun-bars.ts` shim is a byte-for-byte copy
of the kit SDK.

## Local result (dev window, 1,440 bars)

Graded with the kit's `grade-local`:

- Net PnL: **+$2.93** (passes the dev gate, PnL > $0)
- Trades: **177**
- Max drawdown: **1.48%**

Per 4-hour block the trade count stays at or above 20 in every block of the
dev window, so the race's 20-trade bar is met with margin.

## Run

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

Node 22, `main.ts` in the repo root, run as `node /bot/main.ts`.
