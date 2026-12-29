// 4.2 history overlay: frozen 4.1 library + incremental partition (2026-12-11..2026-12-28).
// The frozen library is read-only; the incremental bars come from data/inc42.gz (backfill42.mjs).
import { history } from './history.mjs'
import { read } from './sources.mjs'

function newListingStock(code, x, incBars, fin4) {
  const byDate = new Map(incBars.map((b, i) => [b[0], i]))
  const fin = []
  for (const v of Object.values(fin4[code] || {})) if (Array.isArray(v)) fin.push(v)
  fin.sort((a, b) => a[0].localeCompare(b[0]))
  const n = incBars.length
  return {
    code, name: x.name, sector: x.sector || '新上市', venue: x.venue, listed: x.listed, out: x.out || '', old: '', asof: incBars.at(-1)?.[0] || '',
    fin, n, first: incBars[0]?.[0] || '', last: incBars.at(-1)?.[0] || '',
    at(i) { if (i < 0) i += n; if (!Number.isInteger(i) || i < 0 || i >= n) return undefined; return incBars[i] },
    pos(d) { return byDate.get(d) },
  }
}

export function history42({ end = null } = {}) {
  // Frozen window: return the untouched 4.1 loader (exact E0 reproduction).
  if (end && end <= '2026-12-10') return history()
  const base = history()
  const inc = read('inc42', null)
  if (!inc || !inc.window) throw Error('缺少增量数据 data/inc42.gz，请先运行 node backfill42.mjs')
  const oldDates = base.index.map(x => x[0])
  const incDates = inc.window.dates.filter(d => !oldDates.includes(d))
  const idx42 = read('index42', { rows: [] })
  const idxMap = new Map((idx42.rows || []).map(r => [r[0], r]))
  const index = base.index.concat(incDates.map(d => idxMap.get(d) ? [d, idxMap.get(d)[1], idxMap.get(d)[2]] : [d, NaN, NaN]))
  const dates = index.map(x => x[0])
  const fin4 = read('finance4', {})
  const stocks = {}
  for (const [code, s] of Object.entries(base.stocks)) {
    const incBars = inc.stocks[code]?.bars || []
    if (!incBars.length) { stocks[code] = s; continue }
    const oldN = s.n
    const n = oldN + incBars.length
    const incPos = new Map(incBars.map((b, i) => [b[0], oldN + i]))
    const out = {
      ...s,
      n,
      last: incBars.at(-1)[0],
      asof: incBars.at(-1)[0],
      oldN,
      at(i) {
        if (i < 0) i += n
        if (!Number.isInteger(i) || i < 0 || i >= n) return undefined
        return i < oldN ? s.at(i) : incBars[i - oldN]
      },
      pos(d) {
        if (d <= (s.last || '')) return s.pos(d)
        return incPos.get(d)
      },
    }
    stocks[code] = out
  }
  for (const [code, x] of Object.entries(inc.stocks)) {
    if (stocks[code]) continue
    stocks[code] = newListingStock(code, x, x.bars || [], fin4)
  }
  if (end) {
    const keep = dates.findLastIndex(d => d <= end)
    if (keep < 0) throw Error('end 早于数据起点')
    const endDate = dates[keep]
    const cut = {}
    for (const [code, s] of Object.entries(stocks)) {
      if (s.last <= endDate) { cut[code] = s; continue }
      // trim a stock whose new bars extend beyond end
      let hi = s.n
      while (hi > 0 && s.at(hi - 1)[0] > endDate) hi--
      if (!hi) continue
      const kept = Array.from({ length: hi }, (_, i) => s.at(i))
      const byDate = new Map(kept.map((b, i) => [b[0], i]))
      cut[code] = {
        ...s, n: hi, last: kept.at(-1)[0], asof: kept.at(-1)[0],
        at(i) { if (i < 0) i += hi; return Number.isInteger(i) && i >= 0 && i < hi ? kept[i] : undefined },
        pos(d) { return byDate.get(d) },
      }
    }
    return { ...base, index: index.slice(0, keep + 1), dates: dates.slice(0, keep + 1), stocks: cut, end: endDate }
  }
  return { ...base, index, dates, stocks, end: dates.at(-1) }
}
