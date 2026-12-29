// 4.2 portfolio experiments E0-E4 on top of frozen 4.1 data + incremental bars.
// E0 reproduce 4.1 (frozen) and extend; E1 M0/M1/M1IND/M1RIDGE/M2 on common dates; E2 10-day cadence offsets;
// E3 top-20 buffer; E4 capacity. All simulations charge fees once in the ledger; no look-ahead trades.
import fs from 'node:fs'
import { history42 } from './history42.mjs'
import { read, save, folder } from './sources.mjs'
import { guards } from './filters4.mjs'
import { LIMIT, ORDER, buildBase, simulate } from './sim42.mjs'

const ROOT = folder + '../'
const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
const END = arg('--end') || null
const FROZEN_END = '2026-12-10'
const full = history42({ end: END })
const frozen = END && END <= FROZEN_END ? full : history42({ end: FROZEN_END })
const scores5 = read('scores42_5'), scores10 = read('scores42_10')
const dates = full.index.map(x => x[0])
const roundTrip = fee => 2 * fee + 0.0005
const pool5 = buildBase(full, scores5), pool10 = buildBase(full, scores10)
function plansFor(model, h, fee, { commonJs = null, commonCodes = null, datesLimit = null, js = null } = {}) {
  const pool = h === 5 ? pool5 : pool10
  const out = new Map()
  for (const [j, arr] of pool) {
    if (commonJs && !commonJs.has(j)) continue
    if (js && !js.has(j)) continue
    if (datesLimit && dates[j] > datesLimit) continue
    const list = []
    for (const x of arr) {
      if (commonCodes && !commonCodes.get(j)?.has(x.code)) continue
      let score
      if (model === 'M0') { if (!(x.m0 >= 0.51)) continue; score = x.m0 }
      else if (model === 'M1') score = x.m1
      else if (model === 'M1IND') score = x.m1ind
      else if (model === 'M1RIDGE') score = x.m1ridge
      else if (model === 'M2') { if (!(x.m2gross - roundTrip(fee) > 0)) continue; score = x.m2gross }
      else throw Error('unknown model ' + model)
      list.push({ code: x.code, score, amount: x.amount, avg20: x.avg20, turn: x.turn, sector: x.sector, price: x.price, close: x.close, s: x.s })
    }
    list.sort(ORDER)
    out.set(j, list)
  }
  return out
}

const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const write = (name, rows) => fs.writeFileSync(ROOT + name + '.csv', csv(rows))
const logAll = [['情景', '日期', '方向', '代码', '成交额', '费用', '信号日']]
const output = []
const dailies = {}
function add(name, db, plans, opts = {}, doTrace = false) {
  const trace = doTrace ? [] : null
  const r = simulate(db, plans, { ...opts, trace, tag: name + '-' + Math.round((opts.fee ?? 0.0007) * 1e4) })
  output.push({ name, bp: Math.round((opts.fee ?? 0.0007) * 1e4), ...r.stats })
  dailies[name] = r.daily
  if (trace) for (const l of trace) logAll.push(l)
  return r
}

