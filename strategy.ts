// Strategy for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Three trading lanes plus a guardrail lane decide the orders for each batch:
//
//   Rocket lane: a launch that takes in serious SOL inside its first slots
//   with no sells yet is bought at once and scalped: a fast take-profit, a
//   tight stop, a creator-sell exit or a short time limit. Most launches
//   peak within a handful of slots, so this lane lives or dies on speed.
//
//   Ride lane: a young curve already holding a large real SOL reserve with
//   buy flow still coming in is bought and ridden toward completion with a
//   trailing stop; it is dropped when the reserve collapses, the creator
//   dumps, or flow dies.
//
//   Momentum lane: a mature curve with accelerating buy pressure (net SOL
//   in over the window, several distinct buyers, price rising near its
//   window high) is bought small, added to only from profit, and exited on
//   a stop, a trailing stop, fading flow or a time limit.
//
//   Probe lane: tiny round trips on liquid curves so the run clears the
//   guardrail of a round trip of at least 0.01 SOL on at least 20 coins.
//
// Exit pricing uses the curve's liquidation value from the batch marks (the
// recorded reserves shifted by our own flow), with curve fees and the tx fee
// deducted, so "in profit" means in profit after every fee the replay
// charges. A total-exposure cap and an equity drawdown brake keep the run
// away from the 50% drawdown guardrail.
//
// Deterministic: no clock, no randomness, no I/O. Iteration is over
// insertion-ordered maps fed by the batch stream; candidates are ordered by
// score then mint, so both graded executions agree byte for byte.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  rocketOn: boolean;
  rocketMaxAge: number;
  rocketMinRq: number;
  rocketMaxSell: number;
  rocketMinBigBuy: number;
  rocketMinBuyers: number;
  rocketStake: number;
  rocketTp: number;
  rocketSl: number;
  rocketHold: number;
  rocketSlip: number;
  rocketTrailArm: number;
  rocketTrail: number;
  rocketPartial: boolean;
  rocketAdd: number;
  rocketMaxPos: number;
  rideOn: boolean;
  rideMinRq: number;
  rideMaxAge: number;
  rideMinNet50: number;
  rideMaxSellRatio: number;
  rideStake: number;
  rideSl: number;
  rideTrailArm: number;
  rideTrail: number;
  rideHold: number;
  rideSlip: number;
  rideAdd: number;
  rideMaxPos: number;
  momOn: boolean;
  momMinAge: number;
  momWindow: number;
  momMinNet: number;
  momMinBuys: number;
  momMinBuyers: number;
  momMaxTopShare: number;
  momMinUp: number;
  momMaxUp: number;
  momNearHigh: number;
  momAccel: number;
  momMinRq: number;
  momMaxRq: number;
  momInitial: number;
  momAdd: number;
  momMaxPos: number;
  momSl: number;
  momTrailArm: number;
  momTrail: number;
  momHold: number;
  momFadeNet: number;
  momCooldown: number;
  momMaxEntries: number;
  breakOn: boolean;
  breakMinAge: number;
  breakMinRq: number;
  breakMinNet100: number;
  breakMinBuyers100: number;
  breakNearLaunchHigh: number;
  breakStake: number;
  breakSl: number;
  breakTrailArm: number;
  breakTrail: number;
  breakHold: number;
  dipOn: boolean;
  dipMinPeakRq: number;
  dipMinDrop: number;
  dipMaxDrop: number;
  dipStake: number;
  dipTp: number;
  dipSl: number;
  dipHold: number;
  probeSol: number;
  probeTarget: number;
  probeMinRq: number;
  maxExposure: number;
  ddBrake: number;
}

