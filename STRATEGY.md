# STRATEGY.md — BTC Ledger bot

## Idea

A multi-asset trend follower on ETH, SOL and RAY quoted in BTC, on 15-minute
candles. Crypto-vs-BTC ratios trend for hours to days, so the bot rides a
trend while it lasts and sits in BTC when it does not. The score is
`final BTC × (1 − worst drawdown)`, so every rule is judged by the same
trade-off: a trade must earn more than the drawdown and the 0.3% fee it costs.

## Signals (per asset, from log closes)

- **Fast/slow EMA crossover.** Fast EMA over 4 closes, slow EMA over 16
  closes, on the log of the BTC-quoted close. Buy when the fast EMA is more
  than 0.4% above the slow one; sell the whole position when it falls more
  than 0.4% below. One confirmation close is required.
- **Long-trend gate.** A buy also needs the slow EMA to be above where it was
  48 closes ago (12 hours). A bounce inside a sustained downtrend fails this
  and is not bought.
- **Slope gate.** A buy also needs the slow EMA to be rising over the last
  8 closes.
- **Re-entry cooldown.** After selling an asset, it may not be bought again
  for 24 steps (6 hours), so the bot does not chase the same whipsaw twice.

## Sizing and risk

- **Size.** Each buy spends 30% of total holdings E (BTC balance plus
  positions at latest close), clamped by the BTC actually available, so the
  bot can hold up to one 30% position in each of the three assets.
- **Stop-loss.** A position is sold in full when its latest close is 1.5%
  below its fill price.
- **Drawdown brake.** The bot tracks its own equity peak. If equity falls
  2.5% below the peak it sells every position and pauses new buys for 24
  steps. This caps the worst drawdown, which multiplies the final score.
- **No late buys.** No new buys at or after step 280 (an order on the last
  step never fills, and a fill a few steps before the end is all fee).
- **At least one trade.** An entry with no filled trade takes no prize, so
  if nothing has filled by step 100 the bot buys 20% of the asset with the
  strongest fast/slow ratio. In practice the trend rules trade long before.

## Bookkeeping

The bot is never told its balance. It mirrors the house ledger exactly
(BigInt arithmetic, 0.3% fee, fills at the next candle's open, sell of a
position capped at what it holds) from the lines it sees, so its estimate of
E and of available BTC matches the engine. A buy is only sent when its spend
fits in the available BTC, so it is never rejected for insufficient funds.

## Determinism

No randomness, no clocks, no network, no file reads. The same candles always
produce the same decisions; the bot was run twice on the practice window and
the two action logs are byte-identical.

## Practice-window result (local replay with the kit's engine)

- Score: 1,034,063,721,383 pBTC (final BTC × (1 − worst drawdown))
- Final BTC: 1,052,844,306,180 pBTC (1.0528 BTC)
- Worst drawdown: 17,837 ppm (1.78%)
- Filled trades: 7 (0 rejected decisions)

Tuning note: parameters were chosen near the centre of the region that
scores well across the practice window, its halves, a flat-volatility
variant and an inverted (downtrend) variant — not at the single-window
argmax — because the final window is a different three days.
