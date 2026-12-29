// 4.2 validation: model-level RankIC/AUC/Brier/calibration/decile/top-10 gross-net,
// day-block bootstrap (4 main, 2/6 sensitivity, 10,000 reps, seed 42), market-regime layers
// (thresholds fitted ONLY on 2019-2023 training signal dates), replacement-threshold check.
// Reads: data/scores42_5.gz, scores42_10.gz, lab42.gz, 4.2逐笔执行.csv (written by run42/lab42).
import fs from 'node:fs'
import { buildPanel } from './panel42.mjs'
import { read, save, folder } from './sources.mjs'
import { spearman, aucPairs } from './model42.mjs'
import { boot, lcg, meanOf, sdOf } from './stats42.mjs'

const ROOT = folder + '../'
const panel = buildPanel()
const { db, dates, ss, ids, r5, r10, y5, y10, elig, groups } = panel
const scores = { 5: read('scores42_5'), 10: read('scores42_10') }
const lab = read('lab42')
if (!lab) throw Error('缺少 data/lab42.gz，请先运行 lab42.mjs')
const MODELS = ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2']
const MIDX = { M0: 1, M1: 2, M1IND: 3, M1RIDGE: 4, M2: 5 }
const csvRows = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const write = (name, rows) => fs.writeFileSync(ROOT + name + '.csv', csvRows(rows))
const rnd6 = x => x == null || !Number.isFinite(x) ? '' : +x.toFixed(6)
const rnd4 = x => x == null || !Number.isFinite(x) ? '' : +x.toFixed(4)

// ---------- trace parsing (4.2逐笔执行.csv) ----------
const traceFile = ROOT + '4.2逐笔执行.csv'
const traceLines = fs.readFileSync(traceFile, 'utf8').replace(/^\ufeff/, '').trim().split(/\r?\n/).slice(1)
const byTag = new Map()
for (const l of traceLines) {
  const r = l.split(',').map(s => s.replace(/^"|"$/g, ''))
  if (!byTag.has(r[0])) byTag.set(r[0], [])
  byTag.get(r[0]).push(r)
}
function tradeStats(tag) {
  const rows = byTag.get(tag) || []
  const buys = new Map(), sells = new Map()
  for (const r of rows) {
    const key = r[3] + '|' + r[6]
    if (r[2] === '买入') buys.set(key, { value: +r[4], cost: +r[5], date: r[1], signal: r[6] })
    else if (r[2] === '卖出' || r[2] === '退出归零') sells.set(key, { value: +r[4], cost: +r[5], date: r[1] })
  }
  const byDate = new Map()
  let trades = 0, sumV = 0, sumG = 0, sumN = 0, wins = 0
  for (const [key, b] of buys) {
    const s = sells.get(key); if (!s) continue
    trades++
    const gross = b.value > 0 ? s.value / b.value - 1 : 0
    const net = (s.value - s.cost) / (b.value + b.cost) - 1
    sumV += b.value; sumG += b.value * gross; sumN += b.value * net; wins += +(net > 0)
    const d = byDate.get(b.signal) || { v: 0, g: 0, n: 0, c: 0, w: 0 }
    d.v += b.value; d.g += b.value * gross; d.n += b.value * net; d.c++; d.w += +(net > 0); byDate.set(b.signal, d)
  }
  const datesSorted = [...byDate.keys()].sort()
  let chain = 1, peak = 1, dd = 0
  for (const d of datesSorted) {
    const x = byDate.get(d), ret = x.v ? x.n / x.v : 0
    chain *= 1 + ret; peak = Math.max(peak, chain); dd = Math.min(dd, chain / peak - 1)
  }
  return { tag, trades, gross: sumV ? sumG / sumV : null, net: sumV ? sumN / sumV : null, win: trades ? wins / trades : null, byDate, chainTotal: chain - 1, chainDD: dd }
}
const tradeYear = (stats, year) => {
  let v = 0, g = 0, n = 0, c = 0, w = 0
  for (const [d, x] of stats.byDate) if (year === 'all' || d.startsWith(year)) { v += x.v; g += x.g; n += x.n; c += x.c; w += x.w }
  return { trades: c, gross: v ? g / v : null, net: v ? n / v : null, win: c ? w / c : null }
}
const netSeries = (stats, dateList) => dateList.map(d => { const x = stats.byDate.get(d); return x && x.v ? x.n / x.v : 0 })
const windowSeries = (name, h, dateList) => {
  const daily = lab.dailies[name]; if (!daily) throw Error('缺少日度净值序列 ' + name)
  const nav = new Map(daily.map(r => [r[0], r[1]]))
  const idx = new Map(dates.map((d, i) => [d, i]))
  const firstDaily = daily[0]?.[0]
  return dateList.map(d => {
    const j = idx.get(d), e = dates[j + h]
    // nav on the signal day: before the first recorded day the account is still all cash (=1.0)
    const a = nav.get(d) ?? (firstDaily && d < firstDaily ? 1 : undefined), b = nav.get(e)
    return a != null && b != null ? b / a - 1 : 0
  })
}
const dailiesKeys = Object.keys(lab.dailies || {})
const hasKey = k => dailiesKeys.includes(k)

