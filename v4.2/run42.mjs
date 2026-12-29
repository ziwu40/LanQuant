// 4.2 model training & test-period scores.
// M0: 4.1-style 5d/10d direction classifier (prior=0.5 family selected on 2024 Brier).
// M1: 5d/10d relative-return regression (market-neutral primary, industry-neutral variant, ridge baseline).
// M2: two-stage expected return: calibrated p (isotonic on 2024) x u (up magnitude) - (1-p) x d (down magnitude).
import fs from 'node:fs'
import { buildPanel, crossSectionMeans } from './panel42.mjs'
import {
  fitClassifier, classifierPredict, fitRegression, regPredict, fitRidge, ridgePredict, fitIsotonic, fitLogistic,
  dailyRankIC, decileSpread, directionStats, clamp,
} from './model42.mjs'
import { read, save, folder } from './sources.mjs'

const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
const END = arg('--end')
const ROOT = folder + '../'
const CONFIG = { bins: 32, minLeaf: 2000, lambda: 1800, lr: 0.24 }
const MIN_SECTOR = 5
const panel = buildPanel({ end: END })
const { db, dates, ss, K, N, X, ids, y5, y10, r5, r10, elig, groups } = panel
const year = g => +g.d.slice(0, 4)
const trainG = h => groups.filter(g => year(g) <= 2023 && g.yearOK[h])
const valG = h => groups.filter(g => year(g) === 2024 && g.yearOK[h])
const testG = h => groups.filter(g => year(g) >= 2025 && g.yearOK[h])
const commonTest = () => groups.filter(g => year(g) >= 2025 && g.yearOK[5] && g.yearOK[10])
const out = ioLog()

function ioLog() { return { models: {}, panel: { rows: panel.rowsCount, groups: groups.length, skipped: panel.skipped, reasons: panel.reason, dates: [dates[0], dates.at(-1)] } } }

function masks(pred, r) {
  const pT = new Float64Array(N).fill(NaN)
  for (let i = 0; i < N; i++) if (elig[i] && Number.isFinite(r[i])) pT[i] = pred[i]
  return pT
}
function evalModel(pred, h, { direction = false } = {}) {
  const R = h === 5 ? r5 : r10
  const gs = testG(h)
  const res = {}
  for (const [label, list] of [['2025', gs.filter(g => year(g) === 2025)], ['2026', gs.filter(g => year(g) === 2026)], ['all', gs]]) {
    const all = dailyRankIC(panel, pred, { r: R, groups: list })
    const trad = dailyRankIC(panel, masks(pred, R), { r: R, groups: list })
    const dec = decileSpread(panel, masks(pred, R), R, list) || decileSpread(panel, pred, R, list)
    res[label] = {
      days: list.length,
      rankIC_all: all && { mean: +all.mean.toFixed(4), sd: +all.sd.toFixed(4), pos: +all.pos.toFixed(2), days: all.days },
      rankIC_tradable: trad && { mean: +trad.mean.toFixed(4), sd: +trad.sd.toFixed(4), pos: +trad.pos.toFixed(2), days: trad.days },
      topDecileSpread: dec && +dec.mean.toFixed(4),
    }
  }
  if (direction) {
    res.direction = {}
    for (const [label, list] of [['2024', valG(h)], ['2025', gs.filter(g => year(g) === 2025)], ['2026', gs.filter(g => year(g) === 2026)], ['all', gs]]) {
      const st = directionStats(panel, pred, { h, groups: list })
      res.direction[label] = { size: st.size, rate: +st.rate.toFixed(4), majority: +st.majority.toFixed(4), accuracy: +st.accuracy.toFixed(4), brier: +st.brier.toFixed(5), aucAgg: st.aucAgg && +st.aucAgg.toFixed(4), dailyAUC: +st.dailyAUC.toFixed(4), high: st.high, hit: st.hit == null ? null : +st.hit.toFixed(4), tie: st.tie, calibration: st.calibration }
    }
  }
  return res
}
function buildTargets(h) {
  const R = h === 5 ? r5 : r10, Y = h === 5 ? y5 : y10
  const tgtM = new Float64Array(N).fill(NaN), tgtI = new Float64Array(N).fill(NaN)
  const tgtU = new Float64Array(N).fill(NaN), tgtD = new Float64Array(N).fill(NaN)
  let fallback = 0, rows = 0
  for (const g of groups) {
    if (!g.yearOK[h]) continue
    const m = crossSectionMeans(ss, groups, ids, R, g, { minSector: MIN_SECTOR })
    g._mkt = m.market; g._mktCnt = m.cnt
    for (const i of g.rows) {
      if (!Number.isFinite(R[i])) continue
      const sec = ss[ids[i]].sector || '未知'
      const sc = m.secCnt.get(sec) || 0
      tgtM[i] = R[i] - m.market
      if (sc < MIN_SECTOR) fallback++
      tgtI[i] = R[i] - m.secMean(sec)
      if (Y[i] === 1) tgtU[i] = R[i]
      else if (Y[i] === 0) tgtD[i] = -R[i]
      rows++
    }
  }
  return { tgtM, tgtI, tgtU, tgtD, fallback, rows }
}

