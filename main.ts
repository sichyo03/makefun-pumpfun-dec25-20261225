// Demand-proven momentum bot for pump.fun bonding-curve replay.
//
// Idea: most launches die, and buying at launch pays for that base rate.
// This bot only enters a coin after demand is already proven on chain:
// many distinct buyers, real SOL reserve already built up, buy flow
// dominating sell flow, a creator who has not dumped and did not load a
// large dev bag. Winners are pyramided in capped steps while they keep
// making progress; losers are cut quickly. A small-size filler tier
// keeps the distinct-mint guardrail satisfied when the strict tier is
// quiet, without risking much capital on weaker coins.
//
// Deterministic: no clock, no environment, no randomness. All state is
// folded from hello/batch messages in arrival order.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

// ---- entry filters (main tier) ----
const MAIN_BUYERS = 25; // distinct buyer wallets before entry
const MAIN_MAX_AGE = 2_000; // slots since creation (~7 min of chain time)
const MAIN_REAL_MIN = 18; // SOL of real reserve: demand already paid in
const MAIN_REAL_MAX = 38; // above this the remaining multiple is thin
const MAIN_BS_MIN = 2.6; // lifetime buy SOL / sell SOL
const MAIN_FLOW_MIN = 0.8; // net SOL flow over the recent window
const DEV_BUY_MAX = 0.35; // creator's own buys, SOL; big dev bag = dump risk
const MAIN_SIZE = 0.3; // SOL per first buy (also capped by the harness)

// ---- filler tier: guardrail insurance, tiny size ----
const FILL_BUYERS = 15;
const FILL_REAL_MIN = 6;
const FILL_REAL_MAX = 30;
const FILL_BS_MIN = 2.0;
const FILL_SIZE = 0.03;
const FILL_TARGET_MINTS = 24; // distinct mints to aim for (guardrail: 20)
const FILL_START_ELAPSED = 90_000; // slots into the window before filling

// ---- position management ----
const MAX_POS_SOL = 2.6; // most SOL committed to one coin
const ADD_SIZE = 0.55; // SOL per pyramid step (harness cap still applies)
const ADD_GAP = 55; // slots between adds on the same coin
const ADD_MULT = 1.08; // only add while comfortably above average cost
const MAX_ADDS = 10;
const STOP_MULT = 0.88; // cut when price falls to this multiple of avg cost
const TRAIL_ARM = 1.9; // trailing exit arms after this multiple of avg cost
const TRAIL_DROP = 0.38; // exit on this drop from the peak price
const TP_MULT = 3.2; // bank part of the position here, once
const TP_FRAC = 0.35;
const STALL_SLOTS = 2_200; // no new buyer for this long and not winning: out
const MAX_HOLD = 26_000; // slots; stale positions free the slot
const FLOW_WINDOW = 300; // slots of recent net flow kept per coin
const BUY_SLIPPAGE_BPS = 1_200;
const SELL_SLIPPAGE_BPS = 1_500;

interface CoinInfo {
  creator: string | null;
  createdSlot: number;
  buyers: Set<string>;
  buySol: number;
  sellSol: number;
  devSold: boolean;
  devBuySol: number;
  lastBuyerSlot: number;
  entered: boolean;
  flow: Array<[number, number]>; // [slot, signed SOL]
  flowHead: number;
}

interface PosInfo {
  entrySlot: number;
  peakPrice: number;
  adds: number;
  lastAddSlot: number;
  banked: boolean;
  devSoldAfterEntry: boolean;
}

const coins = new Map<string, CoinInfo>();
const posInfo = new Map<string, PosInfo>();
const boughtMints = new Set<string>();
let firstSlot = -1;

function coinFor(mint: string, slot: number): CoinInfo {
  let c = coins.get(mint);
  if (!c) {
    c = {
      creator: null,
      createdSlot: slot,
      buyers: new Set(),
      buySol: 0,
      sellSol: 0,
      devSold: false,
      devBuySol: 0,
      lastBuyerSlot: slot,
      entered: false,
      flow: [],
      flowHead: 0,
    };
    coins.set(mint, c);
  }
  return c;
}

