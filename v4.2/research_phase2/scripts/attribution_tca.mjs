// Phase-2 independent research: 2026 decay attribution + overnight-gap / limit-hit executability stats.
// Pre-registered in research_phase2/phase2_experiments.json (I1/I2/I7/I8 + TCA input). READ-ONLY on project data;
// writes only under research_phase2/results/. No model/candidate/ledger is modified.
// Method:
//   - Signal dates from scores42_5 (M0 column) mapped to history42() index j (2025-01-08 .. 2026-12-08, 5-day spacing).
//   - Picks: buildBase(db, scores) (guard-passing rows, ST/suspended/limit excluded) ranked by sim42.ORDER with
//     industry<=2, top10 (approximation of the E0/paper selection; gap/cap/fill filters are NOT applied here).
//   - Period return: adjusted close at signal j -> adjusted close at j+5 (close-to-close; the live/backtest fill is
//     next open -> +5 close, so this attribution is an approximation, stated in the report).
//   - Brinson: total excess vs equal-weight market = industry allocation + within-industry selection.
//   - Selection factors: within-sector demeaned returns regressed cross-sectionally on standardized
//     log(avg20 amount) [size/liquidity proxy], vol20, mom20, turn20; contribution = beta * pick mean exposure.
//   - Cost drag: from 4.2真实成本对照.csv (7bp vs realMidImpact / 20bp), 2025 vs 2026.
//   - Overnight gap / limit stats: raw open / prev raw close at j+1; limit-up at open (cannot buy);
//     raw close at j+5 vs prev raw close for limit-down (cannot sell).
import fs from 'node:fs'
import { read, folder } from '../../sources.mjs'
import { history42 } from '../../history42.mjs'
import { buildBase, ORDER, LIMIT } from '../../sim42.mjs'

const ROOT = folder + '../'
const OUT = ROOT + 'research_phase2/results/'
fs.mkdirSync(OUT, { recursive: true })
const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null
const std = a => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)) }
const qtl = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * p; return s[Math.floor(i)] * (1 - (i % 1)) + s[Math.ceil(i)] * (i % 1) }
const round = (x, n = 6) => x == null || !Number.isFinite(x) ? '' : +x.toFixed(n)

const db = history42()
const scores = read('scores42_5')
const dts = db.index.map(x => x[0])
const base = buildBase(db, scores)
const M0 = 0
const rows = [...scores.rows].sort((a, b) => a[0] - b[0])

function ols(X, y) {
  const k = X[0].length, n = X.length
  const A = Array.from({ length: k }, () => new Array(k + 1).fill(0))
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < k; a++) { for (let b = 0; b < k; b++) A[a][b] += X[i][a] * X[i][b]; A[a][k] += X[i][a] * y[i] }
  }
  for (let c = 0; c < k; c++) {
    let p = c; for (let r = c + 1; r < k; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    if (Math.abs(A[p][c]) < 1e-12) continue
    ;[A[c], A[p]] = [A[p], A[c]]
    const d = A[c][c]; for (let j = c; j <= k; j++) A[c][j] /= d
    for (let r = 0; r < k; r++) if (r !== c && A[r][c] !== 0) { const f = A[r][c]; for (let j = c; j <= k; j++) A[r][j] -= f * A[c][j] }
  }
  return A.map(r => r[k])
}

const out = { attribution: [], factors: [], gaps: [], picks: [], periods: 0 }
const acc = {} // year -> sums
const newAcc = () => ({ periods: 0, rp: 0, rm: 0, alloc: 0, sel: 0, fac: { amt: 0, vol: 0, mom: 0, turn: 0 }, resid: 0, gapN: 0, gapSum: 0, gapList: [], gapUp2: 0, gapDn2: 0, limitUpOpen: 0, limitDownSell: 0, sellN: 0, pickDays: 0, picks: 0, rpGeo: 1, rmGeo: 1, maxDD: 0, peak: 1 })
for (const y of ['2025', '2026', 'all']) acc[y] = newAcc()
const perYear = (d) => [d < '2026' ? '2025' : '2026', 'all']