// ---------- dates ----------
const datesOf = h => scores[h].rows.map(([j]) => j).sort((a, b) => a - b)
const testJ = { 5: datesOf(5), 10: datesOf(10) }
const commonJ = testJ[5].filter(j => testJ[10].includes(j))
const commonDates = commonJ.map(j => dates[j])
console.log('test signal dates h5', testJ[5].length, 'h10', testJ[10].length, 'common', commonJ.length)

// ============ 1. model-level validation ============
function dirSummary(pairs, byDate) {
  const n = pairs.length; if (!n) return null
  let up = 0, correct = 0, loss = 0, high = 0, hitN = 0
  for (const [s, y] of pairs) { up += y; correct += +(Number(s >= 0.5) === y); loss += (s - y) ** 2; if (s >= 0.51) { high++; hitN += y } }
  const rate = up / n
  const daily = []
  for (const list of byDate.values()) if (list.length >= 30) { const a = aucPairs(list); if (a != null) daily.push(a) }
  return { n, rate, majority: Math.max(rate, 1 - rate), accuracy: correct / n, brier: loss / n, aucAgg: aucPairs(pairs), dailyAUC: daily.length ? meanOf(daily) : null, high, hit: high ? hitN / high : null }
}
function calTable(rows, xKey, yKey, extra) {
  const sorted = rows.slice().sort((a, b) => a[xKey] - b[xKey])
  const out = []
  for (let b = 0; b < 10; b++) {
    const seg = sorted.slice(Math.floor(b * sorted.length / 10), Math.floor((b + 1) * sorted.length / 10))
    if (!seg.length) continue
    const o = { bin: b + 1, n: seg.length, xMean: meanOf(seg.map(r => r[xKey])), upRate: meanOf(seg.map(r => r[yKey])) }
    if (extra) o.realMean = meanOf(seg.map(r => r.real))
    out.push(o)
  }
  return out
}
const modelSummary = {} // [h][model][year] = {...}
const dirTables = {}
for (const h of [5, 10]) {
  const R = h === 5 ? r5 : r10, Y = h === 5 ? y5 : y10
  const rowsByJ = new Map(scores[h].rows.map(([j, rows]) => [j, new Map(rows.map(r => [r[0], r]))]))
  const jSet = new Set(testJ[h])
  const ic = Object.fromEntries(MODELS.map(m => [m, { trad: new Map(), all: new Map(), dec: new Map() }]))
  const dirM0 = { pairs: [], byDate: new Map(), byYear: { 2025: [], 2026: [] } }
  const dirM2 = { pairs: [], byDate: new Map(), byYear: { 2025: [], 2026: [] } }
  const expM2 = [] // [gross, real, y]
  for (const g of groups) {
    if (!jSet.has(g.j)) continue
    const sm = rowsByJ.get(g.j); if (!sm) continue
    const d = dates[g.j], yr = d.slice(0, 4)
    const acc = Object.fromEntries(MODELS.map(m => [m, { t: [], a: [] }]))
    const p0 = [], p2 = []
    for (const i of g.rows) {
      const rv = R[i]; if (!Number.isFinite(rv)) continue
      const row = sm.get(ss[ids[i]].code); if (!row) continue
      for (const m of MODELS) {
        const s = row[MIDX[m]]; if (!Number.isFinite(s)) continue
        acc[m].a.push([s, rv])
        if (elig[i]) acc[m].t.push([s, rv])
      }
      if (Y[i] >= 0) {
        const m0 = row[1], p = row[6], gr = row[5]
        if (Number.isFinite(m0)) { dirM0.pairs.push([m0, Y[i]]); dirM0.byYear[yr].push([m0, Y[i]]); p0.push([m0, Y[i]]) }
        if (Number.isFinite(p)) { dirM2.pairs.push([p, Y[i]]); dirM2.byYear[yr].push([p, Y[i]]); p2.push([p, Y[i]]) }
        if (Number.isFinite(gr) && Number.isFinite(rv)) expM2.push({ x: gr, real: rv, y: Y[i] })
      }
    }
    dirM0.byDate.set(d, p0); dirM2.byDate.set(d, p2)
    for (const m of MODELS) {
      ic[m].trad.set(d, acc[m].t.length >= 30 ? spearman(acc[m].t) : null)
      ic[m].all.set(d, acc[m].a.length >= 30 ? spearman(acc[m].a) : null)
      let dec = null
      if (acc[m].t.length >= 30) {
        const z = acc[m].t.slice().sort((a, b) => b[0] - a[0]), k = Math.max(1, Math.floor(z.length * 0.1))
        dec = meanOf(z.slice(0, k).map(x => x[1])) - meanOf(z.slice(-k).map(x => x[1]))
      }
      ic[m].dec.set(d, dec)
    }
  }
  modelSummary[h] = {}
  for (const m of MODELS) {
    modelSummary[h][m] = {}
    for (const year of ['2025', '2026', 'all']) {
      const ds = commonDates.filter(d => year === 'all' || d.startsWith(year))
      const vals = k => ds.map(d => ic[m][k].get(d)).filter(Number.isFinite)
      const tr = vals('trad'), al = vals('all'), de = vals('dec')
      modelSummary[h][m][year] = {
        days: tr.length,
        rankIC_trad: { mean: meanOf(tr), sd: sdOf(tr), pos: tr.length ? tr.filter(x => x > 0).length / tr.length : null },
        rankIC_all: { mean: meanOf(al), sd: sdOf(al), pos: al.length ? al.filter(x => x > 0).length / al.length : null },
        decileSpread: meanOf(de),
      }
    }
  }
  const dsByYear = year => commonDates.filter(d => year === 'all' || d.startsWith(year))
  const d0 = dirSummary(dirM0.pairs, dirM0.byDate), d2 = dirSummary(dirM2.pairs, dirM2.byDate)
  modelSummary[h].M0.direction = { all: d0, 2025: dirSummary(dirM0.byYear[2025], new Map([...dirM0.byDate].filter(([d]) => d.startsWith('2025')))), 2026: dirSummary(dirM0.byYear[2026], new Map([...dirM0.byDate].filter(([d]) => d.startsWith('2026')))) }
  modelSummary[h].M2.direction = { all: d2, 2025: dirSummary(dirM2.byYear[2025], new Map([...dirM2.byDate].filter(([d]) => d.startsWith('2025')))), 2026: dirSummary(dirM2.byYear[2026], new Map([...dirM2.byDate].filter(([d]) => d.startsWith('2026')))) }
  // M2 p calibration: Brier & hit per year (test rows only)
  modelSummary[h].M2.pCalibration = {}
  for (const year of ['2025', '2026', 'all']) {
    const rows = [...dirM2.byDate].filter(([d]) => year === 'all' || d.startsWith(year)).flatMap(([, v]) => v)
    const n = rows.length
    modelSummary[h].M2.pCalibration[year] = {
      n, brierCal: meanOf(rows.map(([p, y]) => (p - y) ** 2)), brierRaw: modelSummary[h].M0.direction[year === 'all' ? 'all' : year]?.brier,
      hitCal: meanOf(rows.map(([p, y]) => +(+(p >= 0.5) === y))), rate: meanOf(rows.map(([, y]) => y)),
    }
  }
  dirTables[h] = {
    M0: { all: calTable(dirM0.pairs.map(([s, y]) => ({ x: s, y })), 'x', 'y'), 2025: calTable(dirM0.byYear[2025].map(([s, y]) => ({ x: s, y })), 'x', 'y'), 2026: calTable(dirM0.byYear[2026].map(([s, y]) => ({ x: s, y })), 'x', 'y') },
    M2p: { all: calTable(dirM2.pairs.map(([s, y]) => ({ x: s, y })), 'x', 'y'), 2025: calTable(dirM2.byYear[2025].map(([s, y]) => ({ x: s, y })), 'x', 'y'), 2026: calTable(dirM2.byYear[2026].map(([s, y]) => ({ x: s, y })), 'x', 'y') },
    M2expected: calTable(expM2, 'x', 'y', true),
  }
  console.log('h', h, 'M0 RankIC trad all', rnd4(modelSummary[h].M0.all.rankIC_trad.mean), 'AUC', rnd4(d0.aucAgg))
}

