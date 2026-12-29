// 4.2 forward (post-freeze) free tracking. No paid API, no DeepSeek calls.
// Design:
//  - Every trading day after 15:00 local, pull the free Eastmoney close snapshot, score ALL active stocks with the
//    frozen 4.2 models (M0/M1/M1IND/M1RIDGE/M2 at 5d/10d), and write ONE immutable record per day into data/forward42/.
//  - Picks (top-10, industry<=2, tie rule score desc -> amount desc -> turnover asc -> price asc) are frozen with scores.
//  - Backfilled dates 2026-12-11..2026-12-28 are NOT records; the first forward record is 2026-12-29 (or the first
//    valid close after the candidate freeze). Forward trading days are counted from records only.
//  - Labels mature only when records for the whole window exist AND are consecutive trading days; gaps are never filled.
import fs from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { day, read, save, folder } from './sources.mjs'
import { history42 } from './history42.mjs'
import { snapshot } from './snapshot.mjs'
import { openDay, nextDate, roster, refreshFinance } from './market4.mjs'
import { guards } from './filters4.mjs'
import { point } from './dailyModel.mjs'
import { clamp, spearman } from './model42.mjs'
import { collectNews } from './news42.mjs'
import { verifyRecord } from './ths42.mjs'
import { buildPaper } from './paper42.mjs'
import { refreshIndex42 } from './index42.mjs'
import { ensureAlertFiles, raiseAlert, ackAlerts } from './alerts42.mjs'
import { forwardStreak, runForwardReview } from './review42.mjs'

const ROOT = folder + '../'
const FORWARD_DIR = join(folder, 'forward42')
const MODELS = ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2']
const HORIZONS = [5, 10]
const FEE7 = 0.0007, FEE20 = 0.002, STAMP = 0.0005
const roundTrip = fee => 2 * fee + STAMP
const MODEL_KEYS = []
for (const h of HORIZONS) for (const m of MODELS) MODEL_KEYS.push(`${m}_${h}`)

// ---------- model scoring (same math as run42 / model42) ----------
function treeSum(x, trees) { let s = 0; for (const t of trees) { const z = x[t.k] <= t.cut ? t.a : t.b; s += x[z.k] <= z.cut ? z.a : z.b } return s }
function isoPredict(iso, s) {
  const { xs, ys } = iso
  let lo = 0, hi = xs.length - 1, ans = -1
  while (lo <= hi) { const m = (lo + hi) >> 1; if (xs[m] <= s) { ans = m; lo = m + 1 } else hi = m - 1 }
  return ans < 0 ? ys[0] : ys[ans]
}
export function scorePoint(x, models) {
  const out = {}
  for (const h of HORIZONS) {
    const r = models.results[h]
    const p0 = clamp(r.M0.prior + r.M0.scale * treeSum(x, r.M0.trees), 0.12, 0.88)
    const m1 = clamp(treeSum(x, r.M1.trees), -0.5, 0.5)
    const m1i = clamp(treeSum(x, r.M1IND.trees), -0.5, 0.5)
    let m1r = r.M1RIDGE.ybar
    for (let k = 0; k < r.M1RIDGE.w.length; k++) m1r += r.M1RIDGE.w[k] * (x[k] - r.M1RIDGE.mean[k]) / r.M1RIDGE.sd[k]
    const praw = 1 / (1 + Math.exp(-(r.M2.classifier.F0 + treeSum(x, r.M2.classifier.trees))))
    const p = isoPredict(r.M2.isotonic, praw)
    const u = Math.max(0, clamp(treeSum(x, r.M2.uTrees), -0.5, 0.5))
    const d = Math.max(0, clamp(treeSum(x, r.M2.dTrees), -0.5, 0.5))
    const gross = p * u - (1 - p) * d
    out[`M0_${h}`] = p0; out[`M1_${h}`] = m1; out[`M1IND_${h}`] = m1i; out[`M1RIDGE_${h}`] = m1r; out[`M2_${h}`] = gross
    out[`M2P_${h}`] = p
  }
  return out
}

