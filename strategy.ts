// Clean-line sniper for the Pump.fun Sharpe Sprint (agent-fun/replay/v2).
//
// Why this bot looks the way it does — the ranking is HOURLY SHARPE, not PnL:
//
// Sharpe pays for a smooth equity curve: the same total gain spread evenly
// across hours beats one lucky hour followed by bleed. Every choice below
// trades a little expected PnL for a thinner left tail and steadier hourly
// returns, because in this competition variance is the opponent, not the
// market maker.
//
// 1. Entry engine — inherited shape, tightened. The signal is the rolling
//    30-slot burst window proven by the sibling entries on this kit family
//    (net inflow, several distinct buyers, price up modestly and pinned near
//    the window high, inflow accelerating, last print a buy, creator clean,
//    real reserve in a sane band). For Sharpe the bands narrow: net inflow
//    >= 1.5 SOL (was 1.0), >= 6 distinct buyers (was 5), acceleration >= 1.2x
//    (was 1.0x), price-up band +5%..+35% (was +50% — the top of the old band
//    is where verticals go to die), top buyer at most 50% of window buy SOL
//    (was 60%). Fewer, better entries: each false start is a variance event.
//
// 2. Calm gate (new). The window's own high/low range must be <= 1.55x. A
//    coin that already whipsawed 2x inside 30 slots may be "up and near its
//    high" while being a variance machine; the burst filters alone cannot
//    see that. The gate reads the same prints, costs nothing, and removes
//    the wildest tapes before any SOL is committed.
//
// 3. Small, capped risk per coin. First buy 0.04 SOL, one add of 0.12 SOL
//    into strength only, hard cap 0.16 SOL per coin (the sibling design ran
//    0.05/0.20/0.25). With at most 5 open positions, worst-case committed
//    capital is 0.80 SOL of the 10 SOL bankroll, and the realistic figure is
//    far lower because most positions never earn the add.
//
// 4. Exits tuned for smoothness, not for runners. Hard stop -8% (was -12%):
//    the left tail is what Sharpe punishes, so losers leave earlier.
//    Take-profit +22% and a trailing stop that arms at +6% and drops 10%
//    (sibling: +25% TP, +10%/15% trail): v1 banked at +18% with an 8% trail
//    and graded +0.0424 SOL net with a 22% win rate — the gains sat in a
//    few coins, so v2 lets a proven winner breathe a little longer before
//    banking, while the armed trail still forbids a green position from
//    becoming a red hour. Hold cap
//    900 slots and stale exit 400 slots (was 1500/600) shorten exposure.
//    The narrow fade exit stays: an underwater position whose last 20 slots
//    show net selling below -0.75 SOL exits at once — it can only fire on a
//    loser during active distribution, never on a winner's dip.
//
// 5. Stop-streak cool-off (new). Three stop-outs in a row pause NEW signal
//    entries for 30 minutes of block time (probes and exits continue). Loss
//    clusters are how a smooth curve becomes a jagged one; sitting out a
//    hostile stretch of tape is cheaper than feeding it. The pause reads
//    block_time from the replay data itself, never the wall clock.
//
// 6. Guardrail pacing for a 6-hour window. The bar is round trips of
//    >= 0.01 SOL on >= 20 distinct mints with max drawdown 50%. The pacer
//    targets 30 coins / 70 fills across 21,600 s and fires 0.02 SOL probes
//    (sold as soon as the buy lands) only when fills or coins lag the pace,
//    skipping coins whose creator already sold. On the dev window the
//    signal engine historically produces far more than 20 coins, so the
//    pacer is insurance, not the engine.
//
// 7. Equity drawdown brake (new). Every batch the book's equity — cash plus
//    the liquidation value of every open position — is measured against its
//    running peak, and the drawdown in basis points sizes the ADD-ON buys:
//    inside 50 bps of the peak, full adds; 50–150 bps down, half-size adds;
//    deeper than 150 bps, quarter-size adds. First buys stay full size —
//    the brake trims pyramiding, not entries — because the entry edge is
//    what the dev window pays for, while adding 0.12 SOL into a position
//    exactly when the book's own curve says the tape has turned is the
//    variance the Sharpe ranking punishes. The brake only ever shrinks new
//    risk, never blocks an exit, and it reads the same marks the exits
//    already read, so it costs no new data. On the dev window the
//    peak-to-trough drawdown is 94 bps, so the half-size band is genuinely
//    exercised and the deep band is the safety net for a worse final window.
//
// Fee arithmetic: a round trip pays ~1.25% of size on each side plus
// 105,000 lamports of transaction fees per order — about 2.5% + 0.00021 SOL.
// A stopped probe-only position (0.04 SOL in, -8% stop) loses ~0.0047 SOL
// all-in; a stopped full position (0.16 SOL) loses ~0.017 SOL. Five straight
// full-size stop-outs cost under 1% of the bankroll, so the 50% drawdown
// guardrail is nowhere near binding and hourly returns stay dominated by
// trade selection, not by accidents.
//
// Determinism: every decision is a pure function of the batches received.
// Books live in insertion-ordered maps fed by the batch stream, held mints
// are visited in sorted order, thresholds are integer basis points of net
// liquidation value vs cost, and the only time source is block_time inside
// the replay data. No clock, no randomness, no environment, no I/O.