// 4.2验证汇总.csv: model metrics + top-10 gross/net from full-coverage E1 traces
const summaryRows = [['持有期', '模型', '年份', '信号日数', 'RankIC(可交易)', 'RankIC波动', 'RankIC正占比', 'RankIC(全样本)', '前十分位价差', '成交笔数', '前10加权毛收益', '前10加权净收益(7bp)', '胜率', 'AUC(合并)', '日均AUC', '准确率', '多数类基线', 'Brier', '高分组上涨率', '校准Brier', '校准命中']]
const tradeFull = {}
for (const h of [5, 10]) {
  for (const m of MODELS) {
    const st = tradeStats(`E1full h${h} ${m}-7bp-7`)
    tradeFull[`${h}_${m}`] = st
    for (const year of ['2025', '2026', 'all']) {
      const r = modelSummary[h][m][year], t = tradeYear(st, year)
      const dir = m === 'M0' || m === 'M2' ? modelSummary[h][m].direction[year === 'all' ? 'all' : year] : null
      summaryRows.push([
        h, m, year, r.days, rnd4(r.rankIC_trad.mean), rnd4(r.rankIC_trad.sd), rnd4(r.rankIC_trad.pos), rnd4(r.rankIC_all.mean), rnd4(r.decileSpread),
        t.trades, rnd4(t.gross), rnd4(t.net), rnd4(t.win),
        dir ? rnd4(dir.aucAgg) : '', dir ? rnd4(dir.dailyAUC) : '', dir ? rnd4(dir.accuracy) : '', dir ? rnd4(dir.majority) : '', dir ? rnd4(dir.brier) : '', dir ? rnd4(dir.hit) : '',
        m === 'M2' ? rnd4(modelSummary[h].M2.pCalibration[year].brierCal) : '', m === 'M2' ? rnd4(modelSummary[h].M2.pCalibration[year].hitCal) : '',
      ])
    }
  }
}
write('4.2验证汇总', summaryRows)

