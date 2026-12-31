// 4.2 read-only market-executability observation module (2026-12-29 phase-2 P0).
// Captures, for the current forward candidate list (M0-5d top10 + top20), the call-auction curve, final
// auction price/volume, open, 5-level bid/ask book, first-minute/5/15/30-minute VWAP, daily OHLCV, limit-up /
// limit-down and suspension state — using free, unauthenticated sources only (Eastmoney trends2 iscr=1 + kline,
// Tencent qt.gtimg.cn 5-level quote). No broker connection, no orders, no writes to the forward ledger.
// Modes:
//   --watch              live capture from 09:14 to ~10:05 on a trading day (scheduled task \LanQuant42-Observe)
//   --finalize [--date]  compute the auction/open/VWAP observation table from Eastmoney trends2 for a date
//   --pilot              finalize a labelled pilot sample using the 2026-12-28 replay picks observed on 12-29
//   --snapshot           one read-only quote/book snapshot right now
// Outputs: 4.2开盘可执行性观察.csv, data/observe42/<date>/summary.json, data/observe42/<date>/snap_*.json.gz
import fs from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { read, folder, day } from './sources.mjs'
import { openDay } from './market4.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const ROOT = folder + '../'
const OBS_DIR = folder + 'obs42'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const CSV = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const localNow = () => { const t = new Date(Date.now() + 28800000); return { date: t.toISOString().slice(0, 10), hhmm: t.getUTCHours() * 100 + t.getUTCMinutes(), sec: t.getUTCSeconds() } }
const mkCode = (code, venue) => (venue === 'SH' ? 'sh' : 'sz') + code
const limitPct = (code, name, date) => /^(92)/.test(code) ? 0.30 : /^(68|30)/.test(code) ? 0.20 : (/ST|退/.test(String(name || '').toUpperCase()) && date < '2026-07-06' ? 0.05 : 0.10)
async function getText(url, { referer, enc = 'utf-8', timeout = 12000 } = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer || url, Accept: '*/*' }, signal: AbortSignal.timeout(timeout) })
  if (!r.ok) throw Error('HTTP ' + r.status)
  const b = Buffer.from(await r.arrayBuffer())
  return new TextDecoder(enc).decode(b)
}
async function getJsonRetry(url, { referer, tries = 4 } = {}) {
  let last = ''
  for (let a = 0; a < tries; a++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer || url, Accept: '*/*' }, signal: AbortSignal.timeout(15000) })
      if (!r.ok) throw Error('HTTP ' + r.status)
      return JSON.parse(await r.text())
    } catch (e) { last = String(e.message).slice(0, 100); await wait(1500 * (a + 1)) }
  }
  throw Error(last || 'fetch failed')
}

