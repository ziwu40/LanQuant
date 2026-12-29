// 4.2 incremental data backfill: 2026-12-11 .. 2026-12-28 full market daily bars.
// Sources: Sohu hisHq (raw OHLC + adjusted pct + volume/amount/turnover) for 12-11..12-25,
//          12-28 snapshot (already verified 2026-12-28) merged with Sohu cross-check.
// Read-only with respect to 4.1; writes only inside LanQuant42/data and LanQuant42 exports.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { history } from './history.mjs'
import { read, save, folder } from './sources.mjs'

const TRADE = ['2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-28']
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const ROOT = folder + '../'
const db = history()
const snap = read('snapshot')
const listings = read('listings4', {})
const snapMap = new Map(snap.rows.map(r => [r.code, r]))
const names = new Map()
for (const s of Object.values(db.stocks)) names.set(s.code, s.name)
for (const [c, x] of Object.entries(listings)) names.set(c, x.name)
for (const r of snap.rows) names.set(r.code, r.name)

const metas = new Map()
for (const s of Object.values(db.stocks)) metas.set(s.code, { code: s.code, name: s.name, venue: s.venue, listed: s.listed, out: s.out || '' })
for (const [c, x] of Object.entries(listings)) metas.set(c, { code: c, name: x.name, venue: x.venue, listed: x.listed, out: '' })
const active = (m, d) => m.listed <= d && (!m.out || m.out > d)
const expected = {}
for (const d of TRADE) expected[d] = [...metas.values()].filter(m => active(m, d)).map(m => m.code)
const expectedSet = {}
for (const d of TRADE) expectedSet[d] = new Set(expected[d])
const todo = [...metas.values()].filter(m => TRADE.some(d => active(m, d))).map(m => m.code)

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const sleep = ms => wait(ms)

async function fetchSohu(code) {
  const url = `https://q.stock.sohu.com/hisHq?code=cn_${code}&start=20261211&end=20261228&stat=1&order=D&period=d&rt=json`
  let last
  for (let a = 0; a < 6; a++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://q.stock.sohu.com/' }, signal: AbortSignal.timeout(15000) })
      if (r.status === 503 || r.status === 429) { last = 'HTTP ' + r.status; await sleep(4000 * (a + 1)); continue }
      if (!r.ok) { last = 'HTTP ' + r.status; await sleep(1500 * (a + 1)); continue }
      const txt = new TextDecoder('gb18030').decode(await r.arrayBuffer())
      const j = JSON.parse(txt)
      const one = Array.isArray(j) ? j[0] : j
      if (one && one.status === 0 && Array.isArray(one.hq)) return one.hq
      last = 'status ' + (one && one.status)
      await sleep(1500 * (a + 1))
    } catch (e) { last = e.message; await sleep(2500 * (a + 1)) }
  }
  throw Error(last || 'unknown')
}

function parseRows(hq, code, meta) {
  const out = []
  for (const r of hq || []) {
    const [d, so, sc, chg, pct, sl, sh, vol, amt, turn] = r
    if (!TRADE.includes(d)) continue
    const o = +so, c = +sc, h = +sh, l = +sl, v = +vol, a = +amt
    if (!(o > 0 && c > 0 && h > 0 && l > 0 && h >= Math.max(o, c) - 0.011 && l <= Math.min(o, c) + 0.011 && v > 0 && a > 0)) continue
    const t = turn === '-' || turn === '' ? -1 : parseFloat(String(turn).replace('%', ''))
    const p = pct === '-' || pct === '' ? NaN : parseFloat(String(pct).replace('%', '')) / 100
    out.push({ d, o, c, h, l, vol: v * 100, money: a * 1e4, turn: Number.isFinite(t) ? t : -1, pct: Number.isFinite(p) ? p : NaN, raw: r })
  }
  out.sort((x, y) => x.d.localeCompare(y.d))
  return out
}