// ============ 2. bootstrap ============
// per-date series builders
function buildICSeries() {
  // recompute from stored per-date maps? modelSummary did not keep them; rebuild compactly from scores.
  const out = { 5: {}, 10: {} }
  for (const h of [5, 10]) {
    const R = h === 5 ? r5 : r10
    const rowsByJ = new Map(scores[h].rows.map(([j, rows]) => [j, new Map(rows.map(r => [r[0], r]))]))
    const jSet = new Set(testJ[h])
    const mapsT = Object.fromEntries(MODELS.map(m => [m, new Map()]))
    const mapsA = Object.fromEntries(MODELS.map(m => [m, new Map()]))
    const mapsD = Object.fromEntries(MODELS.map(m => [m, new Map()]))
    for (const g of groups) {
      if (!jSet.has(g.j)) continue
      const sm = rowsByJ.get(g.j); if (!sm) continue
      const acc = Object.fromEntries(MODELS.map(m => [m, { t: [], a: [] }]))
      for (const i of g.rows) {
        const rv = R[i]; if (!Number.isFinite(rv)) continue
        const row = sm.get(ss[ids[i]].code); if (!row) continue
        for (const m of MODELS) { const s = row[MIDX[m]]; if (!Number.isFinite(s)) continue; acc[m].a.push([s, rv]); if (elig[i]) acc[m].t.push([s, rv]) }
      }
      for (const m of MODELS) {
        mapsT[m].set(dates[g.j], acc[m].t.length >= 30 ? spearman(acc[m].t) : null)
        mapsA[m].set(dates[g.j], acc[m].a.length >= 30 ? spearman(acc[m].a) : null)
        let dec = null
        if (acc[m].t.length >= 30) {
          const z = acc[m].t.slice().sort((a, b) => b[0] - a[0]), k = Math.max(1, Math.floor(z.length * 0.1))
          dec = meanOf(z.slice(0, k).map(x => x[1])) - meanOf(z.slice(-k).map(x => x[1]))
        }
        mapsD[m].set(dates[g.j], dec)
      }
    }
    out[h] = { trad: mapsT, all: mapsA, dec: mapsD }
  }
  return out
}
const IC = buildICSeries()
const bootRows = [['类别', '持有期', '模型A', '模型B', '年份', '统计量', '块长', '样本数', '均值A', '均值B', '差', 'CI下界', 'CI上界', '差≤0占比']]
const bootRes = {}
const BLOCKS = [4, 2, 6]
const YEARS = ['all', '2025', '2026']
function pushBoot(kind, h, A, B, year, label, r, block) {
  bootRows.push([kind, h, A, B, year, label, block, r.n, rnd6(r.meanA), rnd6(r.meanB ?? ''), rnd6(r.diff ?? ''), rnd6(r.ciLow), rnd6(r.ciHigh), rnd4(r.pLE0)])
}
// 2a. RankIC series (tradable)
for (const block of BLOCKS) for (const h of [5, 10]) for (const year of YEARS) {
  const ds = commonDates.filter(d => year === 'all' || d.startsWith(year))
  const series = Object.fromEntries(MODELS.map(m => [m, ds.map(d => { const v = IC[h].trad[m].get(d); return Number.isFinite(v) ? v : null })]))
  for (const m of MODELS) {
    const idx = ds.map((_, i) => i).filter(i => series[m][i] != null)
    const a = idx.map(i => series[m][i])
    const r = boot(a, null, { block, reps: 10000, seed: 42 })
    bootRes[`IC|${h}|${m}|${year}|${block}`] = r
    pushBoot('RankIC', h, m, '', year, '均值', r, block)
  }
  for (const m of MODELS.filter(x => x !== 'M0')) {
    const idx = ds.map((_, i) => i).filter(i => series[m][i] != null && series['M0'][i] != null)
    if (idx.length < 5) continue
    const r = boot(idx.map(i => series[m][i]), idx.map(i => series['M0'][i]), { block, reps: 10000, seed: 42 })
    bootRes[`ICdiff|${h}|${m}|${year}|${block}`] = r
    pushBoot('RankIC', h, m, 'M0', year, '配对差', r, block)
  }
}
// 2b. per-signal-date net returns (E1 common sample), 7bp & 20bp
const netStats = {}
for (const h of [5, 10]) for (const m of MODELS) for (const fee of ['7bp', '20bp']) {
  netStats[`${h}|${m}|${fee}`] = tradeStats(`E1 h${h} ${m}-${fee}-${fee.startsWith('7') ? '7' : '20'}`)
}
// Net-return series for bootstrap/regime use the actual 5-trading-day NAV window return on every common signal date
// (for h=5 this equals the cycle return; for h=10 it is the rolling 10-day ledger's 5-day return, avoiding the
// misleading equal-weighting of partial fill dates that a per-trade attribution would create).
const e1Nav = {}
for (const h of [5, 10]) for (const m of MODELS) for (const fee of ['7bp', '20bp']) {
  const name = `E1 h${h} ${m}-${fee}`
  if (hasKey(name)) e1Nav[`${h}|${m}|${fee}`] = windowSeries(name, 5, commonDates)
}
for (const block of BLOCKS) for (const h of [5, 10]) for (const year of YEARS) {
  const ds = commonDates.filter(d => year === 'all' || d.startsWith(year))
  const idxY = commonDates.map((d, i) => i).filter(i => year === 'all' || commonDates[i].startsWith(year))
  const ser = (m, fee) => idxY.map(i => e1Nav[`${h}|${m}|${fee}`][i])
  for (const m of MODELS) {
    const r = boot(ser(m, '7bp'), null, { block, reps: 10000, seed: 42 })
    bootRes[`NET|${h}|${m}|7bp|${year}|${block}`] = r
    pushBoot('净收益7bp', h, m, '', year, '均值', r, block)
  }
  for (const fee of ['7bp', '20bp']) for (const m of MODELS.filter(x => x !== 'M0')) {
    const r = boot(ser(m, fee), ser('M0', fee), { block, reps: 10000, seed: 42 })
    bootRes[`NETdiff|${h}|${m}|${fee}|${year}|${block}`] = r
    pushBoot('净收益' + fee, h, m, 'M0', year, '配对差', r, block)
  }
}
// 2c. E3 buffer vs control, NAV-window 5d returns
if (hasKey('E3 control open-full-7bp') && hasKey('E3 buffer20-7bp')) {
  for (const [fee, f2] of [['7bp', '7bp'], ['20bp', '20bp']]) {
    const ctl = windowSeries(`E3 control open-full-${fee}`, 5, commonDates)
    const buf = windowSeries(`E3 buffer20-${fee}`, 5, commonDates)
    for (const block of BLOCKS) for (const year of YEARS) {
      const idx = commonDates.map((d, i) => i).filter(i => year === 'all' || commonDates[i].startsWith(year))
      const a = idx.map(i => buf[i]), b = idx.map(i => ctl[i])
      const rPair = boot(a, b, { block, reps: 10000, seed: 42 })
      const rCtl = boot(b, null, { block, reps: 10000, seed: 42 })
      bootRes[`E3|${fee}|buffer|${year}|${block}`] = rCtl
      bootRes[`E3diff|${fee}|${year}|${block}`] = rPair
      pushBoot('缓冲对照' + fee, 5, 'buffer20', 'control', year, '配对差', rPair, block)
    }
  }
}
write('4.2bootstrap', bootRows)
console.log('bootstrap rows', bootRows.length - 1)

