// 4.2 CSI800 benchmark (Sohu zs_000906 primary; Tencent qfqline + quote fallback when Sohu 503/partial).
// - Initial fetch: 2026-10-01..2026-12-28 (frozen 4.1 index overlap check, 46 dates / 0 mismatch).
// - Forward refresh: refreshIndex42({ toDate }) appends only dates after the last stored date, after 15:05 local
//   on a completed trading day (never writes an intraday row). Called by track42 at 19:35 before the paper ledger,
//   so the paper tracking's benchmark column stays current automatically.
// CLI: node index42.mjs [--to YYYY-MM-DD] [--check]
import { read, save, day } from './sources.mjs'
import { openDay } from './market4.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const ymd = d => d.replaceAll('-', '')
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10)
const localNow = () => {
  const t = new Date(Date.now() + 28800000)
  return { date: t.toISOString().slice(0, 10), hhmm: t.getUTCHours() * 100 + t.getUTCMinutes() }
}
const prevOpenDay = (d, maxBack = 20) => {
  let x = d
  for (let i = 0; i < maxBack; i++) { x = addDays(x, -1); if (openDay(x)) return x }
  return addDays(d, -1)
}

async function fetchSohu(startYmd, endYmd, attempts = 8) {
  const url = `https://q.stock.sohu.com/hisHq?code=zs_000906&start=${startYmd}&end=${endYmd}&stat=1&order=D&period=d&rt=json`
  let j = null, last = ''
  for (let a = 0; a < attempts; a++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://q.stock.sohu.com/' }, signal: AbortSignal.timeout(15000) })
      if (r.status === 503 || r.status === 429) { last = 'HTTP ' + r.status; await wait(4000 * (a + 1)); continue }
      if (!r.ok) { last = 'HTTP ' + r.status; await wait(1500 * (a + 1)); continue }
      j = JSON.parse(new TextDecoder('gb18030').decode(await r.arrayBuffer()))
      break
    } catch (e) { last = e.message; await wait(2500 * (a + 1)) }
  }
  if (!j) throw Error('Sohu index fetch failed: ' + last)
  const hq = (Array.isArray(j) ? j[0] : j).hq || []
  if (!hq.length) throw Error('Sohu index returned no rows: ' + JSON.stringify(j).slice(0, 120))
  return hq.map(x => [String(x[0]), +x[1], +x[2]]).filter(x => /^\d{4}-\d\d-\d\d$/.test(x[0]) && Number.isFinite(x[1]) && Number.isFinite(x[2]) && x[2] > 0).sort((a, b) => a[0].localeCompare(b[0]))
}

