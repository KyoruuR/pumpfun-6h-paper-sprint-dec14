// Pump.fun 6H paper sprint bot (paper only, deterministic).
//
// Idea: most fresh pump.fun curves die immediately; a minority attract broad,
// repeated buying and then trend in waves. This bot waits for proof of life
// (age, many distinct recent buyers, net inflow, no single buyer dominating,
// no creator exit, no whale dump), then buys a shallow pullback from the
// recent high rather than chasing the vertical leg. One buy per coin, at
// most five concurrent positions, stake capped by the harness order cap.
//
// Exits are mechanical: hard stop, take-profit, a trailing stop once the
// trade has moved, a time stop, and immediate exit on creator/whale selling.
// A small "probe" pace buys tiny 0.012 SOL clips of merely healthy coins if
// the round-trip count is falling behind the pace needed for the 20-coin
// guardrail in a 6-hour window, so the guardrail does not depend on the
// stricter signal firing often enough.
//
// Deterministic: decisions depend only on batch events, sorted with a mint
// tie-break; no randomness, no wall clock, no network, no files.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;

// ---- entry signal (main) ----
const MIN_AGE = 90;            // slots since create
const MAX_AGE = 1500;          // slots since create
const WINDOW = 70;             // rolling flow window, slots
const MIN_BUYERS = 14;         // distinct buyers in window
const MIN_NET_INFLOW = 0.8;    // SOL net (buy - sell) in window
const MAX_BUYER_SHARE = 0.62;  // largest buyer share of buy volume
const MAX_SELL_RATIO = 0.75;   // sell volume / buy volume in window
const MIN_RISE = 1.18;         // price vs price ~WINDOW slots ago (or create)
const PULLBACK_MIN = 0.10;     // below recent high by at least this
const PULLBACK_MAX = 0.35;     // ...and at most this
const MIN_RESERVE_SOL = 12;    // real SOL reserve floor (order cap = 1% of it)
const STAKE = 600_000_000n;    // 0.6 SOL ceiling; harness cap usually binds
const BUY_SLIPPAGE_BPS = 900;

// ---- probe pace (guardrail insurance) ----
const PROBE_STAKE = 12_000_000n; // 0.012 SOL, just over the 0.01 round-trip bar
const PROBE_EVERY = 2400;        // slots of elapsed time per target coin
const PROBE_MIN_AGE = 60;
const PROBE_MIN_BUYERS = 10;
const PROBE_MIN_NET = 0.4;
const PROBE_MIN_RESERVE_SOL = 6;

// ---- exits ----
const STOP = 0.94;             // -6% vs entry price
const TAKE_PROFIT = 1.38;      // +38%
const TRAIL_ARM = 1.16;        // trailing arms at +16%
const TRAIL_DROP = 0.80;       // exit if price <= 80% of peak once armed
const MAX_HOLD = 650;          // slots
const STALE = 180;             // slots without a trade
const WHALE_SELL_SOL = 1.2;    // single sell that forces exit
const SELL_SLIPPAGE_BPS = 1800;

interface Flow { slot: number; buy: number; sell: number; user: string; }
interface Coin {
  created: number;
  creator: string;
  price: number;
  high: number;          // high over the rolling window horizon
  highSlot: number;
  refPrice: number;      // price about WINDOW slots ago (oldest kept sample)
  samples: { slot: number; price: number }[];
  flows: Flow[];
  lastTrade: number;
  creatorSold: boolean;
  whaleSellSlot: number;
  bought: boolean;
  dead: boolean;
}
interface Pos {
  entryPrice: number;
  peak: number;
  since: number;
  exiting: boolean;
  exitRetrySlot: number;
}

const coins = new Map<string, Coin>();
const positions = new Map<string, Pos>();
const pendingBuy = new Set<string>();
let firstSlot = -1;
let boughtCount = 0;

function priceOf(vQuote: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  return Number(vQuote) / Number(vToken);
}