// per-signal-day evaluation CSV and key NAV series CSV (net/risk evidence)
{
  const evRows = [['持有期', '模型', '日期', 'RankIC(可交易)', 'RankIC(全样本)', '前十分位价差', '逐信号日净收益(7bp)']]
  for (const h of [5, 10]) for (const m of MODELS) {
    const nets = e1Nav[`${h}|${m}|7bp`] || []
    commonDates.forEach((d, i) => evRows.push([h, m, d, rnd4(IC[h].trad[m].get(d)), rnd4(IC[h].all[m].get(d)), rnd4(IC[h].dec[m].get(d)), rnd6(nets[i])]))
  }
  write('4.2逐日评估', evRows)
  const navNames = ['E0 4.1全样本(含增量)-7bp', 'E1 h5 M0-7bp', 'E1 h5 M1-7bp', 'E1 h5 M2-7bp', 'E1 h10 M0-7bp', 'E1 h10 M1-7bp', 'E1 h10 M2-7bp', 'E3 control open-full-7bp', 'E3 buffer20-7bp', 'E4 cap=1000万 signal-1%-7bp']
  const navRows = [['情景', '日期', '净值', '回撤', '仓位', '中证800价格指数']]
  for (const name of navNames) {
    const d = lab.dailies?.[name]; if (!d) continue
    for (const r of d) navRows.push([name, r[0], r[1], r[2], r[3], r[4]])
  }
  write('4.2净值', navRows)
}

