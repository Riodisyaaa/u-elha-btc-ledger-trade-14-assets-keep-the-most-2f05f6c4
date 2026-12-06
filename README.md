# BTC Ledger Bot

A deterministic trend-following bot for the make.fun bounty
**BTC Ledger: Trade 14 Assets, Keep the Most BTC**. It starts with 1 BTC of
paper money and trades ETH, SOL and RAY against BTC on 15-minute candles.

How it decides: per asset, a fast EMA (4 closes) over a slow EMA (16 closes)
on log closes, with a 0.4% band; a buy also needs the slow EMA above its
value 12 hours ago and rising over the last 8 closes. It buys 30% of total
holdings per signal, sells in full on a trend reversal, a 1.5% stop-loss, or
a 2.5% equity drawdown brake. See [STRATEGY.md](STRATEGY.md) for the full
write-up. The bot is dependency-free Node 22 TypeScript (`main.ts`), speaks
the `agent-fun/btc-ledger/v1` line protocol on stdin/stdout, and is fully
deterministic — two runs on the practice window give byte-identical action
logs.

Practice window (local replay with the kit's engine): score
1,034,063,721,383 pBTC, final 1.0528 BTC, worst drawdown 1.78%, 7 filled
trades, 0 rejected decisions.

[![Bounty](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Riodisyaaa/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Riodisyaaa/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

[BTC Ledger bounty on make.fun](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
