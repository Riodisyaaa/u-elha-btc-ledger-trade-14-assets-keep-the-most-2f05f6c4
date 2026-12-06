// BTC Ledger bot — multi-asset trend follower (ETH / SOL / RAY quoted in BTC).
//
// Strategy (see STRATEGY.md for the full write-up):
//   * Per asset, a fast EMA (4 closes) over a slow EMA (16 closes) on log
//     closes, with a 0.4% hysteresis band. Buy 30% of total holdings when the
//     fast EMA crosses above the slow one and the slow EMA is itself above
//     where it was 48 closes ago (12 h); sell the whole position when the
//     fast EMA crosses back below, when the position is down 1.5% from its
//     fill price, or when equity is down 2.5% from its peak (drawdown brake).
//   * The bot mirrors the house ledger from the lines it sees (BigInt, the
//     same arithmetic as the engine) so it can size trades off total holdings
//     E and never spend BTC it does not have.
//   * Fully deterministic: no randomness, no clocks, no network, no I/O
//     besides stdin/stdout. Node stdlib only.
//
// Line protocol (agent-fun/btc-ledger/v1): one JSON candle line in on stdin,
// exactly one JSON decision line out on stdout, then exit on EOF.

import * as readline from 'node:readline';

// ---------------------------------------------------------------------------
// Parameters (tuned on the practice window, kept near the centre of the
// region that scores well across up, down, flat and choppy regimes).
// ---------------------------------------------------------------------------
const FAST_LEN = 4; // fast EMA length, in 15-minute closes
const SLOW_LEN = 16; // slow EMA length, in 15-minute closes
const BAND = 0.004; // entry hysteresis band on the fast/slow ratio
const EXIT_BAND = 0.004; // exit hysteresis band
const BUY_PCT = 30; // target buy size, % of total holdings E
const STOP_LOSS = 0.015; // exit a position down 1.5% from its fill price
const BRAKE_DD = 0.025; // liquidate + pause buys when equity is down 2.5% from peak
const BRAKE_COOLDOWN = 24; // steps to pause buys after a brake trigger
const CONFIRM = 1; // closes the signal must hold before acting
const BUY_CUTOFF = 280; // no new buys at or after this step
const FALLBACK_STEP = 100; // if still zero filled trades, force one small buy
const SLOPE_LEN = 8; // lookback for the slow-EMA slope gate
const LONG_LEN = 48; // slow EMA must be above its value this many closes ago
const REENTRY_COOLDOWN = 24; // steps after a sell before the asset may be bought again

const PBTC = 1000000000000n; // 1 BTC in pBTC
const QTY = 1000000000000n; // 10^12 units of an asset
const STEP_MS = 900000;

const valueOf = (q: bigint, p: bigint): bigint => (q * p) / QTY;
const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;

interface CandleIn {
  asset: string;
  t: number;
  open: string;
  high: string;
  low: string;
  close: string;
}

interface AssetState {
  emaFast: number;
  emaSlow: number;
  n: number;
  upStreak: number;
  downStreak: number;
  qty: bigint;
  entryPrice: bigint;
  entryStep: number;
  pending: { side: 'buy' | 'sell'; amount: bigint } | null;
  latestClose: bigint;
  fastHist: number[];
  slowHist: number[];
  lastSellStep: number;
}

function newAssetState(): AssetState {
  return {
    emaFast: 0,
    emaSlow: 0,
    n: 0,
    upStreak: 0,
    downStreak: 0,
    qty: 0n,
    entryPrice: 0n,
    entryStep: -1,
    pending: null,
    latestClose: 0n,
    fastHist: [],
    slowHist: [],
    lastSellStep: -1000000,
  };
}

class LedgerBot {
  private btc: bigint = PBTC;
  private readonly assets = new Map<string, AssetState>();
  private step = -1;
  private t0 = 0;
  private peak: bigint = PBTC;
  private brakeUntil = -1;
  private filledTrades = 0;
  private buysPendingSpend = 0n;