// ================= E0: reproduce 4.1 (frozen) & extended =================
const e0 = {}
{
  const frozenPlans = { M0: plansFor('M0', 5, 0.0007, { datesLimit: '2026-12-03' }) }
  e0.M0_frozen7 = add('E0 4.1复现-7bp', frozen, frozenPlans.M0, { fee: 0.0007 }, true)
  e0.M0_frozen20 = add('E0 4.1复现-20bp', frozen, frozenPlans.M0, { fee: 0.002 }, true)
  const fullPlans = plansFor('M0', 5, 0.0007)
  e0.M0_full7 = add('E0 4.1全样本(含增量)-7bp', full, fullPlans, { fee: 0.0007 }, true)
  e0.M0_full20 = add('E0 4.1全样本(含增量)-20bp', full, fullPlans, { fee: 0.002 }, true)
}
const REF41 = { total: 0.3287904358108029, first: 0.4047118047252949, second: -0.0540476478229206, dd: -0.21520029894370607, closed: 892, fees: 173264.7951734266 }
const ref41 = read('lab41', null)?.output?.find(x => x.name === '4.1 成交额' && x.bp === 7) || REF41
const e0check = {
  reference: ref41,
  reproduced: e0.M0_frozen7.stats,
  match: {
    total: Math.abs(e0.M0_frozen7.stats.total - ref41.total) < 1e-9,
    first: Math.abs(e0.M0_frozen7.stats.first - ref41.first) < 1e-9,
    second: Math.abs(e0.M0_frozen7.stats.second - ref41.second) < 1e-9,
    dd: Math.abs(e0.M0_frozen7.stats.dd - ref41.dd) < 1e-9,
    closed: e0.M0_frozen7.stats.closed === ref41.closed,
    fees: Math.abs(e0.M0_frozen7.stats.fees - ref41.fees) < 1e-4,
  },
}
console.log('E0 frozen reproduced', JSON.stringify(e0check.match || 'no ref, stats ' + JSON.stringify(e0.M0_frozen7.stats)))
if (e0check.match && Object.values(e0check.match).some(v => v === false)) throw Error('E0 未复现 4.1，停止导出')

// ================= E1: M0/M1/M1IND/M1RIDGE/M2 on common dates & sample =================
const commonJs = new Set([...pool5.keys()].filter(j => pool10.has(j)))
const commonCodes = new Map()
for (const j of commonJs) {
  const set = new Set()
  const d = dates[j], e = dates[j + 1], x5 = dates[j + 5], x10 = dates[j + 10]
  if (!e || !x5 || !x10) continue
  for (const r of scores5.rows.find(x => x[0] === j)?.[1] || []) {
    const s = full.stocks[r[0]]; if (!s) continue
    const ie = s.pos(e), i5 = s.pos(x5), i10 = s.pos(x10), i0 = s.pos(d)
    if (ie === undefined || i5 === undefined || i10 === undefined || i0 === undefined) continue
    const b0 = s.at(i0), be = s.at(ie), b5 = s.at(i5), b10 = s.at(i10)
    if (!b0 || !be || !b5 || !b10) continue
    if (be[0] !== e || b5[0] !== x5 || b10[0] !== x10) continue
    set.add(r[0])
  }
  commonCodes.set(j, set)
}
const e1 = {}
for (const h of [5, 10]) {
  for (const m of ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2']) {
    for (const [label, fee] of [['7bp', 0.0007], ['20bp', 0.002]]) {
      const plans = plansFor(m, h, fee, { commonJs, commonCodes })
      const r = add(`E1 h${h} ${m}-${label}`, full, plans, { fee, hold: h }, true)
      e1[`h${h}_${m}_${label}`] = r.stats
      // 各自全量覆盖：不限制共同日期/共同可交易代码
      const rFull = add(`E1full h${h} ${m}-${label}`, full, plansFor(m, h, fee, {}), { fee, hold: h }, true)
      e1[`h${h}_${m}_full_${label}`] = rFull.stats
    }
  }
}