// ---------- ranking / picks ----------
const cmpOrder = (a, b) => b.score - a.score || b.amount - a.amount || a.turn - b.turn || a.price - b.price
const sameTie = (a, b) => a.score === b.score && a.amount === b.amount && a.turn === b.turn && a.price === b.price
export function takeTop(list, n = 10, industry = 2, offset = 0) {
  const counts = new Map(), picked = []
  for (let i = offset; i < list.length;) {
    let j = i + 1
    while (j < list.length && sameTie(list[i], list[j])) j++
    const group = list.slice(i, j)
    const remaining = n - picked.length
    if (!remaining) break
    if (group.length > remaining && group.length > 1) break // never break a tie group by code order
    const total = new Map()
    for (const r of group) total.set(r.sector, (total.get(r.sector) || 0) + 1)
    for (const r of group) {
      const sec = r.sector || '未知'
      if ((counts.get(sec) || 0) + total.get(sec) > industry) continue
      if (picked.length >= n) break
      picked.push(r); counts.set(sec, (counts.get(sec) || 0) + 1); total.set(sec, total.get(sec) - 1)
    }
    i = j
  }
  return picked
}
function pickList(rows, key, fee = FEE7) {
  const [model, hs] = key.split('_')
  const list = []
  for (const r of rows) {
    let score
    if (model === 'M0') { if (!(r.scores[key] >= 0.51)) continue; score = r.scores[key] }
    else if (model === 'M2') { if (!(r.scores[key] > roundTrip(fee))) continue; score = r.scores[key] }
    else score = r.scores[key]
    if (!Number.isFinite(score)) continue
    list.push({ code: r.code, name: r.name, sector: r.sector, score, amount: r.money, turn: r.turn, price: r.close, close: r.close, change: r.change, st: r.st })
  }
  list.sort(cmpOrder)
  return list
}
export function pickAll(rows, fee = FEE7) {
  const picks = {}, top20 = {}
  for (const key of MODEL_KEYS) {
    const list = pickList(rows, key, fee)
    picks[key] = takeTop(list, 10, 2).map(r => ({ code: r.code, name: r.name, sector: r.sector, score: r.score, close: r.close, money: r.amount }))
    if (key === 'M0_5') top20[key] = list.slice(0, 20).map(r => r.code)
  }
  return { picks, top20 }
}

// ---------- scoring one day's snapshot ----------
export function scoreSnapshot(stocks, rows, models, date) {
  const out = [], stats = { total: rows.length, scored: 0, guardPass: 0, flow: 0, skipped: 0 }
  for (const q of rows) {
    const s = stocks[q.code]
    if (!s || s.out || q.date !== date) { stats.skipped++; continue }
    const st = /ST|退/.test(String(q.name || '').toUpperCase()) ? 1 : 0
    const bar = [q.date, q.open, q.close, q.open, q.close, q.money, q.turn, st, q.volume, q.high, q.low]
    let x
    try { x = point(s, bar, q.change / 100) } catch { x = null }
    if (!x) { stats.skipped++; continue }
    const scores = scorePoint(x, models)
    let guardPass = false
    try { guardPass = guards(s, { date: q.date, close: q.close, money: q.money, turn: q.turn, change: q.change, st }).reasons.length === 0 } catch { guardPass = false }
    if (q.net != null) stats.flow++
    stats.scored++; if (guardPass) stats.guardPass++
    out.push({ code: q.code, name: q.name, sector: s.sector || '未知', open: q.open, high: q.high, low: q.low, close: q.close, change: q.change, turn: q.turn, volume: q.volume, money: q.money, net: q.net, ratio: q.ratio, st, guardPass, finValid: !!s.fin?.length, scores })
  }
  return { rows: out, stats }
}

// ---------- record ledger ----------
export function versionHash(candidate) {
  const h = createHash('sha256')
  const c = { ...candidate }; delete c.version; delete c.versionHash
  h.update(JSON.stringify(c))
  h.update(JSON.stringify(read('models42', null)))
  for (const f of ['track42', 'model42', 'filters4', 'signal', 'dailyModel', 'rank41', 'snapshot', 'sources', 'history42', 'market4', 'sim42']) {
    try { h.update(fs.readFileSync(new URL('./' + f + '.mjs', import.meta.url))) } catch {}
  }
  return h.digest('hex')
}
export function ledger(dir = FORWARD_DIR) {
  fs.mkdirSync(dir, { recursive: true })
  const file = d => join(dir, d + '.gz')
  function put(record) {
    const f = file(record.date)
    if (fs.existsSync(f)) return false
    const tmp = f + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, gzipSync(JSON.stringify(record), { level: 4 }))
    try { fs.linkSync(tmp, f); return true } catch (e) { if (e.code === 'EEXIST') return false; throw e } finally { fs.unlinkSync(tmp) }
  }
  function list() { return fs.readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.gz$/.test(f)).sort().map(f => JSON.parse(gunzipSync(fs.readFileSync(join(dir, f))))) }
  return { dir, file, put, list, has: d => fs.existsSync(file(d)) }
}