function recentFlow(c: CoinInfo, slot: number): number {
  while (c.flowHead < c.flow.length && c.flow[c.flowHead][0] < slot - FLOW_WINDOW) {
    c.flowHead += 1;
  }
  if (c.flowHead > 512) {
    c.flow = c.flow.slice(c.flowHead);
    c.flowHead = 0;
  }
  let sum = 0;
  for (let i = c.flowHead; i < c.flow.length; i += 1) sum += c.flow[i][1];
  return sum;
}

function priceOf(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return 0;
  // SOL per token, scaled so numbers stay readable; only ratios matter.
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

function realSol(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  return curve ? Number(curve.real_quote_reserves) / LAMPORTS : 0;
}

function foldEvents(batch: Batch): string[] {
  const touched: string[] = [];
  const seen = new Set<string>();
  for (const e of batch.events) {
    if (!seen.has(e.mint)) {
      seen.add(e.mint);
      touched.push(e.mint);
    }
    if (e.event === 'CreateEvent') {
      const c = coinFor(e.mint, batch.slot);
      c.creator = e.creator;
      c.createdSlot = batch.slot;
      c.lastBuyerSlot = batch.slot;
    } else if (e.event === 'TradeEvent') {
      const c = coinFor(e.mint, batch.slot);
      if (c.creator === null) c.creator = e.creator;
      const sol = Number(e.sol_amount) / LAMPORTS;
      if (e.is_buy) {
        if (!c.buyers.has(e.user)) {
          c.buyers.add(e.user);
          c.lastBuyerSlot = batch.slot;
        }
        c.buySol += sol;
        if (e.user === c.creator) c.devBuySol += sol;
        c.flow.push([batch.slot, sol]);
      } else {
        c.sellSol += sol;
        if (e.user === c.creator) {
          c.devSold = true;
          const p = posInfo.get(e.mint);
          if (p) p.devSoldAfterEntry = true;
        }
        c.flow.push([batch.slot, -sol]);
      }
    }
  }
  for (const f of batch.fills) {
    if (f.side === 'buy' && f.status === 'filled') boughtMints.add(f.mint);
  }
  return touched;
}

function pendingBuyMints(state: BotState): Set<string> {
  const out = new Set<string>();
  for (const p of state.pending.values()) {
    if (p.order.side === 'buy') out.add(p.order.mint);
  }
  return out;
}

function hasPendingSell(state: BotState, mint: string): boolean {
  for (const p of state.pending.values()) {
    if (p.order.side === 'sell' && p.order.mint === mint) return true;
  }
  return false;
}

function decide(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  if (firstSlot < 0) firstSlot = slot;
  const elapsed = slot - firstSlot;
  const touched = foldEvents(batch);
  const orders: OrderInput[] = [];
  const maxOrders = state.hello.caps.max_orders_per_batch;
  const pendingBuys = pendingBuyMints(state);
  const freeCash = Number(state.freeCashLamports()) / LAMPORTS;

  // --- manage open positions first: exits free slots and cash ---
  for (const [mint, holding] of state.positions) {
    if (orders.length >= maxOrders) break;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue; // harness closes completed coins
    let p = posInfo.get(mint);
    if (!p) {
      p = {
        entrySlot: slot,
        peakPrice: priceOf(state, mint),
        adds: 1,
        lastAddSlot: slot,
        banked: false,
        devSoldAfterEntry: false,
      };
      posInfo.set(mint, p);
    }
    const price = priceOf(state, mint);
    if (price <= 0 || holding.token_amount === 0n) continue;
    if (price > p.peakPrice) p.peakPrice = price;
    const avgCost = Number(holding.cost_lamports) / Number(holding.token_amount);
    const mult = avgCost > 0 ? price / avgCost : 1;
    const c = coins.get(mint);
    const flow = c ? recentFlow(c, slot) : 0;

    const sellAll =
      mult <= STOP_MULT ||
      (p.peakPrice >= avgCost * TRAIL_ARM && price <= p.peakPrice * (1 - TRAIL_DROP)) ||
      slot - p.entrySlot > MAX_HOLD ||
      (c !== undefined && slot - c.lastBuyerSlot > STALL_SLOTS && mult < 1.12) ||
      (p.devSoldAfterEntry && mult < 1.5) ||
      (flow < -1.5 && mult < 1.2);

    if (sellAll) {
      if (!hasPendingSell(state, mint)) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        posInfo.delete(mint);
        if (c) c.entered = true; // never re-enter a coin we exited
      }
      continue;
    }

    if (!p.banked && mult >= TP_MULT && !hasPendingSell(state, mint)) {
      const part = (holding.token_amount * BigInt(Math.round(TP_FRAC * 100))) / 100n;
      if (part > 0n) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: part,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        p.banked = true;
        continue;
      }
    }

    // Pyramid only into strength: above cost, flow still coming in,
    // reserve already deep enough that the size cap is meaningful.
    const committed = Number(holding.cost_lamports) / LAMPORTS;
    if (
      p.adds < MAX_ADDS &&
      slot - p.lastAddSlot >= ADD_GAP &&
      mult >= ADD_MULT &&
      realSol(state, mint) >= 14 &&
      flow > 0 &&
      freeCash > 0.6 &&
      !pendingBuys.has(mint)
    ) {
      const cap = Number(state.maxBuyLamports(mint)) / LAMPORTS;
      const amt = Math.min(cap, ADD_SIZE, MAX_POS_SOL - committed, freeCash * 0.4);
      if (amt >= 0.02) {
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amt * LAMPORTS)),
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        p.adds += 1;
        p.lastAddSlot = slot;
        pendingBuys.add(mint);
      }
    }
  }

  // --- entries on coins touched by this batch ---
  let committedCount = state.committedPositionCount();
  const needFiller =
    elapsed > FILL_START_ELAPSED && boughtMints.size + committedCount < FILL_TARGET_MINTS;
  for (const mint of touched) {
    if (orders.length >= maxOrders) break;
    if (committedCount >= state.hello.caps.max_open_positions) break;
    if (state.positions.has(mint) || pendingBuys.has(mint)) continue;
    const c = coins.get(mint);
    const curve = state.curves.get(mint);
    if (!c || !curve || curve.complete || c.entered) continue;
    const age = slot - c.createdSlot;
    const real = realSol(state, mint);
    const bs = c.buySol / Math.max(c.sellSol, 0.01);
    const flow = recentFlow(c, slot);

    const mainOk =
      c.buyers.size >= MAIN_BUYERS &&
      age <= MAIN_MAX_AGE &&
      real >= MAIN_REAL_MIN &&
      real <= MAIN_REAL_MAX &&
      bs >= MAIN_BS_MIN &&
      flow >= MAIN_FLOW_MIN &&
      !c.devSold &&
      c.devBuySol <= DEV_BUY_MAX;
    const fillOk =
      needFiller &&
      c.buyers.size >= FILL_BUYERS &&
      age <= MAIN_MAX_AGE &&
      real >= FILL_REAL_MIN &&
      real <= FILL_REAL_MAX &&
      bs >= FILL_BS_MIN &&
      flow > 0 &&
      !c.devSold &&
      c.devBuySol <= DEV_BUY_MAX;
    if (!mainOk && !fillOk) continue;

    const cap = Number(state.maxBuyLamports(mint)) / LAMPORTS;
    const want = mainOk ? MAIN_SIZE : FILL_SIZE;
    const amt = Math.min(cap, want, Math.max(freeCash, 0) * 0.35);
    if (amt < 0.02) continue;
    orders.push({
      side: 'buy',
      mint,
      quote_lamports: BigInt(Math.floor(amt * LAMPORTS)),
      max_slippage_bps: BUY_SLIPPAGE_BPS,
    });
    c.entered = true;
    committedCount += 1;
    pendingBuys.add(mint);
    posInfo.set(mint, {
      entrySlot: slot,
      peakPrice: priceOf(state, mint),
      adds: 1,
      lastAddSlot: slot,
      banked: false,
      devSoldAfterEntry: false,
    });
  }

  return orders;
}

await runBot({
  onBatch(state, batch) {
    return decide(state, batch);
  },
});

// Stage-2 revision note (2026-12-25): the dev window's profit leaned on its
// three best coins, so position sizing stays capped per mint and the filler
// tier stays lean; widening either to chase dev PnL would raise drawdown
// risk on the unseen final window without adding distinct-mint breadth.