// ---------- Tencent 5-level quote (free; GBK) ----------
export function parseTencentQuote(text) {
  const out = []
  for (const line of String(text || '').split(';')) {
    if (!line.includes('="')) continue
    const a = line.split('~')
    const code = a[2], name = a[1]
    if (!/^\d{6}$/.test(code || '')) continue
    const bid = [], ask = []
    for (let i = 0; i < 5; i++) { bid.push({ price: +a[9 + i * 2], volumeLots: +a[10 + i * 2] }); ask.push({ price: +a[19 + i * 2], volumeLots: +a[20 + i * 2] }) }
    const pva = String(a[35] || '').split('/')
    out.push({
      code, name, time: a[30] || '', current: +a[3], prevClose: +a[4], open: +a[5], volumeLots: +a[6], outerLots: +a[7], innerLots: +a[8],
      bid, ask, high: +a[33], low: +a[34], change: +a[31], pct: +a[32], amount: pva.length === 3 && Number.isFinite(+pva[2]) ? +pva[2] : NaN, turnover: +a[38],
    })
  }
  return out
}
export async function tencentQuotes(codes) {
  const list = codes.map(c => (c.venue === 'SH' ? 'sh' : 'sz') + c.code)
  const txt = await getText('https://qt.gtimg.cn/q=' + list.join(','), { enc: 'gb18030' })
  return parseTencentQuote(txt)
}
// ---------- Eastmoney quote (free) ----------
export async function emQuote(code, venue) {
  const secid = (venue === 'SH' ? 1 : 0) + '.' + code
  const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${secid}&fields=f43,f44,f45,f46,f47,f48,f50,f51,f52,f55,f57,f58,f59,f60,f169,f170,f171`
  const j = await getJsonRetry(url, { referer: 'https://quote.eastmoney.com/' })
  const d = j.data || {}
  if (d.f57 == null) return null
  return { code: d.f57, name: d.f58, last: d.f43 / 100, high: d.f44 / 100, low: d.f45 / 100, open: d.f46 / 100, volumeLots: d.f47, amount: d.f48, volRatio: d.f50, limitUp: d.f51 / 100, limitDown: d.f52 / 100, prevClose: d.f60 / 100, change: d.f169 / 100, pct: d.f170 / 100 }
}
// ---------- Eastmoney trends2 with iscr=1: includes 09:15-09:25 virtual auction rows + 09:26 matched auction ----------
export function parseTrends(json) {
  const d = json?.data || {}
  const rows = (d.trends || []).map(x => { const a = x.split(','); return { time: a[0].slice(11, 16), dt: a[0], open: +a[1], close: +a[2], high: +a[3], low: +a[4], volLots: +a[5], amount: +a[6], avg: +a[7] } })
  return { code: d.code, name: d.name, preClose: d.preClose, rows }
}
export async function emTrends(code, venue) {
  const secid = (venue === 'SH' ? 1 : 0) + '.' + code
  const url = `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13&fields2=f51,f52,f53,f54,f55,f56,f57,f58&ndays=1&iscr=1`
  return parseTrends(await getJsonRetry(url, { referer: 'https://quote.eastmoney.com/' }))
}
export async function emDaily(code, venue, date) {
  const secid = (venue === 'SH' ? 1 : 0) + '.' + code
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=101&fqt=0&beg=${date.replaceAll('-', '')}&end=${date.replaceAll('-', '')}`
  const j = await getJsonRetry(url, { referer: 'https://quote.eastmoney.com/', tries: 3 })
  const k = (j.data?.klines || [])[0]; if (!k) return null
  const a = k.split(',')
  return { date: a[0], open: +a[1], close: +a[2], high: +a[3], low: +a[4], volumeLots: +a[5], amount: +a[6], amplitude: +a[7], pct: +a[8], change: +a[9], turnover: +a[10] }
}