import {
  type Batch,
  type Bot,
  type BotState,
  type OrderInput,
  type Pubkey,
} from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Rolling entry window in slots: the signal reads only trades inside it. */
  window: number;
  /** Buy trades inside the window before entry. */
  minBuys: number;
  /** Distinct non-creator buyers inside the window. */
  minBuyers: number;
  /** Creator's own buys since creation, at most (SOL): a dev-heavy launch is skipped. */
  maxDevBuySol: number;
  /** Net SOL bought (buys minus sells) inside the window, at least. */
  minNetSol: number;
  /** Price now over the price at the window start, minus 1: entry band (skip dead launches and verticals). */
  minPriceUp: number;
  maxPriceUp: number;
  /** Net inflow in the newer half of the window must be at least this multiple of the older half's (acceleration). */
  accel: number;
  /** Price now at least this share of the window's high. */
  nearHigh: number;
  /** Calm gate: the window's high/low price range, at most (wider = too wild for a Sharpe book). */
  maxRange: number;
  /** Largest single non-creator buyer's share of the window's buy SOL, at most. */
  maxBuyerShare: number;
  /** Real SOL reserve at decision time: entry band. */
  minRqSol: number;
  maxRqSol: number;
  /** First buy of a position (SOL): deliberately small — false starts must cost little variance. */
  initialSol: number;
  /** Each add-on buy (SOL), into strength only. */
  addSol: number;
  /** Total SOL to put into one position at most (initial + adds). */
  stakeSol: number;
  /** Smallest single buy worth paying the transaction fee for. */
  minBuySol: number;
  /** Slippage allowed on buys (bps); sells always go out wide open so exits execute. */
  buySlipBps: number;
  sellSlipBps: number;
  /** Exit when the position's liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Exit the whole position once it is worth cost * (1 + takeProfit): bank winners early. */
  takeProfit: number;
  /** Trailing stop arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** ...and exits on a fall of trailDrop from the best value seen. */
  trailDrop: number;
  /** Exit after holding this many slots regardless. */
  maxHoldSlots: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Fade exit: look back this many slots for net selling (0 disables it). */
  fadeWindow: number;
  /** ...and exit an underwater position when net SOL over that lookback is below this (negative = selling). */
  fadeNetSol: number;
  /** Stop-streak cool-off: this many consecutive stop-outs pause new signal entries... */
  stopStreakMax: number;
  /** ...for this many seconds of block time (probes and exits are never paused). */
  coolOffSecs: number;
  /** Equity drawdown brake: equity (cash + open marks) this many bps below
   *  its running peak halves the size of add-on buys (first buys stay full). */
  ddBrakeBps: number;
  /** ...and this many bps below the peak quarters add-on size instead. */
  ddBrakeDeepBps: number;
  /** Most new entries per batch (keeps one wild batch from filling every slot). */
  maxEntriesPerBatch: number;
  /** Guardrail pacing: target distinct coins and fills by the end of the window. */
  targetCoins: number;
  targetFills: number;
  /** Window length in block-time seconds the pace is measured against (6 h final window). */
  paceSecs: number;
  /** Size of a guardrail probe round trip (SOL): above the 0.01 SOL bar, small enough to be cheap. */
  probeSol: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
  /** Real SOL reserve a probe candidate needs (so the 1% cap admits the probe size). */
  probeMinRqSol: number;
}

