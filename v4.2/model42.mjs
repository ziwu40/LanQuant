// 4.2 modelling core: same shallow GBDT as 4.1 for classification and squared-error regression,
// ridge baseline, isotonic calibration, RankIC/AUC metrics. No random seeds are used here.
import { read } from './sources.mjs'

export const clamp = (x, l, h) => Math.min(h, Math.max(l, x))

export function aucPairs(pairs) {
  const p = pairs.filter(([s, y]) => Number.isFinite(s) && (y === 0 || y === 1)).sort((a, b) => a[0] - b[0])
  let below = 0, win = 0, pos = 0
  for (let i = 0; i < p.length;) {
    let j = i, up = 0
    while (j < p.length && p[j][0] === p[i][0]) { up += p[j][1]; j++ }
    const neg = j - i - up
    win += up * (below + neg / 2); pos += up; below += neg; i = j
  }
  return pos && below ? win / pos / below : null
}

export function rankAvg(values) {
  const idx = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0])
  const ranks = new Array(values.length)
  for (let i = 0; i < idx.length;) {
    let j = i
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++
    const r = (i + j) / 2 + 1
    for (let k = i; k <= j; k++) ranks[idx[k][1]] = r
    i = j + 1
  }
  return ranks
}

export function pearson(a, b) {
  const n = a.length
  if (n < 3) return null
  let sa = 0, sb = 0
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i] }
  const ma = sa / n, mb = sb / n
  let va = 0, vb = 0, cov = 0
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; cov += x * y; va += x * x; vb += y * y }
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : null
}

export function spearman(pairs) {
  const xs = pairs.map(x => x[0]), ys = pairs.map(x => x[1])
  return pearson(rankAvg(xs), rankAvg(ys))
}

// ---- forest fitting (replicates walk41/train4 exactly for classification) ----
export function fitForest({ X, K, rows, residual, config, steps = 40, onTree }) {
  const B = config.bins, minLeaf = config.minLeaf, lambda = config.lambda, lr = config.lr ?? 0.24
  const cuts = X.map(v => {
    const sample = []
    for (let j = 0; j < rows.length; j += 13) sample.push(v[rows[j]])
    sample.sort((a, b) => a - b)
    return Array.from({ length: B - 1 }, (_, k) => sample[Math.floor(sample.length * (k + 1) / B)])
  })
  const bins = X.map((v, k) => {
    const out = new Uint8Array(X[0].length), c = cuts[k]
    for (const i of rows) {
      let l = 0, r = B - 1
      while (l < r) { const m = (l + r) >> 1; if (v[i] <= c[m]) r = m; else l = m + 1 }
      out[i] = l
    }
    return out
  })
  const res = residual
  const side = (i, t) => X[t.k][i] <= t.cut
  const move = (i, t) => { const z = side(i, t) ? t.a : t.b; return side(i, z) ? z.a : z.b }
  const defCut = cuts[0][Math.max(0, Math.floor(B / 2) - 1)]
  function split(idx) {
    let total = 0
    for (const i of idx) total += res[i]
    let best = { gain: -Infinity, k: 0, cut: defCut, a: lr * total / (idx.length + lambda), b: lr * total / (idx.length + lambda) }
    for (let k = 0; k < K; k++) {
      const f = bins[k], count = new Int32Array(B), sums = new Float64Array(B)
      for (let z = 0; z < idx.length; z++) { const i = idx[z], h = f[i]; count[h]++; sums[h] += res[i] }
      let a = 0, left = 0
      for (let h = 0; h < B - 1; h++) {
        a += count[h]; left += sums[h]
        const b = idx.length - a
        if (a < minLeaf || b < minLeaf) continue
        const right = total - left, gain = left ** 2 / (a + lambda) + right ** 2 / (b + lambda)
        if (gain > best.gain) best = { gain, k, cut: cuts[k][h], a: lr * left / (a + lambda), b: lr * right / (b + lambda) }
      }
    }
    return best
  }
  const trees = []
  for (let t = 1; t <= steps; t++) {
    const root = split(rows), a = rows.filter(i => side(i, root)), b = rows.filter(i => !side(i, root))
    const tree = { k: root.k, cut: root.cut, a: split(a), b: split(b) }
    trees.push(tree)
    for (const i of rows) res[i] -= move(i, tree)
    if (onTree) onTree(t, tree, move)
  }
  return { trees, move }
}

export function forestPredict(trees, move, i) { let s = 0; for (const t of trees) s += move(i, t); return s }

