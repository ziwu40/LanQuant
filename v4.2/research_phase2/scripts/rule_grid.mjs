// Phase-2 independent research I7 (rule grid: buffer / min-return / low-turnover) + I8 (regime stratification).
// Pre-registered in research_phase2/phase2_experiments.json. READ-ONLY on project data; writes under research_phase2/results/.
// Uses the same simulator (sim42.simulate), same base pool (sim42.buildBase), same 7bp/20bp + realMidImpact costs
// as E1/E3, so variants are directly comparable to the control (open-mode full replacement, top10, hold5).
import fs from 'node:fs'
import { read, folder } from '../../sources.mjs'
import { history42 } from '../../history42.mjs'
import { buildBase, simulate, ORDER } from '../../sim42.mjs'

const ROOT = folder + '../'
const OUT = ROOT + 'research_phase2/results/'
fs.mkdirSync(OUT, { recursive: true })
const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const round = (x, n = 6) => x == null || !Number.isFinite(x) ? '' : +x.toFixed(n)

const db = history42()
const scores = read('scores42_5')
const base = buildBase(db, scores)
const cost = read('cost42', null)
const cm = cost?.costModels?.realMidImpact?.costModel || { commission: 0.00025, minCommission: 5, transfer: 0.00001, stamp: 0.0005, slippage: 0.001, impactCoef: 15 }
const allKeys = [...scores.rows.map(r => r[0])].sort((a, b) => a - b)
const plansAll = new Map()
for (const k of allKeys) {
  const rows = (base.get(k) || []).map(r => ({ ...r, score: r.m0 })).sort(ORDER)
  plansAll.set(k, rows)
}
const planMinM1 = thr => new Map([...plansAll].map(([k, rows]) => [k, rows.filter(r => r.m1 > thr)]))
const planEvery2 = () => { const m = new Map(); allKeys.forEach((k, i) => { if (i % 2 === 0) m.set(k, plansAll.get(k)) }); return m }

const SCEN = [['7bp', { fee: 0.0007 }], ['20bp', { fee: 0.002 }], ['realMidImpact', { costModel: cm }]]
const variants = [
  ['control_open_top10', { plans: plansAll, opts: { n: 10 } }],
  ['buffer_top15', { plans: plansAll, opts: { n: 10, buffer: 15 } }],
  ['buffer_top20', { plans: plansAll, opts: { n: 10, buffer: 20 } }],
  ['buffer_top30', { plans: plansAll, opts: { n: 10, buffer: 30 } }],
  ['n15', { plans: plansAll, opts: { n: 15 } }],
  ['n20', { plans: plansAll, opts: { n: 20 } }],
  ['minM1_gt0', { plans: planMinM1(0), opts: { n: 10 } }],
  ['minM1_gt0.002', { plans: planMinM1(0.002), opts: { n: 10 } }],
  ['lowturn_hold10_rebal10', { plans: planEvery2(), opts: { n: 10, hold: 10 } }],
  ['lowturn_hold10_buffer20', { plans: planEvery2(), opts: { n: 10, hold: 10, buffer: 20 } }],
]

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
function returnsOf(daily, capital = 1e6) { const r = []; for (let i = 0; i < daily.length; i++) { const p = i ? daily[i - 1][1] : 1; r.push(daily[i][1] / p - 1) } return r }
function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : null }
function bootDiff(ra, rb, { block = 5, B = 2000, seed = 20261229 } = {}) {
  const n = Math.min(ra.length, rb.length); if (n < 20) return null
  const d = Array.from({ length: n }, (_, i) => ra[i] - rb[i])
  const rnd = mulberry32(seed); const vals = []
  const nb = Math.floor(n / block)
  for (let b = 0; b < B; b++) {
    let s = 0, c = 0
    for (let k = 0; k < nb; k++) { const st = Math.floor(rnd() * (n - block + 1)); for (let t = 0; t < block; t++) { s += d[st + t]; c++ } }
    vals.push(s / c)
  }
  vals.sort((x, y) => x - y)
  return { meanDailyDiff: mean(d), ciLow: vals[Math.floor(B * 0.025)], ciHigh: vals[Math.floor(B * 0.975)], p: vals.filter(v => v <= 0).length / B }
}