// ---- load partial cache if restarting ----
const cacheFile = folder + 'inc42_raw.gz'
let rawCache = fs.existsSync(cacheFile) ? read('inc42_raw', {}) : {}
let done = 0, ok = 0, failed = []
const t0 = Date.now()
for (const code of todo) {
  if (rawCache[code]) { ok++; done++; continue }
  try {
    const hq = await fetchSohu(code)
    rawCache[code] = hq
    ok++
  } catch (e) { rawCache[code] = { error: String(e.message) }; failed.push(code) }
  done++
  if (done % 100 === 0 || done === todo.length) {
    save('inc42_raw', rawCache)
    const el = (Date.now() - t0) / 1000
    log(`fetched ${done}/${todo.length} ok=${ok} failed=${failed.length} ${el.toFixed(0)}s eta=${((todo.length - done) * el / Math.max(1, done - (todo.length - ok) * 0)).toFixed(0)}s`)
  }
  await sleep(300)
}
log('fetch done; failed', failed.length)
// retry failed codes once more with longer pause
for (const code of failed.slice()) {
  await sleep(5000)
  try { const hq = await fetchSohu(code); rawCache[code] = hq; failed = failed.filter(x => x !== code) } catch (e) { rawCache[code] = { error: String(e.message) } }
}
save('inc42_raw', rawCache)
log('retry done; failed', failed.length)

// ---- standardize bars with adjustment factor chain ----
const stFlag = name => /ST|退/.test(String(name).toUpperCase()) ? 1 : 0
const stocks = {}
const missing = []
const perDay = {}
for (const d of TRADE) perDay[d] = { expected: expected[d].length, fetched: 0, fromSnapshot: 0 }
let mismatchSnap = 0
const snapDiffs = []
for (const code of todo) {
  const meta = metas.get(code)
  const name = snapMap.get(code)?.name || meta.name
  const s = db.stocks[code]
  let oldLast = null
  if (s && s.n) { const b = s.at(s.n - 1); oldLast = { d: b[0], c: b[2], k: b[4] / b[2] } }
  let hq = rawCache[code]
  if (hq && !Array.isArray(hq)) hq = []
  const rows = parseRows(hq, code, meta)
  const byDate = new Map(rows.map(r => [r.d, r]))
  let cPrev = oldLast ? oldLast.c : null
  let kPrev = oldLast ? oldLast.k : null
  const bars = []
  for (const d of TRADE) {
    if (!expectedSet[d].has(code)) continue
    let r = byDate.get(d)
    let src = 'sohu'
    // 2026-12-28: prefer the official verified snapshot quote
    if (d === '2026-12-28') {
      const q = snapMap.get(code)
      if (q && q.open > 0 && q.close > 0 && q.high > 0 && q.low > 0 && q.volume > 0) {
        if (r) {
          const bad = Math.abs(q.open - r.o) > 0.011 || Math.abs(q.close - r.c) > 0.011 || Math.abs(q.high - r.h) > 0.011 || Math.abs(q.low - r.l) > 0.011 || Math.abs(q.change / 100 - r.pct) > 0.0021
          if (bad) { snapDiffs.push({ code, sohu: r.raw, snap: [q.date, q.open, q.close, q.change, q.turn, q.high, q.low, q.volume, q.money] }) }
        } else snapDiffs.push({ code, note: 'no sohu 12-28 row', snap: [q.date, q.open, q.close, q.change, q.turn, q.high, q.low, q.volume, q.money] })
        r = { d, o: q.open, c: q.close, h: q.high, l: q.low, vol: q.volume, money: q.money, turn: q.turn, pct: q.change / 100, raw: ['snapshot', q.date, q.open, q.close, q.change, q.turn, q.high, q.low, q.volume, q.money] }
        src = 'snapshot'
      }
    }
    if (!r) { missing.push({ code, name, date: d, reason: hq && !Array.isArray(hq) ? 'fetch_failed' : 'no_bar(suspended/not listed)' }); continue }
    let k
    if (kPrev === null || cPrev === null || !(cPrev > 0)) k = 1
    else if (Number.isFinite(r.pct)) k = kPrev * (1 + r.pct) / (r.c / cPrev)
    else k = kPrev
    const adjO = r.o * k, adjC = r.c * k
    bars.push([d, r.o, r.c, adjO, adjC, r.money, r.turn, stFlag(name), r.vol, r.h, r.l])
    kPrev = k; cPrev = r.c
    perDay[d].fetched++
    if (src === 'snapshot') perDay[d].fromSnapshot++
  }
  if (bars.length) stocks[code] = { name, venue: meta.venue, listed: meta.listed, out: meta.out, st: stFlag(name), bars }
}