// ---- classification: 4.1 protocol (prior=0.5 family, Brier on validation) ----
export function fitClassifier(panel, { h, config, trainGroups, valGroups, steps = 40 }) {
  const { X, K, N, y5, y10, groups } = panel
  const Y = h === 5 ? y5 : y10
  const stats = new Map()
  for (const g of trainGroups) { let n = 0, up = 0; for (const i of g.rows) if (Y[i] >= 0) { n++; up += Y[i] } stats.set(g, { n, up }) }
  const rows = [], res = new Float64Array(N)
  let base = 0
  for (const g of trainGroups) {
    const st = stats.get(g)
    for (const i of g.rows) if (Y[i] >= 0) { rows.push(i); base += Y[i]; res[i] = Y[i] - st.up / st.n }
  }
  base /= rows.length
  const snaps = {}
  const valFit = new Float64Array(N)
  const { trees, move } = fitForest({
    X, K, rows, residual: res, config, steps,
    onTree: (t, tree, mv) => { for (const g of valGroups) for (const i of g.rows) valFit[i] += mv(i, tree); if ([8, 20, 40].includes(t)) snaps[t] = Float64Array.from(valFit) },
  })
  const path = []
  for (const t of [8, 20, 40]) {
    if (!snaps[t]) continue
    const f = snaps[t]
    for (const prior of [base, (base + 0.5) / 2, 0.5]) for (const scale of [0.5, 1, 1.5]) {
      let loss = 0, count = 0
      for (const g of valGroups) for (const i of g.rows) if (Y[i] >= 0) { loss += (clamp(prior + scale * f[i], 0.12, 0.88) - Y[i]) ** 2; count++ }
      path.push({ t, prior, scale, brier: loss / count })
    }
  }
  path.sort((a, b) => a.brier - b.brier)
  const best = path.find(z => z.prior === 0.5)
  return { h, t: best.t, prior: best.prior, scale: best.scale, brier: best.brier, base, trees: trees.slice(0, best.t), allTrees: trees, path, config, trainRows: rows.length, move }
}

export function classifierPredict(model, i) {
  let u = 0
  for (const t of model.trees) u += model.move(i, t)
  return clamp(model.prior + model.scale * u, 0.12, 0.88)
}