// ============ 3. market-regime layers ============
const idxRows = db.index, idxClose = idxRows.map(r => r[2])
const logRet = idxRows.map((r, i) => i ? Math.log(r[2] / idxRows[i - 1][2]) : NaN)
function regimeAt(j) {
  const trend = idxClose[j] / idxClose[j - 20] - 1
  let s = 0, s2 = 0, n = 0
  for (let t = j - 19; t <= j; t++) { const x = logRet[t]; if (Number.isFinite(x)) { s += x; s2 += x * x; n++ } }
  const vol = Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2)) * Math.sqrt(252)
  const d = dates[j]; let up = 0, tot = 0
  for (const st of ss) {
    const i = st.pos(d); if (i === undefined || i < 1) continue
    const a = st.at(i), p = st.at(i - 1); if (!a || !p || !(p[4] > 0)) continue
    tot++; if (a[4] > p[4]) up++
  }
  return { trend, vol, up: tot ? up / tot : NaN }
}
const quantile = (arr, q) => { const a = arr.slice().sort((x, y) => x - y); const pos = (a.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos); return a[lo] + (a[hi] - a[lo]) * (pos - lo) }
const trainJ = groups.filter(g => +g.d.slice(0, 4) <= 2023).map(g => g.j)
const trainReg = trainJ.map(j => ({ ...regimeAt(j), d: dates[j] }))
const dims = [
  { key: 'trend', name: '指数20日趋势' },
  { key: 'vol', name: '指数20日波动' },
  { key: 'up', name: '上涨家数占比' },
]
const thresholds = {}
for (const dm of dims) {
  const vals = trainReg.map(x => x[dm.key]).filter(Number.isFinite)
  thresholds[dm.key] = { n: vals.length, q1: quantile(vals, 1 / 3), q2: quantile(vals, 2 / 3) }
}
const layerOf = (dm, x) => !Number.isFinite(x) ? '中' : x <= thresholds[dm.key].q1 ? '低' : x > thresholds[dm.key].q2 ? '高' : '中'
const regTest = commonDates.map(d => ({ d, j: dates.indexOf(d), ...regimeAt(dates.indexOf(d)) }))
// per-date paired series on commonDates
const netSeriesCommon = {}
for (const h of [5, 10]) for (const m of MODELS) {
  netSeriesCommon[`${h}|${m}`] = e1Nav[`${h}|${m}|7bp`]
}
const e3buf = hasKey('E3 buffer20-7bp') ? windowSeries('E3 buffer20-7bp', 5, commonDates) : null
const e3ctl = hasKey('E3 control open-full-7bp') ? windowSeries('E3 control open-full-7bp', 5, commonDates) : null
const regimeRows = [['维度', '分层', '阈值下界', '阈值上界', '信号日数', 'RankIC_M0_5d', 'RankIC_M1_5d', 'RankIC_M2_5d', 'RankIC_M0_10d', 'RankIC_M1_10d', 'RankIC_M2_10d', '净收益_M0_5d', '净收益_M1_5d', '净收益_M2_5d', '净收益_M0_10d', '缓冲净收益_5d', '对照净收益_5d', '回撤_M0_5d', '回撤_M0_10d', '配对差_M1-M0_5d', '配对差_M2-M0_5d', '配对差_缓冲-对照_5d']]
const regimeDetail = []
for (const dm of dims) {
  for (const layer of ['低', '中', '高']) {
    const sel = regTest.filter(x => layerOf(dm, x[dm.key]) === layer)
    const idx = sel.map(x => commonDates.indexOf(x.d)).filter(i => i >= 0)
    const ds = idx.map(i => commonDates[i])
    const pick = (arr) => idx.map(i => arr[i])
    const icMean = (h, m) => meanOf(ds.map(d => IC[h].trad[m].get(d)).filter(Number.isFinite))
    const netMean = (h, m) => meanOf(pick(netSeriesCommon[`${h}|${m}`]))
    const diffMean = (h, m) => meanOf(pick(netSeriesCommon[`${h}|${m}`]).map((v, k) => v - pick(netSeriesCommon[`${h}|M0`])[k]))
    const chainDD = arr => { let c = 1, pk = 1, dd = 0; for (const r of arr) { c *= 1 + r; pk = Math.max(pk, c); dd = Math.min(dd, c / pk - 1) } return dd }
    const bufDiff = e3buf ? meanOf(pick(e3buf).map((v, k) => v - pick(e3ctl)[k])) : null
    const row = {
      dim: dm.name, layer,
      n: ds.length,
      rankIC_M0_5: icMean(5, 'M0'), rankIC_M1_5: icMean(5, 'M1'), rankIC_M2_5: icMean(5, 'M2'),
      rankIC_M0_10: icMean(10, 'M0'), rankIC_M1_10: icMean(10, 'M1'), rankIC_M2_10: icMean(10, 'M2'),
      net_M0_5: netMean(5, 'M0'), net_M1_5: netMean(5, 'M1'), net_M2_5: netMean(5, 'M2'), net_M0_10: netMean(10, 'M0'),
      e3buf: e3buf ? meanOf(pick(e3buf)) : null, e3ctl: e3ctl ? meanOf(pick(e3ctl)) : null,
      dd_M0_5: chainDD(pick(netSeriesCommon['5|M0'])), dd_M0_10: chainDD(pick(netSeriesCommon['10|M0'])),
      diff_M1_M0_5: diffMean(5, 'M1'), diff_M2_M0_5: diffMean(5, 'M2'), diff_buf_ctl: bufDiff,
    }
    regimeDetail.push(row)
    regimeRows.push([dm.name, layer, rnd6(thresholds[dm.key].q1), rnd6(thresholds[dm.key].q2), row.n, rnd4(row.rankIC_M0_5), rnd4(row.rankIC_M1_5), rnd4(row.rankIC_M2_5), rnd4(row.rankIC_M0_10), rnd4(row.rankIC_M1_10), rnd4(row.rankIC_M2_10), rnd6(row.net_M0_5), rnd6(row.net_M1_5), rnd6(row.net_M2_5), rnd6(row.net_M0_10), rnd6(row.e3buf), rnd6(row.e3ctl), rnd6(row.dd_M0_5), rnd6(row.dd_M0_10), rnd6(row.diff_M1_M0_5), rnd6(row.diff_M2_M0_5), rnd6(row.diff_buf_ctl)])
  }
}
write('4.2分环境', regimeRows)