// ---------- compute one stock's auction/open/VWAP/limit state from trends + daily ----------
export function summarizeTrends(trends, daily, code, name, date) {
  const rows = trends.rows || []
  const auctionRows = rows.filter(r => r.time >= '09:15' && r.time <= '09:25')
  const match = rows.find(r => r.time > '09:25' && r.volLots > 0) || null // 09:26 row = final auction matched volume
  const lastAuc = auctionRows.length ? auctionRows[auctionRows.length - 1] : null
  const cont = rows.filter(r => r.time >= '09:31' && r.volLots > 0)
  const vwap = (to) => { let amt = 0, vol = 0; for (const r of cont) { if (r.time <= to) { amt += r.amount; vol += r.volLots } } return vol > 0 ? amt / (vol * 100) : null }
  const first = cont[0] || null
  const preClose = daily?.prevClose ?? trends.preClose ?? null
  const auctionPrice = match?.avg ?? lastAuc?.close ?? null
  const open = daily?.open ?? auctionPrice
  const lp = limitPct(code, name || daily?.name || '', date)
  const prev = daily?.prevClose ?? (daily && Number.isFinite(daily.pct) ? daily.close / (1 + daily.pct / 100) : preClose)
  const limitUp = prev ? +(prev * (1 + lp)).toFixed(2) : null
  const limitDown = prev ? +(prev * (1 - lp)).toFixed(2) : null
  const v1 = first ? first.avg || (first.amount / Math.max(1, first.volLots * 100)) : null
  const v5 = vwap('09:35'), v15 = vwap('09:45'), v30 = vwap('10:00')
  const susp = !daily && !match && auctionRows.every(r => r.volLots === 0) && !cont.length
  return {
    code, name, date, preClose: prev, auctionPrice, auctionVolumeShares: match ? match.volLots * 100 : null, auctionAmount: match ? match.amount : null,
    auctionRows: auctionRows.length, auctionFirst: auctionRows[0]?.close ?? null, auctionLast: lastAuc?.close ?? null,
    open, high: daily?.high ?? null, low: daily?.low ?? null, close: daily?.close ?? null, dailyVolumeShares: daily ? daily.volumeLots * 100 : null, dailyAmount: daily?.amount ?? null, dailyTurnover: daily?.turnover ?? null,
    vwap1m: v1, vwap5m: v5, vwap15m: v15, vwap30m: v30,
    buySlippage5mBps: v5 && open ? +((v5 / open - 1) * 10000).toFixed(2) : null,
    buySlippage15mBps: v15 && open ? +((v15 / open - 1) * 10000).toFixed(2) : null,
    buySlippage30mBps: v30 && open ? +((v30 / open - 1) * 10000).toFixed(2) : null,
    limitPct: lp, limitUp, limitDown,
    limitUpAtOpen: limitUp != null && open != null ? Math.abs(open - limitUp) <= 0.011 : null,
    limitDownAtOpen: limitDown != null && open != null ? Math.abs(open - limitDown) <= 0.011 : null,
    limitUpIntraday: limitUp != null && daily ? daily.high >= limitUp - 0.001 : null,
    limitDownIntraday: limitDown != null && daily ? daily.low <= limitDown + 0.001 : null,
    suspended: susp, notes: !daily ? '当日日线不可得（可能停牌或未收盘）' : (!match ? '09:26 无集合竞价成交（可能停牌/无撮合）' : ''),
  }
}

// ---------- targets: latest forward record M0_5 picks + top20 ----------
export function latestForwardTargets() {
  const dir = folder + 'forward42'
  if (!fs.existsSync(dir)) return { date: null, targets: [] }
  const files = fs.readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.gz$/.test(f)).sort()
  if (!files.length) return { date: null, targets: [] }
  // forward42/<date>.gz is gzip-compressed JSON (write-once ledger); decode before parsing.
  const rec = JSON.parse(gunzipSync(fs.readFileSync(dir + '/' + files[files.length - 1])).toString('utf8'))
  const db = read('universe'), listings = read('listings4', {})
  const venue = c => (db.stocks[c]?.venue || listings[c]?.venue || (/^(6|9)/.test(c) ? 'SH' : 'SZ'))
  const out = [], seen = new Set()
  for (const p of (rec.picks?.M0_5 || [])) { if (!seen.has(p.code)) { seen.add(p.code); out.push({ code: p.code, name: p.name, venue: venue(p.code), role: 'M0_5' }) } }
  for (const c of (rec.top20?.M0_5 || [])) { if (!seen.has(c)) { seen.add(c); out.push({ code: c, name: rec.rows?.find(r => r.code === c)?.name || '', venue: venue(c), role: 'top20' }) } }
  return { date: rec.date, targets: out }
}
function parseCodesArg(cs) {
  if (!cs) return null
  const db = read('universe'), listings = read('listings4', {})
  return cs.split(',').map(s => s.trim()).filter(Boolean).map(code => ({ code, name: db.stocks[code]?.name || listings[code]?.name || '', venue: db.stocks[code]?.venue || listings[code]?.venue || (/^(6|9)/.test(code) ? 'SH' : 'SZ'), role: 'manual' }))
}