// ---- logistic-loss gradient boosting (Newton leaves) for M2 stage 1 ----
// Task book: M2 classification uses log loss, magnitude uses regression. Same depth/minLeaf/lambda/lr/bins.
export const sigmoid = x => 1 / (1 + Math.exp(-x))
export function fitLogisticForest({ X, K, rows, y, F0, config, steps = 40, onTree }) {
  const B = config.bins, minLeaf = config.minLeaf, lambda = config.lambda, lr = config.lr ?? 0.24
  const cuts = X.map(v => {
    const sample = []
    for (let j = 0; j < rows.length; j += 13) sample.push(v[rows[j]])
    sample.sort((a, b) => a - b)
    return Array.from({ length: B - 1 }, (_, k) => sample[Math.floor(sample.length * (k + 1) / B)])
  })
  const bins = X.map((v, k) => {
    const out = new Uint8Array(X[0].length), c = cuts[k]
    for (const i of rows) {
      let l = 0, r = B - 1
      while (l < r) { const m = (l + r) >> 1; if (v[i] <= c[m]) r = m; else l = m + 1 }
      out[i] = l
    }
    return out
  })
  const side = (i, t) => X[t.k][i] <= t.cut
  const move = (i, t) => { const z = side(i, t) ? t.a : t.b; return side(i, z) ? z.a : z.b }
  const defCut = cuts[0][Math.max(0, Math.floor(B / 2) - 1)]
  const fit = new Float64Array(X[0].length)
  for (const i of rows) fit[i] = F0
  const grad = new Float64Array(X[0].length), hess = new Float64Array(X[0].length)
  function split(idx) {
    let total = 0, totalH = 0
    for (const i of idx) { total += grad[i]; totalH += hess[i] }
    let best = { gain: -Infinity, k: 0, cut: defCut, a: lr * total / (totalH + lambda), b: lr * total / (totalH + lambda) }
    for (let k = 0; k < K; k++) {
      const f = bins[k], count = new Int32Array(B), sums = new Float64Array(B), hs = new Float64Array(B)
      for (let z = 0; z < idx.length; z++) { const i = idx[z], h = f[i]; count[h]++; sums[h] += grad[i]; hs[h] += hess[i] }
      let cnt = 0, left = 0, leftH = 0
      for (let h = 0; h < B - 1; h++) {
        cnt += count[h]; left += sums[h]; leftH += hs[h]
        const cntR = idx.length - cnt
        if (cnt < minLeaf || cntR < minLeaf) continue
        const right = total - left, rightH = totalH - leftH
        const gain = left * left / (leftH + lambda) + right * right / (rightH + lambda)
        if (gain > best.gain) best = { gain, k, cut: cuts[k][h], a: lr * left / (leftH + lambda), b: lr * right / (rightH + lambda) }
      }
    }
    return best
  }
  const trees = []
  for (let t = 1; t <= steps; t++) {
    for (const i of rows) { const p = sigmoid(fit[i]); grad[i] = y[i] - p; hess[i] = Math.max(1e-6, p * (1 - p)) }
    const root = split(rows), a = rows.filter(i => side(i, root)), b = rows.filter(i => !side(i, root))
    const tree = { k: root.k, cut: root.cut, a: split(a), b: split(b) }
    trees.push(tree)
    for (const i of rows) fit[i] += move(i, tree)
    if (onTree) onTree(t, tree, move)
  }
  return { trees, move }
}
export function fitLogistic(panel, { h, config, trainGroups, valGroups, steps = 40 }) {
  const { X, K, N, y5, y10 } = panel
  const Y = h === 5 ? y5 : y10
  const rows = [], y = new Float64Array(N)
  let up = 0
  for (const g of trainGroups) for (const i of g.rows) if (Y[i] >= 0) { rows.push(i); y[i] = Y[i]; up += Y[i] }
  const p0 = up / rows.length, F0 = Math.log(p0 / (1 - p0))
  const snaps = {}
  const valF = new Float64Array(N).fill(F0)
  const { trees, move } = fitLogisticForest({
    X, K, rows, y, F0, config, steps,
    onTree: (t, tree, mv) => { for (const g of valGroups) for (const i of g.rows) valF[i] += mv(i, tree); if ([8, 20, 40].includes(t)) snaps[t] = Float64Array.from(valF) },
  })
  const path = []
  for (const t of [8, 20, 40]) {
    if (!snaps[t]) continue
    const f = snaps[t]
    let ll = 0, br = 0, n = 0
    for (const g of valGroups) for (const i of g.rows) if (Y[i] >= 0) {
      const p = sigmoid(f[i])
      ll -= Y[i] ? Math.log(Math.max(1e-12, p)) : Math.log(Math.max(1e-12, 1 - p))
      br += (p - Y[i]) ** 2; n++
    }
    path.push({ t, logLoss: ll / n, brier: br / n })
  }
  path.sort((a, b) => a.logLoss - b.logLoss)
  const best = path[0]
  const pred = new Float64Array(N)
  const treesBest = trees.slice(0, best.t)
  for (let i = 0; i < N; i++) if (panel.src[i]) {
    let f = F0
    for (const t of treesBest) f += move(i, t)
    pred[i] = sigmoid(f)
  }
  return { h, t: best.t, F0, p0, logLoss: best.logLoss, brier: best.brier, path, trees: treesBest, allTrees: trees, trainRows: rows.length, pred, move }
}

// ---- regression forest (squared error); target array is precomputed and already relative ----
export function fitRegression(panel, { config, target, trainGroups, valGroups, selectBy = 'rankIC', steps = 40, firstT = 8 }) {
  const { X, K, N, groups } = panel
  const rows = [], res = new Float64Array(N)
  for (const g of trainGroups) for (const i of g.rows) if (Number.isFinite(target[i])) { rows.push(i); res[i] = target[i] }
  const snaps = {}
  const valFit = new Float64Array(N)
  const { trees, move } = fitForest({
    X, K, rows, residual: res, config, steps,
    onTree: (t, tree, mv) => { for (const g of valGroups) for (const i of g.rows) if (Number.isFinite(target[i])) valFit[i] += mv(i, tree); if ([firstT, 20, 40].includes(t)) snaps[t] = Float64Array.from(valFit) },
  })
  const valByT = []
  for (const t of [firstT, 20, 40]) {
    if (!snaps[t]) continue
    const f = snaps[t]
    if (selectBy === 'mse') {
      let s = 0, n = 0
      for (const g of valGroups) for (const i of g.rows) if (Number.isFinite(target[i])) { s += (clamp(f[i], -0.5, 0.5) - target[i]) ** 2; n++ }
      valByT.push({ t, mse: s / n, n })
    } else {
      const ics = []
      for (const g of valGroups) {
        const pairs = []
        for (const i of g.rows) if (Number.isFinite(target[i])) pairs.push([f[i], target[i]])
        const ic = pairs.length >= 30 ? spearman(pairs) : null
        if (ic !== null) ics.push(ic)
      }
      valByT.push({ t, rankIC: ics.reduce((a, b) => a + b, 0) / ics.length, days: ics.length })
    }
  }
  valByT.sort((a, b) => selectBy === 'mse' ? a.mse - b.mse : b.rankIC - a.rankIC)
  const best = valByT[0]
  return { t: best.t, trees: trees.slice(0, best.t), allTrees: trees, valByT, config, trainRows: rows.length, move, selectBy }
}