export const DEFAULT_PARAMS: Params = {
  rocketOn: true,
  rocketMaxAge: 1,
  rocketMinRq: 25,
  rocketMaxSell: 0.2,
  rocketMinBigBuy: 3,
  rocketMinBuyers: 4,
  rocketStake: 0.6,
  rocketTp: 0.6,
  rocketSl: 0.12,
  rocketHold: 70,
  rocketSlip: 10_000,
  rocketTrailArm: 0.25,
  rocketTrail: 0.3,
  rocketPartial: false,
  rocketAdd: 0.3,
  rocketMaxPos: 1.5,
  rideOn: true,
  rideMinRq: 40,
  rideMaxAge: 20,
  rideMinNet50: 5,
  rideMaxSellRatio: 0.25,
  rideStake: 0.8,
  rideSl: 0.2,
  rideTrailArm: 0.15,
  rideTrail: 0.2,
  rideHold: 3000,
  rideSlip: 3_000,
  rideAdd: 0,
  rideMaxPos: 0.8,
  momOn: false,
  momMinAge: 300,
  momWindow: 40,
  momMinNet: 1.5,
  momMinBuys: 4,
  momMinBuyers: 5,
  momMaxTopShare: 0.55,
  momMinUp: 0.04,
  momMaxUp: 0.6,
  momNearHigh: 0.95,
  momAccel: 0.9,
  momMinRq: 5,
  momMaxRq: 70,
  momInitial: 0.1,
  momAdd: 0.15,
  momMaxPos: 0.5,
  momSl: 0.1,
  momTrailArm: 0.06,
  momTrail: 0.15,
  momHold: 600,
  momFadeNet: 0.5,
  momCooldown: 300,
  momMaxEntries: 2,
  breakOn: false,
  breakMinAge: 100,
  breakMinRq: 15,
  breakMinNet100: 2,
  breakMinBuyers100: 5,
  breakNearLaunchHigh: 0.98,
  breakStake: 0.3,
  breakSl: 0.12,
  breakTrailArm: 0.1,
  breakTrail: 0.2,
  breakHold: 800,
  dipOn: true,
  dipMinPeakRq: 50,
  dipMinDrop: 0.35,
  dipMaxDrop: 0.5,
  dipStake: 0.3,
  dipTp: 0.3,
  dipSl: 0.12,
  dipHold: 100,
  probeSol: 0.02,
  probeTarget: 26,
  probeMinRq: 2.5,
  maxExposure: 3,
  ddBrake: 0.3,
};

const SOL = 1_000_000_000;
const FEE_BPS = 125n;
const MIN_TRIP = 10_000_000n;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  created: number | null;
  creator: string;
  devBuy: number;
  devSold: boolean;
  devSellSol: number;
  buyers: Set<string>;
  bought: number;
  sold: number;
  bigBuy: number;
  ticks: Tick[];
  launchHigh: number;
  peakPrice: number;
  peakRq: number;
  lastTrade: number;
  entries: number;
  coolUntil: number;
  done: boolean;
}

type Lane = 'rocket' | 'ride' | 'momentum' | 'break' | 'dip' | 'probe';

interface Held {
  lane: Lane;
  opened: number;
  invested: number;
  txPaid: number;
  peak: number;
  lastAddPrice: number;
  exiting: boolean;
  filled: boolean;
  devSoldAtOpen: boolean;
  partialDone: boolean;
}