// ---------- pilot/finalize: trends + daily -> observation table ----------
const REPLAY_1228 = ['300690', '002469', '301290', '002879', '301356', '300597', '688282', '600616', '301149', '002632']
export async function finalizeObservation({ date = day(), codes = null, label = 'forward', delay = 350, saveOutputs = true } = {}) {
  const db = read('universe'), listings = read('listings4', {})
  const targets = codes || (label === 'pilot' ? REPLAY_1228.map(c => ({ code: c, name: db.stocks[c]?.name || listings[c]?.name || '', venue: db.stocks[c]?.venue || (/^(6|9)/.test(c) ? 'SH' : 'SZ'), role: 'replay-12-28' })) : latestForwardTargets().targets)
  if (!targets.length) throw Error('无观察标的：尚无前瞻记录，请等待 19:35 首条记录或使用 --pilot/--codes')
  let quotes = []
  try { quotes = await tencentQuotes(targets) } catch {}
  const qmap = new Map(quotes.map(q => [q.code, q]))
  const rows = []
  for (const t of targets) {
    try {
      const tr = await emTrends(t.code, t.venue)
      await wait(120)
      let dl = null
      try { dl = await emDaily(t.code, t.venue, date) } catch {}
      if (!dl && date === day()) {
        const q = qmap.get(t.code)
        if (q && q.current > 0) dl = { date, open: q.open, close: q.current, high: q.high, low: q.low, volumeLots: q.volumeLots, amount: q.amount, turnover: q.turnover, pct: q.pct, prevClose: q.prevClose, from: 'tencent-quote' }
      }
      if (dl && qmap.get(t.code)) dl.prevClose = dl.prevClose ?? qmap.get(t.code).prevClose
      const row = summarizeTrends(tr, dl ? { ...dl } : null, t.code, t.name || tr.name, date)
      row.dailySource = dl?.from || (dl ? 'eastmoney-kline' : 'none')
      row.role = t.role; row.source = 'Eastmoney trends2(iscr=1)+kline；集合竞价=09:15-09:25虚拟撮合、09:26撮合成交；盘口5档需实时采集（历史免费源不可得）'
      rows.push(row)
    } catch (e) { rows.push({ code: t.code, name: t.name, date, role: t.role, error: String(e.message).slice(0, 100) }) }
    await wait(delay + 250)
  }
  const ok = rows.filter(r => !r.error)
  const avg = (k) => { const a = ok.map(r => r[k]).filter(Number.isFinite); return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null }
  const summary = {
    generated: new Date().toISOString(), date, label, mode: label === 'pilot' ? 'PILOT（2026-12-28 回放候选→12-29 观察；非正式前瞻）' : '正式前瞻候选观察（次日开盘）；不构成交易建议',
    targets: targets.length, ok: ok.length, rows,
    aggregates: {
      avgBuySlippage5mBps: avg('buySlippage5mBps'), avgBuySlippage15mBps: avg('buySlippage15mBps'), avgBuySlippage30mBps: avg('buySlippage30mBps'),
      limitUpAtOpen: ok.filter(r => r.limitUpAtOpen === true).length, limitDownAtOpen: ok.filter(r => r.limitDownAtOpen === true).length,
      limitUpIntraday: ok.filter(r => r.limitUpIntraday === true).length, limitDownIntraday: ok.filter(r => r.limitDownIntraday === true).length,
      suspended: ok.filter(r => r.suspended).length,
      auctionShareOfDaily: ok.map(r => r.auctionVolumeShares && r.dailyVolumeShares ? r.auctionVolumeShares / r.dailyVolumeShares : null).filter(Number.isFinite),
    },
    limitations: ['集合竞价数据来自 Eastmoney trends2 iscr=1（09:15–09:25 虚拟撮合、09:26 撮合量额）；免费源不提供历史逐笔委托/盘口五档，盘口仅实时采集', 'VWAP 为 09:31 起连续竞价成交额/成交量（不含集合竞价）；开盘价=集合竞价撮合价（与日线开盘一致时校验）', '停牌/无成交以无 09:26 撮合与无当日日线标记；不推断原因', '本模块只读，不连接账户、不下单'],
  }
  if (saveOutputs) {
    const dir = OBS_DIR + '/' + date
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(dir + '/summary' + (label === 'pilot' ? '_pilot' : '') + '.json', JSON.stringify(summary, null, 2))
    const file = ROOT + (label === 'pilot' ? '4.2开盘可执行性观察_试点.csv' : '4.2开盘可执行性观察.csv')
    const head = ['日期', '标签', '代码', '名称', '角色', '前收', '集合竞价价', '竞价成交量(股)', '竞价成交额(元)', '开盘价', '最高', '最低', '收盘', '日成交量(股)', '日成交额(元)', '换手%', '1分钟VWAP', '5分钟VWAP', '15分钟VWAP', '30分钟VWAP', '开盘vs5mVWAP(bp)', '开盘vs15mVWAP(bp)', '开盘vs30mVWAP(bp)', '涨停价', '跌停价', '开盘涨停', '开盘跌停', '盘中触及涨停', '盘中触及跌停', '停牌/无成交', '说明']
    const outRows = [head]
    for (const r of rows) {
      if (r.error) { outRows.push([date, label, r.code, r.name, r.role, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'ERROR: ' + r.error]); continue }
      outRows.push([date, label, r.code, r.name, r.role, r.preClose, r.auctionPrice, r.auctionVolumeShares, r.auctionAmount, r.open, r.high, r.low, r.close, r.dailyVolumeShares, r.dailyAmount, r.dailyTurnover, r.vwap1m, r.vwap5m, r.vwap15m, r.vwap30m, r.buySlippage5mBps, r.buySlippage15mBps, r.buySlippage30mBps, r.limitUp, r.limitDown, r.limitUpAtOpen, r.limitDownAtOpen, r.limitUpIntraday, r.limitDownIntraday, r.suspended, r.notes])
    }
    fs.writeFileSync(file, CSV(outRows))
  }
  return summary
}