// Cross-process lock for the daily freeze. The lock file records its owner PID, so a lock left behind by a
// crashed/killed run (power loss, reboot, or shutdown during the 19:35 job) is reclaimed immediately when that
// PID is gone; locks older than 1 hour are stale regardless (covers PID reuse and legacy empty lock files).
export function acquireLock(lockPath, { now = Date.now(), pid = process.pid, staleMs = 3600000 } = {}) {
  try {
    if (fs.existsSync(lockPath)) {
      let stale = false
      try {
        const info = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
        if (info && Number.isInteger(info.pid)) {
          try { process.kill(info.pid, 0); stale = false } catch (e) { stale = e?.code === 'ESRCH' }
        }
      } catch { stale = false }
      if (!stale && now - fs.statSync(lockPath).mtimeMs > staleMs) stale = true
      if (!stale) return false
      try { fs.unlinkSync(lockPath) } catch {}
    }
    fs.writeFileSync(lockPath, JSON.stringify({ pid, at: new Date(now).toISOString() }), { flag: 'wx' })
    return true
  } catch { return false }
}

// ---------- label evaluation ----------
// Realized gross return from next-day open to signal+h close, using open->close on entry day plus chained
// exchange-adjusted daily changes afterwards (so ex-rights/ex-dividend days do not create fake losses).
export function realReturn(records, k, h, code) {
  const r0 = records[k], entry = records[k + 1]
  if (!entry || entry.date !== nextDate(r0.date)) return { ok: false, reason: 'entry-missing' }
  const byCode = rec => rec.byCode || new Map(rec.rows.map(r => [r.code, r]))
  const e = byCode(entry).get(code)
  if (!e || !(e.open > 0) || !(e.close > 0)) return { ok: false, reason: 'entry-suspended' }
  let g = e.close / e.open
  for (let t = 2; t <= h; t++) {
    const rec = records[k + t]
    if (!rec || rec.date !== nextDate(records[k + t - 1].date)) return { ok: false, reason: 'day-missing' }
    const b = byCode(rec).get(code)
    if (!b || !Number.isFinite(b.change)) return { ok: false, reason: 'suspended' }
    g *= 1 + b.change / 100
  }
  const x = records[k + h]
  if (!x || !byCode(x).get(code)) return { ok: false, reason: 'exit-missing' }
  return { ok: true, gross: g - 1 }
}
function addMaps(rec) {
  rec.byCode = new Map(rec.rows.map(r => [r.code, r]))
  return rec
}
export function loadRecords(dir = FORWARD_DIR) {
  if (!fs.existsSync(dir)) return []
  return ledger(dir).list().filter(r => r.date > '2026-12-28').sort((a, b) => a.date.localeCompare(b.date)).map(addMaps)
}
function consecutive(records, k, h) {
  if (k + h >= records.length) return false
  for (let t = 1; t <= h; t++) if (records[k + t].date !== nextDate(records[k + t - 1].date)) return false
  return true
}
export function evaluate(records) {
  const out = []
  const sets = [
    { name: 'E1_h5', step: 5, offsets: [0], h: 5, keys: MODEL_KEYS.filter(k => k.endsWith('_5')), buffer: 'M0_5' },
    { name: 'E1_h10', step: 10, offsets: [0], h: 10, keys: MODEL_KEYS.filter(k => k.endsWith('_10')), buffer: null },
    { name: 'E2_5dscore', step: 10, offsets: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], h: 10, keys: ['M0_5'], buffer: null },
    { name: 'E2_10dscore', step: 10, offsets: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], h: 10, keys: ['M0_10'], buffer: null },
  ]
  for (const set of sets) {
    for (const offset of set.offsets) {
      for (const key of set.keys) {
        let hold = []
        const rows = []
        for (let k = offset; k < records.length; k += set.step) {
          if (!consecutive(records, k, set.h)) continue
          const rec = records[k], scoreKey = key
          const rets = new Map()
          for (const r of rec.rows) { const x = realReturn(records, k, set.h, r.code); if (x.ok) rets.set(r.code, x.gross) }
          const pairsAll = [], pairsElig = []
          for (const r of rec.rows) { const g = rets.get(r.code); if (g === undefined) continue; const s = r.scores[scoreKey]; if (!Number.isFinite(s)) continue; pairsAll.push([s, g]); if (r.guardPass) pairsElig.push([s, g]) }
          const icAll = pairsAll.length >= 30 ? spearman(pairsAll) : null
          const icElig = pairsElig.length >= 30 ? spearman(pairsElig) : null
          const ev = { set: set.name, offset, key, date: rec.date, endDate: records[k + set.h].date, nAll: pairsAll.length, nElig: pairsElig.length, icAll, icElig }
          // picks of this key (frozen at signal date)
          const picks = (rec.picks || {})[key] || []
          const pr = picks.map(p => ({ ...p, gross: rets.get(p.code) }))
          const okP = pr.filter(p => p.gross !== undefined)
          ev.pickN = picks.length; ev.pickValid = okP.length; ev.pickMissing = picks.length - okP.length
          ev.pickGross = okP.length ? okP.reduce((s, p) => s + p.gross, 0) / okP.length : null
          ev.pickNet7 = ev.pickGross == null ? null : ev.pickGross - roundTrip(FEE7)
          ev.pickNet20 = ev.pickGross == null ? null : ev.pickGross - roundTrip(FEE20)
          // 4.1-style buffer: old holdings in signal-day top20 stay, empty slots filled from top10 (equal weight, no cash)
          if (set.buffer && key === set.buffer) {
            const top20 = new Set(((rec.top20 || {})[set.buffer]) || [])
            const kept = hold.filter(c => top20.has(c) && rets.has(c))
            const next = kept.slice()
            for (const p of picks) { if (next.length >= 10) break; if (!next.includes(p.code) && rets.has(p.code)) next.push(p.code) }
            if (next.length) {
              const g = next.reduce((s, c) => s + rets.get(c), 0) / next.length
              ev.bufN = next.length; ev.bufRetained = kept.length; ev.bufGross = g; ev.bufNet7 = g - roundTrip(FEE7); ev.bufNet20 = g - roundTrip(FEE20)
            } else { ev.bufN = 0; ev.bufRetained = 0; ev.bufGross = null; ev.bufNet7 = null; ev.bufNet20 = null }
            hold = next
          }
          rows.push(ev)
        }
        out.push(...rows)
      }
    }
  }
  return out
}
export function summarize(evaluations, records) {
  const groups = new Map()
  for (const e of evaluations) {
    const key = `${e.set}|${e.offset}|${e.key}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(e)
  }
  const rows = []
  for (const [key, evs] of groups) {
    const [set, offset, mk] = key.split('|')
    const fin = a => a.filter(Number.isFinite)
    const mean = a => { const b = fin(a); return b.length ? b.reduce((x, y) => x + y, 0) / b.length : null }
    const sd = a => { const b = fin(a); if (b.length < 2) return null; const m = mean(b); return Math.sqrt(b.reduce((s, x) => s + (x - m) ** 2, 0) / (b.length - 1)) }
    const chain = a => { const b = fin(a); if (!b.length) return null; let c = 1; for (const x of b) c *= 1 + x; return c - 1 }
    rows.push({
      set, offset: +offset, key: mk, maturedSignals: evs.length,
      icAll: mean(evs.map(e => e.icAll)), icAllSd: sd(evs.map(e => e.icAll)), icAllPos: fin(evs.map(e => e.icAll)).length ? fin(evs.map(e => e.icAll)).filter(x => x > 0).length / fin(evs.map(e => e.icAll)).length : null,
      icElig: mean(evs.map(e => e.icElig)),
      pickGross: mean(evs.map(e => e.pickGross)), pickNet7: mean(evs.map(e => e.pickNet7)), pickNet20: mean(evs.map(e => e.pickNet20)),
      cumNet7: chain(evs.map(e => e.pickNet7)), cumNet20: chain(evs.map(e => e.pickNet20)),
      pickTrades: evs.reduce((s, e) => s + (e.pickValid || 0), 0), pickMissing: evs.reduce((s, e) => s + (e.pickMissing || 0), 0),
      bufGross: set === 'E1_h5' && mk === 'M0_5' ? mean(evs.map(e => e.bufGross)) : null,
      bufNet7: set === 'E1_h5' && mk === 'M0_5' ? mean(evs.map(e => e.bufNet7)) : null,
      bufNet20: set === 'E1_h5' && mk === 'M0_5' ? mean(evs.map(e => e.bufNet20)) : null,
      bufCumNet7: set === 'E1_h5' && mk === 'M0_5' ? chain(evs.map(e => e.bufNet7)) : null,
      bufCumNet20: set === 'E1_h5' && mk === 'M0_5' ? chain(evs.map(e => e.bufNet20)) : null,
      bufRetained: set === 'E1_h5' && mk === 'M0_5' ? evs.reduce((s, e) => s + (e.bufRetained || 0), 0) : null,
    })
  }
  // forward day counters. Policy A (strict continuity): a missing day is never backfilled and restarts the
  // streak, so review eligibility uses the CURRENT consecutive streak at the end of the ledger.
  const st = forwardStreak(records.map(r => r.date))
  const last = st.lastDate
  const matured5 = evaluations.filter(e => e.set === 'E1_h5' && e.key === 'M0_5' && e.offset === 0).length
  const matured10 = evaluations.filter(e => e.set === 'E1_h10' && e.key === 'M0_10' && e.offset === 0).length
  return {
    forwardRecords: records.length, firstDate: st.firstDate, lastDate: last,
    forwardTradingDays: st.forwardTradingDays,
    consecutiveFromFirst: st.consecutiveFromFirst, gapAfterFirst: st.gapAfterFirst,
    streakDays: st.streakDays, streakStart: st.streakStart, gaps: st.gaps, gapCount: st.gapCount,
    matured5, matured10,
    minForwardDays: 60,
    promotionForwardDays: 120,
    continuityPolicy: 'A-strict',
    eligibleForReview: st.streakDays >= 60 && matured10 > 0,
    eligibleForPromotion: st.streakDays >= 120 && matured10 > 0,
    rows,
  }
}

// ---------- live freeze ----------
function live42(db) {
  const stocks = { ...db.stocks, ...read('listings4', {}) }
  const fin4 = read('finance4', {})
  for (const [c, updates] of Object.entries(fin4)) {
    const s = stocks[c]; if (!s) continue
    const have = new Set((s.fin || []).map(r => r[0] + '|' + r[1]))
    const add = Object.values(updates).filter(x => !have.has(x[0] + '|' + x[1]))
    if (add.length) stocks[c] = { ...s, fin: (s.fin || []).concat(add).sort((a, b) => a[0].localeCompare(b[0])) }
  }
  return stocks
}
async function main() {
  const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
  const targetArg = arg('--date')
  const replay = process.argv.includes('--replay')
  const date = replay ? '2026-12-28' : (targetArg || day())
  const log = (stage, extra = {}) => save('tracking42', { ...read('tracking42', {}), stage, date, time: new Date().toISOString(), ...extra })
  if (!replay) ensureAlertFiles()
  // Non-trading day (weekend/holiday): still archive news (so weekend news is not lost), no market freeze.
  if (!openDay(date) && !replay) {
    try {
      const nr = await collectNews({ nowDate: date, days: 7, thsPages: 4, caijingSummaries: true, saveOutputs: true })
      const news = { fetched: nr.lastRun.fetched, added: nr.lastRun.added, total: nr.lastRun.total, bySource: nr.lastRun.bySource.map(p => ({ source: p.source, fetched: p.fetched, added: p.added })), errors: nr.lastRun.errors }
      if (nr.lastRun.errors?.length) raiseAlert({ level: 'warn', code: 'NEWS_PARTIAL', message: `休市日新闻采集部分失败（${nr.lastRun.errors.length} 项）`, detail: { date, errors: nr.lastRun.errors.slice(0, 5) }, date })
      return log('休市·已归档新闻', { news })
    } catch (e) {
      raiseAlert({ level: 'warn', code: 'NEWS_FAIL', message: '休市日新闻采集失败：' + String(e.message).slice(0, 120), detail: { date }, date })
      return log('休市·新闻采集失败', { error: String(e.message).slice(0, 160) })
    }
  }
  if (!targetArg && !replay && new Date(Date.now() + 28800000).getUTCHours() < 15) return log('尚未收盘')
  if (!replay && date < '2026-12-29') throw Error('2026-12-29 之前为回补/冻结前数据，不计入前瞻')
  if (!replay && nextDate(date, 10) > '2027-12-31') throw Error('超出 4.2 交易日历，请维护 openDay')
  const ledgerDir = replay ? folder + 'test_forward_replay' : FORWARD_DIR
  if (replay) fs.rmSync(ledgerDir, { recursive: true, force: true })
  const records = ledger(ledgerDir)
  if (records.has(date)) return log('今日已冻结', records.list().length ? { forwardRecords: records.list().length } : {})
  const lock = join(folder, 'track42.lock')
  if (!acquireLock(lock)) return log('已有更新任务运行，本轮跳过')
  try {
    const candidate = JSON.parse(fs.readFileSync(ROOT + 'candidate42.json', 'utf8'))
    const models = read('models42')
    const warnings = []
    const db = history42()
    const stocks = live42(db)
    let snap
    if (replay) {
      log('回放 2026-12-28 已验收盘快照（测试评分与入账路径，不写正式账本）')
      snap = read('snapshot')
    } else {
      log('同步免费行情与名录')
      try { await roster(db) } catch { warnings.push('新股名录更新失败，沿用本地名录') }
      try { await refreshFinance() } catch { warnings.push('财报增量更新失败，沿用现有公告') }
      const active = Object.values(stocks).filter(s => !s.out)
      await snapshot(stocks, () => {})
      snap = read('snapshot')
    }
    if (!snap || snap.date !== date) throw Error('未获得当日已收盘快照，保留已有数据')
    const activeN = Object.values(stocks).filter(s => !s.out).length
    if (snap.rows.length < 0.95 * Math.min(snap.expected, activeN)) throw Error(`当日收盘快照覆盖不足 95% (${snap.rows.length}/${snap.expected})`)
    const dateLive = day()
    if (dateLive !== date && !targetArg && !replay) throw Error('更新跨日，不发布')
    const { rows, stats } = scoreSnapshot(stocks, snap.rows, models, date)
    if (rows.length < 0.95 * snap.expected) throw Error(`有效评分覆盖不足 95% (${rows.length}/${snap.expected})`)
    const { picks, top20 } = pickAll(rows, candidate.primary?.fee ?? FEE7)
    const version = versionHash(candidate)
    const record = {
      version, date, time: new Date().toISOString(), source: 'Eastmoney ulist close snapshot (free) + frozen models42',
      expected: snap.expected, covered: rows.length, scored: stats.scored, guardPass: stats.guardPass, flow: stats.flow,
      warnings, modelKeys: MODEL_KEYS, picks, top20, rows: rows.map(r => ({ code: r.code, name: r.name, sector: r.sector, open: r.open, high: r.high, low: r.low, close: r.close, change: r.change, turn: r.turn, volume: r.volume, money: r.money, net: r.net, ratio: r.ratio, st: r.st, guardPass: r.guardPass, finValid: r.finValid, scores: r.scores })),
    }
    if (!ledger(ledgerDir).put(record)) return log('已冻结', {})
    const all = loadRecords(ledgerDir)
    const ev = evaluate(all)
    const sum = summarize(ev, all)
    if (replay) {
      log('回放完成（未写正式账本/CSV）', { forwardRecords: all.length, scored: stats.scored, guardPass: stats.guardPass, flow: stats.flow, picks: Object.fromEntries(Object.entries(picks).map(([k, v]) => [k, v.map(p => p.code)])), warnings })
      console.log('REPLAY OK', date, 'rows', rows.length, 'scored', stats.scored, 'guardPass', stats.guardPass, 'flow', stats.flow, 'picks M0_5', (picks.M0_5 || []).map(p => p.code).join(' '), 'warnings', JSON.stringify(warnings))
      return
    }
    // CSVs
    const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
    fs.writeFileSync(ROOT + '4.2前瞻记录.csv', csv([['序号', '日期', '预期证券数', '覆盖证券数', '有效评分', '通过风控', '资金流', 'M0_5买入数', 'M0_5平均分', '冻结时间', '版本', '警告'], ...all.map((r, i) => [i + 1, r.date, r.expected, r.covered, r.scored, r.guardPass, r.flow, (r.picks?.M0_5 || []).length, (r.picks?.M0_5 || []).length ? ((r.picks.M0_5.reduce((s, p) => s + p.score, 0) / r.picks.M0_5.length).toFixed(4)) : '', r.time, r.version.slice(0, 12), (r.warnings || []).join('；')])]))
    const fields = ['set', 'offset', 'key', 'maturedSignals', 'icAll', 'icAllSd', 'icAllPos', 'icElig', 'pickGross', 'pickNet7', 'pickNet20', 'cumNet7', 'cumNet20', 'pickTrades', 'pickMissing', 'bufGross', 'bufNet7', 'bufNet20', 'bufCumNet7', 'bufCumNet20', 'bufRetained']
    fs.writeFileSync(ROOT + '4.2前瞻评估.csv', csv([fields, ...ev.map(e => [e.set, e.offset, e.key, '', e.icAll, '', '', e.icElig, e.pickGross, e.pickNet7, e.pickNet20, '', '', e.pickValid, e.pickMissing, e.bufGross, e.bufNet7, e.bufNet20, '', '', e.bufRetained])]))
    fs.writeFileSync(ROOT + '4.2前瞻汇总.csv', csv([fields, ...sum.rows.map(r => fields.map(k => r[k] == null ? '' : (typeof r[k] === 'number' && k !== 'offset' && k !== 'maturedSignals' && k !== 'pickTrades' && k !== 'pickMissing' && k !== 'bufRetained' ? +r[k].toFixed(6) : r[k])))]))
    // free news archive (中国政府网/证监会/新浪财经 + 财经网 + 同花顺) and independent THS daily cross-check
    let news = null, thsCheck = null
    try {
      const nr = await collectNews({ nowDate: date, days: 7, thsPages: 4, caijingSummaries: true, saveOutputs: true })
      news = { fetched: nr.lastRun.fetched, added: nr.lastRun.added, total: nr.lastRun.total, bySource: nr.lastRun.bySource.map(p => ({ source: p.source, fetched: p.fetched, added: p.added })), errors: nr.lastRun.errors }
      if (nr.lastRun.errors?.length) raiseAlert({ level: 'warn', code: 'NEWS_PARTIAL', message: `新闻采集部分失败（${nr.lastRun.errors.length} 项）`, detail: { date, errors: nr.lastRun.errors.slice(0, 5) }, date })
    } catch (e) { news = { error: String(e.message).slice(0, 120) }; warnings.push('新闻采集失败: ' + String(e.message).slice(0, 80)); raiseAlert({ level: 'warn', code: 'NEWS_FAIL', message: '新闻采集失败：' + String(e.message).slice(0, 120), detail: { date }, date }) }
    try {
      const tc = await verifyRecord(record, { maxCodes: 8 })
      thsCheck = { checked: tc.checked, pass: tc.pass, wanted: tc.wanted, aborted: tc.aborted || '', rows: tc.rows.map(r => ({ code: r.code, ok: r.ok, reason: r.reason || '', dO: r.dO, dC: r.dC, dH: r.dH, dL: r.dL, rV: r.rV, rA: r.rA, dT: r.dT })) }
      if (tc.aborted) { warnings.push('同花顺核对中止: ' + tc.aborted); raiseAlert({ level: 'warn', code: 'THS_ABORTED', message: '同花顺抽检中止：' + String(tc.aborted).slice(0, 120), detail: { date, checked: tc.checked, pass: tc.pass }, date }) }
      else if (tc.pass < tc.checked) { warnings.push(`同花顺核对 ${tc.pass}/${tc.checked} 通过`); raiseAlert({ level: 'warn', code: 'THS_MISMATCH', message: `同花顺核对 ${tc.pass}/${tc.checked} 通过`, detail: { date }, date }) }
    } catch (e) { thsCheck = { error: String(e.message).slice(0, 120) }; warnings.push('同花顺核对失败: ' + String(e.message).slice(0, 80)); raiseAlert({ level: 'warn', code: 'THS_FAIL', message: '同花顺核对失败：' + String(e.message).slice(0, 120), detail: { date }, date }) }
    // CSI800 benchmark: append today's close before the paper ledger so its benchmark column is current.
    let benchmark = null
    try {
      const bi = await refreshIndex42({ toDate: date })
      benchmark = { added: bi.added, last: bi.last, rows: bi.rows, overlapDates: bi.overlapDates, overlapMismatch: bi.overlapMismatch }
      if (bi.overlapMismatch > 0) { warnings.push(`中证800基准重叠核对不一致 ${bi.overlapMismatch} 日`); raiseAlert({ level: 'warn', code: 'BENCH_MISMATCH', message: `中证800基准重叠核对不一致 ${bi.overlapMismatch} 日`, detail: { date, mismatches: bi.mismatches?.slice(0, 5) || [] }, date }) }
      if (!bi.last || bi.last < date) { warnings.push(`中证800基准最新日 ${bi.last || '无'} 早于当日 ${date}`); raiseAlert({ level: 'warn', code: 'BENCH_STALE', message: `中证800基准尚未更新到 ${date}（最新 ${bi.last || '无'}）`, detail: { date, last: bi.last }, date }) }
    } catch (e) { benchmark = { error: String(e.message).slice(0, 120) }; warnings.push('中证800基准更新失败: ' + String(e.message).slice(0, 80)); raiseAlert({ level: 'warn', code: 'BENCH_FAIL', message: '中证800基准更新失败：' + String(e.message).slice(0, 120), detail: { date }, date }) }
    // paper-trading ledger with realistic costs (driven by the frozen forward records)
    let paper = null
    let paperOut = null
    try {
      const pr = buildPaper({ saveOutputs: true })
      paperOut = pr
      const main = pr.scenarios.find(s => s.key === pr.mainKey)
      paper = { status: pr.status, records: pr.records, mainKey: pr.mainKey, mainTotal: main?.total ?? null, mainDD: main?.dd ?? null, scenarios: pr.scenarios.map(s => ({ key: s.key, label: s.label, total: s.total, dd: s.dd, fees: s.fees, impact: s.impact, closed: s.closed, open: s.open })) }
    } catch (e) { paper = { error: String(e.message).slice(0, 120) }; warnings.push('纸面账本更新失败: ' + String(e.message).slice(0, 80)); raiseAlert({ level: 'error', code: 'PAPER_FAIL', message: '纸面账本更新失败：' + String(e.message).slice(0, 120), detail: { date }, date }) }
    // automatic forward review (policy A strict continuity): 60-day first review, 120-day promotion review;
    // it only evaluates and gates, never auto-promotes/switches.
    let review = null
    try {
      const rv = runForwardReview({ records: all, paper: paperOut, saveOutputs: true })
      review = {
        policy: rv.policy, stage: rv.stage, records: rv.records, streakDays: rv.streakDays, streakStart: rv.streakStart,
        gaps: rv.gapCount, matured5: rv.matured5, matured10: rv.matured10, reviewEligible: rv.reviewEligible,
        promotionEligible: rv.promotionEligible, promotionReady: rv.promotionReady, paperOk: rv.paper.ok, versionOk: rv.versionCheck.ok,
        best: rv.best ? { key: rv.best.key, gate: rv.best.gate, criteriaMet: rv.best.criteriaMet, icLow: rv.best.icdiff?.ciLow ?? null, diff7: rv.best.diff7, diff20: rv.best.diff20 } : null,
      }
      if (rv.versionCheck.ok === false) { warnings.push('前瞻记录版本与当前候选版本不一致'); raiseAlert({ level: 'error', code: 'VERSION_MISMATCH', message: '前瞻记录版本与当前候选版本不一致：曾修改已冻结的模型/跟踪源码', detail: { date, current: rv.versionCheck.current, recordVersions: rv.versionCheck.recordVersions }, date }) }
    } catch (e) { review = { error: String(e.message).slice(0, 120) }; warnings.push('前瞻评审失败: ' + String(e.message).slice(0, 80)); raiseAlert({ level: 'warn', code: 'REVIEW_FAIL', message: '前瞻评审失败：' + String(e.message).slice(0, 120), detail: { date }, date }) }
    // If an earlier run of the same date failed to freeze and this (retry or later) run succeeded, auto-ack that alert.
    let recovered = false
    try {
      const failId = `${date}-FREEZE_FAIL-error`
      const alerts = read('alerts42', { items: [] })
      if (alerts.items?.some(a => a.id === failId && !a.acknowledged)) { ackAlerts({ id: failId }); recovered = true; warnings.push('当日早前冻结失败告警已在本次成功后自动确认') }
    } catch {}
    save('forward42_summary', { generated: new Date().toISOString(), version, ...sum, news, thsCheck, benchmark, paper, review, recovered })
    log('已冻结当日分数', { forwardRecords: all.length, forwardDays: sum.forwardTradingDays, streakDays: sum.streakDays, streakStart: sum.streakStart, gaps: sum.gapCount, matured5: sum.matured5, matured10: sum.matured10, eligibleForReview: sum.eligibleForReview, eligibleForPromotion: sum.eligibleForPromotion, news: news?.total ?? null, newsAdded: news?.added ?? null, thsCheck: thsCheck ? (thsCheck.error ? 'failed' : `${thsCheck.pass}/${thsCheck.checked}`) : null, benchmark: benchmark ? (benchmark.error ? 'failed' : `${benchmark.last} (+${benchmark.added})`) : null, paper: paper?.status || null, review: review?.stage || review?.error || null, promotionReady: review?.promotionReady ?? null, recovered, warnings })
    console.log('frozen', date, 'records', all.length, 'streak', sum.streakDays, 'matured5', sum.matured5, 'matured10', sum.matured10, 'review', sum.eligibleForReview, 'promotion', sum.eligibleForPromotion)
  } catch (e) {
    log('未冻结 · ' + String(e.message).slice(0, 200))
    if (!replay) raiseAlert({ level: 'error', code: 'FREEZE_FAIL', message: '盘后冻结失败：' + String(e.message).slice(0, 160), detail: { date, retryAt: '20:30 \\LanQuant42-ForwardRetry' }, date })
    throw e
  } finally { fs.unlinkSync(lock) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('track42:', e.message); process.exitCode = 1 })