const results = []
const dailyStore = {} // scenario|variant -> {dates, r}
for (const [scen, extra] of SCEN) {
  for (const [name, v] of variants) {
    const res = simulate(db, v.plans, { fee: 0.0007, hold: 5, capital: 1e6, n: 10, industry: 2, weight: 0.08, capBasis: 'signal', capPct: 0.01, mode: 'open', buffer: 0, gapLimit: 0.02, ...extra, ...v.opts })
    const s = res.stats
    results.push({ scenario: scen, variant: name, total: s.total, first: s.first, second: s.second, dd: s.dd, fees: s.fees, impact: s.impact, totalCost: s.totalCost, blocked: s.blocked, closed: s.closed, retained: s.retained, sideTurnover: s.sideTurnover, exposure: s.exposure, capTrim: s.capTrim, capBlocked: s.capBlocked, days: s.days })
    dailyStore[scen + '|' + name] = { daily: res.daily, qty: v.opts.n || 10, buffer: v.opts.buffer || 0 }
  }
}
// bootstrap vs control + BH q
const bootRows = [['成本情景', '变体', '全期日均差(bp)', '全期CI下限(bp)', '全期CI上限(bp)', '全期p(单侧)', '2025日均差(bp)', '2025CI下限', '2025CI上限', '2026日均差(bp)', '2026CI下限', '2026CI上限', 'BH q值(全期)', '控制组', '相对控制组累计差(pp)']]
const pvals = []
for (const [scen] of SCEN) {
  const ctrl = dailyStore[scen + '|control_open_top10']
  const cr = returnsOf(ctrl.daily)
  const cd = ctrl.daily.map(r => r[0])
  for (const [name] of variants) {
    if (name === 'control_open_top10') {
      bootRows.push([scen, name, 0, 0, 0, '', 0, 0, 0, 0, 0, 0, '', 'control', 0]); continue
    }
    const cur = dailyStore[scen + '|' + name]; const rr = returnsOf(cur.daily)
    const n = Math.min(rr.length, cr.length)
    const i25 = cd.findIndex(d => d >= '2025-01-01'), i26 = cd.findIndex(d => d >= '2026-01-01')
    const full = bootDiff(rr, cr), y25 = bootDiff(rr.slice(0, i26), cr.slice(0, i26)), y26 = bootDiff(rr.slice(i26), cr.slice(i26))
    const pair = { scen, name, p: full.p, full, y25, y26 }
    pvals.push(pair)
    const cumA = cur.daily.at(-1)?.[1] ?? 1, cumB = ctrl.daily.at(-1)?.[1] ?? 1
    bootRows.push([scen, name, round(full.meanDailyDiff * 1e4, 2), round(full.ciLow * 1e4, 2), round(full.ciHigh * 1e4, 2), round(full.p, 4), y25 ? round(y25.meanDailyDiff * 1e4, 2) : '', y25 ? round(y25.ciLow * 1e4, 2) : '', y25 ? round(y25.ciHigh * 1e4, 2) : '', y26 ? round(y26.meanDailyDiff * 1e4, 2) : '', y26 ? round(y26.ciLow * 1e4, 2) : '', y26 ? round(y26.ciHigh * 1e4, 2) : '', '', 'control_open_top10', round((cumA - cumB) * 100, 2)])
  }
}
// BH q within each scenario
for (const [scen] of SCEN) {
  const list = pvals.filter(x => x.scen === scen).sort((a, b) => a.p - b.p)
  const m = list.length; let prev = 1
  for (let i = m - 1; i >= 0; i--) { const q = Math.min(prev, list[i].p * m / (i + 1)); prev = q; list[i].q = q }
  for (const x of list) { const row = bootRows.find(r => r[0] === scen && r[1] === x.name); if (row) row[12] = round(x.q, 4) }
}
fs.writeFileSync(OUT + '4.2_策略规则bootstrap.csv', csv(bootRows))
const gridRows = [['成本情景', '变体', '累计', '2025', '2026段', '最大回撤', '费用', '冲击', '总成本', '受阻', '平仓', '续持', '双边成交额/本金', '平均仓位', '容量截断', '容量不足', '天数']]
for (const r of results) gridRows.push([r.scenario, r.variant, round(r.total), round(r.first), round(r.second), round(r.dd), round(r.fees, 2), round(r.impact, 2), round(r.totalCost, 2), r.blocked, r.closed, r.retained, round(r.sideTurnover, 2), round(r.exposure, 4), r.capTrim, r.capBlocked, r.days])
fs.writeFileSync(OUT + '4.2_策略规则对照.csv', csv(gridRows))