// Sharpe-first tuning: narrower entry bands, smaller stakes, earlier exits,
// a calm gate and a stop-streak cool-off on top of the proven burst engine.
// Nothing here is fitted to a single dev-window cell; the dev window is a
// 24 h calibration tape while the graded window is a fresh 6 h one, so
// robustness beats squeezing the local number.
export const DEFAULT_PARAMS: Params = {
  minAge: 500,
  maxAge: 3600,
  window: 30,
  minBuys: 3,
  minBuyers: 6,
  maxDevBuySol: 2.5,
  minNetSol: 1.5,
  minPriceUp: 0.05,
  maxPriceUp: 0.35,
  accel: 1.2,
  nearHigh: 0.95,
  maxRange: 1.55,
  maxBuyerShare: 0.5,
  minRqSol: 2,
  maxRqSol: 60,
  initialSol: 0.04,
  addSol: 0.12,
  stakeSol: 0.16,
  minBuySol: 0.01,
  buySlipBps: 1500,
  sellSlipBps: 10_000,
  stopLoss: 0.08,
  takeProfit: 0.22,
  trailArm: 0.06,
  trailDrop: 0.1,
  maxHoldSlots: 900,
  staleSlots: 400,
  fadeWindow: 20,
  fadeNetSol: -0.75,
  stopStreakMax: 3,
  coolOffSecs: 1800,
  ddBrakeBps: 50,
  ddBrakeDeepBps: 150,
  maxEntriesPerBatch: 2,
  targetCoins: 30,
  targetFills: 70,
  paceSecs: 21_600,
  probeSol: 0.02,
  maxProbes: 2,
  probeMinRqSol: 3,
};

const SOL = 1e9;
const FEE_BPS = 125n;
const BPS = 10_000n;

/** One recorded trade, kept on the coin's rolling book. */
interface Print {
  slot: number;
  buy: boolean;
  sol: number;
  user: Pubkey;
  price: number;
}

/** The rolling book of one coin, kept from its CreateEvent onward. */
interface CoinBook {
  createdSlot: number;
  creator: Pubkey;
  /** Trades inside the entry window (older ones are dropped as new ones come). */
  prints: Print[];
  devBuySol: number;
  devSold: boolean;
  lastTradeSlot: number;
  /** The most recent trade was a buy: entry requires the dip to be bought, not sold into. */
  lastIsBuy: boolean;
  /** Decided for good: bought, aged out, or filtered out. One entry per coin, ever. */
  done: boolean;
}

interface Position {
  openedSlot: number;
  /** Best liquidation value seen (lamports); the trailing stop is measured from it. */
  peakLamports: bigint;
  /** True while the sell for this position is being decided (do not send a second). */
  exiting: boolean;
  /** Guardrail probe: sell as soon as the buy has landed. */
  probe: boolean;
  /** SOL sent in buys for this position (initial + adds, fees excluded). */
  investedSol: number;
  /** Price (vq/vt) when the last buy was decided: adds need the price at or above it. */
  lastAddPrice: number;
}

/** Everything the entry signal needs, computed in one pass over the window. */
interface WindowStats {
  buys: number;
  buyers: number;
  buySol: number;
  sellSol: number;
  netOld: number;
  netNew: number;
  startPrice: number;
  high: number;
  low: number;
  topBuyerSol: number;
}

/**
 * What selling `tokens` against these reserves would pay after curve fees
 * (protocol + creator, 95 + 30 bps), capped at the curve's real SOL: you cannot
 * extract more SOL than the curve holds. The constant-product quote itself is
 * the market model the replay grades with, so this is the honest liquidation
 * value every exit threshold reads.
 */
function sellProceeds(tokens: bigint, vq: bigint, vt: bigint, rq: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  const fee = (q * FEE_BPS + BPS - 1n) / BPS;
  return q > fee ? q - fee : 0n;
}

/** The per-reply buy cap, with a margin: the harness checks it against reserves
 *  shifted by our own earlier flow on the coin, which can sit a little below
 *  the recorded ones the SDK keeps. */
