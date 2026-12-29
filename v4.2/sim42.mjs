// Shared 4.2 portfolio simulator (used by lab42.mjs and resample42.mjs).
// Ordering is fixed: score desc -> signal-day amount desc -> turnover asc -> price asc.
// Fees are charged once in the ledger. No look-ahead trades.
import { guards } from './filters4.mjs'

export const LIMIT = (s, st, d) => s.venue === 'BJ' ? 0.30 : /^(68|30)/.test(s.code) ? 0.20 : st === 1 && d < '2026-07-06' ? 0.05 : 0.10
export const ORDER = (a, b) => b.score - a.score || b.amount - a.amount || a.turn - b.turn || a.price - b.price

// Real-world cost model (used when simulate() receives costModel):
//   explicit fee = commission (with minimum) + transfer fee + stamp duty (sell only)
//   impact = slippage (fraction per side) + linear impact charge:
//            impactBps = impactCoef * (value / signalDayAmount) * 100  (impactCoef in bp per 1% participation)
export function costCharge(value, side, amount, cm) {
  const commission = Math.max(value * (cm.commission || 0), cm.minCommission || 0)
  const explicit = commission + value * ((cm.transfer || 0) + (side === 'sell' ? (cm.stamp || 0) : 0))
  const impactBps = cm.impactCoef ? cm.impactCoef * (value / Math.max(amount, 1)) * 100 : 0
  const impact = value * ((cm.slippage || 0) + impactBps / 1e4)
  return { commission, transfer: value * (cm.transfer || 0), stamp: side === 'sell' ? value * (cm.stamp || 0) : 0, slippage: value * (cm.slippage || 0), impactCharge: value * impactBps / 1e4, explicit, impact, total: explicit + impact, impactBps }
}

// ---------- base pools (guard-passing rows; all model scores attached) ----------
export function buildBase(db, scores) {
  const pool = new Map()
  for (const [j, rows] of scores.rows) {
    const d = db.index[j]?.[0]; if (!d) continue
    const arr = []
    for (const r of rows) {
      const code = r[0], s = db.stocks[code]; if (!s) continue
      const i = s.pos(d); if (i === undefined) continue
      const a = s.at(i), prev = i >= 1 ? s.at(i - 1) : null
      if (!a || !prev || !(prev[4] > 0)) continue
      if (s.listed > d || (s.out && s.out <= d)) continue
      const q = { date: d, close: a[2], money: a[5], turn: a[6], change: Math.round((a[4] / prev[4] - 1) * 1e4) / 100, st: a[7] === 1 }
      if (guards(s, q).reasons.length) continue
      let avg20 = a[5]
      {
        let sum = 0, k = 0
        for (let t = Math.max(0, i - 19); t <= i; t++) { const b = s.at(t); if (b) { sum += b[5]; k++ } }
        if (k >= 5) avg20 = sum / k
      }
      arr.push({ code, amount: a[5], avg20, turn: q.turn, sector: s.sector, price: a[2], close: a[4], s, m0: r[1], m1: r[2], m1ind: r[3], m1ridge: r[4], m2gross: r[5], m2p: r[6] })
    }
    pool.set(j, arr)
  }
  return pool
}