export interface Stats {
  laneBuys: Record<string, number>;
  laneSells: Record<string, number>;
  trips: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot & { stats: Stats } {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const tripCoins = new Set<Pubkey>();
  const boughtOn = new Map<Pubkey, bigint>();
  const soldOn = new Set<Pubkey>();
  const stats: Stats = { laneBuys: {}, laneSells: {}, trips: 0 };
  let peakEquity = 0;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: null, creator: '', devBuy: 0, devSold: false, devSellSol: 0, buyers: new Set(),
        bought: 0, sold: 0, bigBuy: 0, ticks: [], launchHigh: 0, peakPrice: 0, peakRq: 0, lastTrade: -1, entries: 0, coolUntil: -1, done: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  const liqValue = (tokens: bigint, vq: bigint, vt: bigint, rq: bigint): number => {
    if (tokens <= 0n || vt <= 0n) return 0;
    let q = (tokens * vq) / (vt + tokens);
    if (q > rq) q = rq;
    return Number(q - (q * FEE_BPS + 9_999n) / 10_000n) / SOL;
  };

  const flow = (c: Coin, now: number, w: number) => {
    let net = 0;
    let buys = 0;
    let buySol = 0;
    const byUser = new Map<string, number>();
    for (let i = c.ticks.length - 1; i >= 0; i--) {
      const t = c.ticks[i]!;
      if (t.slot <= now - w) break;
      net += t.buy ? t.sol : -t.sol;
      if (t.buy) {
        buys++;
        buySol += t.sol;
        byUser.set(t.user, (byUser.get(t.user) ?? 0) + t.sol);
      }
    }
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    return { net, buys, buyers: byUser.size, topShare: buySol > 0 ? top / buySol : 1 };
  };

  const momentumScore = (c: Coin, now: number, rqSol: number): number => {
    if (c.created === null || now - c.created < p.momMinAge) return -1;
    if (rqSol < p.momMinRq || rqSol > p.momMaxRq) return -1;
    const w = p.momWindow;
    let startPrice = -1;
    let high = 0;
    let last = 0;
    let netOld = 0;
    let netNew = 0;
    for (const t of c.ticks) {
      if (t.slot <= now - w) {
        startPrice = t.price;
        continue;
      }
      if (startPrice < 0) startPrice = t.price;
      if (t.slot <= now - w / 2) netOld += t.buy ? t.sol : -t.sol;
      else netNew += t.buy ? t.sol : -t.sol;
      if (t.price > high) high = t.price;
      last = t.price;
    }
    const f = flow(c, now, w);
    if (f.net < p.momMinNet || f.buys < p.momMinBuys || f.buyers < p.momMinBuyers) return -1;
    if (f.topShare > p.momMaxTopShare) return -1;
    if (startPrice <= 0 || last <= 0) return -1;
    const up = last / startPrice - 1;
    if (up < p.momMinUp || up > p.momMaxUp) return -1;
    if (last < high * p.momNearHigh) return -1;
    if (netNew <= 0 || netNew < netOld * p.momAccel) return -1;
    return f.net * (1 + up) * Math.min(2, f.buyers / 4);
  };

  const onBatch = (state: BotState, batch: Batch): OrderInput[] => {
    const now = batch.slot;
    const txSol = Number(state.txFeeLamports()) / SOL;
    const orderCap = state.hello.caps.max_orders_per_batch;
    const posCap = state.hello.caps.max_open_positions;

    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) continue;
      const h = held.get(f.mint);
      if (h !== undefined && f.status !== 'rejected') h.txPaid += Number(f.tx_fee_lamports) / SOL;
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        boughtOn.set(f.mint, (boughtOn.get(f.mint) ?? 0n) + BigInt(f.quote_lamports));
        if (h !== undefined) h.filled = true;
      } else {
        soldOn.add(f.mint);
      }
    }
    for (const mint of soldOn) {
      if ((boughtOn.get(mint) ?? 0n) >= MIN_TRIP && !tripCoins.has(mint)) {
        tripCoins.add(mint);
        stats.trips = tripCoins.size;
      }
    }

    const traded = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinOf(e.mint);
        c.created = e.slot;
        c.creator = e.creator;
      } else if (e.event === 'TradeEvent') {
        const c = coinOf(e.mint);
        const sol = Number(e.sol_amount) / SOL;
        const vt = Number(e.virtual_token_reserves);
        const px = vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0;
        c.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: px });
        if (px > c.peakPrice) c.peakPrice = px;
        if (c.created !== null && e.slot - c.created <= 60 && px > c.launchHigh) c.launchHigh = px;
        const rqNow = Number(e.real_quote_reserves) / SOL;
        if (rqNow > c.peakRq) c.peakRq = rqNow;
        if (c.ticks.length > 400) c.ticks.splice(0, c.ticks.length - 400);
        c.lastTrade = e.slot;
        traded.add(e.mint);
        const isDev = c.creator !== '' && e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (sol > c.bigBuy) c.bigBuy = sol;
          if (isDev && e.slot === c.created) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else {
          c.sold += sol;
          if (isDev) {
            c.devSold = true;
            c.devSellSol += sol;
          }
        }
      } else {
        coinOf(e.mint).done = true;
      }
    }

    const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
    const pendingMint = new Set<Pubkey>();
    const pendingSell = new Set<Pubkey>();
    for (const po of state.pending.values()) {
      pendingMint.add(po.order.mint);
      if (po.order.side === 'sell') pendingSell.add(po.order.mint);
    }
    const valueOf = (mint: Pubkey): number => {
      const pos = state.positions.get(mint);
      if (pos === undefined) return 0;
      const mk = marks.get(mint);
      if (mk !== undefined) {
        return liqValue(pos.token_amount, BigInt(mk.virtual_quote_reserves), BigInt(mk.virtual_token_reserves), BigInt(mk.real_quote_reserves));
      }
      const curve = state.curves.get(mint);
      return curve === undefined ? 0 : liqValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves, curve.real_quote_reserves);
    };

    let equity = Number(state.cash) / SOL;
    for (const mint of state.positions.keys()) equity += valueOf(mint);
    if (equity > peakEquity) peakEquity = equity;
    const braked = peakEquity > 0 && 1 - equity / peakEquity > p.ddBrake;

    const orders: OrderInput[] = [];
    let free = Number(state.freeCashLamports()) / SOL;

    // Exits first.
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      if (pos === undefined) {
        if (!pendingMint.has(mint)) {
          held.delete(mint);
          const c = coinOf(mint);
          if (h.filled) c.coolUntil = now + (h.lane === 'momentum' ? p.momCooldown : 10_000);
          else if (c.entries > 0) c.entries--;
        }
        continue;
      }
      h.filled = true;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const value = valueOf(mint) - txSol;
      const basis = Number(pos.cost_lamports) / SOL + h.txPaid;
      if (value > h.peak) h.peak = value;
      const c = coinOf(mint);
      const rqSol = Number(curve.real_quote_reserves) / SOL;
      let exit = h.exiting;
      if (h.lane === 'probe') {
        exit = true;
      } else if (h.lane === 'rocket') {
        if (basis > 0 && value <= basis * (1 - p.rocketSl)) exit = true;
        if (basis > 0 && h.peak >= basis * (1 + p.rocketTrailArm) && value <= h.peak * (1 - p.rocketTrail)) exit = true;
        if (c.devSold && !h.devSoldAtOpen) exit = true;
        if (p.rocketPartial && h.partialDone) {
          // After banking half at the take-profit, the rest rides behind the
          // trail toward completion; only a long time limit ends it.
          if (now - h.opened >= 600 && value < basis * 1.05) exit = true;
        } else {
          if (basis > 0 && value >= basis * (1 + p.rocketTp)) exit = true;
          if (now - h.opened >= p.rocketHold && value < basis * (1 + p.rocketTrailArm)) exit = true;
        }
      } else if (h.lane === 'ride') {
        if (basis > 0 && value <= basis * (1 - p.rideSl)) exit = true;
        if (basis > 0 && h.peak >= basis * (1 + p.rideTrailArm) && value <= h.peak * (1 - p.rideTrail)) exit = true;
        if (rqSol < p.rideMinRq * 0.5) exit = true;
        if (c.devBuy > 0 && c.devSellSol > c.devBuy * 0.5 && !h.devSoldAtOpen) exit = true;
        if (now - c.lastTrade >= 200 && value < basis) exit = true;
        if (now - h.opened >= p.rideHold && value < basis * 1.05) exit = true;
      } else if (h.lane === 'break') {
        if (basis > 0 && value <= basis * (1 - p.breakSl)) exit = true;
        if (basis > 0 && h.peak >= basis * (1 + p.breakTrailArm) && value <= h.peak * (1 - p.breakTrail)) exit = true;
        if (now - h.opened >= p.breakHold && value < basis * 1.05) exit = true;
      } else if (h.lane === 'dip') {
        if (basis > 0 && value >= basis * (1 + p.dipTp)) exit = true;
        if (basis > 0 && value <= basis * (1 - p.dipSl)) exit = true;
        if (now - h.opened >= p.dipHold) exit = true;
      } else {
        if (basis > 0 && value <= basis * (1 - p.momSl)) exit = true;
        if (basis > 0 && h.peak >= basis * (1 + p.momTrailArm) && value <= h.peak * (1 - p.momTrail)) exit = true;
        if (flow(c, now, 15).net < -p.momFadeNet) exit = true;
        if (now - h.opened >= p.momHold && value < basis * 1.05) exit = true;
      }
      if (!exit || pendingSell.has(mint) || orders.length >= orderCap) continue;
      if (p.rocketPartial && h.lane === 'rocket' && !h.partialDone && basis > 0 && value >= basis * (1 + p.rocketTp) && value > basis * (1 - p.rocketSl)) {
        // Bank half at the take-profit; the rest rides the trail.
        h.partialDone = true;
        h.peak = 0;
        stats.laneSells[h.lane] = (stats.laneSells[h.lane] ?? 0) + 1;
        orders.push({ side: 'sell', mint, token_amount: (pos.token_amount + 1n) / 2n, max_slippage_bps: 10_000 });
        continue;
      }
      h.exiting = true;
      stats.laneSells[h.lane] = (stats.laneSells[h.lane] ?? 0) + 1;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
    }

    let slotsLeft = posCap - state.committedPositionCount();
    let exposure = 0;
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      exposure += Math.max(h.invested, pos === undefined ? 0 : Number(pos.cost_lamports) / SOL);
    }
    const tryBuy = (mint: Pubkey, want: number, slip: number, lane: Lane): number => {
      const capSol = Number(state.maxBuyLamports(mint)) / SOL;
      let amount = Math.min(want, capSol * 0.98, p.maxExposure - exposure, free - txSol);
      if (amount < 0.012) return 0;
      amount = Math.floor(amount * SOL) / SOL;
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: slip });
      free -= amount + txSol;
      exposure += amount;
      stats.laneBuys[lane] = (stats.laneBuys[lane] ?? 0) + 1;
      return amount;
    };
    const priceOf = (mint: Pubkey): number => {
      const curve = state.curves.get(mint);
      if (curve === undefined) return 0;
      return Number(curve.virtual_quote_reserves) / Math.max(1, Number(curve.virtual_token_reserves));
    };
    const openHeld = (mint: Pubkey, lane: Lane, amount: number): void => {
      held.set(mint, {
        lane, opened: now, invested: amount, txPaid: txSol, peak: 0,
        lastAddPrice: priceOf(mint), exiting: false, filled: false,
        devSoldAtOpen: coinOf(mint).devSold, partialDone: false,
      });
      coinOf(mint).entries++;
      slotsLeft--;
    };
    const fresh = (mint: Pubkey): boolean =>
      !held.has(mint) && !pendingMint.has(mint) && !state.positions.has(mint);

    if (!braked && p.rocketOn) {
      for (const mint of traded) {
        if (orders.length >= orderCap) break;
        const rh = held.get(mint);
        if (rh !== undefined && rh.lane === 'rocket' && p.rocketAdd > 0) {
          // Pyramid a rocket that is already working: the reserve cap grows
          // with the curve, so later adds can be larger than the first buy.
          if (rh.exiting || !rh.filled || pendingMint.has(mint) || rh.invested >= p.rocketMaxPos) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const basis = Number(pos.cost_lamports) / SOL + rh.txPaid;
          if (valueOf(mint) - txSol < basis * 1.05) continue;
          if (priceOf(mint) < rh.lastAddPrice) continue;
          const amount = tryBuy(mint, Math.min(p.rocketAdd, p.rocketMaxPos - rh.invested), p.rocketSlip, 'rocket');
          if (amount > 0) {
            rh.invested += amount;
            rh.lastAddPrice = priceOf(mint);
          }
          continue;
        }
        if (slotsLeft <= 1 || !fresh(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coinOf(mint);
        if (c.done || c.created === null || c.entries >= 1) continue;
        if (now - c.created > p.rocketMaxAge) continue;
        if (c.devSold) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        if (rqSol < p.rocketMinRq) continue;
        if (c.sold > p.rocketMaxSell) continue;
        if (c.bigBuy < p.rocketMinBigBuy) continue;
        if (c.buyers.size < p.rocketMinBuyers) continue;
        const amount = tryBuy(mint, p.rocketStake, p.rocketSlip, 'rocket');
        if (amount > 0) openHeld(mint, 'rocket', amount);
      }
    }

    if (!braked && p.rideOn) {
      const cands: { mint: Pubkey; rq: number }[] = [];
      for (const mint of traded) {
        if (!fresh(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coinOf(mint);
        if (c.done || c.created === null || c.entries >= 1) continue;
        if (now - c.created > p.rideMaxAge) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        if (rqSol < p.rideMinRq) continue;
        if (c.bought > 0 && c.sold / c.bought > p.rideMaxSellRatio) continue;
        if (flow(c, now, 50).net < p.rideMinNet50) continue;
        cands.push({ mint, rq: rqSol });
      }
      cands.sort((a, b) => b.rq - a.rq || (a.mint < b.mint ? -1 : 1));
      for (const { mint } of cands) {
        if (orders.length >= orderCap || slotsLeft <= 1) break;
        const amount = tryBuy(mint, p.rideStake, p.rideSlip, 'ride');
        if (amount > 0) openHeld(mint, 'ride', amount);
      }
      // Ride adds: top up a ride that is in profit while its reserve grows.
      if (p.rideAdd > 0) {
        for (const mint of traded) {
          if (orders.length >= orderCap) break;
          const h = held.get(mint);
          if (h === undefined || h.lane !== 'ride' || h.exiting || !h.filled || pendingMint.has(mint)) continue;
          if (h.invested >= p.rideMaxPos) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const basis = Number(pos.cost_lamports) / SOL + h.txPaid;
          if (valueOf(mint) - txSol < basis * 1.05) continue;
          if (priceOf(mint) < h.lastAddPrice) continue;
          const amount = tryBuy(mint, Math.min(p.rideAdd, p.rideMaxPos - h.invested), p.rideSlip, 'ride');
          if (amount > 0) {
            h.invested += amount;
            h.lastAddPrice = priceOf(mint);
          }
        }
      }
    }

    if (!braked && p.momOn) {
      const scored: { mint: Pubkey; score: number }[] = [];
      for (const mint of traded) {
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coinOf(mint);
        if (c.done) continue;
        const s = momentumScore(c, now, Number(curve.real_quote_reserves) / SOL);
        if (s > 0) scored.push({ mint, score: s });
      }
      scored.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      for (const { mint } of scored) {
        if (orders.length >= orderCap) break;
        const c = coinOf(mint);
        const h = held.get(mint);
        if (h !== undefined) {
          if (h.lane !== 'momentum' || h.exiting || !h.filled || pendingMint.has(mint)) continue;
          if (h.invested >= p.momMaxPos) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const basis = Number(pos.cost_lamports) / SOL + h.txPaid;
          if (valueOf(mint) - txSol < basis * 1.02) continue;
          if (priceOf(mint) < h.lastAddPrice) continue;
          if (flow(c, now, p.momWindow).net <= 0) continue;
          const amount = tryBuy(mint, Math.min(p.momAdd, p.momMaxPos - h.invested), 1_200, 'momentum');
          if (amount <= 0) continue;
          h.invested += amount;
          h.lastAddPrice = priceOf(mint);
          continue;
        }
        if (slotsLeft <= 1 || !fresh(mint)) continue;
        if (c.entries >= p.momMaxEntries || now < c.coolUntil) continue;
        const amount = tryBuy(mint, p.momInitial, 1_200, 'momentum');
        if (amount > 0) openHeld(mint, 'momentum', amount);
      }
    }

    if (!braked && p.breakOn) {
      for (const mint of traded) {
        if (orders.length >= orderCap || slotsLeft <= 1) break;
        if (!fresh(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coinOf(mint);
        if (c.done || c.created === null || c.entries >= 2 || now < c.coolUntil) continue;
        if (now - c.created < p.breakMinAge) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        if (rqSol < p.breakMinRq) continue;
        if (c.launchHigh <= 0 || priceOf(mint) < c.launchHigh * p.breakNearLaunchHigh) continue;
        const f = flow(c, now, 100);
        if (f.net < p.breakMinNet100 || f.buyers < p.breakMinBuyers100) continue;
        const amount = tryBuy(mint, p.breakStake, 1_500, 'break');
        if (amount > 0) openHeld(mint, 'break', amount);
      }
    }

    if (!braked && p.dipOn) {
      for (const mint of traded) {
        if (orders.length >= orderCap || slotsLeft <= 1) break;
        if (!fresh(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coinOf(mint);
        if (c.done || c.created === null || c.entries >= 2 || now < c.coolUntil) continue;
        if (now - c.created > 600) continue;
        if (c.peakRq < p.dipMinPeakRq || c.peakPrice <= 0) continue;
        const drop = 1 - priceOf(mint) / c.peakPrice;
        if (drop < p.dipMinDrop || drop > p.dipMaxDrop) continue;
        const last = c.ticks[c.ticks.length - 1];
        if (last === undefined || !last.buy) continue;
        if (flow(c, now, 20).net <= 0) continue;
        const amount = tryBuy(mint, p.dipStake, 1_500, 'dip');
        if (amount > 0) openHeld(mint, 'dip', amount);
      }
    }

    // Probe lane: guardrail round trips.
    if (tripCoins.size < p.probeTarget && slotsLeft > 0 && orders.length < orderCap) {
      let probesOpen = 0;
      for (const h of held.values()) if (h.lane === 'probe') probesOpen++;
      if (probesOpen < 2) {
        const cands: { mint: Pubkey; rq: number }[] = [];
        for (const mint of traded) {
          if (!fresh(mint) || tripCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rq = Number(curve.real_quote_reserves) / SOL;
          if (rq < p.probeMinRq) continue;
          const c = coinOf(mint);
          if (c.done || c.ticks.length < 3) continue;
          if (flow(c, now, 20).net < -0.3) continue;
          cands.push({ mint, rq });
        }
        cands.sort((a, b) => b.rq - a.rq || (a.mint < b.mint ? -1 : 1));
        for (const { mint } of cands) {
          if (orders.length >= orderCap || slotsLeft <= 0 || probesOpen >= 2) break;
          const amount = tryBuy(mint, p.probeSol, 1_500, 'probe');
          if (amount <= 0) continue;
          openHeld(mint, 'probe', amount);
          probesOpen++;
        }
      }
    }

    return orders;
  };

  return { onBatch, stats };
}