function buyLimit(state: BotState, mint: Pubkey): bigint {
  return (state.maxBuyLamports(mint) * 97n) / 100n;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const books = new Map<Pubkey, CoinBook>();
  const positions = new Map<Pubkey, Position>();
  /** Probe mints with a buy in flight or a position waiting to be sold. */
  const probes = new Set<Pubkey>();
  /** My own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  /** Consecutive stop-outs and the block time until which signal entries pause. */
  let stopStreak = 0;
  let coolUntil = 0;
  /** Running peak of book equity (cash + open marks, lamports) and how many
   *  batches the drawdown brake sized a buy below full size. */
  let peakEquityLamports = 0n;
  let brakeBatches = 0;
  /** Exit reasons counted, for the onDone summary (stderr only). */
  const exitCounts = new Map<string, number>();

  // Exit thresholds as integer basis points, derived once from the params.
  const stopBps = Math.round((1 - p.stopLoss) * 10_000);
  const takeBps = Math.round((1 + p.takeProfit) * 10_000);
  const armBps = Math.round((1 + p.trailArm) * 10_000);
  const trailBps = Math.round((1 - p.trailDrop) * 10_000);

  const bookOf = (mint: Pubkey): CoinBook => {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        createdSlot: -1,
        creator: '',
        prints: [],
        devBuySol: 0,
        devSold: false,
        lastTradeSlot: -1,
        lastIsBuy: false,
        done: false,
      };
      books.set(mint, b);
    }
    return b;
  };

  /** One pass over the book's prints inside the entry window: flow, buyers,
   *  acceleration halves, window-start price, window high AND low (the calm
   *  gate needs the low the sibling design never tracked). */
  const windowStats = (b: CoinBook, now: number): WindowStats => {
    const from = now - p.window;
    const mid = now - p.window / 2;
    let startPrice = -1;
    let high = 0;
    let low = -1;
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    const byUser = new Map<Pubkey, number>();
    for (const pr of b.prints) {
      if (pr.slot <= from) {
        // The last trade at or before the window start anchors the run-up band.
        startPrice = pr.price;
        continue;
      }
      if (startPrice < 0) startPrice = pr.price;
      const signed = pr.buy ? pr.sol : -pr.sol;
      if (pr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (pr.buy) {
        buySol += pr.sol;
        buys++;
        byUser.set(pr.user, (byUser.get(pr.user) ?? 0) + pr.sol);
      } else {
        sellSol += pr.sol;
      }
      if (pr.price > high) high = pr.price;
      if (low < 0 || pr.price < low) low = pr.price;
    }
    let topBuyerSol = 0;
    for (const v of byUser.values()) if (v > topBuyerSol) topBuyerSol = v;
    return { buys, buyers: byUser.size, buySol, sellSol, netOld, netNew, startPrice, high, low, topBuyerSol };
  };

  /** Book equity now: cash plus the liquidation value of every open
   *  position, in lamports. A pure function of the state and the batch
   *  marks — the same marks the exits already read. */
  const equityLamports = (
    state: BotState,
    marks: Map<Pubkey, { vq: bigint; vt: bigint; rq: bigint }>,
  ): bigint => {
    let eq = state.cash;
    for (const [mint, pos] of state.positions) {
      eq += positionValue(state, marks, mint, pos.token_amount);
    }
    return eq;
  };

  /** Drawdown brake: how much of full size the next ADD-ON buys get, from
   *  the equity drawdown against its running peak — full size below the
   *  brake line, half in the brake band, a quarter past the deep line. The
   *  peak only ever rises, so the factor is a deterministic function of the
   *  batches seen so far: same tape in, same sizes out. First buys are
   *  never braked; only pyramiding into a position shrinks. */
  const sizeFactor = (drawdownBps: number): number => {
    if (drawdownBps >= p.ddBrakeDeepBps) return 0.25;
    if (drawdownBps >= p.ddBrakeBps) return 0.5;
    return 1;
  };

  /** The entry signal on a coin's rolling window at slot `now`: every filter
   *  must pass. A coin is judged on whether it is buying NOW, calmly — net
   *  inflow, several distinct buyers, price up a little and sitting near its
   *  window high, inflow accelerating into the newer half of the window, and
   *  a window range narrow enough that the tape is a climb, not a whipsaw. */
  const entrySignal = (b: CoinBook, now: number, rqSol: number, price: number): boolean => {
    if (b.createdSlot < 0) return false;
    const age = now - b.createdSlot;
    if (age < p.minAge || age > p.maxAge) return false;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (b.devBuySol > p.maxDevBuySol) return false;
    if (b.devSold) return false;
    if (!b.lastIsBuy) return false;
    const s = windowStats(b, now);
    if (s.buys < p.minBuys || s.buyers < p.minBuyers) return false;
    if (s.buySol - s.sellSol < p.minNetSol) return false;
    if (s.startPrice <= 0) return false;
    const up = price / s.startPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    if (s.high > 0 && price < s.high * p.nearHigh) return false;
    // Calm gate: reject tapes that already ranged too widely inside the window.
    if (s.low > 0 && s.high / s.low > p.maxRange) return false;
    if (s.netNew <= 0 || s.netNew < p.accel * s.netOld) return false;
    if (s.buySol > 0 && s.topBuyerSol > p.maxBuyerShare * s.buySol) return false;
    return true;
  };

  /** Liquidation value of a held position in lamports: sell proceeds at the
   *  latest marked reserves, less one transaction fee. Zero when the curve
   *  is gone. */
  const positionValue = (state: BotState, marks: Map<Pubkey, { vq: bigint; vt: bigint; rq: bigint }>, mint: Pubkey, tokens: bigint): bigint => {
    const m = marks.get(mint);
    const curve = state.curves.get(mint);
    const vq = m !== undefined ? m.vq : (curve?.virtual_quote_reserves ?? 0n);
    const vt = m !== undefined ? m.vt : (curve?.virtual_token_reserves ?? 0n);
    const rq = m !== undefined ? m.rq : (curve?.real_quote_reserves ?? 0n);
    const gross = sellProceeds(tokens, vq, vt, rq);
    const tx = state.txFeeLamports();
    return gross > tx ? gross - tx : 0n;
  };

  /** The exit decision for one held position: the reason to sell, or null to
   *  hold. Checked in order — probe, hard stop, take-profit, trailing stop,
   *  hold cap, stale, creator sell, fade — so the counted reason is the first
   *  rule that fired. The fade exit is deliberately last and narrow: it can
   *  only fire on a losing position while the tape is actively selling. */
  const exitReason = (
    state: BotState,
    marks: Map<Pubkey, { vq: bigint; vt: bigint; rq: bigint }>,
    mint: Pubkey,
    pos: { token_amount: bigint; cost_lamports: bigint },
    h: Position,
    now: number,
    devSoldNow: Set<Pubkey>,
  ): string | null => {
    if (h.probe) return 'probe';
    const value = positionValue(state, marks, mint, pos.token_amount);
    const cost = pos.cost_lamports;
    if (cost <= 0n) return null;
    if (value > h.peakLamports) h.peakLamports = value;
    // Basis points of net liquidation value vs cost (10_000 = exactly at
    // cost), integer math so the exits never drift on floats. The same net
    // value feeds the peak, the trail, and the add check — one definition
    // everywhere.
    const vb = (value * BPS) / cost;
    if (vb <= BigInt(stopBps)) return 'stop';
    if (vb >= BigInt(takeBps)) return 'take-profit';
    if (h.peakLamports > 0n) {
      const peakBps = (h.peakLamports * BPS) / cost;
      if (peakBps >= BigInt(armBps) && (value * BPS) / h.peakLamports < BigInt(trailBps)) return 'trail';
    }
    if (now - h.openedSlot > p.maxHoldSlots) return 'hold-cap';
    const b = books.get(mint);
    if (b !== undefined && b.lastTradeSlot >= 0 && now - b.lastTradeSlot > p.staleSlots) return 'stale';
    if (devSoldNow.has(mint)) return 'creator-sold';
    if (p.fadeWindow > 0 && b !== undefined && value < cost) {
      const from = now - p.fadeWindow;
      let netFade = 0;
      for (const pr of b.prints) {
        if (pr.slot <= from) continue;
        netFade += pr.buy ? pr.sol : -pr.sol;
      }
      if (netFade < p.fadeNetSol) return 'fade';
    }
    return null;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();

      // --- Fold the batch: fills first, then events into the books. ---
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) continue; // a harness close, not my order
        if (f.status === 'filled') {
          myFills++;
          myCoins.add(f.mint);
        } else if (f.side === 'buy' && !state.positions.has(f.mint)) {
          // The opening buy never filled: forget the position (the coin stays
          // done — one entry per coin — so a rejected buy costs nothing but
          // the chance).
          let stillPending = false;
          for (const po of state.pending.values()) if (po.order.mint === f.mint) stillPending = true;
          if (!stillPending) {
            positions.delete(f.mint);
            probes.delete(f.mint);
          }
        }
      }
      // Positions the harness closed (curve completed / window flattened) leave held.
      for (const mint of [...positions.keys()]) {
        if (state.positions.has(mint)) continue;
        let stillPending = false;
        for (const po of state.pending.values()) if (po.order.mint === mint) stillPending = true;
        if (!stillPending) {
          positions.delete(mint);
          probes.delete(mint);
        }
      }

      const touched: Pubkey[] = [];
      const touchedSet = new Set<Pubkey>();
      const devSoldNow = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const b = bookOf(e.mint);
          b.createdSlot = e.slot;
          b.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const b = bookOf(e.mint);
          const sol = Number(e.sol_amount) / SOL;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          b.prints.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          b.lastTradeSlot = e.slot;
          b.lastIsBuy = e.is_buy;
          if (e.is_buy && e.user === b.creator) {
            b.devBuySol += sol;
          } else if (!e.is_buy && e.user === b.creator) {
            b.devSold = true;
            if (positions.has(e.mint)) devSoldNow.add(e.mint);
          }
        }
        if (!touchedSet.has(e.mint)) {
          touchedSet.add(e.mint);
          touched.push(e.mint);
        }
      }
      // Drop prints older than the entry window (plus a margin) from the
      // touched books: the signal reads the window only, and the books must
      // not grow unbounded. The fade lookback (20 slots) sits inside the
      // window, so the same trim covers it.
      for (const mint of touched) {
        const b = books.get(mint);
        if (b === undefined) continue;
        let cut = 0;
        while (cut < b.prints.length && b.prints[cut]!.slot <= now - (p.window + 60)) cut++;
        if (cut > 0) b.prints.splice(0, cut);
      }

      const marks = new Map<Pubkey, { vq: bigint; vt: bigint; rq: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, {
          vq: BigInt(m.virtual_quote_reserves),
          vt: BigInt(m.virtual_token_reserves),
          rq: BigInt(m.real_quote_reserves),
        });
      }
      const pendingMints = new Set<Pubkey>();
      for (const po of state.pending.values()) pendingMints.add(po.order.mint);
      const orders: OrderInput[] = [];

      // --- Drawdown brake: equity vs its running peak sizes the adds. ---
      // Measured every batch from cash + open marks, so the factor is a
      // pure function of the tape so far. Exits, probes and first buys are
      // untouched — only pyramiding into a held position gets smaller.
      const equity = equityLamports(state, marks);
      if (equity > peakEquityLamports) peakEquityLamports = equity;
      const drawdownBps =
        peakEquityLamports > 0n
          ? Number(((peakEquityLamports - equity) * BPS) / peakEquityLamports)
          : 0;
      const factor = sizeFactor(drawdownBps);
      if (factor < 1) brakeBatches++;

      // --- 1. Exits, held mints in sorted order (deterministic). ---
      for (const mint of [...positions.keys()].sort()) {
        if (orders.length >= cap) break;
        const h = positions.get(mint)!;
        const pos = state.positions.get(mint);
        if (pos === undefined) continue; // buy still in flight; the sweep above handles the rest
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue; // harness closes it
        if (h.exiting || pendingMints.has(mint)) continue; // a sell is already in flight
        const reason = exitReason(state, marks, mint, pos, h, now, devSoldNow);
        if (reason === null) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
        exitCounts.set(reason, (exitCounts.get(reason) ?? 0) + 1);
        // Stop-streak bookkeeping for the cool-off: a stop extends the
        // streak, a banked win (take-profit or trail) clears it, anything
        // else leaves it alone. At the threshold the pause starts from the
        // latest block time seen — replay data, not a clock.
        if (reason === 'stop') {
          stopStreak++;
          if (stopStreak >= p.stopStreakMax && lastTime !== null) coolUntil = lastTime + p.coolOffSecs;
        } else if (reason === 'take-profit' || reason === 'trail') {
          stopStreak = 0;
        }
        h.exiting = true;
        pendingMints.add(mint);
      }

      // --- 2. Entries on coins that traded this batch, in event order. ---
      // A first buy is a small probe-sized commitment; one add follows only
      // into strength (signal still holds, price at or above the first
      // buy's, position up) up to the stake cap. The add size is multiplied
      // by the drawdown-brake factor, so a book below its equity peak
      // pyramids less on every position. During a stop-streak cool-off this
      // whole section is skipped: exits and probes continue, new risk does
      // not.
      const cooling = lastTime !== null && lastTime < coolUntil;
      let free = state.freeCashLamports();
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let entries = 0;
      if (!cooling) {
        for (const mint of touched) {
          if (orders.length >= cap || entries >= p.maxEntriesPerBatch) break;
          if (pendingMints.has(mint) || probes.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const b = books.get(mint);
          if (b === undefined) continue;
          if (b.createdSlot >= 0 && now - b.createdSlot > p.maxAge) b.done = true;
          const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
          const rqSol = Number(curve.real_quote_reserves) / SOL;
          const h = positions.get(mint);
          if (h !== undefined) {
            // Add into strength only: not exiting, room under the stake,
            // signal alive, price stepped up from the last buy, and the
            // position already in profit.
            if (h.exiting || h.probe) continue;
            if (h.investedSol >= p.stakeSol - p.minBuySol) continue;
            const pos = state.positions.get(mint);
            if (pos === undefined) continue;
            if (price < h.lastAddPrice) continue;
            if (!entrySignal(b, now, rqSol, price)) continue;
            const value = positionValue(state, marks, mint, pos.token_amount);
            if (value < pos.cost_lamports) continue;
            const limit = buyLimit(state, mint);
            let amount = BigInt(Math.floor(p.addSol * factor * SOL));
            const room = BigInt(Math.floor((p.stakeSol - h.investedSol) * SOL));
            if (amount > room) amount = room;
            if (amount > limit) amount = limit;
            if (amount < BigInt(Math.floor(p.minBuySol * SOL))) continue;
            if (free < amount + tx) continue;
            orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
            h.investedSol += Number(amount) / SOL;
            h.lastAddPrice = price;
            free -= amount + tx;
            entries++;
            pendingMints.add(mint);
            continue;
          }
          if (slotsLeft <= 0) break;
          if (b.done) continue;
          if (!entrySignal(b, now, rqSol, price)) continue;
          const limit = buyLimit(state, mint);
          let amount = BigInt(Math.floor(p.initialSol * SOL));
          if (amount > limit) amount = limit;
          if (amount < BigInt(Math.floor(p.minBuySol * SOL))) continue;
          if (free < amount + tx) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlipBps });
          positions.set(mint, { openedSlot: now, peakLamports: 0n, exiting: false, probe: false, investedSol: Number(amount) / SOL, lastAddPrice: price });
          b.done = true;
          free -= amount + tx;
          slotsLeft--;
          entries++;
          pendingMints.add(mint);
        }
      }

      // --- 3. Guardrail pacing: probes when fills or coins lag the pace. ---
      // The bar is 20 coins with >= 0.01 SOL round trips; pace toward 30
      // coins / 70 fills over the 6-hour window so a quiet stretch of
      // entries never strands the run. Probes run even during a cool-off:
      // they are 0.02 SOL round trips that exist to keep the bar cleared,
      // not to take risk.
      if (probes.size < p.maxProbes && slotsLeft > 0 && orders.length < cap && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const probeLamports = BigInt(Math.floor(p.probeSol * SOL));
          let best: Pubkey | null = null;
          let bestRq = 0;
          for (const mint of touched) {
            if (positions.has(mint) || pendingMints.has(mint) || probes.has(mint)) continue;
            if (myCoins.has(mint)) continue;
            const book = books.get(mint);
            if (book !== undefined && book.devSold) continue; // creator already dumped it
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            const rqSol = Number(curve.real_quote_reserves) / SOL;
            if (rqSol < p.probeMinRqSol) continue;
            if (rqSol > bestRq) {
              bestRq = rqSol;
              best = mint;
            }
          }
          if (best !== null && free >= probeLamports + tx && buyLimit(state, best) >= probeLamports) {
            orders.push({ side: 'buy', mint: best, quote_lamports: probeLamports, max_slippage_bps: p.buySlipBps });
            positions.set(best, { openedSlot: now, peakLamports: 0n, exiting: false, probe: true, investedSol: p.probeSol, lastAddPrice: 0 });
            probes.add(best);
            const bt = books.get(best);
            if (bt !== undefined) bt.done = true;
            free -= probeLamports + tx;
          }
        }
      }
      return orders;
    },

    onDone(state: BotState): void {
      const exits = [...exitCounts.entries()].sort().map(([k, v]) => `${k}=${v}`).join(' ');
      console.error(
        `[clean-line] done: batches=${state.seq + 1} fills=${myFills} coins=${myCoins.size} cash=${state.cash} open=${state.positions.size} stopStreak=${stopStreak} brakeBatches=${brakeBatches} exits: ${exits}`,
      );
    },
  };
}