const results = {}
const predictions = {}
for (const h of [5, 10]) {
  console.log('=== horizon', h, '===')
  const tg = trainG(h), vg = valG(h)
  // ---------- M0 ----------
  const m0 = fitClassifier(panel, { h, config: CONFIG, trainGroups: tg, valGroups: vg })
  const pred0 = new Float64Array(N)
  for (let i = 0; i < N; i++) if (panel.src[i]) pred0[i] = classifierPredict(m0, i)
  console.log('M0', 't', m0.t, 'prior', m0.prior, 'scale', m0.scale, 'valBrier', m0.brier.toFixed(5), 'trainRows', m0.trainRows)
  const m0meta = { t: m0.t, prior: m0.prior, scale: m0.scale, valBrier: m0.brier, base: m0.base, trainRows: m0.trainRows, config: CONFIG, trees: m0.trees, path: m0.path }
  // ---------- targets ----------
  const T = buildTargets(h)
  console.log('targets rows', T.rows, 'industry fallback rows', T.fallback)
  // ---------- M1 tree (market neutral) ----------
  const m1 = fitRegression(panel, { config: CONFIG, target: T.tgtM, trainGroups: tg, valGroups: vg, selectBy: 'rankIC' })
  const pred1 = new Float64Array(N)
  for (let i = 0; i < N; i++) if (panel.src[i]) pred1[i] = regPredict(m1, i)
  console.log('M1 tree t', m1.t, 'val', JSON.stringify(m1.valByT))
  // ---------- M1 industry neutral ----------
  const m1i = fitRegression(panel, { config: CONFIG, target: T.tgtI, trainGroups: tg, valGroups: vg, selectBy: 'rankIC' })
  const pred1i = new Float64Array(N)
  for (let i = 0; i < N; i++) if (panel.src[i]) pred1i[i] = regPredict(m1i, i)
  console.log('M1-IND tree t', m1i.t, 'val', JSON.stringify(m1i.valByT))
  // ---------- ridge baseline (market neutral) ----------
  const ridge = fitRidge(panel, { target: T.tgtM, trainGroups: tg, valGroups: vg })
  const predR = new Float64Array(N)
  for (let i = 0; i < N; i++) if (panel.src[i]) predR[i] = ridgePredict(ridge, i, X)
  console.log('M1 ridge lambda', ridge.lambda, 'valRankIC', ridge.rankIC.toFixed(4))
  // ---------- M2 two-stage ----------
  // stage 1: logistic-loss GBDT (Task book: classification uses log loss), then isotonic calibration on 2024 validation
  const Yh = h === 5 ? y5 : y10
  const mP = fitLogistic(panel, { h, config: CONFIG, trainGroups: tg, valGroups: vg })
  const predRaw = mP.pred
  const calPairs = []
  for (const g of vg) for (const i of g.rows) if (Yh[i] >= 0) calPairs.push([predRaw[i], Yh[i]])
  const cal = fitIsotonic(calPairs)
  const calBrier = calPairs.reduce((s, [p, y]) => s + (cal.predict(p) - y) ** 2, 0) / calPairs.length
  const rawBrier = calPairs.reduce((s, [p, y]) => s + (p - y) ** 2, 0) / calPairs.length
  const rawLogLoss = calPairs.reduce((s, [p, y]) => s - (y ? Math.log(Math.max(1e-12, p)) : Math.log(Math.max(1e-12, 1 - p))), 0) / calPairs.length
  const calLogLoss = calPairs.reduce((s, [p, y]) => { const q = cal.predict(p); return s - (y ? Math.log(Math.max(1e-12, q)) : Math.log(Math.max(1e-12, 1 - q))) }, 0) / calPairs.length
  const mU = fitRegression(panel, { config: CONFIG, target: T.tgtU, trainGroups: tg, valGroups: vg, selectBy: 'mse' })
  const mD = fitRegression(panel, { config: CONFIG, target: T.tgtD, trainGroups: tg, valGroups: vg, selectBy: 'mse' })
  const pred2p = new Float64Array(N), pred2g = new Float64Array(N), pred2u = new Float64Array(N), pred2d = new Float64Array(N)
  for (let i = 0; i < N; i++) if (panel.src[i]) {
    const p = cal.predict(predRaw[i])
    const u = Math.max(0, regPredict(mU, i)), d = Math.max(0, regPredict(mD, i))
    pred2p[i] = p; pred2u[i] = u; pred2d[i] = d
    pred2g[i] = p * u - (1 - p) * d
  }
  console.log('M2 logistic t', mP.t, 'val logLoss', mP.logLoss.toFixed(5), 'brier', mP.brier.toFixed(5), '| cal brier raw', rawBrier.toFixed(5), 'cal', calBrier.toFixed(5), 'logLoss raw', rawLogLoss.toFixed(5), 'cal', calLogLoss.toFixed(5), '| u t', mU.t, 'd t', mD.t)

  // ---------- evaluation ----------
  const evalOut = {
    M0: evalModel(pred0, h, { direction: true }),
    M1: evalModel(pred1, h),
    M1IND: evalModel(pred1i, h),
    M1RIDGE: evalModel(predR, h),
    M2: evalModel(pred2g, h),
  }
  // M2 calibration table: deciles of E_gross vs realized mean return
  {
    const R = h === 5 ? r5 : r10
    const rows = []
    for (const g of testG(h)) for (const i of g.rows) if (Number.isFinite(R[i]) && Number.isFinite(pred2g[i])) rows.push([pred2g[i], R[i], (h === 5 ? y5 : y10)[i]])
    rows.sort((a, b) => a[0] - b[0])
    const bins = []
    for (let b = 0; b < 10; b++) {
      const seg = rows.slice(Math.floor(b * rows.length / 10), Math.floor((b + 1) * rows.length / 10))
      if (!seg.length) continue
      bins.push({ bin: b + 1, n: seg.length, expMean: +(seg.reduce((s, x) => s + x[0], 0) / seg.length).toFixed(5), realMean: +(seg.reduce((s, x) => s + x[1], 0) / seg.length).toFixed(5), upRate: +(seg.reduce((s, x) => s + x[2], 0) / seg.length).toFixed(4) })
    }
    evalOut.M2.expectedCalibration = bins
  }
  // M2 p calibration per year (Brier & hit after isotonic)
  evalOut.M2.calibration = {}
  for (const [label, list] of [['2024', valG(h)], ['2025', testG(h).filter(g => year(g) === 2025)], ['2026', testG(h).filter(g => year(g) === 2026)], ['all', testG(h)]]) {
    const Y = h === 5 ? y5 : y10
    let n = 0, b = 0, braw = 0, hit = 0, up = 0
    for (const g of list) for (const i of g.rows) if (Y[i] >= 0 && Number.isFinite(pred2p[i])) {
      n++; b += (pred2p[i] - Y[i]) ** 2; braw += (predRaw[i] - Y[i]) ** 2; up += Y[i]
      hit += +(pred2p[i] >= 0.5) === Y[i]
    }
    evalOut.M2.calibration[label] = { n, brierCal: +(b / n).toFixed(5), brierRaw: +(braw / n).toFixed(5), hitCal: +(hit / n).toFixed(4), rate: +(up / n).toFixed(4) }
  }
  // save predictions for test years: [code, M0, M1, M1IND, M1RIDGE, M2GROSS, M2P]
  const rowsOut = []
  for (const g of testG(h)) {
    const rows = []
    for (const i of g.rows) rows.push([ss[ids[i]].code, pred0[i], pred1[i], pred1i[i], predR[i], pred2g[i], pred2p[i]])
    rowsOut.push([g.j, rows])
  }
  predictions[h] = rowsOut
  results[h] = {
    horizon: h, trainGroups: tg.length, valGroups: vg.length, testGroups: testG(h).length, rows: panel.rowsCount,
    targets: { rows: T.rows, industryFallback: T.fallback, minSector: MIN_SECTOR },
    M0: { ...m0meta, eval: evalOut.M0 },
    M1: { t: m1.t, valByT: m1.valByT, trainRows: m1.trainRows, config: CONFIG, trees: m1.trees, eval: evalOut.M1 },
    M1IND: { t: m1i.t, valByT: m1i.valByT, trainRows: m1i.trainRows, config: CONFIG, trees: m1i.trees, eval: evalOut.M1IND },
    M1RIDGE: { lambda: ridge.lambda, valRankIC: ridge.rankIC, w: [...ridge.w], mean: [...ridge.mean], sd: [...ridge.sd], ybar: ridge.ybar, eval: evalOut.M1RIDGE },
    M2: {
      classifierT: mP.t,
      classifier: { loss: 'logloss', t: mP.t, F0: mP.F0, p0: mP.p0, trees: mP.trees, valByT: mP.path, valLogLoss: mP.logLoss, valBrier: mP.brier },
      calibrationBrier: { raw: rawBrier, calibrated: calBrier }, calibrationLogLoss: { raw: rawLogLoss, calibrated: calLogLoss }, isotonic: { xs: cal.xs, ys: cal.ys },
      uT: mU.t, dT: mD.t, uVal: mU.valByT, dVal: mD.valByT, uTrees: mU.trees, dTrees: mD.trees, eval: evalOut.M2,
    },
    eval: evalOut,
  }
  // verify 4.1 reproduction for h=5 (only on frozen panel where dailyModel is defined)
  if (h === 5 && order_ok()) {
    const dm = read('dailyModel')
    const same = JSON.stringify(m0.trees) === JSON.stringify(dm.trees)
    results[h].reproduce41 = { treesEqual: same, t: m0.t, prior: m0.prior, scale: m0.scale, brier: m0.brier, refBrier: dm.brier, refT: dm.t }
    console.log('reproduce 4.1 trees equal:', same)
  }
}
function order_ok() { return !END || END === '2026-12-10' }

