// 4.2 forward review: automatic 60-day first review / 120-day promotion review from frozen forward records.
// Policy A (strict continuity, chosen by user 2026-12-29): gaps are never backfilled/interpolated; any missing
// trading day restarts the consecutive streak, so 60/120 days are counted on the CURRENT consecutive streak.
// Computes, for the primary M0-5d baseline and each challenger: forward RankIC (guard-passing rows), paired
// circular-block bootstrap of the IC difference (same horizon M0 baseline), top-10 pick net returns at 7bp/20bp,
// signal-level equity drawdown, buffer variant, paper main-scenario gate, and record-vs-candidate version check.
// It never promotes/switches anything: 60 days = first review/diagnostic; 120 days + all conditions + manual
// decision before any small real-money pilot. Outputs: 4.2前瞻评审.csv, data/forwardreview42.gz.
import fs from 'node:fs'
import { read, save, folder } from './sources.mjs'
import { nextDate } from './market4.mjs'
import { loadForwardRecords } from './paper42.mjs'
import { spearman } from './model42.mjs'
import { boot, meanOf, sdOf } from './stats42.mjs'
import { pathToFileURL } from 'node:url'

const ROOT = folder + '../'
const FEE7 = 0.0007, FEE20 = 0.002, STAMP = 0.0005
const RT7 = 2 * FEE7 + STAMP, RT20 = 2 * FEE20 + STAMP
const FORWARD_START = '2026-12-29'
const H5_KEYS = ['M0_5', 'M1_5', 'M1IND_5', 'M1RIDGE_5', 'M2_5']
const H10_KEYS = ['M0_10', 'M1_10', 'M1IND_10', 'M1RIDGE_10', 'M2_10']
const CHALLENGERS = [
  { key: 'M1_5', model: 'M1', h: 5, base: 'M0_5' },
  { key: 'M1IND_5', model: 'M1IND', h: 5, base: 'M0_5' },
  { key: 'M1RIDGE_5', model: 'M1RIDGE', h: 5, base: 'M0_5' },
  { key: 'M2_5', model: 'M2', h: 5, base: 'M0_5' },
  { key: 'M0_10', model: 'M0', h: 10, base: null },
  { key: 'M1_10', model: 'M1', h: 10, base: 'M0_10' },
  { key: 'M1IND_10', model: 'M1IND', h: 10, base: 'M0_10' },
  { key: 'M1RIDGE_10', model: 'M1RIDGE', h: 10, base: 'M0_10' },
  { key: 'M2_10', model: 'M2', h: 10, base: 'M0_10' },
]
const CSV = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const pct = (x, d = 2) => x == null || !Number.isFinite(+x) ? '' : ((+x) * 100).toFixed(d) + '%'
const num6 = x => x == null || !Number.isFinite(+x) ? '' : (+x).toFixed(6)

// ---------- policy A: strict continuity ----------
// Returns the total record count, the current consecutive streak at the END of the ledger, the first-ever
// consecutive prefix, and the missing trading days between the first and last record (never filled).
export function forwardStreak(dates) {
  const ds = [...new Set((dates || []).filter(d => /^\d{4}-\d\d-\d\d$/.test(d)))].sort()
  if (!ds.length) return { dates: [], firstDate: null, lastDate: null, forwardTradingDays: 0, consecutiveFromFirst: 0, streakDays: 0, streakStart: null, gapAfterFirst: 0, gaps: [], gapCount: 0 }
  let consecutiveFromFirst = 0
  for (let i = 0; i < ds.length; i++) { if (i === 0 || ds[i] === nextDate(ds[i - 1])) consecutiveFromFirst = i + 1; else break }
  let tail = 1
  for (let i = ds.length - 1; i > 0; i--) { if (ds[i] === nextDate(ds[i - 1])) tail++; else break }
  const set = new Set(ds)
  const gaps = []
  for (let d = ds[0]; d <= ds[ds.length - 1]; d = nextDate(d)) if (!set.has(d)) gaps.push(d)
  return {
    dates: ds, firstDate: ds[0], lastDate: ds[ds.length - 1], forwardTradingDays: ds.length,
    consecutiveFromFirst, streakDays: tail, streakStart: ds[ds.length - tail],
    gapAfterFirst: ds.length - consecutiveFromFirst, gaps, gapCount: gaps.length,
  }
}