function flowStats(c: Coin, slot: number) {
  let buy = 0, sell = 0;
  const perBuyer = new Map<string, number>();
  for (const f of c.flows) {
    if (slot - f.slot > WINDOW) continue;
    buy += f.buy; sell += f.sell;
    if (f.buy > 0) perBuyer.set(f.user, (perBuyer.get(f.user) ?? 0) + f.buy);
  }
  let largest = 0;
  for (const v of perBuyer.values()) if (v > largest) largest = v;
  return { buy, sell, net: buy - sell, buyers: perBuyer.size, largestShare: buy > 0 ? largest / buy : 1 };
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const orders: OrderInput[] = [];
    const touched = new Set<string>();

    // ---- ingest events ----
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          coins.set(e.mint, {
            created: slot, creator: e.creator, price: p, high: p, highSlot: slot,
            refPrice: p, samples: [{ slot, price: p }], flows: [], lastTrade: slot,
            creatorSold: false, whaleSellSlot: -1, bought: false, dead: false,
          });
        }
        continue;
      }
      const c = coins.get(e.mint);
      if (e.event === 'CompleteEvent') { if (c) c.dead = true; continue; }
      // TradeEvent
      if (!c) continue;
      touched.add(e.mint);
      const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      if (p > 0) c.price = p;
      c.lastTrade = slot;
      const sol = Number(BigInt(e.quote_amount)) / 1e9;
      c.flows.push({ slot, buy: e.is_buy ? sol : 0, sell: e.is_buy ? 0 : sol, user: e.user });
      if (!e.is_buy && e.user === c.creator && sol > 0.01) c.creatorSold = true;
      if (!e.is_buy && sol >= WHALE_SELL_SOL) c.whaleSellSlot = slot;
      c.samples.push({ slot, price: c.price });
      // prune rolling state
      while (c.flows.length && slot - c.flows[0].slot > WINDOW + 40) c.flows.shift();
      while (c.samples.length > 2 && slot - c.samples[0].slot > WINDOW + 40) c.samples.shift();
      c.refPrice = c.samples[0].price;
      if (slot - c.highSlot > WINDOW + 40) { c.high = c.price; c.highSlot = slot; }
      if (c.price > c.high) { c.high = c.price; c.highSlot = slot; }
    }

    // ---- fills: register entries, clear pending ----
    for (const f of batch.fills) {
      if (f.side === 'buy') {
        pendingBuy.delete(f.mint);
        if (f.status === 'filled') {
          const c = coins.get(f.mint);
          const tok = Number(BigInt(f.token_amount));
          const cost = Number(BigInt(f.quote_lamports));
          const entryPrice = tok > 0 ? cost / tok : (c?.price ?? 0);
          positions.set(f.mint, { entryPrice, peak: entryPrice, since: slot, exiting: false, exitRetrySlot: 0 });
          boughtCount += 1;
        } else {
          const c = coins.get(f.mint); if (c) c.bought = false; // may retry later
        }
      } else {
        const pos = positions.get(f.mint);
        if (pos) {
          if (f.status === 'filled') positions.delete(f.mint);
          else { pos.exiting = false; pos.exitRetrySlot = slot + 8; }
        }
      }
    }
    // positions the harness closed (complete/flatten) vanish from account
    for (const mint of [...positions.keys()]) {
      if (!state.positions.has(mint) && !pendingBuy.has(mint)) {
        const pos = positions.get(mint)!;
        if (pos.exiting || slot - pos.since > 4) positions.delete(mint);
      }
    }

    const maxOrders = state.hello.caps.max_orders_per_batch;

    // ---- exits first ----
    for (const [mint, pos] of positions) {
      if (orders.length >= maxOrders) break;
      if (pos.exiting || slot < pos.exitRetrySlot) continue;
      const holding = state.positions.get(mint);
      if (!holding || holding.token_amount === 0n) continue;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      let price = c?.price ?? 0;
      if (curve && curve.virtual_token_reserves > 0n) price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || pos.entryPrice <= 0) continue;
      if (price > pos.peak) pos.peak = price;
      const rel = price / pos.entryPrice;
      const held = slot - pos.since;
      const danger = !!c && (c.creatorSold || (c.whaleSellSlot >= pos.since && slot - c.whaleSellSlot <= 2));
      const stale = !!c && slot - c.lastTrade >= STALE;
      const trail = pos.peak / pos.entryPrice >= TRAIL_ARM && price <= pos.peak * TRAIL_DROP;
      if (rel <= STOP || rel >= TAKE_PROFIT || trail || held >= MAX_HOLD || danger || stale) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
        pos.exiting = true;
      }
    }

    // ---- entries ----
    const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (slotsFree > 0 && orders.length < maxOrders) {
      const elapsed = slot - firstSlot;
      const paceTarget = Math.min(24, Math.floor(elapsed / PROBE_EVERY) + 2);
      const behindPace = boughtCount + pendingBuy.size < paceTarget;

      interface Cand { mint: string; score: number; probe: boolean; }
      const cands: Cand[] = [];
      for (const mint of touched) {
        const c = coins.get(mint)!;
        if (c.bought || c.dead || c.creatorSold || positions.has(mint) || pendingBuy.has(mint)) continue;
        const age = slot - c.created;
        if (age < PROBE_MIN_AGE || age > MAX_AGE) continue;
        if (slot - c.whaleSellSlot <= 30 && c.whaleSellSlot >= 0) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const reserveSol = Number(curve.real_quote_reserves) / 1e9;
        const fs = flowStats(c, slot);
        const pullback = c.high > 0 ? 1 - c.price / c.high : 0;
        const rise = c.refPrice > 0 ? c.price / c.refPrice : 0;

        const mainOk =
          age >= MIN_AGE && reserveSol >= MIN_RESERVE_SOL &&
          fs.buyers >= MIN_BUYERS && fs.net >= MIN_NET_INFLOW &&
          fs.largestShare <= MAX_BUYER_SHARE &&
          fs.sell <= fs.buy * MAX_SELL_RATIO &&
          rise >= MIN_RISE && pullback >= PULLBACK_MIN && pullback <= PULLBACK_MAX;
        if (mainOk) {
          cands.push({ mint, probe: false, score: fs.net * Math.min(fs.buyers, 30) * rise });
          continue;
        }
        // If the guardrail pace falls badly behind, relax probe quality a
        // notch: a tiny mediocre probe beats missing the 20-coin bar.
        const deficit = paceTarget - (boughtCount + pendingBuy.size);
        const relaxed = deficit >= 4;
        if (behindPace && reserveSol >= (relaxed ? 3.5 : PROBE_MIN_RESERVE_SOL) &&
            fs.buyers >= (relaxed ? 7 : PROBE_MIN_BUYERS) &&
            fs.net >= (relaxed ? 0.2 : PROBE_MIN_NET) &&
            fs.largestShare <= 0.75 && pullback <= 0.35) {
          cands.push({ mint, probe: true, score: fs.net });
        }
      }
      cands.sort((a, b) => (a.probe === b.probe ? (b.score - a.score || (a.mint < b.mint ? -1 : 1)) : a.probe ? 1 : -1));

      let free = state.freeCashLamports();
      const tx = state.txFeeLamports();
      let room = slotsFree;
      for (const cand of cands) {
        if (room <= 0 || orders.length >= maxOrders) break;
        const cap = state.maxBuyLamports(cand.mint);
        const want = cand.probe ? PROBE_STAKE : STAKE;
        const amount = cap < want ? cap : want;
        // main buys must clear the round-trip bar comfortably; probes just clear it
        if (amount < (cand.probe ? 11_000_000n : 40_000_000n)) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: cand.mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
        const c = coins.get(cand.mint)!;
        c.bought = true;
        pendingBuy.add(cand.mint);
        free -= amount + tx;
        room -= 1;
      }
    }
    return orders;
  },
});