  private stateFor(asset: string): AssetState {
    let s = this.assets.get(asset);
    if (!s) {
      s = newAssetState();
      this.assets.set(asset, s);
    }
    return s;
  }

  /** Total holdings E: settled BTC + positions at latest close. */
  private equity(): bigint {
    let e = this.btc;
    for (const s of this.assets.values()) {
      if (s.qty > 0n && s.latestClose > 0n) e += valueOf(s.qty, s.latestClose);
    }
    return e;
  }

  /**
   * Settle this asset's pending order at this candle's open. Fills happen at
   * the next step's open, in decision order, before that step's first line,
   * so by the time this line arrives the order has filled at this open.
   */
  private applyPending(s: AssetState, open: bigint): void {
    const pend = s.pending;
    if (!pend) return;
    s.pending = null;
    if (pend.side === 'buy') {
      this.buysPendingSpend -= pend.amount;
      const q = (afterFee(pend.amount) * QTY) / open;
      if (q > 0n) {
        this.btc -= pend.amount;
        s.qty += q;
        s.entryPrice = open;
        s.entryStep = this.step;
        this.filledTrades += 1;
      }
      // q == 0: the fill is rejected and takes no BTC (engine rule).
    } else {
      const gross = valueOf(pend.amount, open);
      this.btc += afterFee(gross);
      s.qty -= pend.amount;
      if (s.qty === 0n) {
        s.entryPrice = 0n;
        s.entryStep = -1;
      }
      this.filledTrades += 1;
    }
  }