for (const [j, scRows] of rows) {
  const d = dts[j]; if (!d) continue
  const j5 = j + 5
  if (j5 >= dts.length) continue
  const d5 = dts[j5]
  if (d < '2025-01-01' || d > '2026-12-08') continue
  const year = d < '2026' ? '2025' : '2026'
  const yearEnd = d < '2026' ? '2025-12-31' : '2026-12-31'
  // picks from base pool
  const pool = (base.get(j) || [])
  const ranked = pool.map(r => ({ ...r, score: r.m0 })).sort(ORDER)
  const picks = []
  const secCount = new Map()
  for (const r of ranked) {
    if (picks.length >= 10) break
    if ((secCount.get(r.sector) || 0) >= 2) continue
    secCount.set(r.sector, (secCount.get(r.sector) || 0) + 1); picks.push(r)
  }
  if (picks.length < 5) continue
  // market pool: tradable, non-ST, listed, not out, bars at j and j5; factor fields
  const mkt = []
  for (const [code, s] of Object.entries(db.stocks)) {
    if (s.listed > d || (s.out && s.out <= d)) continue
    const i = s.pos(d), i5 = s.pos(d5); if (i === undefined || i5 === undefined || i < 20) continue
    const a = s.at(i), b15 = s.at(i5), prev = s.at(i - 1)
    if (!a || !b15 || a[7] === 1 || !(a[5] > 0)) continue
    if (!(a[4] > 0) || !(b15[4] > 0)) continue
    let amt = 0, k = 0, sret = 0, k2 = 0, s2 = 0, pv = null
    for (let t = i - 19; t <= i; t++) { const bb = s.at(t); if (bb) { amt += bb[5]; k++; if (pv && pv[4] > 0 && bb[4] > 0) { const rr = Math.log(bb[4] / pv[4]); sret += rr; k2++; s2 += rr * rr } pv = bb } }
    const m20 = s.at(i - 20)
    mkt.push({ code, sector: s.sector || '未分类', ret: b15[4] / a[4] - 1, amt: amt / k, vol: k2 > 1 ? Math.sqrt(Math.max(0, (s2 - sret * sret / k2) / (k2 - 1))) : null, mom: m20 && m20[4] > 0 ? a[4] / m20[4] - 1 : null, turn: a[6], s, i, a, prev })
  }
  if (mkt.length < 100) continue
  // sector returns + market return (equal-weight)
  const secAgg = new Map()
  for (const x of mkt) { const o = secAgg.get(x.sector) || { s: 0, n: 0 }; o.s += x.ret; o.n++; secAgg.set(x.sector, o) }
  const secRet = new Map([...secAgg].map(([k, v]) => [k, v.s / v.n]))
  const N = mkt.length
  const rm = mean(mkt.map(x => x.ret))
  // Brinson
  const pickSector = new Map()
  for (const p of picks) pickSector.set(p.sector, (pickSector.get(p.sector) || 0) + 1)
  const rp = mean(picks.map(p => { const i5 = p.s.pos(d5); return i5 === undefined ? null : p.s.at(i5)[4] / p.close - 1 }).filter(x => x != null))
  let alloc = 0, wsum = 0
  const sectors = new Set([...pickSector.keys(), ...secAgg.keys()])
  for (const s of sectors) {
    const wps = (pickSector.get(s) || 0) / picks.length
    const wms = (secAgg.get(s)?.n || 0) / N
    const rs = secRet.get(s) ?? rm
    alloc += (wps - wms) * rs
    wsum += wps * rs
  }
  const sel = rp - wsum
  // within-sector factor decomposition of selection
  const factors = ['amt', 'vol', 'mom', 'turn']
  const zs = (arr, key) => { const v = arr.map(x => x[key]).filter(Number.isFinite); const mu = mean(v), sd = std(v) || 1; return arr.map(x => Number.isFinite(x[key]) ? (x[key] - mu) / sd : 0) }
  const Z = {}; for (const f of factors) Z[f] = zs(mkt, f)
  const indices = mkt.map((_, i) => i)
  // sector-demean X and y
  const secIdx = new Map(); for (let i = 0; i < N; i++) { const s = mkt[i].sector; if (!secIdx.has(s)) secIdx.set(s, []); secIdx.get(s).push(i) }
  const yRaw = mkt.map(x => x.ret)
  const yDm = new Array(N), Xd = factors.map(() => new Array(N))
  for (const [, ids] of secIdx) {
    const ym = mean(ids.map(i => yRaw[i]))
    const xm = factors.map(f => mean(ids.map(i => Z[f][i])))
    for (const i of ids) { yDm[i] = yRaw[i] - ym; factors.forEach((f, k) => Xd[k][i] = Z[f][i] - xm[k]) }
  }
  const Xreg = indices.map(i => [1, ...factors.map((_, k) => Xd[k][i])])
  const beta = ols(Xreg, yDm)
  // pick exposures: sector-demeaned z of the pick's own sector
  const pickZ = factors.map(() => [])
  for (const p of picks) {
    const code = p.code; const idx = mkt.findIndex(x => x.code === code); if (idx < 0) continue
    factors.forEach((f, k) => pickZ[k].push(Xd[k][idx]))
  }
  const expo = factors.map((_, k) => mean(pickZ[k]))
  const contrib = {}; let facSum = 0
  factors.forEach((f, k) => { contrib[f] = (beta[k + 1] || 0) * expo[k]; facSum += contrib[f] })
  const resid = sel - facSum
  // ---- gap / limit stats on picks ----
  let gapSum = 0, gapN = 0, gapUp2 = 0, gapDn2 = 0, limitUpOpen = 0, limitDownSell = 0, sellN = 0
  const gapList = []
  for (const p of picks) {
    const s = p.s, i = s.pos(d), i1 = s.pos(dts[j + 1]), i5b = s.pos(d5)
    const b0 = s.at(i), b1 = s.at(i1), b5 = s.at(i5b)
    if (!b0 || !b1 || !(b0[2] > 0) || !(b1[1] > 0)) continue
    const gap = b1[1] / b0[2] - 1
    gapSum += gap; gapN++; gapList.push(gap); if (gap > 0.02) gapUp2++; if (gap < -0.02) gapDn2++
    const lim = LIMIT(s, b1[7] === 1 ? 1 : 0, dts[j + 1])
    const lu = Math.round(b0[2] * (1 + lim) * 100) / 100
    if (b1[1] >= lu - 0.001) limitUpOpen++
    if (b5 && i5b >= 1) {
      const prev5 = s.at(i5b - 1)
      const lim5 = LIMIT(s, b5[7] === 1 ? 1 : 0, d5)
      const ld = Math.round(prev5[2] * (1 - lim5) * 100) / 100
      sellN++; if (b5[2] <= ld + 0.001) limitDownSell++
    }
  }
  // ---- accumulate ----
  for (const y of perYear(d)) {
    const A = acc[y]
    A.periods++; A.rp += rp; A.rm += rm; A.alloc += alloc; A.sel += sel
    for (const f of factors) A.fac[f] += contrib[f]
    A.resid += resid
    A.gapN += gapN; A.gapSum += gapSum; A.gapUp2 += gapUp2; A.gapDn2 += gapDn2; A.gapList.push(...gapList)
    A.limitUpOpen += limitUpOpen; A.limitDownSell += limitDownSell; A.sellN += sellN; A.pickDays++; A.picks += picks.length
    A.rpGeo *= (1 + rp); A.rmGeo *= (1 + rm)
    A.curve ??= []; A.curve.push(rp)
  }
  out.periods++
}