// ---------- live snapshot / watch ----------
export async function captureSnapshot(codes, phase) {
  const t = localNow(), dir = OBS_DIR + '/' + t.date
  fs.mkdirSync(dir, { recursive: true })
  const res = { at: new Date().toISOString(), date: t.date, hhmm: t.hhmm, phase, quotes: [], books: [], errors: [] }
  try { const q = await tencentQuotes(codes); res.books = q } catch (e) { res.errors.push('tencent: ' + String(e.message).slice(0, 80)) }
  for (const c of codes) { try { res.quotes.push(await emQuote(c.code, c.venue)) } catch (e) { res.errors.push('em ' + c.code + ': ' + String(e.message).slice(0, 60)) } await wait(120) }
  const codeSet = new Set(codes.map(c => c.code))
  res.books = res.books.filter(b => codeSet.has(b.code))
  fs.writeFileSync(`${dir}/snap_${String(t.hhmm).padStart(4, '0')}${String(t.sec).padStart(2, '0')}.json.gz`, gzipSync(JSON.stringify(res)))
  return res
}
async function watch({ codesOverride = null } = {}) {
  const t0 = localNow()
  if (!openDay(t0.date)) { console.log('observe42: 非交易日，跳过', t0.date); return }
  const targets = codesOverride || latestForwardTargets().targets
  if (!targets.length) { console.log('observe42: 尚无前瞻记录，无法确定候选（等待 19:35 首条记录）；跳过'); return }
  const log = m => { try { fs.appendFileSync(folder + 'obs42.log', `[${new Date().toISOString()}] ${m}\n`) } catch {} }
  fs.mkdirSync(OBS_DIR, { recursive: true })
  fs.writeFileSync(OBS_DIR + '/targets_' + t0.date + '.json', JSON.stringify({ date: t0.date, targets }, null, 2))
  log(`watch start ${t0.date} ${t0.hhmm} targets=${targets.length}`)
  let lastSnap = 0, missed = t0.hhmm > 926 ? '脚本晚于09:26启动，集合竞价实时盘口未捕获（trends2 可回补竞价价量）' : ''
  while (true) {
    const n = localNow()
    if (n.date !== t0.date || n.hhmm > 1005) break
    const phase = n.hhmm < 926 ? 'auction' : n.hhmm < 935 ? 'open' : n.hhmm < 1000 ? 'postopen' : 'final'
    const gap = n.hhmm < 926 ? 20 : n.hhmm < 935 ? 20 : 60
    if (n.hhmm * 100 + n.sec - lastSnap >= gap * 100 || lastSnap === 0) {
      try { await captureSnapshot(targets, phase); lastSnap = n.hhmm * 100 + n.sec; log(`snap ${n.hhmm} ${phase}`) } catch (e) { log('snap error ' + e.message) }
    }
    const now2 = localNow(); const remaining = (1005 - (now2.hhmm)) * 60 - now2.sec
    if (remaining <= 0) break
    await wait(Math.min(15000, Math.max(1000, remaining * 1000)))
  }
  try {
    const s = await finalizeObservation({ date: t0.date, codes: targets, label: 'forward' })
    log(`finalize ok=${s.ok}/${s.targets} avg5m=${s.aggregates.avgBuySlippage5mBps} missed=${missed}`)
    console.log('observe42 finalized', JSON.stringify({ date: t0.date, ok: s.ok, targets: s.targets, avgBuySlippage5mBps: s.aggregates.avgBuySlippage5mBps, limitUpAtOpen: s.aggregates.limitUpAtOpen, limitDownAtOpen: s.aggregates.limitDownAtOpen, suspended: s.aggregates.suspended, missed }))
  } catch (e) { log('finalize error ' + e.message); throw e }
}