// ================= E2: 10-day cadence offsets =================
// Requires dailyscores42 (M0-5d and M0-10d on every trading day); if absent, skip with note.
const e2 = { offsets: [], note: null }
const dailys = read('dailyscores42', null)
if (!dailys) e2.note = '缺少 data/dailyscores42.gz（先运行 node dailyscores42.mjs）'
else {
  const ds = new Map(dailys.rows.map(([d, rows]) => [d, new Map(rows.map(r => [r[0], r]))]))
  const baseIdx = dates.indexOf('2025-01-08')
  for (const variant of ['5dscore', '10dscore']) {
    const runFee = (fee, label) => {
      const perOffset = []
      for (let o = 0; o < 10; o++) {
        const plans = new Map()
        for (let j = baseIdx + o; j + 10 <= dates.length - 1; j += 10) {
          if (dates[j] < '2025-01-08') continue
          const m = ds.get(dates[j]); if (!m) continue
          const arr = []
          for (const code of m.keys()) {
            // use daily scores at this date (all trading days); guards via full db
            const s = full.stocks[code]; if (!s) continue
            const i = s.pos(dates[j]); if (i === undefined) continue
            const a = s.at(i), prev = i >= 1 ? s.at(i - 1) : null; if (!a || !prev) continue
            if (s.listed > dates[j] || (s.out && s.out <= dates[j])) continue
            const q = { date: dates[j], close: a[2], money: a[5], turn: a[6], change: Math.round((a[4] / prev[4] - 1) * 1e4) / 100, st: a[7] === 1 }
            if (guards(s, q).reasons.length) continue
            const sc = m.get(code); if (!sc) continue
            const score = variant === '5dscore' ? sc[1] : sc[2]
            if (!(score > 0)) continue
            arr.push({ code, score, amount: a[5], turn: q.turn, sector: s.sector, price: a[2], close: a[4], s })
          }
          arr.sort(ORDER)
          if (arr.length) plans.set(j, arr)
        }
        if (!plans.size) continue
        const r = add(`E2 ${variant} ${label} o=${o}`, full, plans, { fee, hold: 10 }, false)
        perOffset.push({ offset: o, signals: plans.size, ...r.stats })
      }
      const agg = key => perOffset.map(x => x[key]).filter(Number.isFinite)
      const mean = a => a.reduce((x, y) => x + y, 0) / a.length
      return {
        offsets: perOffset,
        summary: {
          offsets: perOffset.length,
          meanTotal: mean(agg('total')), minTotal: Math.min(...agg('total')), maxTotal: Math.max(...agg('total')),
          mean2026: mean(agg('second')), min2026: Math.min(...agg('second')), max2026: Math.max(...agg('second')),
          meanDD: mean(agg('dd')), meanFees: mean(agg('fees')), meanClosed: mean(agg('closed')),
        },
      }
    }
    const a7 = runFee(0.0007, '7bp'), a20 = runFee(0.002, '20bp')
    e2[variant] = { ...a7, offsets20: a20.offsets, summary20: a20.summary }
  }
}

// ================= E3: buffer (top-20 retention) vs next-open full replacement =================
const e3 = {}
for (const [label, fee] of [['7bp', 0.0007], ['20bp', 0.002]]) {
  const plans = plansFor('M0', 5, fee)
  const ctl = add(`E3 control open-full-${label}`, full, plans, { fee, hold: 5, mode: 'open' }, true)
  const buf = add(`E3 buffer20-${label}`, full, plans, { fee, hold: 5, mode: 'open', buffer: 20, topN: 10 }, true)
  e3[`control_${label}`] = ctl.stats; e3[`buffer_${label}`] = buf.stats
}

// ================= E4: capacity =================
const e4 = { rows: [] }
for (const capital of [1e6, 3e6, 5e6, 1e7]) {
  for (const basis of ['signal', 'avg20']) {
    for (const [label, fee] of [['7bp', 0.0007], ['20bp', 0.002]]) {
      const plans = plansFor('M0', 5, fee)
      const r = add(`E4 cap=${capital / 1e4}万 ${basis}-1%-${label}`, full, plans, { fee, hold: 5, capital, capBasis: basis, capPct: 0.01 }, false)
      e4.rows.push({ capital, basis, capPct: 0.01, bp: Math.round(fee * 1e4), ...r.stats })
    }
  }
}
for (const basis of ['signal', 'avg20']) {
  for (const capPct of [0.005, 0.02]) {
    const r = add(`E4 cap=1000万 ${basis}-${capPct * 100}%`, full, plansFor('M0', 5, 0.0007), { fee: 0.0007, hold: 5, capital: 1e7, capBasis: basis, capPct }, false)
    e4.rows.push({ capital: 1e7, basis, capPct, bp: 7, ...r.stats })
  }
}

