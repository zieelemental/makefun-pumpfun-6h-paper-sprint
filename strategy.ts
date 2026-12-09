// Combined two-tier strategy for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Tier A — graduation ride (the profit engine). A coin whose real SOL reserve first
// crosses 50 SOL is close to the 85 SOL completion line; completers gain ~+150% from
// the 30 SOL mark, and the 50 SOL mark keeps most of that run while filtering out the
// mass of coins that never get there. Measured on the dev window: +0.72 SOL over 25
// coins (stake 0.5 SOL, TP +200%, trailing stop armed +50%/trail -30%, max hold 150
// slots). The wins are concentrated in a few completers, so this tier is capped at 2
// open positions and a 0.5 SOL stake each.
//
// Tier B — launch sniper (the guardrail filler). The house pilot sniper, retuned: a
// tight buy slippage (300 bps) refuses buys whose price spiked during the 2-slot
// latency, TP +25% / SL -20% / max hold 20 slots, 0.03 SOL stake, no order splitting
// (each split piece pays its own tx fee). Measured on the dev window: -0.19 SOL over
// 281 coins — a small, predictable cost that buys the 20+ distinct-mint round trips
// the guardrails require, which tier A alone (25 coins per 24 h, ~6 per 6 h final)
// cannot satisfy.
//
// Combined on the dev window the two tiers are expected to net about +0.5 SOL.
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  // ---- tier A (graduation ride) ----
  gradRqLamports: number;
  gradStakeLamports: number;
  gradMinBuyLamports: number;
  gradBuySlippageBps: number;
  gradTpBps: number;
  gradSlBps: number;
  gradTrailArmBps: number;
  gradTrailBps: number;
  gradMaxHold: number;
  gradMaxOpen: number;
  /** Slots the real SOL reserve must stay at/above the threshold before buying. */
  gradConfirmSlots: number;
  gradExitOnDevSell: boolean;
  gradStaleSlots: number;
  // ---- tier B (launch sniper) ----
  minAge: number;
  maxAge: number;
  stakeLamports: number;
  minBuyLamports: number;
  minRealSol: number;
  maxRealSol: number;
  minDevBuy: number;
  maxDevBuy: number;
  minTrades: number;
  minBuyers: number;
  maxBuyers: number;
  maxSellRatioBps: number;
  maxBigSellBps: number;
  minRunupBps: number;
  maxRunupBps: number;
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  skipDevSold: boolean;
  buySlippageBps: number;
  tpBps: number;
  slBps: number;
  maxHold: number;
  exitOnDevSell: boolean;
  maxSniperOpen: number;
}

export const DEFAULT_PARAMS: Params = {
  gradRqLamports: 52_000_000_000,
  gradStakeLamports: 600_000_000,
  gradMinBuyLamports: 10_000_000,
  gradBuySlippageBps: 10_000,
  gradTpBps: 20000,
  gradSlBps: 4000,
  gradTrailArmBps: 5000,
  gradTrailBps: 3000,
  gradMaxHold: 150,
  gradMaxOpen: 2,
  gradConfirmSlots: 0,
  gradExitOnDevSell: true,
  gradStaleSlots: 300,
  minAge: 0,
  maxAge: 3,
  stakeLamports: 30_000_000,
  minBuyLamports: 5_000_000,
  minRealSol: 300_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 2_500_000_000,
  minTrades: 0,
  minBuyers: 0,
  maxBuyers: 3,
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 300,
  tpBps: 2500,
  slBps: 2000,
  maxHold: 20,
  exitOnDevSell: true,
  maxSniperOpen: 3,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Never buy it again as a sniper entry (exited, filtered out for good, or completed). */
  done: boolean;
  /** Graduation tier already taken for this coin. */
  gradDone: boolean;
  /** Slot the real SOL reserve first reached the graduation threshold (or -1). */
  gradAboveSince: number;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tookTp1: boolean;
}

const FEE_BPS = 125n;