// ---- 12-28 reconciliation ----
const active28 = expectedSet['2026-12-28']
const snapCodes = new Set(snap.rows.map(r => r.code))
const notInSnap = [...active28].filter(c => !snapCodes.has(c))
const notExpectedButSnap = snap.rows.filter(r => !expectedSet['2026-12-28'].has(r.code)).map(r => r.code)
log('12-28 expected', active28.size, 'snapshot rows', snap.rows.length, 'active not in snapshot', notInSnap.length, '| snapshot not expected', notExpectedButSnap.length)

// 10 unscored explanation: no 12-28 bar => suspension, list last available bar before 12-28
const unscored = []
for (const c of notInSnap) {
  const hq = rawCache[c]
  let lastDate = null
  if (Array.isArray(hq)) { const rows = parseRows(hq, c, metas.get(c)); lastDate = rows.length ? rows.at(-1).d : null }
  unscored.push({ code: c, name: names.get(c) || '', lastBarBefore1228: lastDate, reason: lastDate ? '2026-12-28 无行情（停牌）' : '2026-12-28 无行情（停牌或未交易）' })
}

// ---- cross-check 5 old dates against frozen library ----
const sampleCodes = []
{
  const all = Object.keys(db.stocks).filter(c => db.stocks[c].n > 100)
  for (let i = 0; i < all.length; i += Math.max(1, Math.floor(all.length / 48))) sampleCodes.push(all[i])
  for (const extra of ['600519', '300001', '000001', '688981', '920799', '688496', '002717']) if (db.stocks[extra] && !sampleCodes.includes(extra)) sampleCodes.push(extra)
}
const oldDates = ['2026-11-13', '2026-11-20', '2026-11-27', '2026-12-03', '2026-12-10'].filter(d => db.index.some(x => x[0] === d))
if (oldDates.length < 5) for (const x of db.index.slice(-15, -1)) if (!oldDates.includes(x[0])) oldDates.push(x[0])
const checkDates = oldDates.slice(0, 5)
const oldRowsAgg = []
let oldFetched = 0, oldFailed = 0
for (const code of sampleCodes) {
  let hq
  try {
    const url = `https://q.stock.sohu.com/hisHq?code=cn_${code}&start=20261110&end=20261210&stat=1&order=D&period=d&rt=json`
    let r
    for (let a = 0; a < 4; a++) { r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://q.stock.sohu.com/' }, signal: AbortSignal.timeout(15000) }); if (r.ok || r.status !== 503) break; await sleep(3000 * (a + 1)) }
    if (!r || !r.ok) throw Error('HTTP ' + (r && r.status))
    const j = JSON.parse(new TextDecoder('gb18030').decode(await r.arrayBuffer()))
    hq = (Array.isArray(j) ? j[0] : j).hq || []
    oldFetched++
  } catch (e) { oldFailed++; continue }
  await sleep(350)
  const s = db.stocks[code]
  for (const d of checkDates) {
    const row = hq.find(x => x[0] === d)
    const i = s.pos(d); const b = i === undefined ? null : s.at(i)
    if (!row || !b) { oldRowsAgg.push({ code, date: d, status: 'missing', sohu: row ? 'b' : null, old: b ? 'b' : null }); continue }
    // Sohu row: [date, open, close, change, pct, low, high, vol(手), amount(万元), turnover%, ...]
    const o = +row[1], c = +row[2], h = +row[6], l = +row[5], v = +row[7] * 100, a = +row[8] * 1e4, t = parseFloat(String(row[9]).replace('%', ''))
    const pct = parseFloat(String(row[4]).replace('%', '')) / 100
    const prev = s.at(i - 1)
    const adjRet = prev ? b[4] / prev[4] - 1 : null
    oldRowsAgg.push({ code, date: d, o, c, h, l, sohuVol: v, sohuMoney: a, sohuTurn: t, pct, oldO: b[1], oldC: b[2], oldH: b[9], oldL: b[10], oldVol: b[8], oldMoney: b[5], oldTurn: b[6], adjRet })
  }
}
function summarizeOld(rows) {
  const diffs = { o: [], c: [], h: [], l: [], vol: [], money: [], turn: [], pct: [] }
  for (const r of rows) {
    if (r.status === 'missing') continue
    diffs.o.push(Math.abs(r.o - r.oldO)); diffs.c.push(Math.abs(r.c - r.oldC)); diffs.h.push(Math.abs(r.h - r.oldH)); diffs.l.push(Math.abs(r.l - r.oldL))
    diffs.vol.push(Math.abs(r.sohuVol / r.oldVol - 1)); diffs.money.push(Math.abs(r.sohuMoney / r.oldMoney - 1)); diffs.turn.push(Math.abs(r.sohuTurn - r.oldTurn))
    if (r.adjRet != null && Number.isFinite(r.pct)) diffs.pct.push(Math.abs(r.adjRet - r.pct))
  }
  const stat = a => a.length ? { n: a.length, mean: a.reduce((x, y) => x + y, 0) / a.length, max: Math.max(...a) } : null
  return Object.fromEntries(Object.entries(diffs).map(([k, v]) => [k, stat(v)]))
}
const oldSummary = summarizeOld(oldRowsAgg)
// Turnover base can differ when the free-float share count changed between the old library snapshot and Sohu
// (e.g. 301668, 002870). OHLC/volume/amount/pct must match tightly; turnover is accepted if within 0.05pp
// OR within 25% relative (exceptions are counted and listed in the audit note).
const turnOk = r => Math.abs(r.sohuTurn - r.oldTurn) <= 0.05 || (r.oldTurn > 0 && Math.abs(r.sohuTurn / r.oldTurn - 1) <= 0.25)
const turnExceptions = oldRowsAgg.filter(r => r.status !== 'missing' && !turnOk(r)).map(r => ({ code: r.code, date: r.date, sohuTurn: r.sohuTurn, oldTurn: r.oldTurn }))
const compareOk = oldRowsAgg.filter(r => r.status !== 'missing' && Math.abs(r.o - r.oldO) <= 0.011 && Math.abs(r.c - r.oldC) <= 0.011 && Math.abs(r.h - r.oldH) <= 0.011 && Math.abs(r.l - r.oldL) <= 0.011 && Math.abs(r.sohuVol / r.oldVol - 1) <= 0.002 && Math.abs(r.sohuMoney / r.oldMoney - 1) <= 0.002 && turnOk(r)).length
const comparable = oldRowsAgg.filter(r => r.status !== 'missing').length
const oldCheck = { dates: checkDates, sampleCodes: sampleCodes.length, fetched: oldFetched, failed: oldFailed, comparable, pass: compareOk, summary: oldSummary, turnRule: '|Δturn|<=0.05pp OR |Δturn/turn|<=25%', turnExceptions }
log('old-date crosscheck:', JSON.stringify(oldCheck.summary), 'pass', compareOk, '/', comparable)

// ---- write outputs ----
const now = new Date().toISOString()
const inc = { version: 'inc42-1', generated: now, window: { start: TRADE[0], end: TRADE.at(-1), dates: TRADE }, source: 'Sohu hisHq 2026-12-11..2026-12-25 + verified 2026-12-28 snapshot; adjustment chain from frozen 4.1 factor', stocks }
const rawOut = {}
for (const c of todo) if (Array.isArray(rawCache[c])) rawOut[c] = rawCache[c].map(r => r.slice(0, 11))
const counts = {}
for (const d of TRADE) counts[d] = { expected: perDay[d].expected, fetched: perDay[d].fetched, coverage: perDay[d].expected ? perDay[d].fetched / perDay[d].expected : null }
const audit = {
  generated: now,
  window: TRADE,
  counts,
  failedFetch: failed,
  missing: missing.length,
  unscored1228: unscored,
  snapshot: { expected: snap.expected, rows: snap.rows.length, activeNotInSnapshot: notInSnap, snapshotNotExpected: notExpectedButSnap, sohuVsSnapshotMismatches: snapDiffs.length, samples: snapDiffs.slice(0, 20) },
  oldCheck,
  notes: [
    '12-28 bars use the verified snapshot quote (includes 5,574 rows); 12-11..12-25 use Sohu hisHq raw OHLC + exchange-adjusted pct.',
    'Adjustment factor k chains from the frozen 4.1 factor at the last old bar: k_t = k_{t-1} * (1+pct_t) / (close_t/close_{t-1}); ex-right days (e.g. 600519 2026-12-18) are captured by the adjusted pct.',
    'ST flag in the incremental window is approximated from the 2026-12-28 name (or last known name for exited stocks); intra-window ST changes are not audited.',
    'Volume is Sohu 手*100; money is Sohu 万元*1e4; turnover is Sohu %. Sohu rounds amount to 0.01万元.',
    'Suspension days have no bar and are not filled with zero.',
  ],
  sha256: {},
}
save('inc42_raw', rawOut)
save('inc42', inc)
save('inc42_audit', audit)
for (const [name, file] of [['inc42', 'inc42'], ['inc42_raw', 'inc42_raw']]) {
  const f = folder + name + '.gz'
  audit.sha256[name] = createHash('sha256').update(fs.readFileSync(f)).digest('hex')
}
save('inc42_audit', audit)

const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
fs.writeFileSync(ROOT + '4.2增量覆盖审计.csv', csv([
  ['日期', '应有证券数', '抓取到行情', '覆盖率', '说明'],
  ...TRADE.map(d => [d, perDay[d].expected, perDay[d].fetched, (counts[d].coverage * 100).toFixed(2) + '%', d === '2026-12-28' ? '来自已核验收盘快照' : 'Sohu 日线']),
]))
fs.writeFileSync(ROOT + '4.2增量缺失明细.csv', csv([['代码', '名称', '日期', '原因'], ...missing.map(m => [m.code, m.name, m.date, m.reason])]))
fs.writeFileSync(ROOT + '4.2未评分核查.csv', csv([['代码', '名称', '2026-12-28前最后行情日', '原因'], ...unscored.map(x => [x.code, x.name, x.lastBarBefore1228 || '', x.reason])]))
fs.writeFileSync(ROOT + '4.2快照对账.csv', csv([['项目', '值'], ['12-28 应有', active28.size], ['快照行数', snap.rows.length], ['应有但快照无（未评分）', notInSnap.length], ['快照有但不在名录', notExpectedButSnap.length], ['Sohu与快照不一致', snapDiffs.length]]))
fs.writeFileSync(ROOT + '4.2旧口径核对.csv', csv([['代码', '日期', 'Sohu开', '旧库开', 'Sohu收', '旧库收', 'Sohu高', '旧库高', 'Sohu低', '旧库低', 'Sohu量', '旧库量', 'Sohu额', '旧库额', 'Sohu换手', '旧库换手', 'Sohu涨跌幅', '旧库复权收益', '差额'].map(h => h), ...oldRowsAgg.filter(r => r.status !== 'missing').map(r => [r.code, r.date, r.o, r.oldO, r.c, r.oldC, r.h, r.oldH, r.l, r.oldL, r.sohuVol, r.oldVol, r.sohuMoney, r.oldMoney, r.sohuTurn, r.oldTurn, r.pct, r.adjRet == null ? '' : r.adjRet.toFixed(6), r.adjRet == null ? '' : (r.adjRet - r.pct).toFixed(6)])]))
log('written inc42; stocks', Object.keys(stocks).length, 'bars', Object.values(stocks).reduce((s, x) => s + x.bars.length, 0))
log('coverage', JSON.stringify(counts))
