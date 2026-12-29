// Phase-2 I6 (part 2): simulate LightGBM / CatBoost / M0 with the EXACT same base pool, selection rules,
// costs and dates as the rule-grid control (open mode, top10, hold5, industry<=2, 8% weight, 1% cap, gap 2%).
// READ-ONLY on project data; writes only research_phase2/results/.
import fs from 'node:fs'
import { read, folder } from '../../sources.mjs'
import { history42 } from '../../history42.mjs'
import { buildBase, simulate, ORDER } from '../../sim42.mjs'

const ROOT = folder + '../'
const OUT = ROOT + 'research_phase2/results/'
const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const round = (x, n = 6) => x == null || !Number.isFinite(x) ? '' : +x.toFixed(n)
const db = history42()
const scores = read('scores42_5')
const base = buildBase(db, scores)
const cost = read('cost42', null)
const cm = cost?.costModels?.realMidImpact?.costModel

// load predictions
const lines = fs.readFileSync(OUT + 'gbdt_predictions.csv', 'utf8').trim().split(/\r?\n/)
const head = lines[0].split(',')
const idx = Object.fromEntries(head.map((h, i) => [h, i]))
const pred = new Map() // date -> Map(code -> {lgb, cat, m0})
for (let i = 1; i < lines.length; i++) {
  const a = lines[i].split(',')
  const date = a[idx.date], code = a[idx.code]
  if (!pred.has(date)) pred.set(date, new Map())
  pred.get(date).set(code, { lgb: +a[idx.pred_lgb], cat: +a[idx.pred_cat], m0: +a[idx.pred_m0], m1: +a[idx.pred_m1] })
}
// build plans per signal date j (only dates that have predictions & base rows)
const plans = { lgb: new Map(), cat: new Map(), m0: new Map(), m1: new Map() }
for (const [j, rows] of base) {
  const d = db.index[j]?.[0]; if (!d) continue
  const pm = pred.get(d); if (!pm) continue
  const mapped = []
  for (const r of rows) { const p = pm.get(r.code); if (p) mapped.push({ ...r, pLgb: p.lgb, pCat: p.cat, pM0: p.m0, pM1: p.m1 }) }
  if (mapped.length < 50) continue
  for (const [key, field] of [['lgb', 'pLgb'], ['cat', 'pCat'], ['m0', 'pM0'], ['m1', 'pM1']]) {
    plans[key].set(j, mapped.map(r => ({ ...r, score: r[field] })).filter(r => Number.isFinite(r.score)).sort(ORDER))
  }
}
const SCEN = [['7bp', { fee: 0.0007 }], ['20bp', { fee: 0.002 }], ['realMidImpact', { costModel: cm }]]
const outRows = [['模型', '成本情景', '累计', '2025', '2026段', '最大回撤', '费用', '冲击', '总成本', '受阻', '平仓', '双边成交额/本金', '平均仓位', '天数']]
const store = {}
for (const [model, name] of [['m0', 'M0(基线)'], ['lgb', 'LightGBM'], ['cat', 'CatBoost'], ['m1', 'M1(参考)']]) {
  for (const [scen, extra] of SCEN) {
    const res = simulate(db, plans[model], { hold: 5, capital: 1e6, n: 10, industry: 2, weight: 0.08, capBasis: 'signal', capPct: 0.01, mode: 'open', buffer: 0, gapLimit: 0.02, ...extra })
    const s = res.stats
    outRows.push([name, scen, round(s.total), round(s.first), round(s.second), round(s.dd), round(s.fees, 2), round(s.impact, 2), round(s.totalCost, 2), s.blocked, s.closed, round(s.sideTurnover, 2), round(s.exposure, 4), s.days])
    store[model + '|' + scen] = res.daily
  }
}
fs.writeFileSync(OUT + '4.2_GBDT组合.csv', csv(outRows))

// paired 5-day block bootstrap of daily returns vs M0 (7bp / 20bp / realMidImpact)
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
function rets(daily) { return daily.map((r, i) => r[1] / (i ? daily[i - 1][1] : 1) - 1) }
function boot(ra, rb, B = 2000, block = 5, seed = 20261229) {
  const n = Math.min(ra.length, rb.length); const d = Array.from({ length: n }, (_, i) => ra[i] - rb[i]); const rnd = mulberry32(seed); const vals = []; const nb = Math.floor(n / block)
  for (let b = 0; b < B; b++) { let s = 0, c = 0; for (let k = 0; k < nb; k++) { const st = Math.floor(rnd() * (n - block + 1)); for (let t = 0; t < block; t++) { s += d[st + t]; c++ } } vals.push(s / c) }
  vals.sort((x, y) => x - y)
  return { mean: d.reduce((s, x) => s + x, 0) / n, lo: vals[Math.floor(B * 0.025)], hi: vals[Math.floor(B * 0.975)], p: vals.filter(v => v <= 0).length / B }
}
const bRows = [['成本情景', '对比', '全期日均差(bp)', 'CI下限(bp)', 'CI上限(bp)', 'p(单侧)', '相对M0累计差(pp)']]
for (const [scen] of SCEN) {
  const ctrl = store['m0|' + scen], cr = rets(ctrl), ctrlCum = ctrl.at(-1)[1]
  for (const [model, name] of [['lgb', 'LightGBM'], ['cat', 'CatBoost'], ['m1', 'M1']]) {
    const cur = store[model + '|' + scen]; const r = boot(rets(cur), cr)
    bRows.push([scen, name + ' - M0', round(r.mean * 1e4, 2), round(r.lo * 1e4, 2), round(r.hi * 1e4, 2), round(r.p, 4), round((cur.at(-1)[1] - ctrlCum) * 100, 2)])
  }
}
fs.writeFileSync(OUT + '4.2_GBDT组合bootstrap.csv', csv(bRows))
console.log('simulate_gbdt done', outRows.filter(r => r[1] === '7bp').map(r => r[0] + ':' + r[2] + ' 2025 ' + r[3] + ' 2026 ' + r[4] + ' dd ' + r[5]).join(' | '))