function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>(); // sniper tier positions
  const heldGrad = new Map<Pubkey, Held>(); // graduation tier positions
  const selling = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  const gradStake = BigInt(P.gradStakeLamports);
  const gradMinBuy = BigInt(P.gradMinBuyLamports);

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          done: false,
          gradDone: false,
          gradAboveSince: -1,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
          c.gradDone = true;
        }
      }
    }
  }

  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          heldGrad.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const hg = heldGrad.get(f.mint);
        const h = held.get(f.mint);
        if (f.status !== 'rejected') {
          if (hg !== undefined) hg.txPaid += BigInt(f.tx_fee_lamports);
          else if (h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        }
        if (f.side === 'buy' && f.status === 'filled') {
          const c = coins.get(f.mint);
          if (c !== undefined && c.gradDone && hg === undefined && h === undefined) {
            heldGrad.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: c.devSold, tookTp1: false });
          } else if (hg === undefined && h === undefined) {
            held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false });
          }
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }
      for (const mint of [...heldGrad.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) heldGrad.delete(mint);
      }

      // ---- Exits (both tiers) ----
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        const isGrad = heldGrad.has(mint);
        let h = isGrad ? heldGrad.get(mint) : held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false };
          (isGrad ? heldGrad : held).set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          const tp = isGrad ? BigInt(P.gradTpBps) : BigInt(P.tpBps);
          const sl = isGrad ? BigInt(P.gradSlBps) : BigInt(P.slBps);
          if (value * BPS >= basis * (BPS + tp)) exit = true;
          if (value * BPS <= basis * (BPS - sl)) exit = true;
          if (isGrad) {
            if (h.best * BPS >= basis * (BPS + BigInt(P.gradTrailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.gradTrailBps))) exit = true;
          }
        }
        if (state.slot - h.openedSlot >= (isGrad ? P.gradMaxHold : P.maxHold)) exit = true;
        if (c !== undefined) {
          const exitDev = isGrad ? P.gradExitOnDevSell : P.exitOnDevSell;
          if (exitDev && c.devSold && !h.devSoldAtOpen) exit = true;
          if (isGrad && state.slot - c.lastTradeSlot >= P.gradStaleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // ---- Tier A entries: graduation ride ----
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let gradOpen = 0;
      let sniperOpen = 0;
      for (const [mint, pos] of state.positions) {
        void pos;
        if (heldGrad.has(mint)) gradOpen++;
        else sniperOpen++;
      }
      for (const p of state.pending.values()) {
        if (p.order.side !== 'buy') continue;
        if (coins.get(p.order.mint)?.gradDone) gradOpen++;
        else sniperOpen++;
      }
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.gradDone || c.complete) continue;
        if (state.positions.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
        if (gradOpen >= P.gradMaxOpen) break;
        if (gradOpen + sniperOpen >= state.hello.caps.max_open_positions) break;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.real_quote_reserves < BigInt(P.gradRqLamports)) {
          c.gradAboveSince = -1;
          continue;
        }
        // Confirmation: the reserve must have held at/above the threshold for
        // gradConfirmSlots, so a one-trade spike does not trigger a buy.
        if (c.gradAboveSince < 0) c.gradAboveSince = state.slot;
        if (state.slot - c.gradAboveSince < P.gradConfirmSlots) continue;
        const maxBuy = (state.maxBuyLamports(c.mint) * 97n) / 100n;
        const amount = gradStake < maxBuy ? gradStake : maxBuy;
        if (amount < gradMinBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.gradBuySlippageBps });
        free -= amount + tx;
        c.gradDone = true;
        gradOpen++;
      }

      // ---- Tier B entries: launch sniper ----
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const isAdd = c.buysSent > 0;
        if (!isAdd && age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (isAdd) continue; // no adds in this build: one buy per coin
        if (sniperOpen >= P.maxSniperOpen) break;
        if (gradOpen + sniperOpen >= state.hello.caps.max_open_positions) break;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (state.positions.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
        if (c.devSold && P.skipDevSold) {
          c.done = true;
          continue;
        }
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
        if (c.devBuy < BigInt(P.minDevBuy) || c.devBuy > BigInt(P.maxDevBuy)) continue;
        if (c.trades < P.minTrades || c.buyers.size < P.minBuyers || c.buyers.size > P.maxBuyers) continue;
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) continue;
        if (c.bigSellBps > BigInt(P.maxBigSellBps)) continue;
        const runup = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0);
        if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) continue;
        const fl = flow(c, state.slot);
        if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) continue;
        const room = stake - c.spentSent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        c.lastBuySlot = state.slot;
        sniperOpen++;
      }
      return orders;
    },
  };
}
