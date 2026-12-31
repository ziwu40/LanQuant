// 同花顺 (10jqka) free data adapter for 4.2: daily kline (unadjusted/forward-adjusted) + cross-checks.
// Endpoints verified 2026-12-29 from this machine without login:
//   https://d.10jqka.com.cn/v6/line/hs_<code>/00/<year>.js   (不复权 daily: date,open,high,low,close,volume,amount,turnover,...)
//   https://d.10jqka.com.cn/v6/line/hs_<code>/01/<year>.js   (前复权 daily)
//   https://news.10jqka.com.cn/tapp/news/push/stock/...       (news JSON; used by news42.mjs)
// The data adapter is used for independent verification and as a fallback cross-check; it is free and unauthenticated.
import fs from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { read, save, folder, day } from './sources.mjs'
import { history42 } from './history42.mjs'
import { pathToFileURL } from 'node:url'

const ROOT = folder + '../'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const THS_HEADERS = { 'User-Agent': UA, Referer: 'https://stockpage.10jqka.com.cn/', Accept: '*/*' }
const num = x => x === '' || x == null ? NaN : +x

// Parse `quotebridge_v6_line_hs_600519_00_2026({...})` -> { name, rows: [{date,open,high,low,close,volume,amount,turnover}] }
export function parseThsLine(text) {
  const s = String(text || '')
  const a = s.indexOf('('), b = s.lastIndexOf(')')
  if (a < 0 || b < a) throw Error('同花顺日线返回格式异常')
  const j = JSON.parse(s.slice(a + 1, b))
  const rows = []
  for (const part of String(j.data || '').split(';')) {
    if (!part.trim()) continue
    const f = part.split(',')
    const r = parseThsRow(f)
    if (r) rows.push(r)
  }
  rows.sort((x, y) => x.date.localeCompare(y.date))
  return { name: j.name || '', start: j.start || '', total: +(j.total || rows.length), rows }
}
export function parseThsRow(f) {
  const [date, open, high, low, close, volume, amount, turnover] = f
  if (!/^\d{8}$/.test(date || '')) return null
  const r = { date: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`, open: num(open), high: num(high), low: num(low), close: num(close), volume: num(volume), amount: num(amount), turnover: num(turnover) }
  if (!(r.open > 0 && r.high > 0 && r.low > 0 && r.close > 0) || !(r.high >= Math.max(r.open, r.close) - 0.011) || !(r.low <= Math.min(r.open, r.close) + 0.011)) return null
  return r
}
async function fetchText(url, { timeout = 12000, attempts = 2, wait5xx = 4500, waitRate = 4500, waitErr = 2000 } = {}) {
  let last = ''
  for (let a = 0; a < attempts; a++) {
    try {
      const r = await fetch(url, { headers: THS_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(timeout) })
      if (r.status === 403 || r.status === 429) { last = 'HTTP ' + r.status; await wait(waitRate * (a + 1)); continue }
      if (r.status >= 500) { last = 'HTTP ' + r.status; await wait(wait5xx * (a + 1)); continue }
      if (!r.ok) throw Error('HTTP ' + r.status)
      return await r.text()
    } catch (e) { last = e.message; await wait(waitErr * (a + 1)) }
  }
  throw Error(last || 'fetch failed')
}
// Daily kline for one code. adj: '00' = 不复权 (comparable with raw history42 bars), '01' = 前复权.
export async function thsDaily(code, { year = '2026', adj = '00', maxDate = null } = {}) {
  const url = `https://d.10jqka.com.cn/v6/line/hs_${code}/${adj}/${year}.js`
  let parsed
  try { parsed = parseThsLine(await fetchText(url)) } catch (e) {
    // fallback to last.js (last ~140 sessions) for the current year
    if (e.message === 'HTTP 404' || !parsed) parsed = parseThsLine(await fetchText(`https://d.10jqka.com.cn/v6/line/hs_${code}/${adj}/last.js`))
    else throw e
  }
  let rows = parsed.rows
  if (maxDate) rows = rows.filter(r => r.date <= maxDate)
  return { code, name: parsed.name, rows }
}
export async function thsLast(code, { adj = '00', maxDate = null } = {}) {
  const url = `https://d.10jqka.com.cn/v6/line/hs_${code}/${adj}/last.js`
  const parsed = parseThsLine(await fetchText(url))
  let rows = parsed.rows
  if (maxDate) rows = rows.filter(r => r.date <= maxDate)
  return { code, name: parsed.name, rows }
}

// Full-market window check helper (window ends 2026-12-28, within last ~140 sessions).
// Observed 2026-12-30: the per-year file often returns HTTP 500 under load while last.js responds;
// prefer last.js, then fall back to the year file when last.js fails or lacks required dates.
// (Record verification of 12-29/12-30 still uses thsDaily/2026.js, because last.js 12-30 can be partial.)
export async function thsDailyForCheck(code, { year = '2026', adj = '00', maxDate = null, requiredDates = [], options = {} } = {}) {
  const urls = [
    `https://d.10jqka.com.cn/v6/line/hs_${code}/${adj}/last.js`,
    `https://d.10jqka.com.cn/v6/line/hs_${code}/${adj}/${year}.js`,
  ]
  let best = null, lastErr = null
  for (const url of urls) {
    try {
      const parsed = parseThsLine(await fetchText(url, options))
      let rows = parsed.rows
      if (maxDate) rows = rows.filter(r => r.date <= maxDate)
      const cand = { code, name: parsed.name, rows }
      if (!best || rows.length > best.rows.length) best = cand
      const have = new Set(rows.map(r => r.date))
      if (!requiredDates.length || requiredDates.every(d => have.has(d))) return cand
    } catch (e) { lastErr = e }
  }
  if (best) return best
  throw lastErr || Error('fetch failed')
}

// ---------- cross-check against history42 ----------
const LIMIT = (s, st, d) => s.venue === 'BJ' ? 0.30 : /^(68|30)/.test(s.code) ? 0.20 : st === 1 && d < '2026-07-06' ? 0.05 : 0.10
export function sampleCodes(db, n = 60) {
  const live = Object.values(db.stocks).filter(s => s.n > 60 && (!s.out || s.out > '2026-12-28') && s.pos('2026-12-11') !== undefined && s.pos('2026-12-28') !== undefined)
  const special = ['600519', '300001', '000001', '688981', '920113', '920097', '301639', '688815', '601318', '300750', '002594', '000858', '600036', '688981', '002717', '688496']
  const picked = [], seen = new Set()
  for (const c of special) if (db.stocks[c] && db.stocks[c].pos('2026-12-11') !== undefined && db.stocks[c].pos('2026-12-28') !== undefined) { picked.push(db.stocks[c]); seen.add(c) }
  // stratified deterministic sample across exchanges, then fill evenly
  const groups = { SH: [], SZ: [], STAR: [], GEM: [], BJ: [] }
  for (const s of live) {
    if (seen.has(s.code)) continue
    const g = s.venue === 'BJ' ? 'BJ' : /^68/.test(s.code) ? 'STAR' : /^30/.test(s.code) ? 'GEM' : s.venue === 'SH' ? 'SH' : 'SZ'
    groups[g].push(s)
  }
  for (const k of Object.keys(groups)) groups[k].sort((a, b) => a.code.localeCompare(b.code))
  const quota = Math.max(1, Math.floor((n - picked.length) / 5))
  for (const k of Object.keys(groups)) {
    const g = groups[k]
    for (let i = 0; i < Math.min(quota, g.length); i++) { const s = g[Math.floor(i * (g.length - 1) / Math.max(1, Math.min(quota, g.length) - 1 || 1))] || g[i]; if (!seen.has(s.code)) { picked.push(s); seen.add(s.code) } }
  }
  // fill if short
  for (const s of live) { if (picked.length >= n) break; if (!seen.has(s.code)) { picked.push(s); seen.add(s.code) } }
  return picked.slice(0, n).map(s => s.code)
}
export async function checkThs({ codes = null, dates = ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-28'], year = '2026', n = 30, verbose = false, delay = 700 } = {}) {
  const db = history42()
  const list = codes || sampleCodes(db, n)
  const rows = [], perCode = []
  for (const code of list) {
    const s = db.stocks[code]
    let ths
    try { ths = await thsDaily(code, { year, adj: '00', maxDate: '2026-12-28' }) } catch (e) { perCode.push({ code, error: String(e.message).slice(0, 100) }); await wait(120); continue }
    const byDate = new Map(ths.rows.map(r => [r.date, r]))
    let codeRows = 0
    for (const d of dates) {
      const i = s.pos(d), b = i === undefined ? null : s.at(i)
      if (!b) continue
      const t = byDate.get(d)
      const r = {
        code, date: d, ths: !!t,
        dO: t ? Math.abs(t.open - b[1]) : null, dC: t ? Math.abs(t.close - b[2]) : null, dH: t ? Math.abs(t.high - b[9]) : null, dL: t ? Math.abs(t.low - b[10]) : null,
        rV: t && b[8] > 0 ? Math.abs(t.volume / b[8] - 1) : null, rA: t && b[5] > 0 ? Math.abs(t.amount / b[5] - 1) : null, dT: t && Number.isFinite(t.turnover) && b[6] >= 0 ? Math.abs(t.turnover - b[6]) : null,
        ours: { o: b[1], c: b[2], h: b[9], l: b[10], vol: b[8], money: b[5], turn: b[6] },
        thsRow: t ? { o: t.open, c: t.close, h: t.high, l: t.low, vol: t.volume, money: t.amount, turn: t.turnover } : null,
      }
      r.ok = !!t && r.dO <= 0.011 && r.dC <= 0.011 && r.dH <= 0.011 && r.dL <= 0.011 && r.rV <= 0.005 && r.rA <= 0.005 && (r.dT == null || r.dT <= 0.05)
      rows.push(r); codeRows++
    }
    perCode.push({ code, name: ths.name, rows: codeRows })
    if (verbose) console.log('  ths', code, ths.name, 'rows', codeRows)
    await wait(delay)
  }
  const okRows = rows.filter(r => r.ok)
  const max = k => rows.reduce((m, r) => r[k] != null && r[k] > m ? r[k] : m, 0)
  const missing = rows.filter(r => !r.ths).length
  const mismatches = rows.filter(r => !r.ok).slice(0, 30)
  const datesSummary = dates.map(d => {
    const rs = rows.filter(r => r.date === d)
    return { date: d, compared: rs.length, pass: rs.filter(r => r.ok).length, missing: rs.filter(r => !r.ths).length, maxOHLC: rs.reduce((m, r) => Math.max(m, r.dO || 0, r.dC || 0, r.dH || 0, r.dL || 0), 0), maxVolRel: rs.reduce((m, r) => Math.max(m, r.rV || 0), 0), maxAmtRel: rs.reduce((m, r) => Math.max(m, r.rA || 0), 0), maxTurnDiff: rs.reduce((m, r) => Math.max(m, r.dT || 0), 0) }
  })
  const summary = {
    checkedAt: new Date().toISOString(), source: '同花顺 d.10jqka.com.cn/v6/line/hs_<code>/00/2026.js (不复权)', codes: list.length, codeErrors: perCode.filter(x => x.error), dates,
    compared: rows.length, pass: okRows.length, passRate: rows.length ? okRows.length / rows.length : null, missingInThs: missing,
    max: { o: max('dO'), c: max('dC'), h: max('dH'), l: max('dL'), volRel: max('rV'), amtRel: max('rA'), turnDiff: max('dT') },
    thresholds: { ohlcAbs: 0.011, volRel: 0.005, amtRel: 0.005, turnAbs: 0.05 },
  }
  return { summary, datesSummary, mismatches, rows, perCode }
}
export function writeCheckOutputs(res) {
  const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
  const s = res.summary
  const sumRows = [
    ['项目', '值'], ['核对时间', s.checkedAt], ['来源', s.source], ['证券数', s.codes], ['日期数', s.dates.length], ['比对条数', s.compared], ['通过条数', s.pass], ['通过率', (s.passRate * 100).toFixed(2) + '%'], ['同花顺缺失', s.missingInThs],
    ['阈值', 'OHLC绝对差≤0.011元；成交量/成交额相对差≤0.5%；换手率绝对差≤0.05pp'],
    ['最大OHLC差(元)', Math.max(s.max.o, s.max.c, s.max.h, s.max.l).toFixed(5)], ['最大成交量相对差', s.max.volRel == null ? '' : (s.max.volRel * 100).toFixed(4) + '%'], ['最大成交额相对差', s.max.amtRel == null ? '' : (s.max.amtRel * 100).toFixed(4) + '%'], ['最大换手差(pp)', s.max.turnDiff == null ? '' : s.max.turnDiff.toFixed(4)],
  ]
  for (const d of res.datesSummary) sumRows.push([`${d.date}`, `比对 ${d.compared}，通过 ${d.pass}，缺失 ${d.missing}，OHLC最大差 ${d.maxOHLC.toFixed(5)}，量相对差 ${(d.maxVolRel * 100).toFixed(4)}%，额相对差 ${(d.maxAmtRel * 100).toFixed(4)}%，换手差 ${d.maxTurnDiff.toFixed(4)}pp`])
  fs.writeFileSync(ROOT + '4.2同花顺核对.csv', csv(sumRows))
  const det = [['代码', '日期', '通过', '同花顺有行情', 'Δ开', 'Δ收', 'Δ高', 'Δ低', '量相对差', '额相对差', '换手差(pp)', '说明']]
  for (const r of res.rows) det.push([r.code, r.date, r.ok ? '是' : '否', r.ths ? '是' : '否', r.dO == null ? '' : r.dO.toFixed(4), r.dC == null ? '' : r.dC.toFixed(4), r.dH == null ? '' : r.dH.toFixed(4), r.dL == null ? '' : r.dL.toFixed(4), r.rV == null ? '' : (r.rV * 100).toFixed(4) + '%', r.rA == null ? '' : (r.rA * 100).toFixed(4) + '%', r.dT == null ? '' : r.dT.toFixed(4), r.ok ? '' : (!r.ths ? '同花顺无该日行情' : '超出阈值')])
  fs.writeFileSync(ROOT + '4.2同花顺逐笔核对.csv', csv(det))
}
// Cross-check a forward record (written by track42) against THS daily bars for a small subset of codes.
// Kept deliberately light: d.10jqka.com.cn rate-limits bursts (HTTP 403), so stop after two consecutive
// fetch errors and report `aborted` instead of hammering; failures never block the forward ledger.
export async function verifyRecord(record, { maxCodes = 8, delay = 500 } = {}) {
  const codes = []
  const add = c => { if (c && !codes.includes(c) && codes.length < maxCodes) codes.push(c) }
  for (const p of (record.picks?.M0_5 || [])) add(p.code)
  for (const c of (record.top20?.M0_5 || [])) add(c)
  for (const r of (record.rows || []).slice(0, 10)) add(r.code)
  const year = record.date.slice(0, 4)
  const rows = []
  let aborted = null, errStreak = 0
  for (const code of codes) {
    if (aborted) break
    try {
      const ths = await thsDaily(code, { year, adj: '00', maxDate: record.date })
      const t = ths.rows.find(r => r.date === record.date)
      const o = record.rows.find(r => r.code === code)
      errStreak = 0
      if (!t || !o) { rows.push({ code, date: record.date, ok: false, reason: !t ? 'ths-no-row' : 'record-no-row' }); await wait(delay); continue }
      const dO = Math.abs(t.open - o.open), dC = Math.abs(t.close - o.close), dH = Math.abs(t.high - o.high), dL = Math.abs(t.low - o.low)
      const rV = o.volume > 0 ? Math.abs(t.volume / o.volume - 1) : null, rA = o.money > 0 ? Math.abs(t.amount / o.money - 1) : null, dT = Number.isFinite(t.turnover) && o.turn >= 0 ? Math.abs(t.turnover - o.turn) : null
      const ok = dO <= 0.011 && dC <= 0.011 && dH <= 0.011 && dL <= 0.011 && rV <= 0.005 && rA <= 0.005 && (dT == null || dT <= 0.05)
      rows.push({ code, date: record.date, ok, dO, dC, dH, dL, rV, rA, dT, reason: ok ? '' : 'diff-exceeds-threshold' })
    } catch (e) {
      rows.push({ code, date: record.date, ok: false, reason: String(e.message).slice(0, 80) })
      if (++errStreak >= 2) aborted = '同花顺限流/不可用: ' + String(e.message).slice(0, 60)
    }
    await wait(delay)
  }
  return { checked: rows.length, pass: rows.filter(r => r.ok).length, rows, aborted, wanted: codes.length }
}

// ---------- full-market cross-check (resumable, rate-limit aware) ----------
// One request per stock (annual unadjusted daily line), compare every incremental bar against THS.
// Checkpoint: data/ths42_full_cache/<code>.json (fetched codes are skipped on resume; transient errors retry).
// On HTTP 403/429: exponential back-off, stop after `maxConsecutiveErrors` and report `blocked`; rerun resumes.
const FULL_DATES = ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-28']
const FULL_CACHE = folder + 'ths42_full_cache'
export function thsCompareRow(ours, t) {
  const dO = Math.abs(t.open - ours.open), dC = Math.abs(t.close - ours.close), dH = Math.abs(t.high - ours.high), dL = Math.abs(t.low - ours.low)
  const rV = ours.volume > 0 ? Math.abs(t.volume / ours.volume - 1) : null
  const rA = ours.amount > 0 ? Math.abs(t.amount / ours.amount - 1) : null
  const dT = Number.isFinite(t.turnover) && ours.turnover >= 0 ? Math.abs(t.turnover - ours.turnover) : null
  // Price/volume/amount must match; turnover is tracked separately because THS and Eastmoney use slightly
  // different free-float share bases (e.g. 000573/000697: OHLCV/amount exact, turnover 0.06–0.29pp apart).
  const ok = dO <= 0.011 && dC <= 0.011 && dH <= 0.011 && dL <= 0.011 && rV <= 0.005 && rA <= 0.005
  return { dO, dC, dH, dL, rV, rA, dT, ok, turnOk: dT == null || dT <= 0.05 }
}
function fullCacheFile(code) { return FULL_CACHE + '/' + code + '.json' }
function fullCacheGet(code) { try { return JSON.parse(fs.readFileSync(fullCacheFile(code), 'utf8')) } catch { return null } }
function writeFullOutputs(targets, results, meta = {}) {
  const cached = results.filter(x => x && x.fetched)
  const pending = targets.length - cached.length
  const errs = results.filter(x => x && !x.fetched && x.error)
  const mism = cached.filter(x => !x.ok)
  const pass = cached.filter(x => x.ok)
  const turnDev = cached.filter(x => (x.turnDiff || 0) > 0)
  const sum = {
    checkedAt: new Date().toISOString(), source: '同花顺 d.10jqka.com.cn/v6/line/hs_<code>/00/last.js 优先、2026.js 兜底（不复权；窗口 2026-12-11..12-28 在 last.js 最近 140 交易日内；12-29/12-30 记录复核仍用 2026.js）',
    targetCodes: targets.length, fetched: cached.length, pending, pass: pass.length, mismatch: mism.length, errors: errs.length,
    passRate: cached.length ? pass.length / cached.length : null,
    barsCompared: cached.reduce((n, x) => n + x.pass + x.fail, 0), barsPass: cached.reduce((n, x) => n + x.pass, 0),
    turnDiffBars: cached.reduce((n, x) => n + (x.turnDiff || 0), 0), turnDeviationCodes: turnDev.length,
    thsMissing: cached.reduce((n, x) => n + x.thsMissing, 0), extraInThs: cached.reduce((n, x) => n + x.extra, 0),
    blocked: meta.blocked || null, lastRun: { startedAt: meta.startedAt || null, seconds: meta.seconds ?? null, processedThisRun: meta.processedThisRun ?? null, delayMs: meta.delay ?? null, maxMinutes: meta.maxMinutes ?? null },
    dates: FULL_DATES, thresholds: { ohlcAbs: 0.011, volRel: 0.005, amtRel: 0.005, turnAbs: 0.05 },
  }
  const datesSummary = FULL_DATES.map(d => {
    let pass = 0, fail = 0, thsMissing = 0, turnDiff = 0
    for (const x of cached) { const f = (x.fails || []).find(z => z.date === d), tf = (x.turnFails || []).find(z => z.date === d); const m = (x.missingDates || []).includes(d); if (m) thsMissing++; else if (f) fail++; else if ((x.comparedDates || []).includes(d)) pass++; if (tf) turnDiff++ }
    return { date: d, pass, fail, thsMissing, turnDiff }
  })
  save('ths42_full_check', { summary: sum, datesSummary, perCode: cached.map(x => ({ code: x.code, name: x.name, ok: x.ok, bars: x.bars, pass: x.pass, fail: x.fail, thsMissing: x.thsMissing, extra: x.extra })), mismatches: mism.slice(0, 200), errors: errs.slice(0, 200) })
  const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
  const sRows = [['项目', '值'], ['核对时间', sum.checkedAt], ['来源', sum.source], ['目标证券数', sum.targetCodes], ['已核对证券数', sum.fetched], ['待核对/续传', sum.pending], ['通过证券数（OHLCV/量额）', sum.pass], ['不一致证券数（OHLCV/量额）', sum.mismatch], ['抓取失败证券数', sum.errors], ['通过率', sum.passRate == null ? '' : (sum.passRate * 100).toFixed(2) + '%'], ['比对bar数', sum.barsCompared], ['通过bar数', sum.barsPass], ['换手差>0.05pp的bar数', sum.turnDiffBars], ['存在换手差>0.05pp的证券数', sum.turnDeviationCodes], ['同花顺缺bar数', sum.thsMissing], ['同花顺多出bar数', sum.extraInThs], ['限流/中止原因', sum.blocked || ''], ['本次运行', sum.lastRun.processedThisRun == null ? '' : `${sum.lastRun.processedThisRun} 只 / ${sum.lastRun.seconds}s`]]
  for (const d of datesSummary) sRows.push([d.date, `通过 ${d.pass}，不一致 ${d.fail}，同花顺缺bar ${d.thsMissing}`])
  fs.writeFileSync(ROOT + '4.2同花顺全市场核对.csv', csv(sRows))
  const allRows = [['代码', '名称', '已抓取', '通过', '增量bar', '同花顺窗口bar', '通过bar', '失败bar', '换手差>0.05pp bar数', '同花顺缺bar', '同花顺多出bar', '错误']]
  for (const x of results) if (x) allRows.push([x.code, x.name || '', x.fetched ? '是' : '否', x.fetched ? (x.ok ? '是' : '否') : '', x.bars ?? '', x.thsRows ?? '', x.pass ?? '', x.fail ?? '', x.turnDiff ?? '', x.thsMissing ?? '', x.extra ?? '', x.error || ''])
  fs.writeFileSync(ROOT + '4.2同花顺全市场逐只.csv', csv(allRows))
  const abRows = [['代码', '名称', '类型', '增量bar', '通过bar', '失败bar', '同花顺缺bar', '同花顺多出bar', '异常示例', '错误']]
  for (const x of mism) abRows.push([x.code, x.name || '', x.thsMissing ? '同花顺缺bar' : (x.extra ? '同花顺多出bar' : '价格/量额不一致'), x.bars, x.pass, x.fail, x.thsMissing, x.extra, JSON.stringify((x.fails || []).slice(0, 3)), ''])
  for (const x of turnDev) if (x.ok) abRows.push([x.code, x.name || '', '换手率口径差异（OHLCV/量额均通过）', x.bars, x.pass, x.fail, x.thsMissing, x.extra, JSON.stringify((x.turnFails || []).slice(0, 3)), ''])
  for (const x of errs) abRows.push([x.code, x.name || '', '抓取失败', '', '', '', '', '', '', x.error || ''])
  fs.writeFileSync(ROOT + '4.2同花顺全市场异常.csv', csv(abRows))
  return sum
}
export async function checkAllThs({ codes = null, year = '2026', delay = 1500, maxMinutes = 180, maxConsecutiveErrors = 4, verbose = true, logFile = folder + 'ths42_full.log' } = {}) {
  fs.mkdirSync(FULL_CACHE, { recursive: true })
  const inc = read('inc42')
  const targets = codes || Object.keys(inc.stocks).sort()
  const results = targets.map(c => fullCacheGet(c))
  const log = m => { try { fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${m}\n`) } catch {} }
  if (verbose && results.filter(Boolean).length) console.log(`resume: cached ${results.filter(x => x?.fetched).length}/${targets.length}`)
  const startedAt = new Date().toISOString(); const t0 = Date.now()
  let processedThisRun = 0, errStreak = 0, blocked = null
  for (let i = 0; i < targets.length; i++) {
    if (results[i]?.fetched) continue
    if ((Date.now() - t0) / 60000 > maxMinutes) { blocked = `达到 --max-minutes ${maxMinutes}，已保存断点可续传`; break }
    const code = targets[i], s = inc.stocks[code]
    const bars = s?.bars || []
    try {
      const ths = await thsDailyForCheck(code, {
        year, adj: '00', maxDate: '2026-12-28',
        requiredDates: bars.map(b => b[0]),
        options: { attempts: 2, wait5xx: 1200, waitRate: 5000, waitErr: 1000 },
      })
      errStreak = 0
      const byDate = new Map(ths.rows.map(r => [r.date, r]))
      let pass = 0, fail = 0, thsMissing = 0, turnDiff = 0; const fails = [], turnFails = [], comparedDates = [], missingDates = []
      for (const b of bars) {
        const t = byDate.get(b[0]); comparedDates.push(b[0])
        if (!t) { thsMissing++; missingDates.push(b[0]); continue }
        const c = thsCompareRow({ open: b[1], close: b[2], high: b[9], low: b[10], volume: b[8], amount: b[5], turnover: b[6] }, t)
        if (c.ok) pass++; else { fail++; if (fails.length < 5) fails.push({ date: b[0], dO: c.dO, dC: c.dC, dH: c.dH, dL: c.dL, rV: c.rV, rA: c.rA, dT: c.dT }) }
        if (!c.turnOk) { turnDiff++; if (turnFails.length < 5) turnFails.push({ date: b[0], dT: c.dT }) }
      }
      const incDates = new Set(bars.map(b => b[0]))
      const extra = ths.rows.filter(r => FULL_DATES.includes(r.date) && !incDates.has(r.date)).length
      results[i] = { code, name: ths.name || s?.name || '', fetched: true, checkedAt: new Date().toISOString(), bars: bars.length, thsRows: ths.rows.length, pass, fail, thsMissing, extra, fails, turnDiff, turnFails, comparedDates, missingDates, ok: fail === 0 && thsMissing === 0 && extra === 0 }
      fs.writeFileSync(fullCacheFile(code), JSON.stringify(results[i]))
      processedThisRun++
      if (processedThisRun % 25 === 0) {
        const m = writeFullOutputs(targets, results, { startedAt, seconds: ((Date.now() - t0) / 1000).toFixed(0), processedThisRun, delay, maxMinutes, blocked })
        log(`progress ${results.filter(x => x?.fetched).length}/${targets.length} pass=${m.pass} mismatch=${m.mismatch} turnDev=${m.turnDeviationCodes} errors=${m.errors}`)
        if (verbose) console.log(`THS full ${results.filter(x => x?.fetched).length}/${targets.length} pass=${m.pass} mismatch=${m.mismatch} turnDev=${m.turnDeviationCodes} errors=${m.errors}`)
      }
      await wait(delay)
    } catch (e) {
      const msg = String(e.message).slice(0, 120); errStreak++
      results[i] = { code, name: s?.name || '', fetched: false, error: msg, checkedAt: new Date().toISOString() }
      log(`error ${code}: ${msg} (streak ${errStreak})`)
      if (/403|429/.test(msg)) { if (errStreak >= maxConsecutiveErrors) { blocked = `同花顺限流（HTTP 403/429）×${errStreak}，已保存断点，冷却后重跑 --check-all 续传`; break } await wait(30000 * errStreak) }
      else if (errStreak >= maxConsecutiveErrors) { blocked = `连续错误 ${errStreak} 次：${msg}`; break }
      else await wait(5000 * errStreak)
    }
  }
  const sum = writeFullOutputs(targets, results, { startedAt, seconds: ((Date.now() - t0) / 1000).toFixed(0), processedThisRun, delay, maxMinutes, blocked })
  log(`DONE fetched=${sum.fetched}/${sum.targetCodes} pass=${sum.pass} mismatch=${sum.mismatch} turnDev=${sum.turnDeviationCodes} errors=${sum.errors} blocked=${sum.blocked || ''}`)
  return { summary: sum, blocked, perCode: results, datesSummary: FULL_DATES.map(d => { let pass = 0, fail = 0, thsMissing = 0; for (const x of results) { if (!x?.fetched) continue; if ((x.missingDates || []).includes(d)) thsMissing++; else if ((x.fails || []).some(z => z.date === d)) fail++; else if ((x.comparedDates || []).includes(d)) pass++ } return { date: d, pass, fail, thsMissing } }) }
}

async function main() {
  const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
  if (process.argv.includes('--quote')) {
    const code = arg('--quote') || '600519', maxDate = arg('--max-date') || '2026-12-28'
    for (const adj of ['00', '01']) {
      const r = await thsLast(code, { adj, maxDate })
      console.log(`THS ${code} ${r.name} adj=${adj} rows=${r.rows.length} last=${JSON.stringify(r.rows.slice(-3))}`)
    }
    return
  }
  if (process.argv.includes('--check') || process.argv.includes('--check-full')) {
    const full = process.argv.includes('--check-full')
    const n = +(arg('--codes') || 30)
    const t0 = Date.now()
    console.log('THS check start; codes', full ? 'all-active-sample' : n, '…')
    const res = await checkThs({ n, verbose: process.argv.includes('--verbose') })
    writeCheckOutputs(res)
    save('ths42_check', { summary: res.summary, datesSummary: res.datesSummary, mismatches: res.mismatches, perCode: res.perCode })
    console.log('THS check done in', ((Date.now() - t0) / 1000).toFixed(1) + 's', JSON.stringify(res.summary))
    console.log('dates:', res.datesSummary.map(d => `${d.date}:${d.pass}/${d.compared}`).join(' '))
    if (res.mismatches.length) console.log('mismatches sample:', JSON.stringify(res.mismatches.slice(0, 5).map(r => ({ code: r.code, date: r.date, dO: r.dO, dC: r.dC, dH: r.dH, dL: r.dL, rV: r.rV, rA: r.rA, dT: r.dT, ths: r.ths }))))
    return
  }
  if (process.argv.includes('--check-all')) {
    const delay = +(arg('--delay') || 1500), maxMinutes = +(arg('--max-minutes') || 180), limit = +(arg('--limit') || 0), maxErrors = +(arg('--max-errors') || 4)
    let codes = null
    const cs = arg('--codes'); if (cs) codes = String(cs).split(',').map(s => s.trim()).filter(Boolean)
    if (process.argv.includes('--reset')) { try { fs.rmSync(FULL_CACHE, { recursive: true, force: true }) } catch {} }
    if (!codes && limit > 0) codes = Object.keys(read('inc42').stocks).sort().slice(0, limit)
    const t0 = Date.now()
    console.log('THS full-market check start; targets', codes ? codes.length : Object.keys(read('inc42').stocks).length, 'delay', delay + 'ms', 'maxMinutes', maxMinutes)
    const res = await checkAllThs({ codes, delay, maxMinutes, maxConsecutiveErrors: maxErrors })
    console.log('THS full check done in', ((Date.now() - t0) / 1000).toFixed(1) + 's', JSON.stringify(res.summary))
    return
  }
  console.log('usage: node ths42.mjs --quote 600519 | --check [--codes 60] [--verbose] | --check-all [--delay 1500] [--max-minutes 180] [--max-errors 4] [--limit N] [--codes ..] [--reset]')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('ths42:', e.message); process.exitCode = 1 })