// ============ 4. replacement threshold check ============
const e1 = lab.e1 || {}, e0 = lab.e0 || {}
const base7 = e0.full, base20 = e0.full20
const replacement = []
const forwardDays = 0, labelsMatured = false
for (const h of [5, 10]) for (const m of MODELS) {
  if (h === 5 && m === 'M0') continue
  const c7 = e1[`h${h}_${m}_full_7bp`], c20 = e1[`h${h}_${m}_full_20bp`]
  if (!c7 || !c20) continue
  let icdiff = null
  if (!(m === 'M0' && h === 10)) {
    const r = bootRes[`ICdiff|${h}|${m}|all|4`]
    icdiff = r ? { diff: r.diff, ciLow: r.ciLow, ciHigh: r.ciHigh, pLE0: r.pLE0 } : null
  }
  const netUp7 = c7.total > base7.total, netUp20 = c20.total > base20.total
  const ddOK = c7.dd >= base7.dd
  const icOK = icdiff ? icdiff.ciLow > 0 : null
  const gate = forwardDays >= 60 && labelsMatured && icOK === true && netUp7 && netUp20 && ddOK
  replacement.push({ h, model: m, total7: c7.total, base7: base7.total, diff7: c7.total - base7.total, total20: c20.total, base20: base20.total, diff20: c20.total - base20.total, dd: c7.dd, baseDD: base7.dd, ddOK, icdiff, icOK, forwardDays, labelsMatured, gate })
}
const replRows = [['持有期', '模型', '累计7bp', '基准7bp', '7bp改善', '累计20bp', '基准20bp', '20bp改善', '回撤', '基准回撤', '回撤不扩大', 'RankIC配对差', 'IC_95%CI下界', 'IC_95%CI上界', 'RankIC改善', '前瞻交易日', '标签到期', '达到替换门槛']]
for (const x of replacement) replRows.push([x.h, x.model, rnd6(x.total7), rnd6(x.base7), rnd6(x.diff7), rnd6(x.total20), rnd6(x.base20), rnd6(x.diff20), rnd6(x.dd), rnd6(x.baseDD), x.ddOK ? '是' : '否', x.icdiff ? rnd6(x.icdiff.diff) : '不适用', x.icdiff ? rnd6(x.icdiff.ciLow) : '', x.icdiff ? rnd6(x.icdiff.ciHigh) : '', x.icOK === null ? '不适用' : x.icOK ? '是' : '否', forwardDays, labelsMatured ? '是' : '否', x.gate ? '是' : '否'])
write('4.2替换门槛评估', replRows)