export function simulate(db, plans, { fee = 0.0007, hold = 5, capital = 1e6, n = 10, industry = 2, weight = 0.08, capBasis = 'signal', capPct = 0.01, mode = 'close', buffer = 0, topN = 10, trace = null, tag = '', endLimit = null, gapLimit = 0.02, costModel = null } = {}) {
  const dts = db.index.map(x => x[0])
  const last = endLimit ? dts.findLastIndex(d => d <= endLimit) : dts.length - 1
  const keys = [...plans.keys()].filter(j => j + 1 <= last && dts[j + 1] <= dts[last])
  if (!keys.length) throw Error('无可用信号日')
  const start = Math.min(...keys) + 1
  const held = new Map(), log = [], daily = []
  let nav = capital, cash = nav, peak = nav, dd = 0, wins = 0, closed = 0, blocked = 0, fees = 0, impactCost = 0, writeoffs = 0
  let notional = 0, retained = 0, slots = 0, exposure = 0, flat = 0, capTrim = 0, capBlocked = 0
  let trades = 0
  const trade = (d, side, c, value, cost, signal) => {
    notional += value
    if (trace) trace.push([tag, d, side, c, value.toFixed(2), cost.toFixed(2), signal])
  }
  // Default path (costModel == null) is kept EXACTLY as 4.1/4.2 baseline: buy fee, sell fee+5bp stamp.
  // costModel adds real-world frictions: commission (with minimum), transfer fee, stamp duty, slippage,
  // and a linear impact charge proportional to order value / signal-day amount.
  const charge = (value, side, amount) => {
    if (!costModel) return [value * (side === 'buy' ? fee : fee + 0.0005), 0]
    const c = costCharge(value, side, amount, costModel)
    return [c.explicit, c.impact]
  }
  for (let j = start; j <= last; j++) {
    const d = dts[j]
    for (const [c, h] of held) if (h.s.out && h.s.out <= d) { held.delete(c); closed++; writeoffs++; trade(d, '退出归零', c, 0, 0, h.d) }
    const list = plans.get(j - 1)
    if (list) {
      if (mode === 'open') {
        // sell / retain decisions at next-day open
        const beat = buffer ? new Set(list.slice(0, buffer).map(r => r.code)) : null
        for (const [c, h] of [...held]) {
          if (h.end > j) continue
          if (buffer && beat.has(c)) { h.end = j + hold; retained++; trade(d, '续持', c, 0, 0, h.d); continue }
          const i = h.s.pos(d), bar = h.s.at(i)
          if (!bar || i < 1 || bar[3] / h.s.at(i - 1)[4] - 1 <= -LIMIT(h.s, bar[7], d) + 0.001) { blocked++; if (trace) trade(d, '开盘退出受阻', c, 0, 0, h.d); continue }
          const value = h.units * bar[3], [feePart, impactPart] = charge(value, 'sell', h.amount)
          cash += value - feePart - impactPart; fees += feePart; impactCost += impactPart; closed++; wins += +(value - feePart - impactPart > h.spent); held.delete(c); trades++
          trade(d, '开盘卖出', c, value, feePart + impactPart, h.d)
        }
        const sectors = new Map()
        for (const h of held.values()) sectors.set(h.s.sector, (sectors.get(h.s.sector) || 0) + 1)
        const picks = list
        let quota = n - held.size
        for (const row of picks) {
          const c = row.code
          if (!quota) break
          if (held.has(c)) continue
          if ((sectors.get(row.sector) || 0) >= industry) continue
          quota--; sectors.set(row.sector, (sectors.get(row.sector) || 0) + 1); slots++
          const s = db.stocks[c], bar = s.at(s.pos(d))
          if (!bar || bar[7] === 1 || Math.abs(bar[3] / row.close - 1) > gapLimit) { blocked++; if (trace) trade(d, '开盘受阻', c, 0, 0, dts[j - 1]); continue }
          const lot = c.startsWith('68') ? 200 : 100
          const cap = (capBasis === 'avg20' ? row.avg20 : row.amount) * capPct
          const want = nav * weight
          const units = Math.floor(Math.min(want, cap, cash / (1 + (costModel ? 0.01 : fee))) / (bar[1] * lot)) * lot
          if (units < lot) { blocked++; capBlocked++; if (trace) trade(d, '资金或手数不足', c, 0, 0, dts[j - 1]); continue }
          if (units * bar[1] < want - lot * bar[1]) capTrim++
          const value = bar[1] * units, [feePart, impactPart] = charge(value, 'buy', row.amount)
          cash -= value + feePart + impactPart; fees += feePart; impactCost += impactPart; trades++
          held.set(c, { s, units: value / bar[3], price: bar[3], spent: value + feePart + impactPart, d: dts[j - 1], end: j + hold, sector: row.sector, amount: row.amount })
          trade(d, '买入', c, value, feePart + impactPart, dts[j - 1])
        }
      } else {
        // close mode (4.1 baseline): buys at open of day j using plan j-1; sells at close of day end
        const sectors = new Map()
        for (const h of held.values()) sectors.set(h.s.sector, (sectors.get(h.s.sector) || 0) + 1)
        let quota = n - held.size
        const picks = list
        for (const row of picks) {
          const c = row.code
          if (!quota) break
          if (held.has(c) || (sectors.get(row.sector) || 0) >= industry) continue
          quota--; sectors.set(row.sector, (sectors.get(row.sector) || 0) + 1); slots++
          const s = db.stocks[c], bar = s.at(s.pos(d))
          if (!bar || bar[7] === 1 || Math.abs(bar[3] / row.close - 1) > gapLimit) { blocked++; if (trace) trade(d, '开盘受阻', c, 0, 0, dts[j - 1]); continue }
          const lot = c.startsWith('68') ? 200 : 100
          const cap = (capBasis === 'avg20' ? row.avg20 : row.amount) * capPct
          const want = nav * weight
          const units = Math.floor(Math.min(want, cap, cash / (1 + (costModel ? 0.01 : fee))) / (bar[1] * lot)) * lot
          if (units < lot) { blocked++; capBlocked++; if (trace) trade(d, '资金或手数不足', c, 0, 0, dts[j - 1]); continue }
          if (units * bar[1] < want - lot * bar[1]) capTrim++
          const value = bar[1] * units, [feePart, impactPart] = charge(value, 'buy', row.amount)
          cash -= value + feePart + impactPart; fees += feePart; impactCost += impactPart; trades++
          held.set(c, { s, units: value / bar[3], price: bar[3], spent: value + feePart + impactPart, d: dts[j - 1], end: j + hold - 1, sector: row.sector, amount: row.amount })
          trade(d, '买入', c, value, feePart + impactPart, dts[j - 1])
        }
      }
    }
    // close-mode sells (also for open-mode anything left due at close is not applicable)
    if (mode === 'close') {
      for (const [c, h] of [...held]) {
        const i = h.s.pos(d), bar = h.s.at(i)
        if (bar) h.price = bar[4]
        if (j < h.end) continue
        if (!bar || i < 1 || bar[4] / h.s.at(i - 1)[4] - 1 <= -LIMIT(h.s, bar[7], d) + 0.001) { blocked++; if (trace) trade(d, '收盘退出受阻', c, 0, 0, h.d); continue }
        const value = h.units * h.price, [feePart, impactPart] = charge(value, 'sell', h.amount)
        cash += value - feePart - impactPart; fees += feePart; impactCost += impactPart; closed++; wins += +(value - feePart - impactPart > h.spent); held.delete(c); trades++
        trade(d, '卖出', c, value, feePart + impactPart, h.d)
      }
    }
    nav = cash
    for (const h of held.values()) nav += h.units * h.price
    if (!(cash >= -0.001 && nav > 0)) throw Error('账户异常')
    peak = Math.max(peak, nav); dd = Math.min(dd, nav / peak - 1)
    exposure += 1 - cash / nav; if (held.size === 0) flat++
    daily.push([d, nav / capital, nav / peak - 1, 1 - cash / nav, db.index[j][2] / db.index[start][1]])
  }
  function segDD(block) { let pk = block[0], w = 0; for (const v of block) { pk = Math.max(pk, v); w = Math.min(w, v / pk - 1) } return w }
  const y = daily.findLast(r => r[0] < '2026')?.[1] ?? null
  const dd25 = segDD([1, ...daily.filter(r => r[0] < '2026').map(r => r[1])])
  const dd26 = y == null ? null : segDD([y, ...daily.filter(r => r[0] >= '2026').map(r => r[1])])
  return {
    stats: {
      start: dts[start], end: dts[last], days: daily.length, total: nav / capital - 1, first: y == null ? null : y - 1, second: y == null ? null : nav / capital / y - 1,
      dd, dd25, dd26, fees, impact: impactCost, totalCost: fees + impactCost, closed, win: closed ? wins / closed : 0, blocked, capTrim, capBlocked, remaining: held.size, writeoffs,
      retained, slots, trades, notional, sideTurnover: notional / (2 * capital), exposure: exposure / daily.length, flat,
      benchmark: daily.at(-1)[4] - 1, capital,
    },
    daily, log,
  }
}