// Fallback: Tencent free CSI800 daily kline (sh000906) + realtime quote for today's close.
async function fetchTencent(startDate, toDate, attempts = 3) {
  const rows = new Map()
  let last = ''
  const n = Math.max(20, Math.min(120, Math.round((Date.parse(toDate) - Date.parse(startDate)) / 864e5) + 12))
  for (let a = 0; a < attempts; a++) {
    try {
      const r = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=sh000906,day,,,${n},qfq`, { headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' }, signal: AbortSignal.timeout(15000) })
      if (!r.ok) { last = 'HTTP ' + r.status; await wait(1500 * (a + 1)); continue }
      const j = JSON.parse(await r.text())
      const d = j?.data?.sh000906 || {}
      for (const x of (d.qfqday || d.day || [])) {
        const dd = String(x[0]); if (!/^\d{4}-\d\d-\d\d$/.test(dd) || dd > toDate) continue
        const o = +x[1], c = +x[2]
        if (Number.isFinite(o) && Number.isFinite(c) && c > 0) rows.set(dd, [dd, o, c])
      }
      last = ''
      break
    } catch (e) { last = e.message; await wait(1500 * (a + 1)) }
  }
  if (!rows.has(toDate)) {
    try {
      const r = await fetch('https://qt.gtimg.cn/q=sh000906', { headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' }, signal: AbortSignal.timeout(10000) })
      if (r.ok) {
        const txt = new TextDecoder('gb18030').decode(await r.arrayBuffer())
        const f = txt.split('~')
        const t = String(f[30] || ''), dd = t.length >= 8 ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : ''
        const hhmm = t.length >= 12 ? +t.slice(8, 12) : 0
        const o = +f[5], c = +f[3]
        if (dd === toDate && hhmm >= 1500 && Number.isFinite(o) && Number.isFinite(c) && c > 0) rows.set(dd, [dd, o, c])
      }
    } catch (e) { if (!last) last = e.message }
  }
  const list = [...rows.values()].sort((a, b) => a[0].localeCompare(b[0]))
  if (!list.length) throw Error('Tencent index fetch failed: ' + (last || 'no rows'))
  return list
}

// Append new CSI800 daily closes after the last stored date. Never overwrites existing rows; overlap rows are
// cross-checked against stored rows / frozen universe (tolerance 0.02 index points) and mismatches are reported.
export async function refreshIndex42({ toDate = day(), startDate = null, attempts = 8 } = {}) {
  const now = localNow()
  if (toDate > now.date) throw Error(`基准日期 ${toDate} 晚于本地日期 ${now.date}`)
  if (toDate === now.date && now.hhmm < 1505) throw Error(`盘中不更新中证800基准（${now.date} ${String(now.hhmm).padStart(4, '0')} < 15:05），收盘后再运行`)
  const prev = read('index42', null)
  const rows = (prev?.rows || []).map(r => [String(r[0]), +r[1], +r[2]]).sort((a, b) => a[0].localeCompare(b[0]))
  const last = rows.at(-1)?.[0] || null
  if (last && last >= toDate) {
    const overlapDates = prev?.overlapDates ?? 0, overlapMismatch = prev?.overlapMismatch ?? 0
    if (prev && !prev.checks) save('index42', { ...prev, checks: { totalOverlap: overlapDates, totalMismatch: overlapMismatch }, lastOverlapRows: overlapDates, lastMismatches: [] })
    return { added: 0, upToDate: true, last, first: rows[0]?.[0] || null, rows: rows.length, overlapDates, overlapMismatch }
  }
  const from = startDate || (last ? addDays(last, -10) : '2026-10-01')
  let fetched = null, source = 'Sohu zs_000906 (CSI800)', fallback = null, sohuError = null, tencentError = null
  try { fetched = await fetchSohu(ymd(from), ymd(toDate), attempts) } catch (e) { sohuError = String(e.message).slice(0, 140) }
  if (!fetched || !fetched.some(x => x[0] === toDate)) {
    try {
      const t = await fetchTencent(from, toDate)
      if (t.some(x => x[0] === toDate)) {
        // Sohu rows (if any) win on overlap; Tencent fills dates Sohu did not return.
        const m = new Map((fetched || []).map(x => [x[0], x]))
        for (const x of t) if (!m.has(x[0])) m.set(x[0], x)
        fetched = [...m.values()].sort((a, b) => a[0].localeCompare(b[0]))
        source = 'Tencent qfqline sh000906 + qt.gtimg.cn (CSI800) — 搜狐备源'
        fallback = 'tencent'
      }
    } catch (e) { tencentError = String(e.message).slice(0, 140) }
  }
  if (!fetched) throw Error(`指数源全部失败 — Sohu: ${sohuError || 'no rows'}; Tencent: ${tencentError || 'not tried'}`)
  const oldMap = new Map(rows.map(x => [x[0], x]))
  const frozen = new Map((read('universe', { index: [] }).index || []).map(x => [x[0], x]))
  let overlap = 0, mism = 0
  const mismatches = []
  for (const [d, o, c] of fetched) {
    if (d > toDate) continue
    const e = oldMap.get(d) || frozen.get(d)
    if (!e) continue
    overlap++
    if (Math.abs(e[1] - o) > 0.02 || Math.abs(e[2] - c) > 0.02) { mism++; if (mismatches.length < 10) mismatches.push({ date: d, stored: e[2], fetched: c }) }
  }
  // Existing rows win on overlap (append-only); only strictly newer dates are added.
  const floor = last || '2026-12-10'
  const added = fetched.filter(x => x[0] > floor && x[0] <= toDate && !oldMap.has(x[0]))
  const merged = [...rows, ...added].sort((a, b) => a[0].localeCompare(b[0]))
  const out = {
    version: 'index42-1', source, fallback, sohuError, fetched: new Date().toISOString(),
    // overlapDates/overlapMismatch are cumulative verification counts (initial backfill 46 dates + each refresh's
    // overlap window); lastOverlapRows/lastMismatches describe only the most recent refresh.
    overlapDates: Math.max(prev?.overlapDates ?? 0, overlap), overlapMismatch: (prev?.checks?.totalMismatch ?? prev?.overlapMismatch ?? 0) + mism, lastOverlapRows: overlap, lastMismatches: mismatches,
    checks: { totalOverlap: (prev?.checks?.totalOverlap ?? 0) + overlap, totalMismatch: (prev?.checks?.totalMismatch ?? 0) + mism },
    rows: merged,
  }
  save('index42', out)
  return { added: added.length, upToDate: false, last: merged.at(-1)?.[0] || null, first: merged[0]?.[0] || null, rows: merged.length, overlapDates: overlap, overlapMismatch: mism, mismatches, source, fallback, sohuError }
}

async function main() {
  const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
  if (process.argv.includes('--check')) {
    const st = read('index42', { rows: [] })
    console.log(JSON.stringify({ rows: st.rows?.length || 0, first: st.rows?.[0]?.[0] || null, last: st.rows?.at(-1)?.[0] || null, lastClose: st.rows?.at(-1)?.[2] ?? null, overlapDates: st.overlapDates, overlapMismatch: st.overlapMismatch, checks: st.checks || null, fetched: st.fetched || null, source: st.source }))
    return
  }
  const now = localNow()
  const def = (now.hhmm >= 1505 && openDay(now.date)) ? now.date : prevOpenDay(now.date)
  const to = arg('--to') || def
  const r = await refreshIndex42({ toDate: to })
  console.log('index42', r.added ? 'saved' : 'unchanged', r.added, 'rows added; total', r.rows, '| last', r.last, '| overlap', r.overlapDates, 'mismatch', r.overlapMismatch)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('index42:', e.message); process.exitCode = 1 })