// ---------- forward label evaluation (same semantics as track42.evaluate realReturn) ----------
const codeMap = rec => rec.byCode instanceof Map ? rec.byCode : new Map((rec.rows || []).map(r => [r.code, r]))
export function realReturnForward(records, k, h, code) {
  const r0 = records[k], entry = records[k + 1]
  if (!entry || entry.date !== nextDate(r0.date)) return { ok: false, reason: 'entry-missing' }
  const e = codeMap(entry).get(code)
  if (!e || !(e.open > 0) || !(e.close > 0)) return { ok: false, reason: 'entry-suspended' }
  let g = e.close / e.open
  for (let t = 2; t <= h; t++) {
    const rec = records[k + t]
    if (!rec || rec.date !== nextDate(records[k + t - 1].date)) return { ok: false, reason: 'day-missing' }
    const b = codeMap(rec).get(code)
    if (!b || !Number.isFinite(b.change)) return { ok: false, reason: 'suspended' }
    g *= 1 + b.change / 100
  }
  const x = records[k + h]
  if (!x || !codeMap(x).get(code)) return { ok: false, reason: 'exit-missing' }
  return { ok: true, gross: g - 1 }
}
function consecutive(records, k, h) {
  if (k + h >= records.length) return false
  for (let t = 1; t <= h; t++) if (records[k + t].date !== nextDate(records[k + t - 1].date)) return false
  return true
}

function icStats(ics) {
  const xs = ics.filter(Number.isFinite)
  return { n: xs.length, mean: xs.length ? meanOf(xs) : null, sd: xs.length >= 2 ? sdOf(xs) : null, positive: xs.length ? xs.filter(x => x > 0).length / xs.length : null }
}
function chainStats(nets) {
  const xs = nets.filter(x => x != null && Number.isFinite(x))
  if (!xs.length) return { n: 0, mean: null, cumulative: null, dd: null, positive: null }
  let eq = 1, peak = 1, dd = 0
  for (const r of xs) { eq *= 1 + r; peak = Math.max(peak, eq); dd = Math.min(dd, eq / peak - 1) }
  return { n: xs.length, mean: meanOf(xs), cumulative: eq - 1, dd, positive: xs.filter(x => x > 0).length / xs.length }
}

// Build per-key forward series: IC (guard-passing rows; falls back to all rows when eligible n<30),
// top-10 pick gross/net series and the M0-5d top-20 buffer variant on the h=5 signal calendar.
export function forwardSeries(records, keys, { step, h } = {}) {
  const out = {}
  for (const key of keys) out[key] = { ic: [], net7: [], net20: [], signals: [], pickValid: 0, pickMissing: 0, icN: 0, rawGross: [] }
  const buffer = { signals: [], gross: [], net7: [], net20: [], retained: 0 }
  let hold = []
  for (let k = 0; k + h < records.length; k += step) {
    if (!consecutive(records, k, h)) continue
    const rec = records[k]
    const rets = new Map()
    for (const r of rec.rows || []) { const x = realReturnForward(records, k, h, r.code); if (x.ok) rets.set(r.code, x.gross) }
    for (const key of keys) {
      const s = out[key]
      const pairsE = [], pairsA = []
      for (const r of rec.rows || []) {
        const g = rets.get(r.code); if (g === undefined) continue
        const sc = r.scores?.[key]; if (!Number.isFinite(sc)) continue
        pairsA.push([sc, g]); if (r.guardPass) pairsE.push([sc, g])
      }
      let ic = null
      if (pairsE.length >= 30) ic = spearman(pairsE)
      else if (pairsA.length >= 30) ic = spearman(pairsA)
      s.ic.push(ic); s.signals.push(rec.date); s.icN += pairsE.length
      const picks = (rec.picks || {})[key] || []
      const valid = picks.map(p => ({ p, g: rets.get(p.code) })).filter(x => x.g !== undefined)
      s.pickValid += valid.length; s.pickMissing += picks.length - valid.length
      const gross = valid.length ? meanOf(valid.map(x => x.g)) : null
      s.rawGross.push(gross)
      s.net7.push(gross == null ? null : gross - RT7)
      s.net20.push(gross == null ? null : gross - RT20)
    }
    if (h === 5 && keys.includes('M0_5')) {
      const top20 = new Set((rec.top20 || {}).M0_5 || [])
      const picks = (rec.picks || {}).M0_5 || []
      const kept = hold.filter(c => top20.has(c) && rets.has(c))
      const next = kept.slice()
      for (const p of picks) { if (next.length >= 10) break; if (!next.includes(p.code) && rets.has(p.code)) next.push(p.code) }
      if (next.length) {
        const g = meanOf(next.map(c => rets.get(c)))
        buffer.signals.push(rec.date); buffer.gross.push(g); buffer.net7.push(g - RT7); buffer.net20.push(g - RT20); buffer.retained += kept.length
      }
      hold = next
    }
  }
  return { out, buffer }
}

