// 4.2 resampling controls, frozen window (E0 4.1 reproduction):
//  A) tie-order shuffle 200 seeds (same rule as 4.1 lab41): score desc, random lot among equal scores, 7bp close mode.
//  B) same-industry / same-amount matched control 200 trials (same rule as 4.1 match41) using E0 frozen 7bp trades.
// Reads frozen scores42_5 + 4.2逐笔执行.csv; writes 4.2同分打乱.csv, 4.2同行业等金额对照.csv, data/resample42.gz.
import fs from 'node:fs'
import { history42 } from './history42.mjs'
import { read, save, folder } from './sources.mjs'
import { buildBase, simulate, ORDER } from './sim42.mjs'

const ROOT = folder + '../'
const FROZEN_END = '2026-12-10'
const frozen = history42({ end: FROZEN_END })
const dates = frozen.index.map(x => x[0])
const scores5 = read('scores42_5')
const pool = buildBase(frozen, scores5)
const lastJ = dates.indexOf('2026-12-03')
const csvRows = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const write = (name, rows) => fs.writeFileSync(ROOT + name + '.csv', csvRows(rows))
const quant = (arr, qs) => { const a = arr.slice().sort((x, y) => x - y); return qs.map(q => a[Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))))]) }
const mean = a => a.reduce((x, y) => x + y, 0) / a.length
const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2 }

// ---------------- A. tie-order shuffle 200 ----------------
const basePlans = new Map()
for (const [j, arr] of pool) if (j <= lastJ) basePlans.set(j, arr.filter(x => x.m0 >= 0.51).sort(ORDER))
// 4.0 code-order plan (prob desc, then code asc) for comparison with 4.1's overlap statistic
const code40Plans = new Map()
for (const [j, arr] of pool) if (j <= lastJ) code40Plans.set(j, arr.filter(x => x.m0 >= 0.51).sort((a, b) => b.m0 - a.m0 || a.code.localeCompare(b.code)))
const head10 = list => {
  const seen = new Map(), head = []
  for (const r of list) {
    const k = seen.get(r.sector) || 0
    if (k >= 2) continue
    seen.set(r.sector, k + 1); head.push(r)
    if (head.length === 10) break
  }
  return head
}
const overlap = (a, b) => {
  let n = 0, t = 0
  for (const [j, rows] of a) {
    const codes = new Set(head10(b.get(j) || []).map(r => r.code))
    for (const r of head10(rows)) { n++; t += +codes.has(r.code) }
  }
  return n ? t / n : 0
}
let seed = 20261228
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
const small = new Map([...basePlans].map(([j, a]) => [j, a.slice()]))
const ties = []
for (let n = 0; n < 200; n++) {
  const startSeed = seed
  for (const a of small.values()) for (const x of a) x.lot = random()
  const plans = new Map([...small].map(([j, a]) => [j, a.slice().sort((x, y) => y.m0 - x.m0 || x.lot - y.lot)]))
  const r = simulate(frozen, plans, { fee: 0.0007, hold: 5, mode: 'close' })
  ties.push({ seed: startSeed, overlap: overlap(basePlans, plans), overlap40: overlap(code40Plans, plans), ...r.stats })
}
const fields = ['name', 'bp', 'total', 'first', 'second', 'dd', 'dd25', 'dd26', 'closed', 'retained', 'notional', 'sideTurnover', 'fees', 'blocked', 'exposure', 'flat']
write('4.2同分打乱', [['初始种子', '与4.1基准重合率', '与4.0代码序重合率', ...fields.slice(2)], ...ties.map(r => [r.seed, r.overlap, r.overlap40, ...fields.slice(2).map(k => r[k])])])
const ref41 = read('lab41', null)
const ref41tie = ref41 ? ref41.distribution : null
const lab42ref = read('lab42', null)
const base41second = lab42ref?.e0?.frozen?.second
const code40second = ref41?.output?.find(x => x.name === '4.0 代码序')?.second ?? null
const tieSummary = {
  n: ties.length,
  overlapMean: mean(ties.map(x => x.overlap)),
  overlap40Mean: mean(ties.map(x => x.overlap40)),
  total: { mean: mean(ties.map(x => x.total)), median: median(ties.map(x => x.total)), p5: quant(ties.map(x => x.total), [.05])[0], p95: quant(ties.map(x => x.total), [.95])[0] },
  second: { mean: mean(ties.map(x => x.second)), median: median(ties.map(x => x.second)), p5: quant(ties.map(x => x.second), [.05])[0], p95: quant(ties.map(x => x.second), [.95])[0], sharePositive: ties.filter(x => x.second > 0).length / ties.length },
  dd: { median: median(ties.map(x => x.dd)), p5: quant(ties.map(x => x.dd), [.05])[0], p95: quant(ties.map(x => x.dd), [.95])[0] },
  shareLEbase41: base41second != null ? ties.filter(x => x.second <= base41second).length / ties.length : null,
  shareLEcode40: code40second != null ? ties.filter(x => x.second <= code40second).length / ties.length : null,
  ref41: ref41tie,
}
console.log('tie shuffle', JSON.stringify({ overlap41: tieSummary.overlapMean, overlap40: tieSummary.overlap40Mean, totalMean: tieSummary.total.mean, totalMedian: tieSummary.total.median, totalP5: tieSummary.total.p5, totalP95: tieSummary.total.p95, secondMean: tieSummary.second.mean, secondMedian: tieSummary.second.median, secondPos: tieSummary.second.sharePositive, shareLEbase41: tieSummary.shareLEbase41, shareLEcode40: tieSummary.shareLEcode40, ddMedian: tieSummary.dd.median }))