export function regPredict(model, i, clip = 0.5) {
  let u = 0
  for (const t of model.trees) u += model.move(i, t)
  return clamp(u, -clip, clip)
}

// ---- ridge regression on standardized features ----
export function fitRidge(panel, { target, trainGroups, valGroups, lambdas = [1, 10, 100] }) {
  const { X, K, N, groups } = panel
  const rows = []
  for (const g of trainGroups) for (const i of g.rows) if (Number.isFinite(target[i])) rows.push(i)
  const mean = new Float64Array(K), sd = new Float64Array(K)
  for (const i of rows) for (let k = 0; k < K; k++) mean[k] += X[k][i]
  for (let k = 0; k < K; k++) mean[k] /= rows.length
  for (const i of rows) for (let k = 0; k < K; k++) { const z = X[k][i] - mean[k]; sd[k] += z * z }
  for (let k = 0; k < K; k++) sd[k] = Math.sqrt(sd[k] / rows.length) || 1
  const A = Array.from({ length: K }, () => new Float64Array(K)), B = new Float64Array(K)
  let ybar = 0
  for (const i of rows) {
    ybar += target[i]
    const z = new Float64Array(K)
    for (let k = 0; k < K; k++) z[k] = (X[k][i] - mean[k]) / sd[k]
    for (let a = 0; a < K; a++) { B[a] += z[a] * target[i]; for (let b = 0; b < K; b++) A[a][b] += z[a] * z[b] }
  }
  ybar /= rows.length
  const solve = lam => {
    const M = A.map((r, i) => { const c = Float64Array.from(r); c[i] += lam; return c })
    const b = Float64Array.from(B)
    // gaussian elimination
    for (let i = 0; i < K; i++) {
      let p = i
      for (let r = i + 1; r < K; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r
      ;[M[i], M[p]] = [M[p], M[i]]; [b[i], b[p]] = [b[p], b[i]]
      const d = M[i][i] || 1e-12
      for (let r = i + 1; r < K; r++) { const f = M[r][i] / d; if (!f) continue; for (let c = i; c < K; c++) M[r][c] -= f * M[i][c]; b[r] -= f * b[i] }
    }
    const w = new Float64Array(K)
    for (let i = K - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < K; c++) s -= M[i][c] * w[c]; w[i] = s / (M[i][i] || 1e-12) }
    return w
  }
  const predFn = (w, i) => { let s = ybar; for (let k = 0; k < K; k++) s += w[k] * (X[k][i] - mean[k]) / sd[k]; return s }
  let best = null
  for (const lam of lambdas) {
    const w = solve(lam)
    const ics = []
    for (const g of valGroups) {
      const pairs = []
      for (const i of g.rows) if (Number.isFinite(target[i])) pairs.push([predFn(w, i), target[i]])
      const ic = pairs.length >= 30 ? spearman(pairs) : null
      if (ic !== null) ics.push(ic)
    }
    const rankIC = ics.reduce((a, b) => a + b, 0) / ics.length
    if (!best || rankIC > best.rankIC) best = { lam, w, rankIC }
  }
  return { lambda: best.lam, w: best.w, mean, sd, ybar, rankIC: best.rankIC }
}

export function ridgePredict(m, i, X) { let s = m.ybar; for (let k = 0; k < m.w.length; k++) s += m.w[k] * (X[k][i] - m.mean[k]) / m.sd[k]; return s }

// ---- isotonic calibration (PAVA), fitted only on validation predictions ----
export function fitIsotonic(pairs) {
  const agg = new Map()
  for (const [s, y] of pairs) { const k = Math.round(s * 1e6) / 1e6; if (!agg.has(k)) agg.set(k, { x: k, sum: 0, n: 0 }); const a = agg.get(k); a.sum += y; a.n++ }
  const pts = [...agg.values()].sort((a, b) => a.x - b.x).map(a => ({ x: a.x, sum: a.sum, n: a.n }))
  const blocks = []
  for (const p of pts) {
    blocks.push({ x: p.x, sum: p.sum, n: p.n })
    while (blocks.length > 1 && blocks.at(-2).sum / blocks.at(-2).n > blocks.at(-1).sum / blocks.at(-1).n) {
      const b = blocks.pop(), a = blocks.pop()
      blocks.push({ x: b.x, sum: a.sum + b.sum, n: a.n + b.n })
    }
  }
  // Each block covers raw scores from its first x to its last x; collapse to (xmax, value) step function.
  const xs = blocks.map(b => b.x), ys = blocks.map(b => b.sum / b.n)
  function predict(s) {
    let lo = 0, hi = xs.length - 1, ans = -1
    while (lo <= hi) { const m = (lo + hi) >> 1; if (xs[m] <= s) { ans = m; lo = m + 1 } else hi = m - 1 }
    if (ans < 0) return ys[0]
    return ys[ans]
  }
  return { xs, ys, predict, blocks: blocks.map(b => ({ x: b.x, n: b.n, y: b.sum / b.n })) }
}