// Pure evaluation on a records array (testable without touching the live ledger).
export function computeForwardReview(records, { paper = null, candidate = null, block = 4, reps = 10000, seed = 42 } = {}) {
  const recs = (records || []).slice().sort((a, b) => a.date.localeCompare(b.date))
  const st = forwardStreak(recs.map(r => r.date))
  const h5 = forwardSeries(recs, H5_KEYS, { step: 5, h: 5 })
  const h10 = forwardSeries(recs, H10_KEYS, { step: 10, h: 10 })
  const base = h5.out.M0_5
  const baseStats = { signals: base.signals.length, ic: icStats(base.ic), net7: chainStats(base.net7), net20: chainStats(base.net20), pickValid: base.pickValid, pickMissing: base.pickMissing }
  const matured5 = base.signals.length
  const matured10 = h10.out.M0_10.signals.length
  const reviewEligible = st.streakDays >= 60 && matured10 >= 1
  const promotionEligible = st.streakDays >= 120 && matured10 >= 1
  const rows = []
  for (const def of CHALLENGERS) {
    const s = (def.h === 5 ? h5 : h10).out[def.key]
    const baseIc = def.base ? (def.h === 5 ? h5 : h10).out[def.base].ic : null
    let icdiff = null
    if (baseIc) {
      const a = [], b = []
      for (let i = 0; i < s.ic.length; i++) if (Number.isFinite(s.ic[i]) && Number.isFinite(baseIc[i])) { a.push(s.ic[i]); b.push(baseIc[i]) }
      if (a.length >= 5) { const r = boot(a, b, { block, reps, seed }); icdiff = { n: r.n, diff: r.diff, ciLow: r.ciLow, ciHigh: r.ciHigh, pLE0: r.pLE0 } }
    }
    const c7 = chainStats(s.net7), c20 = chainStats(s.net20), ic = icStats(s.ic)
    const netUp7 = c7.cumulative != null && baseStats.net7.cumulative != null ? c7.cumulative > baseStats.net7.cumulative : false
    const netUp20 = c20.cumulative != null && baseStats.net20.cumulative != null ? c20.cumulative > baseStats.net20.cumulative : false
    const ddOK = c7.dd != null && baseStats.net7.dd != null ? c7.dd >= baseStats.net7.dd : false
    const icOK = icdiff ? icdiff.ciLow > 0 : null
    const criteriaMet = icOK === true && netUp7 && netUp20 && ddOK
    rows.push({
      key: def.key, model: def.model, h: def.h, base: def.base, kind: 'challenger',
      signals: s.signals.length, ic, icdiff, net7: c7, net20: c20, pickValid: s.pickValid, pickMissing: s.pickMissing,
      diff7: c7.cumulative != null && baseStats.net7.cumulative != null ? c7.cumulative - baseStats.net7.cumulative : null,
      diff20: c20.cumulative != null && baseStats.net20.cumulative != null ? c20.cumulative - baseStats.net20.cumulative : null,
      netUp7, netUp20, ddOK, icOK, criteriaMet, gate: promotionEligible && criteriaMet,
      note: def.key === 'M0_10' ? 'h10 M0 无同持有期 M0 IC 对照（与历史口径一致，不适用）' : '',
    })
  }
  const b7 = chainStats(h5.buffer.net7), b20 = chainStats(h5.buffer.net20)
  const bufNetUp7 = b7.cumulative != null && baseStats.net7.cumulative != null ? b7.cumulative > baseStats.net7.cumulative : false
  const bufNetUp20 = b20.cumulative != null && baseStats.net20.cumulative != null ? b20.cumulative > baseStats.net20.cumulative : false
  const bufDdOK = b7.dd != null && baseStats.net7.dd != null ? b7.dd >= baseStats.net7.dd : false
  const buffer = {
    key: 'M0_5_buffer', model: 'M0', h: 5, base: 'M0_5', kind: 'buffer', signals: h5.buffer.signals.length,
    net7: b7, net20: b20, retained: h5.buffer.retained,
    diff7: b7.cumulative != null && baseStats.net7.cumulative != null ? b7.cumulative - baseStats.net7.cumulative : null,
    diff20: b20.cumulative != null && baseStats.net20.cumulative != null ? b20.cumulative - baseStats.net20.cumulative : null,
    netUp7: bufNetUp7, netUp20: bufNetUp20, ddOK: bufDdOK, icOK: null, icdiff: null,
    criteriaMet: bufNetUp7 && bufNetUp20 && bufDdOK, gate: false,
    note: '规则变体（前 20 续持）；IC 与 M0-5d 相同，不适用 IC 改善阈值；仅观测，不参与晋升',
  }
  const p = paper || read('paper42', null)
  const main = p?.scenarios?.find(s => s.key === p.mainKey) || null
  const paperCheck = {
    status: p?.status || 'not-run', records: p?.records ?? 0, mainKey: p?.mainKey || 'realMidImpact',
    total: main?.total ?? null, dd: main?.dd ?? null,
    ok: !!(p && (p.records ?? 0) >= 60 && main && main.total != null && main.total > 0 && main.dd != null && main.dd >= -0.25),
    rule: '纸面主情景累计为正且最大回撤 ≤25%（须连续 ≥60 日记录）',
  }
  let cand = candidate
  if (!cand) { try { cand = JSON.parse(fs.readFileSync(ROOT + 'candidate42.json', 'utf8')) } catch {} }
  const versions = [...new Set(recs.map(r => r.version).filter(Boolean))]
  const versionCheck = { current: cand?.version || null, recordVersions: versions, ok: recs.length ? (versions.length === 1 && versions[0] === cand?.version) : null }
  const top = rows.slice().sort((a, b) => (Number(b.gate) - Number(a.gate)) || (Number(b.criteriaMet) - Number(a.criteriaMet)) || ((b.icdiff?.ciLow ?? -9) - (a.icdiff?.ciLow ?? -9)) || ((b.diff7 ?? -9) - (a.diff7 ?? -9)))[0] || null
  const promotionReady = !!(promotionEligible && paperCheck.ok && rows.some(r => r.gate))
  const stage = !reviewEligible ? 'insufficient' : (promotionEligible ? 'promotion-review' : 'first-review')
  return {
    generated: new Date().toISOString(), policy: 'A-strict-continuity',
    policyNote: '严格连续（政策 A）：缺口不补、不插值；任一交易日缺失则连续段重新起算，60/120 日按当前连续段计数。',
    records: recs.length, firstDate: st.firstDate, lastDate: st.lastDate,
    forwardTradingDays: st.forwardTradingDays, streakDays: st.streakDays, streakStart: st.streakStart,
    consecutiveFromFirst: st.consecutiveFromFirst, gapAfterFirst: st.gapAfterFirst, gaps: st.gaps, gapCount: st.gapCount,
    matured5, matured10, reviewEligible, promotionEligible, firstReviewReady: reviewEligible, promotionReady, stage,
    baseline: { key: 'M0_5', model: 'M0', h: 5, kind: 'baseline', label: 'M0-5d（4.1 基线 / 主候选）', ...baseStats },
    candidates: rows, buffer, paper: paperCheck, versionCheck, best: top,
    criteria: {
      forwardDays: '连续 ≥60 日仅首评；连续 ≥120 日才做晋升评（政策 A：缺口重新起算）',
      labels: '5/10 日标签到期（10 日至少首批到期）',
      rankIC: '候选相对同持有期 M0 的前瞻 RankIC 配对改善，分块 bootstrap（主块4）95%CI 下界 >0',
      net: '7bp 与 20bp 两档前瞻累计净收益均高于 M0-5d 基线',
      drawdown: '前瞻信号级回撤不扩大（另见纸面逐日回撤）',
      paper: paperCheck.rule,
      decision: '60 日仅首评；120 日且全部条件满足仅进入人工试点决策；不自动切换、不自动实盘',
    },
    notes: [
      '前瞻评审完全基于 data/forward42 已冻结记录与到期标签；不补缺口、不插值、不使用未来数据。',
      'RankIC 按信号日计算：优先用通过风控（guardPass）且有到期收益的股票；若不足 30 只用全部有效样本；IC 配对差用同持有期 M0（h5 对 M0_5；h10 对 M0_10；h10 M0 不适用）。',
      '组合口径为前 10 等权、扣除往返成本（7bp=单边7bp+卖出5bp；20bp=单边20bp+卖出5bp）；回撤为信号级净值链回撤（近似），纸面主情景回撤单独作为门槛。',
      '前瞻样本少（60 日约 11 个 5 日信号、5 个 10 日信号；120 日约 23/11 个），bootstrap 区间仅作证据强度参考；不构成实盘建议。',
    ],
  }
}

