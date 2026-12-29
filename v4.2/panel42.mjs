// 4.2 panel: 16 frozen dailyModel inputs + 5d/10d direction labels & continuous returns.
// Signal dates are every 5 trading days (same dates for h=5 and h=10, so the comparison is paired).
import { fields as names, point } from './dailyModel.mjs'
import { accounts, clamp } from './signal.mjs'
import { guards } from './filters4.mjs'
import { history42 } from './history42.mjs'

export const STEP = 5
export const HORIZONS = [5, 10]

export function buildPanel({ end = null } = {}) {
  const db = history42({ end })
  const dates = db.index.map(x => x[0])
  const ss = Object.values(db.stocks)
  const K = names.length
  const groups = []
  for (let j = 60; j + 5 < dates.length; j += STEP) groups.push({ j, d: dates[j], rows: [], yearOK: { 5: false, 10: false }, idx: groups.length })
  const N = groups.length * ss.length
  const X = Array.from({ length: K }, () => new Float32Array(N))
  const ids = new Uint16Array(N)
  const y5 = new Int8Array(N).fill(-1), y10 = new Int8Array(N).fill(-1)
  const r5 = new Float32Array(N).fill(NaN), r10 = new Float32Array(N).fill(NaN)
  const src = new Uint8Array(N) // 0 empty, 1 feature ok
  const elig = new Uint8Array(N) // passes 4.1 live guards on the signal day
  const reason = { 5: {}, 10: {} }
  const bump = (h, k) => { reason[h][k] = (reason[h][k] || 0) + 1 }
  let n = 0, skipped = 0
  const stocksWithRows = new Set()
  console.time('panel42')
  for (const g of groups) {
    g.yearOK[5] = dates[g.j + 5] !== undefined && dates[g.j].slice(0, 4) === dates[g.j + 5].slice(0, 4)
    g.yearOK[10] = dates[g.j + 10] !== undefined && dates[g.j].slice(0, 4) === dates[g.j + 10].slice(0, 4)
  }
  for (let t = 0; t < ss.length; t++) {
    const s = ss[t]
    for (const g of groups) {
      const d = g.d, i = s.pos(d)
      if (!(i >= 1)) continue
      const b = s.at(i), prev = s.at(i - 1)
      if (!b || !prev || !(prev[4] > 0)) continue
      const delta = Math.round((b[4] / prev[4] - 1) * 1e4) / 1e4
      const x = point(s, b, delta)
      if (!x) { skipped++; continue }
      for (let k = 0; k < K; k++) X[k][n] = x[k]
      ids[n] = t; src[n] = 1
      const gq = guards(s, { date: d, close: b[2], money: b[5], turn: b[6], change: Math.round((b[4] / prev[4] - 1) * 1e4) / 100, st: b[7] === 1 })
      elig[n] = gq.reasons.length === 0 ? 1 : 0
      stocksWithRows.add(t)
      g.rows.push(n)
      // labels
      for (const h of HORIZONS) {
        const entryDate = dates[g.j + 1], exitDate = dates[g.j + h]
        const yArr = h === 5 ? y5 : y10, rArr = h === 5 ? r5 : r10
        if (!entryDate || !exitDate) { bump(h, 'no_calendar'); continue }
        const iEntry = s.pos(entryDate), iExit = s.pos(exitDate)
        const entry = iEntry === undefined ? undefined : s.at(iEntry)
        const exit = iExit === undefined ? undefined : s.at(iExit)
        const delisted = s.out && s.out <= exitDate
        if (!entry || entry[0] !== entryDate) { bump(h, delisted ? 'delisted_before_entry' : 'no_entry'); if (!delisted && h === 5) yArr[n] = -1; continue }
        if (!exit) {
          if (delisted) { bump(h, 'delisted_before_exit'); yArr[n] = 0 /* conservative, same as 4.0 */ }
          else bump(h, 'no_exit_suspended')
          if (!delisted) continue
          continue
        }
        if (exit[0] !== exitDate) { bump(h, 'exit_date_mismatch'); continue }
        // direction label: same rule as 4.0 (adjusted close at exit > adjusted open at entry)
        yArr[n] = exit[4] > entry[3] ? 1 : 0
        // continuous return: t+h adjusted close / t+1 adjusted open - 1
        rArr[n] = exit[4] / entry[3] - 1
        if (Number.isFinite(rArr[n])) bump(h, 'valid_return')
      }
      n++
    }
  }
  console.timeEnd('panel42')
  return { db, dates, ss, K, N, X, ids, y5, y10, r5, r10, src, elig, groups, usable: n, skipped, reason, rowsCount: n }
}

// Cross-sectional means on a signal date: equal-weight market return and industry mean return.
export function crossSectionMeans(ss, groups, ids, r, group, opts = {}) {
  const { minSector = 5 } = opts
  let sum = 0, cnt = 0
  const secSum = new Map(), secCnt = new Map()
  for (const i of group.rows) {
    const v = r[i]
    if (!Number.isFinite(v)) continue
    sum += v; cnt++
    const sec = ss[ids[i]].sector || '未知'
    secSum.set(sec, (secSum.get(sec) || 0) + v); secCnt.set(sec, (secCnt.get(sec) || 0) + 1)
  }
  const market = cnt ? sum / cnt : NaN
  return { market, cnt, secMean: sec => (secCnt.get(sec) || 0) >= minSector ? secSum.get(sec) / secCnt.get(sec) : market, secCnt }
}