// ============ 5. save ============
const e2 = lab.e2 || {}
const e3 = lab.e3 || {}
const e4 = lab.e4 || { rows: [] }
save('validate42', {
  generated: new Date().toISOString(), testSignalDates: { h5: testJ[5].length, h10: testJ[10].length, common: commonJ.length },
  thresholds: { fittedOn: 'training signal dates 2019-2023 only', n: thresholds.trend.n, trend: thresholds.trend, vol: thresholds.vol, up: thresholds.up },
  modelSummary, dirTables, tradeFull: Object.fromEntries(Object.entries(tradeFull).map(([k, v]) => [k, { trades: v.trades, gross: v.gross, net: v.net, win: v.win }])),
  bootstrap: { blocks: BLOCKS, main: 4, reps: 10000, seed: 42, method: 'circular moving block over signal-date order; paired differences share the same blocks' },
  regime: regimeDetail, replacement, forwardDays, labelsMatured,
  e0: { frozen7: e0.frozen, frozen20: e0.frozen20, full7: e0.full, full20: e0.full20, check: e0.check?.match },
  e2, e3, e4,
})
console.log('replacement rows', replacement.length)
console.log('regime sample', JSON.stringify(regimeDetail.slice(0, 3).map(r => ({ dim: r.dim, layer: r.layer, n: r.n, ic: rnd4(r.rankIC_M0_5), net: rnd6(r.net_M0_5) }))))
for (const x of replacement) console.log('cand', x.h, x.model, 'tot7', rnd4(x.total7), 'vs', rnd4(x.base7), 'tot20', rnd4(x.total20), 'vs rnd4', rnd4(x.base20), 'ICdiff', x.icdiff ? rnd4(x.icdiff.diff) + ' [' + rnd4(x.icdiff.ciLow) + ',' + rnd4(x.icdiff.ciHigh) + ']' : 'n/a', 'gate', x.gate)