// ---- evaluation helpers ----
export function dailyRankIC(panel, pred, { r, groups: gs, minN = 30 }) {
  const ics = []
  for (const g of gs) {
    const pairs = []
    for (const i of g.rows) if (Number.isFinite(r[i]) && Number.isFinite(pred[i])) pairs.push([pred[i], r[i]])
    if (pairs.length >= minN) { const ic = spearman(pairs); if (ic !== null) ics.push(ic) }
  }
  if (!ics.length) return null
  const mean = ics.reduce((a, b) => a + b, 0) / ics.length
  const sd = Math.sqrt(ics.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, ics.length - 1))
  return { mean, sd, pos: ics.filter(x => x > 0).length / ics.length, days: ics.length, series: ics }
}

export function decileSpread(panel, pred, r, gs) {
  const sp = []
  for (const g of gs) {
    const rows = []
    for (const i of g.rows) if (Number.isFinite(r[i]) && Number.isFinite(pred[i])) rows.push([pred[i], r[i]])
    if (rows.length < 30) continue
    rows.sort((a, b) => b[0] - a[0])
    const k = Math.max(1, Math.floor(rows.length * 0.1))
    const top = rows.slice(0, k), bot = rows.slice(-k)
    sp.push(top.reduce((s, x) => s + x[1], 0) / k - bot.reduce((s, x) => s + x[1], 0) / k)
  }
  return sp.length ? { mean: sp.reduce((a, b) => a + b, 0) / sp.length, days: sp.length } : null
}

export function directionStats(panel, pred, { h, groups: gs }) {
  const Y = h === 5 ? panel.y5 : panel.y10
  let size = 0, up = 0, correct = 0, loss = 0, high = 0, hit = 0, hiN = 0
  const hist = new Map()
  const dailyAuc = []
  for (const g of gs) {
    for (const i of g.rows) if (Y[i] >= 0 && Number.isFinite(pred[i])) {
      const p = pred[i], y = Y[i]
      size++; up += y; correct += +(Number(p >= 0.5) === y); loss += (p - y) ** 2
      if (p >= 0.51) { high++; hit += y; hiN++ }
      const k = Math.round(p * 1e4) / 1e4
      if (!hist.has(k)) hist.set(k, [0, 0]); const hh = hist.get(k); hh[0]++; hh[1] += y
    }
    const pairs = []
    for (const i of g.rows) if (Y[i] >= 0 && Number.isFinite(pred[i])) pairs.push([pred[i], Y[i]])
    const a = pairs.length >= 30 ? aucPairs(pairs) : null
    if (a !== null) dailyAuc.push(a)
  }
  const rate = up / size
  // calibration table by decile of predicted score
  const calRows = []
  const pairsAll = []
  for (const g of gs) for (const i of g.rows) if (Y[i] >= 0 && Number.isFinite(pred[i])) pairsAll.push([pred[i], Y[i]])
  pairsAll.sort((a, b) => a[0] - b[0])
  for (let b = 0; b < 10; b++) {
    const seg = pairsAll.slice(Math.floor(b * pairsAll.length / 10), Math.floor((b + 1) * pairsAll.length / 10))
    if (seg.length) calRows.push({ bin: b + 1, n: seg.length, predMean: seg.reduce((s, x) => s + x[0], 0) / seg.length, upRate: seg.reduce((s, x) => s + x[1], 0) / seg.length })
  }
  return {
    size, rate, majority: Math.max(rate, 1 - rate), accuracy: correct / size, brier: loss / size,
    aucAgg: aucPairs(pairsAll),
    dailyAUC: dailyAuc.reduce((a, b) => a + b, 0) / dailyAuc.length, dailyAucDays: dailyAuc.length,
    high: hiN, hit: hiN ? hit / hiN : null, tie: Math.max(...[...hist.values()].map(v => v[0])), calibration: calRows,
    byDate: dailyAuc,
  }
}