// ---------------- B. same-industry / same-amount matched control 200 ----------------
// Parse E0 frozen 7bp trace written by lab42.mjs.
const traceFile = ROOT + '4.2逐笔执行.csv'
if (!fs.existsSync(traceFile)) throw Error('缺少 4.2逐笔执行.csv，请先运行 lab42.mjs')
const TAG = 'E0 4.1复现-7bp-7'
const lines = fs.readFileSync(traceFile, 'utf8').replace(/^\ufeff/, '').trim().split(/\r?\n/).slice(1)
const trades = lines.map(l => l.split(',').map(s => s.replace(/^"|"$/g, ''))).filter(r => r[0] === TAG)
const buys = trades.filter(r => r[2] === '买入').map(r => ({ date: r[1], code: r[3], value: +r[4], cost: +r[5], signal: r[6] }))
const sellAt = new Map(trades.filter(r => r[2] === '卖出').map(r => [r[3] + '|' + r[6], r[1]]))
const actualByJ = new Map()
for (const b of buys) {
  const j = dates.indexOf(b.signal)
  if (j < 0) continue
  if (!actualByJ.has(j)) actualByJ.set(j, [])
  actualByJ.get(j).push(b)
}
const LIMIT = (s, st, d) => s.venue === 'BJ' ? 0.30 : /^(68|30)/.test(s.code) ? 0.20 : st === 1 && d < '2026-07-06' ? 0.05 : 0.10
const groups = []
for (const [j, orders] of [...actualByJ].sort((a, b) => a[0] - b[0])) {
  const date = dates[j], entry = dates[j + 1], exit = dates[j + 5]
  if (!entry || !exit) continue
  const actual = new Set(orders.map(o => o.code))
  const all = pool.get(j) || []
  const poolJ = new Map()
  for (const r of all) {
    const s = r.s, b = s.at(s.pos(entry))
    if (!b || b[7] === 1 || Math.abs(b[3] / r.close - 1) > 0.02) continue
    poolJ.set(r.code, { s, sector: r.sector, amt: r.amount, open: b[1], entry: b[3], code: r.code })
  }
  const outcome = x => {
    const i = x.s.pos(exit), bar = x.s.at(i)
    if (!bar || !i) return null
    if (bar[4] / x.s.at(i - 1)[4] - 1 <= -LIMIT(x.s, bar[7], exit) + 0.001) return null
    return bar[4] / x.entry - 1
  }
  const group = []
  for (const o of orders) {
    const a = poolJ.get(o.code)
    if (!a || sellAt.get(o.code + '|' + o.signal) !== exit || outcome(a) == null) continue
    const choices = [...poolJ.values()].filter(x => !actual.has(x.code) && x.sector === a.sector && x.amt >= o.value * 100 && x.open * (x.code.startsWith('68') ? 200 : 100) <= o.value && Math.abs(Math.log(x.amt / a.amt)) <= Math.log(2))
    group.push({ value: o.value, code: o.code, ret: outcome(a), choices: choices.map(x => ({ code: x.code, ret: outcome(x) })) })
  }
  groups.push({ date, group })
}
let state = 20261229
const rand = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296 }
const detailed = []
for (let trial = 1; trial <= 200; trial++) {
  const tseed = state, segments = { 2025: [], 2026: [] }
  for (const { date, group } of groups) {
    const used = new Set()
    for (const r of group) {
      const options = r.choices.filter(x => !used.has(x.code))
      if (!options.length) continue
      const x = options[Math.floor(rand() * options.length)]
      used.add(x.code)
      if (x.ret == null) continue
      segments[date.slice(0, 4)].push([r.value, r.ret, x.ret])
    }
  }
  for (const [year, pairs] of Object.entries(segments)) {
    const amount = pairs.reduce((s, x) => s + x[0], 0)
    const m = k => pairs.reduce((s, x) => s + x[0] * x[k], 0) / amount
    detailed.push({ trial, seed: tseed, year, matched: pairs.length, total: buys.filter(r => r.date.startsWith(year)).length, amount, actual: m(1), control: m(2), diff: m(1) - m(2) })
  }
}
write('4.2同行业等金额对照', [['轮次', '种子', '年份', '配对数', '实际买入数', '配对投入金额', '实际五日加权毛收益', '对照五日加权毛收益', '差额'], ...detailed.map(r => [r.trial, r.seed, r.year, r.matched, r.total, r.amount, r.actual, r.control, r.diff])])
const out = {}
for (const year of ['2025', '2026']) {
  const a = detailed.filter(x => x.year === year)
  const q = key => [9, 99, 189].map(i => a.map(x => x[key]).sort((x, y) => x - y)[i])
  const dq = quant(a.map(x => x.diff), [.05, .5, .95])
  out[year] = {
    total: a[0].total, count: q('matched'), diffQ: dq, diffMean: mean(a.map(x => x.diff)),
    actualMean: mean(a.map(x => x.actual)), controlMean: mean(a.map(x => x.control)),
    sharePositive: a.filter(x => x.diff > 0).length / a.length,
    ref41: read('match41', null)?.[year] ?? null,
  }
}
console.log('match control', JSON.stringify(out))
save('resample42', { generated: new Date().toISOString(), tie: tieSummary, match: out, tieRows: ties.length, matchRows: detailed.length })