  decide(c: CandleIn): string {
    const s = this.stateFor(c.asset);
    const close = BigInt(c.close);
    const open = BigInt(c.open);

    if (this.t0 === 0) this.t0 = c.t;
    const step = Math.round((c.t - this.t0) / STEP_MS);
    if (step !== this.step) {
      this.step = step;
      const e = this.equity();
      if (e > this.peak) this.peak = e;
    }

    // 1. Settle this asset's pending fill at this candle's open.
    this.applyPending(s, open);
    s.latestClose = close;

    // 2. Update trend state on the log close.
    const lp = Math.log(Number(close));
    if (s.n === 0) {
      s.emaFast = lp;
      s.emaSlow = lp;
    } else {
      s.emaFast += (2 / (FAST_LEN + 1)) * (lp - s.emaFast);
      s.emaSlow += (2 / (SLOW_LEN + 1)) * (lp - s.emaSlow);
    }
    s.n += 1;
    s.fastHist.push(s.emaFast);
    s.slowHist.push(s.emaSlow);
    const histCap = Math.max(SLOPE_LEN, LONG_LEN) + 1;
    if (s.fastHist.length > histCap) s.fastHist.shift();
    if (s.slowHist.length > histCap) s.slowHist.shift();

    const ratio = Math.exp(s.emaFast - s.emaSlow); // > 1: fast above slow
    const up = ratio > 1 + BAND;
    const down = ratio < 1 - EXIT_BAND;
    s.upStreak = up ? s.upStreak + 1 : 0;
    s.downStreak = down ? s.downStreak + 1 : 0;

    const e = this.equity();
    if (e > this.peak) this.peak = e;
    const dd = Number(this.peak - e) / Number(this.peak);

    // 3. Drawdown brake: liquidate everything, pause buys for a while.
    const brake = dd >= BRAKE_DD;
    if (brake && this.step > this.brakeUntil) {
      this.brakeUntil = this.step + BRAKE_COOLDOWN;
    }
    const brakeActive = this.step <= this.brakeUntil;

    const warm = s.n >= SLOW_LEN;
    const confirmedUp = warm && s.upStreak >= CONFIRM;
    const confirmedDown = warm && s.downStreak >= CONFIRM;

    // 4. Manage an open position in this asset.
    if (s.qty > 0n && !s.pending) {
      const stopHit =
        s.entryPrice > 0n && Number(close) < Number(s.entryPrice) * (1 - STOP_LOSS);
      if (brakeActive || stopHit || confirmedDown) {
        // Sell the whole position: pct 100 of E always covers it.
        s.pending = { side: 'sell', amount: s.qty };
        s.lastSellStep = this.step;
        return '{"action":"sell","pct":100}';
      }
      return '{"action":"hold"}';
    }

    // 5. No position: consider a buy.
    if (s.pending) return '{"action":"hold"}';
    if (brakeActive) return '{"action":"hold"}';
    if (this.step >= BUY_CUTOFF) return '{"action":"hold"}';

    let wantBuy = confirmedUp;
    // Long-trend gate: the slow EMA must be above where it was LONG_LEN
    // closes ago, so a bounce inside a sustained downtrend is not bought.
    if (wantBuy && LONG_LEN > 0) {
      const h = s.slowHist;
      if (h.length > LONG_LEN && !(h[h.length - 1] > h[h.length - 1 - LONG_LEN])) {
        wantBuy = false;
      }
    }
    // Re-entry cooldown: after selling an asset, do not buy it straight back.
    if (wantBuy && this.step - s.lastSellStep < REENTRY_COOLDOWN) wantBuy = false;
    // Slope gate: only buy while the slow EMA is rising over SLOPE_LEN.
    if (wantBuy) {
      const h = s.slowHist;
      if (!(h.length > SLOPE_LEN && h[h.length - 1] > h[h.length - 1 - SLOPE_LEN])) {
        wantBuy = false;
      }
    }

    // Fallback: an entry needs at least one filled trade to take a prize.
    // If none has filled by FALLBACK_STEP, buy 20% of the strongest asset.
    let fallback = false;
    if (!wantBuy && this.filledTrades === 0 && this.step >= FALLBACK_STEP && warm) {
      let best = '';
      let bestRatio = 0;
      for (const [a, st] of this.assets) {
        if (st.n < SLOW_LEN) continue;
        const r = Math.exp(st.emaFast - st.emaSlow);
        if (r > bestRatio) {
          bestRatio = r;
          best = a;
        }
      }
      if (best === c.asset) {
        wantBuy = true;
        fallback = true;
      }
    }
    if (!wantBuy) return '{"action":"hold"}';

    // Size: target pct of E, clamped by the BTC actually available
    // (settled BTC less the spend of buys still waiting to fill).
    const available = this.btc - this.buysPendingSpend;
    if (available <= 0n) return '{"action":"hold"}';
    let pct = BUY_PCT;
    const maxPct = Number((available * 100n) / e);
    if (maxPct < pct) pct = Math.floor(maxPct);
    if (fallback) pct = Math.min(pct, 20);
    if (pct < 20) return '{"action":"hold"}';
    if (pct > 100) pct = 100;
    const spend = (e * BigInt(pct)) / 100n;
    if (spend > available) return '{"action":"hold"}';
    s.pending = { side: 'buy', amount: spend };
    this.buysPendingSpend += spend;
    return `{"action":"buy","pct":${pct}}`;
  }
}

// ---------------------------------------------------------------------------
// Line loop: one JSON candle in, exactly one JSON decision out, exit on EOF.
// ---------------------------------------------------------------------------
function isCandle(x: unknown): x is CandleIn {
  if (x === null || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o.asset === 'string' &&
    typeof o.t === 'number' &&
    Number.isSafeInteger(o.t) &&
    typeof o.open === 'string' &&
    /^[0-9]+$/.test(o.open) &&
    typeof o.close === 'string' &&
    /^[0-9]+$/.test(o.close)
  );
}

const bot = new LedgerBot();
const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on('line', (line: string) => {
  let out = '{"action":"hold"}';
  try {
    const c: unknown = JSON.parse(line);
    if (isCandle(c)) out = bot.decide(c);
  } catch {
    out = '{"action":"hold"}';
  }
  process.stdout.write(out + '\n');
});