function writeReviewCsv(out) {
  const head = ['候选', '模型', '持有期', '类型', '信号数', 'RankIC均值', 'IC配对差', 'CI下界', 'CI上界', '累计7bp', '累计20bp', '回撤(信号级)', '相对基线7bp', '相对基线20bp', '7bp提高', '20bp提高', '回撤不扩大', 'IC改善', '连续日', '标签到期', '首评≥60', '晋升评≥120', '达标', '说明']
  const rows = [head]
  const b = out.baseline
  rows.push(['M0_5', 'M0', 5, '基线', b.signals, num6(b.ic.mean), '', '', '', num6(b.net7.cumulative), num6(b.net20.cumulative), num6(b.net7.dd), '', '', '', '', '', '', out.streakDays, out.matured10 >= 1 ? '是' : '否', out.reviewEligible ? '是' : '否', out.promotionEligible ? '是' : '否', '否', '主候选/4.1 规则'])
  for (const r of out.candidates) {
    rows.push([r.key, r.model, r.h, '挑战者', r.signals, num6(r.ic.mean), r.icdiff ? num6(r.icdiff.diff) : '不适用', r.icdiff ? num6(r.icdiff.ciLow) : '', r.icdiff ? num6(r.icdiff.ciHigh) : '', num6(r.net7.cumulative), num6(r.net20.cumulative), num6(r.net7.dd), num6(r.diff7), num6(r.diff20), r.netUp7 ? '是' : '否', r.netUp20 ? '是' : '否', r.ddOK ? '是' : '否', r.icOK === null ? '不适用' : r.icOK ? '是' : '否', out.streakDays, out.matured10 >= 1 ? '是' : '否', out.reviewEligible ? '是' : '否', out.promotionEligible ? '是' : '否', r.gate ? '是' : '否', r.note || ''])
  }
  const u = out.buffer
  rows.push([u.key, u.model, u.h, '缓冲观测', u.signals, '', '', '', '', num6(u.net7.cumulative), num6(u.net20.cumulative), num6(u.net7.dd), num6(u.diff7), num6(u.diff20), u.netUp7 ? '是' : '否', u.netUp20 ? '是' : '否', u.ddOK ? '是' : '否', '不适用', out.streakDays, out.matured10 >= 1 ? '是' : '否', out.reviewEligible ? '是' : '否', out.promotionEligible ? '是' : '否', '否', u.note])
  fs.writeFileSync(ROOT + '4.2前瞻评审.csv', CSV(rows))
}

export function runForwardReview({ records = null, paper = null, saveOutputs = true, block = 4, reps = 10000, seed = 42 } = {}) {
  const recs = records || loadForwardRecords()
  const out = computeForwardReview(recs, { paper, block, reps, seed })
  if (saveOutputs) {
    save('forwardreview42', out)
    writeReviewCsv(out)
  }
  return out
}

async function main() {
  const r = runForwardReview({ saveOutputs: true })
  console.log('forwardreview', JSON.stringify({
    policy: r.policy, stage: r.stage, records: r.records, streakDays: r.streakDays, streakStart: r.streakStart, gaps: r.gapCount,
    reviewEligible: r.reviewEligible, promotionEligible: r.promotionEligible, promotionReady: r.promotionReady,
    matured5: r.matured5, matured10: r.matured10,
    paper: r.paper, versionOk: r.versionCheck.ok,
    best: r.best ? { key: r.best.key, gate: r.best.gate, criteriaMet: r.best.criteriaMet, icLow: r.best.icdiff?.ciLow ?? null, diff7: r.best.diff7, diff20: r.best.diff20 } : null,
  }))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('review42:', e.message); process.exitCode = 1 })