// ---------- I8 regime stratification + mix vs within ----------
// top10 M0 picks (sector cap 2, no gap/cap filter) close-to-close 5d returns, equal-weight market, CSI800 regimes.
const dts = db.index.map(x => x[0])
const idx = db.index
const picksByJ = new Map()
for (const k of allKeys) {
  const rows = plansAll.get(k); if (!rows) continue
  const picks = []; const sec = new Map()
  for (const r of rows) { if (picks.length >= 10) break; if ((sec.get(r.sector) || 0) >= 2) continue; sec.set(r.sector, (sec.get(r.sector) || 0) + 1); picks.push(r) }
  picksByJ.set(k, picks)
}
// market equal-weight return per period (all tradable non-ST)
function marketRet(j) {
  const d = dts[j], d5 = dts[j + 5]; if (!d || !d5) return null
  let sum = 0, n = 0
  for (const s of Object.values(db.stocks)) {
    if (s.listed > d || (s.out && s.out <= d)) continue
    const i = s.pos(d), i5 = s.pos(d5); if (i === undefined || i5 === undefined) continue
    const a = s.at(i), b = s.at(i5); if (!a || !b || a[7] === 1 || !(a[4] > 0) || !(b[4] > 0)) continue
    sum += b[4] / a[4] - 1; n++
  }
  return n ? sum / n : null
}
// CSI800 20d trend & vol at signal date
function regimeAt(j) {
  const t = idx[j][2], t20 = idx[j - 20]?.[2]; if (!t20) return null
  const trend = t / t20 - 1
  const rr = []; for (let k = j - 19; k <= j; k++) if (idx[k - 1] && idx[k]) rr.push(Math.log(idx[k][2] / idx[k - 1][2]))
  const m = mean(rr); const vol = Math.sqrt(rr.reduce((s, x) => s + (x - m) ** 2, 0) / (rr.length - 1))
  return { trend, vol }
}
const periods = []
for (const k of allKeys) {
  const d = dts[k]; if (!d || d < '2025-01-01' || d > '2026-12-08') continue
  if (k + 5 >= dts.length) continue
  const picks = picksByJ.get(k) || []; if (picks.length < 5) continue
  const d5 = dts[k + 5]
  const rr = picks.map(p => { const i5 = p.s.pos(d5); return i5 === undefined ? null : p.s.at(i5)[4] / p.close - 1 }).filter(x => x != null)
  const rp = mean(rr), rm = marketRet(k), rg = regimeAt(k)
  if (rp == null || rm == null || !rg) continue
  periods.push({ date: d, year: d < '2026' ? '2025' : '2026', rp, rm, excess: rp - rm, trend: rg.trend, vol: rg.vol })
}
function terciles(arr, key) { const v = arr.map(x => x[key]).sort((a, b) => a - b); return [v[Math.floor(v.length / 3)], v[Math.floor(v.length * 2 / 3)]] }
const outReg = [['维度', '分层', '2025信号期数', '2026信号期数', '2025组合收益均值', '2026组合收益均值', '2025超额均值', '2026超额均值', '2025市场均值', '2026市场均值']]
const mixRows = []
for (const dim of ['trend', 'vol']) {
  const [lo, hi] = terciles(periods, dim)
  const layer = p => p[dim] < lo ? '低' : p[dim] < hi ? '中' : '高'
  for (const L of ['低', '中', '高']) {
    const a = periods.filter(p => p.year === '2025' && layer(p) === L), b = periods.filter(p => p.year === '2026' && layer(p) === L)
    outReg.push([dim === 'trend' ? '指数20日趋势' : '指数20日波动', L, a.length, b.length, round(mean(a.map(p => p.rp))), round(mean(b.map(p => p.rp))), round(mean(a.map(p => p.excess))), round(mean(b.map(p => p.excess))), round(mean(a.map(p => p.rm))), round(mean(b.map(p => p.rm)))])
  }
  // overall means
  const a = periods.filter(p => p.year === '2025'), b = periods.filter(p => p.year === '2026')
  const r25 = mean(a.map(p => p.excess)), r26 = mean(b.map(p => p.excess))
  let mix = 0, within = 0
  for (const L of ['低', '中', '高']) {
    const A = a.filter(p => layer(p) === L), B = b.filter(p => layer(p) === L)
    const w25 = A.length / a.length, w26 = B.length / b.length
    const rA = mean(A.map(p => p.excess)) ?? 0, rB = mean(B.map(p => p.excess)) ?? 0
    mix += (w26 - w25) * rA; within += w26 * (rB - rA)
  }
  mixRows.push([dim === 'trend' ? '指数20日趋势' : '指数20日波动', a.length, b.length, round(r25), round(r26), round(r26 - r25), round(mix), round(within), round(r26 - r25 - mix - within)])
}
fs.writeFileSync(OUT + '4.2_状态分层.csv', csv(outReg))
fs.writeFileSync(OUT + '4.2_状态混合效应.csv', csv([['维度', '2025期数', '2026期数', '2025超额均值', '2026超额均值', '变化', '状态构成效应(权重变化)', '状态内收益效应', '残差'], ...mixRows]))
const best = results.filter(r => r.scenario === '7bp').map(r => ({ v: r.variant, total: +r.total.toFixed(4), y25: +r.first.toFixed(4), y26: +r.second.toFixed(4), dd: +r.dd.toFixed(4), blocked: r.blocked }))
console.log('rule_grid done', JSON.stringify({ variants: variants.length, scenarios: SCEN.length, periods: periods.length, best7bp: best }))
console.log('mix', JSON.stringify(mixRows))