async function main() {
  const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
  if (process.argv.includes('--pilot')) {
    const s = await finalizeObservation({ date: arg('--date') || '2026-12-29', label: 'pilot' })
    console.log('observe42 pilot', JSON.stringify({ date: s.date, ok: s.ok, targets: s.targets, aggregates: s.aggregates }))
    return
  }
  if (process.argv.includes('--finalize')) {
    const codes = parseCodesArg(arg('--codes'))
    const s = await finalizeObservation({ date: arg('--date') || day(), codes, label: codes ? 'manual' : 'forward' })
    console.log('observe42 finalized', JSON.stringify({ date: s.date, ok: s.ok, targets: s.targets, aggregates: s.aggregates }))
    return
  }
  if (process.argv.includes('--snapshot')) {
    const codes = parseCodesArg(arg('--codes')) || latestForwardTargets().targets.slice(0, 3)
    if (!codes.length) codes.push({ code: '600519', name: '贵州茅台', venue: 'SH', role: 'manual' })
    const r = await captureSnapshot(codes, 'manual'); console.log('observe42 snapshot', JSON.stringify({ date: r.date, hhmm: r.hhmm, quotes: r.quotes.length, books: r.books.length, errors: r.errors, sample: r.books[0] ? { code: r.books[0].code, current: r.books[0].current, bid1: r.books[0].bid[0], ask1: r.books[0].ask[0], time: r.books[0].time } : null }))
    return
  }
  if (process.argv.includes('--watch')) { await watch({ codesOverride: parseCodesArg(arg('--codes')) }); return }
  console.log('usage: node observe42.mjs --watch | --finalize [--date YYYY-MM-DD] [--codes ..] | --pilot | --snapshot [--codes ..]')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('observe42:', e.message); process.exitCode = 1 })