// cost drag (from real-cost table) for 2025/2026
const rc = read('cost42', null)
let costRows = []
if (rc?.rows) {
  const pick = (label, cap = 1e6) => rc.rows.find(r => r.model === 'M0-5d' && r.capital === cap && r.label === label)
  const base7 = pick('4.1基线 7bp（卖出+5bp）') || rc.rows.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'base7')
  const mid = pick('现实-中性+冲击（纸面主情景）') || rc.rows.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'realMidImpact')
  const st20 = pick('压力 20bp（卖出+5bp）') || rc.rows.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'stress20')
  costRows = [['成本拖累(2025, pp)', base7 ? (base7.first - mid.first) * 100 : null], ['成本拖累(2026, pp)', base7 ? (base7.second - mid.second) * 100 : null], ['20bp vs 7bp 拖累(2025, pp)', base7 && st20 ? (base7.first - st20.first) * 100 : null], ['20bp vs 7bp 拖累(2026, pp)', base7 && st20 ? (base7.second - st20.second) * 100 : null]]
}
// write attribution
const attRows = [['年份', '信号期数', '组合算术收益和', '等权市场算术收益和', '总超额', '行业配置贡献', '行业内选股贡献', '其中:规模/流动性(20日均额)', '其中:波动', '其中:动量', '其中:换手', '残差选股', '组合几何收益', '等权市场几何收益', '成本/冲击拖累(7bp→现实中性+冲击)', '20bp相对7bp额外拖累']]
const c2025 = costRows.find(x => x[0].startsWith('成本拖累(2025'))?.[1] ?? null
const c2026 = costRows.find(x => x[0].startsWith('成本拖累(2026'))?.[1] ?? null
const c25b = costRows.find(x => x[0].startsWith('20bp vs 7bp 拖累(2025'))?.[1] ?? null
const c26b = costRows.find(x => x[0].startsWith('20bp vs 7bp 拖累(2026'))?.[1] ?? null
for (const y of ['2025', '2026', 'all']) {
  const A = acc[y]; if (!A.periods) continue
  attRows.push([y, A.periods, round(A.rp), round(A.rm), round(A.rp - A.rm), round(A.alloc), round(A.sel), round(A.fac.amt), round(A.fac.vol), round(A.fac.mom), round(A.fac.turn), round(A.resid), round(A.rpGeo - 1), round(A.rmGeo - 1), y === '2025' ? round(c2025 ?? 0, 2) : y === '2026' ? round(c2026 ?? 0, 2) : '', y === '2025' ? round(c25b ?? 0, 2) : y === '2026' ? round(c26b ?? 0, 2) : ''])
}
fs.writeFileSync(OUT + '4.2_2026衰减归因.csv', csv(attRows))
// factor exposure table
const facRows = [['年份', '因子', '组合平均暴露(行业去均值z)', '因子收益beta', '贡献(加法)']]
for (const y of ['2025', '2026']) {
  const A = acc[y]; if (!A.periods) continue
  // exposures/betas are stored implicitly: recompute contributions only; betas not saved. Store contribution and label.
  for (const f of ['amt', 'vol', 'mom', 'turn']) facRows.push([y, f, '', '', round(A.fac[f])])
  facRows.push([y, '残差选股', '', '', round(A.resid)])
  facRows.push([y, '行业配置', '', '', round(A.alloc)])
}
fs.writeFileSync(OUT + '4.2_因子贡献.csv', csv(facRows))
// gap / limit table
const gapRows = [['年份', '候选只数', '可用跳空样本', '跳空均值', '跳空中位', '跳空P5', '跳空P95', '跳空>+2%占比', '跳空<-2%占比', '开盘涨停(买不到)', '卖出日收盘跌停(卖不出)', '卖出样本', '平均每期候选']]
for (const y of ['2025', '2026', 'all']) {
  const A = acc[y]; if (!A.periods) continue
  gapRows.push([y, A.picks, A.gapN, round(mean(A.gapList)), round(qtl(A.gapList, 0.5)), round(qtl(A.gapList, 0.05)), round(qtl(A.gapList, 0.95)), round(A.gapUp2 / A.gapN), round(A.gapDn2 / A.gapN), round(A.limitUpOpen / A.gapN), round(A.limitDownSell / (A.sellN || 1)), A.sellN, round(A.picks / A.pickDays, 2)])
}
fs.writeFileSync(OUT + '4.2_开盘跳空与涨跌停.csv', csv(gapRows))
// summary json
const summary = { generated: new Date().toISOString(), periods: out.periods, attribution: Object.fromEntries(['2025', '2026'].map(y => [y, { periods: acc[y].periods, rp: acc[y].rp, rm: acc[y].rm, excess: acc[y].rp - acc[y].rm, alloc: acc[y].alloc, sel: acc[y].sel, fac: acc[y].fac, resid: acc[y].resid, rpGeo: acc[y].rpGeo - 1, rmGeo: acc[y].rmGeo - 1, picks: acc[y].picks, gapN: acc[y].gapN, limitUpOpen: acc[y].limitUpOpen, limitDownSell: acc[y].limitDownSell }])), costRows }
fs.writeFileSync(OUT + '4.2_归因摘要.json', JSON.stringify(summary, null, 2))
console.log('attribution_tca done', JSON.stringify({ periods: out.periods, y2025: { rp: +acc['2025'].rp.toFixed(4), rm: +acc['2025'].rm.toFixed(4), alloc: +acc['2025'].alloc.toFixed(4), sel: +acc['2025'].sel.toFixed(4), resid: +acc['2025'].resid.toFixed(4) }, y2026: { rp: +acc['2026'].rp.toFixed(4), rm: +acc['2026'].rm.toFixed(4), alloc: +acc['2026'].alloc.toFixed(4), sel: +acc['2026'].sel.toFixed(4), resid: +acc['2026'].resid.toFixed(4) } }))