save('scores42_5', { models: ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2GROSS', 'M2P'], rows: predictions[5] })
save('scores42_10', { models: ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2GROSS', 'M2P'], rows: predictions[10] })
save('models42', { generated: new Date().toISOString(), end: END || dates.at(-1), dataWindow: { first: dates[0], last: dates.at(-1) }, panel: out.panel, config: CONFIG, minSector: MIN_SECTOR, results })

// summary CSV
const lines = [['持有期', '模型', '年份', '信号日数', 'RankIC(可交易)', 'RankIC(全样本)', '前十分位价差', 'AUC(合并)', '日均AUC', '准确率', '多数类基线', 'Brier', '高分组上涨率', '校准Brier', '命中']]
for (const h of [5, 10]) for (const m of ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2']) {
  const e = results[h].eval[m]
  for (const yr of ['2025', '2026', 'all']) {
    const r = e[yr]; const d = e.direction?.[yr]
    lines.push([h, m, yr, r.days, r.rankIC_tradable?.mean ?? '', r.rankIC_all?.mean ?? '', r.topDecileSpread ?? '', d?.aucAgg ?? '', d?.dailyAUC ?? '', d?.accuracy ?? '', d?.majority ?? '', d?.brier ?? '', d?.hit ?? '', m === 'M2' ? e.calibration?.[yr]?.brierCal ?? '' : '', m === 'M2' ? e.calibration?.[yr]?.hitCal ?? '' : ''])
  }
}
fs.writeFileSync(ROOT + '4.2模型对照.csv', '\ufeff' + lines.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n'))
console.log('saved scores/models; train rows', trainG(5).length, 'val', valG(5).length, 'test', testG(5).length)