// ---------- write outputs ----------
const fields = ['name', 'bp', 'capital', 'start', 'end', 'days', 'total', 'first', 'second', 'dd', 'dd25', 'dd26', 'fees', 'closed', 'win', 'blocked', 'capTrim', 'capBlocked', 'remaining', 'writeoffs', 'retained', 'slots', 'trades', 'notional', 'sideTurnover', 'exposure', 'flat', 'benchmark']
write('4.2组合实验', [fields, ...output.map(r => fields.map(k => r[k]))])
write('4.2逐笔执行', logAll)
write('4.2降频偏移', [['变体', '基点', '偏移', '信号数', '累计', '2025', '2026段', '回撤', '费用', '平仓', '双边成交额', '平均仓位', '空仓日', '续持'], ...Object.entries(e2).filter(([k, v]) => k !== 'note' && Array.isArray(v?.offsets)).flatMap(([k, v]) => [...v.offsets.map(o => [k, '7bp', o.offset, o.signals, o.total, o.first, o.second, o.dd, o.fees, o.closed, o.notional, o.exposure, o.flat, o.retained]), ...(v.offsets20 || []).map(o => [k, '20bp', o.offset, o.signals, o.total, o.first, o.second, o.dd, o.fees, o.closed, o.notional, o.exposure, o.flat, o.retained])])])
write('4.2容量实验', [['本金', '成交额口径', '上限', '基点', '累计', '2025', '2026段', '回撤', '费用', '平仓', '受阻', '容量截断', '容量不足', '平均仓位', '双边成交额'], ...e4.rows.map(r => [r.capital, r.basis, r.capPct, r.bp, r.total, r.first, r.second, r.dd, r.fees, r.closed, r.blocked, r.capTrim, r.capBlocked, r.exposure, r.notional])])
write('4.2缓冲实验', [['情景', '基点', '累计', '2025', '2026段', '回撤', '平仓', '续持', '双边成交额', '费用', '平均仓位', '空仓日', '受阻'], ...['7bp', '20bp'].flatMap(l => [['对照 次日开盘全换', e3['control_' + l]], ['缓冲 前20续持', e3['buffer_' + l]]].map(([k, s]) => [k, l, s.total, s.first, s.second, s.dd, s.closed, s.retained, s.notional, s.fees, s.exposure, s.flat, s.blocked]))])
save('lab42', { generated: new Date().toISOString(), end: END || dates.at(-1), e0: { check: e0check, frozen: e0.M0_frozen7.stats, frozen20: e0.M0_frozen20.stats, full: e0.M0_full7.stats, full20: e0.M0_full20.stats }, e1, e2, e3, e4, dailies, common: { groups: commonJs.size, signalDates: [...commonJs].map(j => dates[j]) } })
console.log('E0 frozen', JSON.stringify({ total: e0.M0_frozen7.stats.total, second: e0.M0_frozen7.stats.second, dd: e0.M0_frozen7.stats.dd, closed: e0.M0_frozen7.stats.closed }))
console.log('E0 full', JSON.stringify({ total: e0.M0_full7.stats.total, second: e0.M0_full7.stats.second, dd: e0.M0_full7.stats.dd, closed: e0.M0_full7.stats.closed }))
console.log('E1', JSON.stringify(Object.fromEntries(Object.entries(e1).filter(([k]) => k.endsWith('7bp')).map(([k, v]) => [k, { total: +v.total.toFixed(4), second: +v.second.toFixed(4), dd: +v.dd.toFixed(4), closed: v.closed }]))))
console.log('E2', JSON.stringify(e2.summary || e2.note))
console.log('E3', JSON.stringify({ control: e3.control_7bp, buffer: e3.buffer_7bp }))
console.log('E4', JSON.stringify(e4.rows.filter(r => r.bp === 7 && r.capPct === 0.01).map(r => [r.capital, r.basis, +r.total.toFixed(4), +r.dd.toFixed(4), r.capTrim, r.capBlocked, +r.sideTurnover.toFixed(1)])))
