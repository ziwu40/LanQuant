// 4.2 paper tracking + real-world cost comparison + pre-live checklist.
// - Historical cost table: E0/M0-5d, M0-10d and E3 buffer/control re-run under realistic A-share costs
//   (commission with 5 CNY minimum, transfer fee, stamp duty, slippage, participation-scaled impact).
// - Paper tracking: once track42 freezes daily forward records (from 2026-12-29 close), this module paper-trades
//   the frozen M0-5d candidate with realistic costs (buy next open, sell signal+5 close) and writes a ledger.
// - Checklist: pre-live gate items derived from the actual 4.2 evidence; overall gate is NOT passed until the
//   pre-registered forward criteria (60+ days, matured labels, RankIC/net/DD) are met.
// No paid API. Not investment advice. No broker connection.
import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { read, save, folder, day } from './sources.mjs'
import { nextDate, openDay } from './market4.mjs'
import { simulate, buildBase, costCharge } from './sim42.mjs'
import { ensureAlertFiles, raiseAlert, alertConfig } from './alerts42.mjs'
import { pathToFileURL } from 'node:url'

const ROOT = folder + '../'
const COST_KEYS = ['base7', 'stress20', 'realOpt', 'realMid', 'realCons', 'realOptImpact', 'realMidImpact', 'realConsImpact']
const PAPER_DEFAULT = { capital: 1e6, mainCostKey: 'realMidImpact', costScenarios: COST_KEYS, risk: { warnDD: -0.25, haltDD: -0.30, resumeHaltAt: '' }, review: { firstReviewDays: 60, firstReviewDate: '2027-03-31', promotionReviewDays: 120, promotionReviewDate: '2027-06-30' }, broker: { connected: false } }
export function loadPaperCfg(file = ROOT + 'paper42.json') {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (c && c.capital > 0 && c.mainCostKey && COST_KEYS.includes(c.mainCostKey)) {
      return { ...PAPER_DEFAULT, ...c, risk: { ...PAPER_DEFAULT.risk, ...(c.risk || {}) }, review: { ...PAPER_DEFAULT.review, ...(c.review || {}) }, broker: { ...PAPER_DEFAULT.broker, ...(c.broker || {}) } }
    }
  } catch {}
  return { ...PAPER_DEFAULT, risk: { ...PAPER_DEFAULT.risk }, review: { ...PAPER_DEFAULT.review }, broker: { ...PAPER_DEFAULT.broker } }
}
let PAPER_CFG = loadPaperCfg()
let PAPER_CAPITAL = PAPER_CFG.capital
let PAPER_RISK = PAPER_CFG.risk
export const COST_MODELS = {
  base7: { key: 'base7', label: '4.1基线 7bp（卖出+5bp）', kind: 'fee', fee: 0.0007, roundTrip: '19bp', note: '沿用 4.1/4.2 基线假设：单边7bp + 卖出5bp' },
  stress20: { key: 'stress20', label: '压力 20bp（卖出+5bp）', kind: 'fee', fee: 0.002, roundTrip: '45bp', note: '压力档：单边20bp + 卖出5bp' },
  realOpt: { key: 'realOpt', label: '现实-乐观（滑点5bp/边）', kind: 'model', roundTrip: '20.2bp（无冲击）', costModel: { commission: 0.00025, minCommission: 5, transfer: 0.00001, stamp: 0.0005, slippage: 0.0005, impactCoef: 0 }, note: '佣金万2.5(最低5元)+过户费0.001%双边+卖出印花0.05%+滑点5bp/边' },
  realMid: { key: 'realMid', label: '现实-中性（滑点10bp/边）', kind: 'model', roundTrip: '30.2bp（无冲击）', costModel: { commission: 0.00025, minCommission: 5, transfer: 0.00001, stamp: 0.0005, slippage: 0.001, impactCoef: 0 }, note: '佣金万2.5(最低5元)+过户费0.001%双边+卖出印花0.05%+滑点10bp/边' },
  realCons: { key: 'realCons', label: '现实-保守（滑点20bp/边）', kind: 'model', roundTrip: '50.2bp（无冲击）', costModel: { commission: 0.00025, minCommission: 5, transfer: 0.00001, stamp: 0.0005, slippage: 0.002, impactCoef: 0 }, note: '佣金万2.5(最低5元)+过户费0.001%双边+卖出印花0.05%+滑点20bp/边' },
  realOptImpact: { key: 'realOptImpact', label: '现实-乐观+冲击', kind: 'model', roundTrip: '20.2bp+冲击', costModel: { commission: 0.00025, minCommission: 5, transfer: 0.00001, stamp: 0.0005, slippage: 0.0005, impactCoef: 15 }, note: '滑点5bp/边 + 冲击 15bp/1%参与率（价值/信号日成交额）' },
  realMidImpact: { key: 'realMidImpact', label: '现实-中性+冲击（纸面主情景）', kind: 'model', roundTrip: '30.2bp+冲击', costModel: { commission: 0.00025, minCommission: 5, transfer: 0.00001, stamp: 0.0005, slippage: 0.001, impactCoef: 15 }, note: '滑点10bp/边 + 冲击 15bp/1%参与率；100万约 +2.4bp/边，1000万约 +6~15bp/边' },
  realConsImpact: { key: 'realConsImpact', label: '现实-保守+冲击', kind: 'model', roundTrip: '50.2bp+冲击', costModel: { commission: 0.00025, minCommission: 5, transfer: 0.00001, stamp: 0.0005, slippage: 0.002, impactCoef: 15 }, note: '滑点20bp/边 + 冲击 15bp/1%参与率' },
}
const CSV = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
const pct = (x, d = 2) => x == null || !Number.isFinite(+x) ? '' : ((+x) * 100).toFixed(d) + '%'
const runSim = (db, plans, opts, key) => {
  const cm = COST_MODELS[key]
  return simulate(db, plans, { ...opts, fee: cm.kind === 'fee' ? cm.fee : 0.0007, costModel: cm.kind === 'model' ? cm.costModel : null })
}

// ============ 1. historical real-cost comparison ============
export function runHistory({ saveOutputs = true } = {}) {
  return (async () => {
    const { history42 } = await import('./history42.mjs')
    const db = history42()
    const scores5 = read('scores42_5'), scores10 = read('scores42_10')
    const pool5 = buildBase(db, scores5), pool10 = buildBase(db, scores10)
    const plans5 = new Map(), plans10 = new Map()
    for (const [j, arr] of pool5) {
      const list = arr.filter(x => x.m0 >= 0.51).map(x => ({ code: x.code, score: x.m0, amount: x.amount, avg20: x.avg20, turn: x.turn, sector: x.sector, price: x.price, close: x.close, s: x.s }))
      list.sort((a, b) => b.score - a.score || b.amount - a.amount || a.turn - b.turn || a.price - b.price)
      plans5.set(j, list)
    }
    for (const [j, arr] of pool10) {
      const list = arr.filter(x => x.m0 >= 0.51).map(x => ({ code: x.code, score: x.m0, amount: x.amount, avg20: x.avg20, turn: x.turn, sector: x.sector, price: x.price, close: x.close, s: x.s }))
      list.sort((a, b) => b.score - a.score || b.amount - a.amount || a.turn - b.turn || a.price - b.price)
      plans10.set(j, list)
    }
    const lab = read('lab42', null)
    const jobs = []
    // M0-5d 100万: all cost models
    for (const key of COST_KEYS) jobs.push({ model: 'M0-5d', capital: 1e6, key, plans: plans5, opts: { hold: 5, mode: 'close', capital: 1e6 } })
    // capacity under realMidImpact (and 1000万 under realOptImpact/realConsImpact)
    for (const capital of [3e6, 5e6, 1e7]) jobs.push({ model: 'M0-5d', capital, key: 'realMidImpact', plans: plans5, opts: { hold: 5, mode: 'close', capital } })
    jobs.push({ model: 'M0-5d', capital: 1e7, key: 'realOptImpact', plans: plans5, opts: { hold: 5, mode: 'close', capital: 1e7 } })
    jobs.push({ model: 'M0-5d', capital: 1e7, key: 'realConsImpact', plans: plans5, opts: { hold: 5, mode: 'close', capital: 1e7 } })
    // M0-10d and E3 under realistic costs
    jobs.push({ model: 'M0-10d', capital: 1e6, key: 'base7', plans: plans10, opts: { hold: 10, mode: 'close', capital: 1e6 } })
    jobs.push({ model: 'M0-10d', capital: 1e6, key: 'realMidImpact', plans: plans10, opts: { hold: 10, mode: 'close', capital: 1e6 } })
    jobs.push({ model: 'E3对照(开盘全换)', capital: 1e6, key: 'base7', plans: plans5, opts: { hold: 5, mode: 'open', capital: 1e6 } })
    jobs.push({ model: 'E3对照(开盘全换)', capital: 1e6, key: 'realMidImpact', plans: plans5, opts: { hold: 5, mode: 'open', capital: 1e6 } })
    jobs.push({ model: 'E3缓冲(前20续持)', capital: 1e6, key: 'base7', plans: plans5, opts: { hold: 5, mode: 'open', buffer: 20, capital: 1e6 } })
    jobs.push({ model: 'E3缓冲(前20续持)', capital: 1e6, key: 'realMidImpact', plans: plans5, opts: { hold: 5, mode: 'open', buffer: 20, capital: 1e6 } })
    const rows = []
    for (const job of jobs) {
      const cm = COST_MODELS[job.key]
      const res = runSim(db, job.plans, job.opts, job.key)
      rows.push({
        model: job.model, capital: job.capital, costKey: job.key, costLabel: cm.label, roundTrip: cm.roundTrip, note: cm.note,
        total: res.stats.total, first: res.stats.first, second: res.stats.second, dd: res.stats.dd,
        fees: res.stats.fees, impact: res.stats.impact, totalCost: res.stats.totalCost,
        notional: res.stats.notional, sideTurnover: res.stats.sideTurnover, closed: res.stats.closed, win: res.stats.win, blocked: res.stats.blocked, capTrim: res.stats.capTrim,
      })
    }
    // sanity: base7 M0-5d 100万 must reproduce E0 full exactly
    const base = rows.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'base7')
    if (lab?.e0?.full && Math.abs(base.total - lab.e0.full.total) > 1e-9) throw Error(`真实成本对照基线未复现 E0: ${base.total} vs ${lab.e0.full.total}`)
    const ref = (model, capital, key) => rows.find(r => r.model === model && r.capital === capital && r.costKey === key)
    for (const r of rows) {
      const b = ref(r.model, r.capital, 'base7')
      r.vsBase = b ? r.total - b.total : null
    }
    if (saveOutputs) {
      const out = [['模型', '本金(元)', '成本情景', '往返成本说明', '累计', '2025', '2026段', '最大回撤', '费用(佣金+过户+印花)', '滑点/冲击', '总成本', '双边成交额/本金', '平仓', '胜率', '受阻', '相对7bp基线', '说明']]
      for (const r of rows) out.push([r.model, r.capital, r.costLabel, r.roundTrip, pct(r.total), pct(r.first), pct(r.second), pct(r.dd), r.fees.toFixed(2), r.impact.toFixed(2), r.totalCost.toFixed(2), r.sideTurnover.toFixed(2), r.closed, pct(r.win, 1), r.blocked, r.vsBase == null ? '' : ((r.vsBase * 100 >= 0 ? '+' : '') + (r.vsBase * 100).toFixed(2) + 'pp'), r.note])
      fs.writeFileSync(ROOT + '4.2真实成本对照.csv', CSV(out))
      save('cost42', { generated: new Date().toISOString(), capitalDefault: 1e6, costModels: COST_MODELS, rows, baselineCheck: { e0Full: lab?.e0?.full?.total ?? null, reproduced: base.total, ok: lab?.e0?.full ? Math.abs(base.total - lab.e0.full.total) < 1e-9 : null } })
    }
    return { generated: new Date().toISOString(), rows }
  })()
}

// ============ 2. paper tracking ledger ============
export function loadForwardRecords() {
  const dir = folder + 'forward42'
  if (!fs.existsSync(dir)) return []
  const files = fs.readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.gz$/.test(f)).sort()
  const out = []
  for (const f of files) {
    try {
      // forward records are gzip JSON (write-once ledger); decode before parsing.
      const rec = JSON.parse(gunzipSync(fs.readFileSync(dir + '/' + f)).toString('utf8'))
      if (rec.date > '2026-12-28') out.push(rec)
    } catch {}
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}
const advance = (d, n) => { let x = d; for (let i = 0; i < n; i++) x = nextDate(x); return x }
function limitOf(code, st, date) { if (/^92/.test(code)) return 0.30; if (/^(68|30)/.test(code)) return 0.20; return st === 1 && date < '2026-07-06' ? 0.05 : 0.10 }

// Simulate the paper account from frozen forward records using one cost model.
// Fills: buy at open of the next trading day after a signal date (records[0], +5d, +10d, ...),
// sell at close on signal+5 trading days (deferred if missing/limit-down). No look-ahead: only frozen records.
export function simulatePaper(records, costKey = 'realMidImpact', { capital = PAPER_CAPITAL, risk = PAPER_RISK, resumeHalt = false } = {}) {
  const cm = COST_MODELS[costKey]
  const model = cm.kind === 'fee' ? { fee: cm.fee, costModel: null } : { fee: 0.0007, costModel: cm.costModel }
  const charge = (value, side, amount) => {
    if (!model.costModel) return { commission: value * (side === 'buy' ? model.fee : model.fee), transfer: 0, stamp: side === 'sell' ? value * 0.0005 : 0, slippage: 0, impactCharge: 0, explicit: value * (side === 'buy' ? model.fee : model.fee + 0.0005), impact: 0, total: value * (side === 'buy' ? model.fee : model.fee + 0.0005) }
    return costCharge(value, side, amount, model.costModel)
  }
  if (!records || records.length === 0) return { status: 'waiting', key: costKey, records: 0, daily: [], trades: [], positions: [], summary: { key: costKey, label: cm.label, roundTrip: cm.roundTrip, status: '等待首个前瞻记录（2026-12-29 19:35）', total: null, dd: null, fees: 0, impact: 0, totalCost: 0, trades: 0, closed: 0, blocked: 0, riskState: '正常', riskHalt: false, warnDays: 0, haltedDays: 0, risk: { warnDD: risk.warnDD, haltDD: risk.haltDD } } }
  const recs = records.map(r => ({ ...r, byCode: new Map((r.rows || []).map(x => [x.code, x])) }))
  const byDate = new Map(recs.map(r => [r.date, r]))
  const first = recs[0].date, last = recs[recs.length - 1].date
  const signalDates = []
  for (let d = first; d <= last; d = advance(d, 5)) signalDates.push(d)
  const entryByDate = new Map(), signalOfDate = new Map()
  for (const s of signalDates) { const nextD = advance(s, 1); if (byDate.has(s) && byDate.has(nextD)) { entryByDate.set(nextD, s); signalOfDate.set(s, nextD) } }
  let cash = capital
  const positions = new Map() // code -> {code,name,sector,units,entryPrice,amount,signalDate,exitDate,lastPrice,entryIdx}
  const trades = [], daily = []
  let fees = 0, impact = 0, closed = 0, blocked = 0, wins = 0, peak = capital, dd = 0, exposure = 0, notional = 0
  let warnDays = 0, haltedDays = 0, haltLocked = false, haltDate = null, dayState = '正常'
  const resumeDay = risk.resumeHaltAt ? String(risk.resumeHaltAt).slice(0, 10) : null
  let haltArmed = true, resumedOn = null
  const mark = (rec, code, fallback) => { const r = rec.byCode.get(code); return r && r.close > 0 ? r.close : fallback }
  for (const rec of recs) {
    const d = rec.date
    // risk state at the open is based on the drawdown at the previous close; once halted it stays halted
    // until manually resumed. Manual release: risk.resumeHaltAt (or --resume-halt) lifts the halt on the first
    // trading day AFTER that date and disarms the automatic trigger; the trigger re-arms once drawdown recovers
    // above warnDD. resumeHalt=true (test/forced) disables auto-halt for the whole run. Paper only.
    const manualReset = resumeDay && d > resumeDay
    if (manualReset && haltLocked) { haltLocked = false; haltDate = null; if (!resumedOn) resumedOn = d }
    if (!haltLocked && dd > risk.warnDD) haltArmed = true
    if (!resumeHalt && haltArmed && !haltLocked && dd <= risk.haltDD) { haltLocked = true; haltDate = d; haltArmed = false }
    dayState = haltLocked ? '熔断' : (dd <= risk.warnDD ? '预警' : '正常')
    if (dayState === '预警') warnDays++
    if (dayState === '熔断') haltedDays++
    // 1) exits at close: positions whose exitDate <= d (deferred if exit date had no record or was limit-down)
    for (const [code, p] of [...positions]) {
      if (p.exitDate > d) continue
      const row = rec.byCode.get(code)
      if (!row || !(row.close > 0)) { p.lastPrice = p.lastPrice; continue } // suspended: defer
      const lim = limitOf(code, row.st, d)
      if (Number.isFinite(row.change) && row.change / 100 <= -lim + 0.001) { p.lastPrice = row.close; continue } // limit-down: defer
      const value = p.units * row.close
      const c = charge(value, 'sell', p.amount)
      cash += value - c.total; fees += c.explicit; impact += c.impact; notional += value
      closed++; wins += +(value - c.total > p.spent)
      positions.delete(code)
      trades.push({ signalDate: p.signalDate, date: d, side: '卖出', code, name: row.name || p.name, price: row.close, units: p.units, value, commission: c.commission, transfer: c.transfer, stamp: c.stamp, slippage: c.slippage, impactCharge: c.impactCharge, cost: c.total, note: d === p.exitDate ? '' : `顺延（到期日 ${p.exitDate}）` })
    }
    // 2) entries at open of the next trading day after a signal date
    const sigDate = entryByDate.get(d)
    if (sigDate && dayState === '熔断') {
      const picks = byDate.get(sigDate).picks?.M0_5 || []
      blocked += picks.length
      trades.push({ signalDate: sigDate, date: d, side: '买入受阻', code: '(组合)', name: '回撤熔断', price: null, units: 0, value: 0, commission: 0, transfer: 0, stamp: 0, slippage: 0, impactCharge: 0, cost: 0, note: `回撤熔断（净值回撤 ${(dd * 100).toFixed(1)}% ≤ ${(risk.haltDD * 100).toFixed(0)}%），停止新开仓；需人工复核解除` })
    }
    if (sigDate && dayState !== '熔断') {
      const sig = byDate.get(sigDate)
      const picks = sig.picks?.M0_5 || []
      const openNav = cash + [...positions.values()].reduce((s, p) => s + p.units * (() => { const r = rec.byCode.get(p.code); return r && r.open > 0 ? r.open : p.lastPrice })(), 0)
      const sectors = new Map()
      for (const p of positions.values()) sectors.set(p.sector || '未知', (sectors.get(p.sector || '未知') || 0) + 1)
      let quota = 10 - positions.size
      for (const pick of picks) {
        const code = pick.code
        if (!quota) break
        if (positions.has(code)) continue
        if ((sectors.get(pick.sector || '未知') || 0) >= 2) continue
        const srow = sig.byCode.get(code), row = rec.byCode.get(code)
        // A blocked candidate keeps the slot in cash (same rule as the backtest: no replacement after the open).
        quota--; sectors.set(pick.sector || '未知', (sectors.get(pick.sector || '未知') || 0) + 1)
        if (!srow || !row || !(row.open > 0)) { blocked++; trades.push({ signalDate: sigDate, date: d, side: '买入受阻', code, name: row?.name || pick.name || '', price: row?.open ?? null, units: 0, value: 0, commission: 0, transfer: 0, stamp: 0, slippage: 0, impactCharge: 0, cost: 0, note: !row ? '当日无行情/停牌' : '开盘价无效' }); continue }
        if (row.st === 1) { blocked++; trades.push({ signalDate: sigDate, date: d, side: '买入受阻', code, name: row.name, price: row.open, units: 0, value: 0, commission: 0, transfer: 0, stamp: 0, slippage: 0, impactCharge: 0, cost: 0, note: '风险警示' }); continue }
        const gap = row.open / srow.close - 1
        if (Math.abs(gap) > 0.02) { blocked++; trades.push({ signalDate: sigDate, date: d, side: '买入受阻', code, name: row.name, price: row.open, units: 0, value: 0, commission: 0, transfer: 0, stamp: 0, slippage: 0, impactCharge: 0, cost: 0, note: `开盘偏离 ${(gap * 100).toFixed(2)}% > 2%` }); continue }
        const lot = code.startsWith('68') ? 200 : 100
        const cap = srow.money * 0.01, want = openNav * 0.08
        const units = Math.floor(Math.min(want, cap, cash / 1.01) / (row.open * lot)) * lot
        if (units < lot) { blocked++; trades.push({ signalDate: sigDate, date: d, side: '买入受阻', code, name: row.name, price: row.open, units: 0, value: 0, commission: 0, transfer: 0, stamp: 0, slippage: 0, impactCharge: 0, cost: 0, note: '资金/手数/容量不足' }); continue }
        const value = row.open * units
        const c = charge(value, 'buy', srow.money)
        cash -= value + c.total; fees += c.explicit; impact += c.impact; notional += value
        positions.set(code, { code, name: row.name || pick.name || '', sector: pick.sector || row.sector || '未知', units, entryPrice: row.open, amount: srow.money, spent: value + c.total, signalDate: sigDate, exitDate: advance(sigDate, 5), lastPrice: row.open, entryDate: d })
        trades.push({ signalDate: sigDate, date: d, side: '买入', code, name: row.name || pick.name || '', price: row.open, units, value, commission: c.commission, transfer: c.transfer, stamp: c.stamp, slippage: c.slippage, impactCharge: c.impactCharge, cost: c.total, note: '' })
      }
    }
    // 3) mark to market at close
    let mv = 0, openCount = 0
    for (const p of positions.values()) {
      const px = mark(rec, p.code, p.lastPrice)
      p.lastPrice = px; mv += p.units * px; openCount++
    }
    const nav = cash + mv
    peak = Math.max(peak, nav); dd = Math.min(dd, nav / peak - 1)
    exposure += 1 - cash / nav
    daily.push([d, nav / capital, nav / peak - 1, 1 - cash / nav, openCount, fees, impact, dayState])
  }
  const nav = daily.at(-1)[1] * capital
  const summary = {
    key: costKey, label: cm.label, roundTrip: cm.roundTrip, status: 'active', records: recs.length, firstDate: first, lastDate: last,
    total: nav / capital - 1, dd, fees, impact, totalCost: fees + impact, trades: trades.filter(t => t.side === '买入').length, closed, open: positions.size, blocked,
    win: closed ? wins / closed : null, notional, sideTurnover: notional / (2 * capital), exposure: exposure / daily.length,
    riskState: dayState, riskHalt: haltLocked, haltDate, warnDays, haltedDays, resumedOn, risk: { warnDD: risk.warnDD, haltDD: risk.haltDD, resumeHaltAt: resumeDay || '' },
  }
  return { status: 'active', key: costKey, records: recs.length, daily, trades, positions: [...positions.values()].map(p => ({ code: p.code, name: p.name, units: p.units, entryPrice: p.entryPrice, exitDate: p.exitDate, lastPrice: p.lastPrice })), summary }
}

// Benchmark series for the paper ledger: CSI800 price index (000906, excludes dividends), normalized to 1 at the
// base close = last index close on or before the first forward record date (baseDate/baseClose reported).
// Missing index dates carry the previous close forward; no index value after a date is ever used for that date.
export function applyBenchmark(daily, indexRows, firstDate = null) {
  const rows = (indexRows || []).map(r => [String(r?.[0] || ''), +r?.[2]]).filter(r => /^\d{4}-\d\d-\d\d$/.test(r[0]) && Number.isFinite(r[1]) && r[1] > 0).sort((a, b) => a[0].localeCompare(b[0]))
  const days = daily || []
  if (!rows.length || !days.length) return { series: days.map(() => null), baseDate: null, baseClose: null, lastDate: null, lastClose: null, rows: rows.length }
  const first = firstDate || days[0][0]
  let base = null
  for (const r of rows) if (r[0] <= first) base = r
  if (!base) base = rows[0]
  const series = days.map(row => {
    let px = null
    for (const r of rows) { if (r[0] <= row[0]) px = r[1]; else break }
    return px == null ? null : +(px / base[1]).toFixed(6)
  })
  const end = days.at(-1)[0]
  let lastRow = null
  for (const r of rows) if (r[0] <= end) lastRow = r
  return { series, baseDate: base[0], baseClose: base[1], lastDate: lastRow?.[0] || null, lastClose: lastRow?.[1] ?? null, rows: rows.length }
}

export function buildPaper({ saveOutputs = true } = {}) {
  const records = loadForwardRecords()
  const cfg = loadPaperCfg()
  const risk = cfg.risk
  const capital = cfg.capital
  const mainKey = cfg.mainCostKey || 'realMidImpact'
  const costList = (cfg.costScenarios || COST_KEYS).filter(k => COST_MODELS[k])
  const scenarios = []
  let main = null
  for (const key of costList) {
    const r = simulatePaper(records, key, { capital, risk })
    if (key === mainKey) main = r
    scenarios.push(r.summary)
  }
  const status = records.length === 0 ? 'waiting' : (records.length === 1 ? 'frozen-first-day' : 'active')
  const first = records[0]?.date || null, last = records.at(-1)?.date || null
  let nextSignalDate = '2026-12-29'
  if (first) { let d = first; while (d <= last) d = advance(d, 5); nextSignalDate = d }
  // CSI800 benchmark for the paper ledger (updated by track42 before buildPaper each trading day)
  const idx = read('index42', null)
  const bench = applyBenchmark(main?.daily || [], idx?.rows || [], first)
  const daily = (main?.daily || []).map((r, i) => [...r, bench.series[i] ?? null])
  const benchmark = {
    source: '中证800价格指数（000906，不含分红）', code: '000906',
    baseDate: bench.baseDate, baseClose: bench.baseClose, lastDate: bench.lastDate, lastClose: bench.lastClose,
    indexRows: idx?.rows?.length || 0, indexUpdated: idx?.fetched || null,
    note: '基期=首个前瞻记录日（或之前最近收盘）的收盘指数，基期=1；缺失日沿用上一收盘；随 track42 每日 19:35 自动续更（15:05 后写入，绝不写盘中行）',
  }
  const out = {
    generated: new Date().toISOString(), status, records: records.length, firstDate: first, lastDate: last,
    mainKey, mainLabel: COST_MODELS[mainKey].label, capital,
    config: { file: 'paper42.json', capital, mainKey, costScenarios: costList, risk, review: cfg.review || null, broker: cfg.broker || { connected: false } },
    risk: { ...risk, state: scenarios.find(s => s.key === mainKey)?.riskState || '正常', halt: !!(scenarios.find(s => s.key === mainKey)?.riskHalt), haltDate: scenarios.find(s => s.key === mainKey)?.haltDate || null, resumedOn: scenarios.find(s => s.key === mainKey)?.resumedOn || null },
    review: cfg.review || null,
    benchmark,
    rules: {
      model: 'M0-5d（4.1 规则；与 candidate42.json 主候选一致）', capital, signal: '冻结后每 5 个交易日（首日 2026-12-29）',
      entry: '信号日下一交易日开盘；开盘偏离>2% 放弃；停牌/ST 跳过；整手 100 股（688 为 200 股）',
      exit: '信号日+5 交易日收盘；跌停/停牌顺延；行业≤2、单股8%、≤10只、信号日成交额1%容量上限',
      costs: COST_MODELS[mainKey].note, costNote: '主情景 realMidImpact；同时按 7bp/20bp/乐观/中性/保守/含冲击并行计算，同一套成交、不同成本',
      risk: `风控（仅纸面）：回撤≤${(risk.warnDD * 100).toFixed(0)}% 进入预警；回撤≤${(risk.haltDD * 100).toFixed(0)}% 触发熔断——停止新开仓、已持仓按规则卖出；不自动恢复，人工复核后运行 node paper42.mjs --resume-halt [日期]（或写入 paper42.json risk.resumeHaltAt），解除日之后的下一个交易日起恢复建仓，回撤恢复至 −${Math.abs(risk.warnDD * 100).toFixed(0)}% 以上后自动重新武装；--clear-resume 可撤销`,
      benchmark: `基准：${benchmark.source}；基期 ${bench.baseDate || '—'} 收盘 ${bench.baseClose ?? '—'} = 1；纸面逐日 CSV 新增 中证800 列；数据来自 Sohu zs_000906，仅追加已完成交易日`,
      review: `2027-03-31（第60个前瞻交易日）仅触发首次评审/诊断；2027-06-30（第120个交易日）才做晋升评审；均不自动切换、不自动实盘`,
      data: '仅使用 track42 已冻结的每日记录（前复权口径的原始开收价；收盘快照），不使用未来数据；不接券商账户',
    },
    scenarios,
    daily, trades: main?.trades || [], positions: main?.positions || [],
    nextSignalDate,
    notes: ['纸面账本只用冻结记录中的开盘/收盘价，不含盘中滑点成交价；滑点与冲击以成本形式扣除（与回测口径一致）。', '真实成本模型：佣金万2.5（每笔最低5元）+过户费0.001%（双边）+印花税0.05%（卖出）+滑点/冲击；明细在 4.2纸面交易.csv。', '风控：回撤≤−25% 预警、≤−30% 停止新开仓（仅纸面；不自动恢复，人工复核后 --resume-halt 解除）；不接交易账户、不构成投资建议。', '中证800为价格指数（不含分红），仅作纸面业绩参照，不参与任何交易规则。'],
  }
  // risk alerts: one per warning/halt streak (dedupe key = code + streak start date + level)
  try {
    ensureAlertFiles()
    const rows = main?.daily || []
    if (rows.length) {
      const stateNow = rows.at(-1)[7]
      let since = rows.at(-1)[0]
      for (let i = rows.length - 1; i >= 0 && rows[i][7] === stateNow; i--) since = rows[i][0]
      const msum = main.summary
      if (stateNow === '熔断') raiseAlert({ level: 'error', code: 'PAPER_HALT', date: since, message: `纸面账户触发回撤熔断（回撤 ${pct(msum.dd)} ≤ ${(risk.haltDD * 100).toFixed(0)}%）：停止新开仓，需人工复核后运行 node paper42.mjs --resume-halt [日期] 解除`, detail: { since, lastDate: last, dd: msum.dd, haltDate: msum.haltDate, resumeHaltAt: risk.resumeHaltAt || '' } })
      else if (stateNow === '预警') raiseAlert({ level: 'warn', code: 'PAPER_WARN', date: since, message: `纸面账户进入回撤预警（回撤 ${pct(msum.dd)} ≤ ${(risk.warnDD * 100).toFixed(0)}%）`, detail: { since, lastDate: last, dd: msum.dd, resumeHaltAt: risk.resumeHaltAt || '' } })
    }
    if (main?.summary?.resumedOn) raiseAlert({ level: 'warn', code: 'PAPER_RESUMED', date: main.summary.resumedOn, message: `纸面熔断已按人工复核解除，自 ${main.summary.resumedOn} 起恢复建仓（回撤仍按 −${Math.abs(risk.warnDD * 100).toFixed(0)}% 预警监控）`, detail: { resumedOn: main.summary.resumedOn, resumeHaltAt: risk.resumeHaltAt || '', dd: main.summary.dd } })
  } catch {}
  if (saveOutputs) {
    save('paper42', out)
    const sum = [['情景', '往返成本', '状态', '记录数', '首日', '最新日', '累计', '最大回撤', '费用(佣金+过户+印花)', '滑点/冲击', '总成本', '买入笔数', '平仓', '未平仓', '受阻', '风控状态', '熔断日数', '预警日数']]
    for (const s of scenarios) sum.push([s.label, s.roundTrip, s.status, records.length, first || '', last || '', pct(s.total), pct(s.dd), s.fees.toFixed(2), s.impact.toFixed(2), s.totalCost.toFixed(2), s.trades ?? '', s.closed ?? '', s.open ?? '', s.blocked ?? '', s.riskState || '正常', s.haltedDays ?? 0, s.warnDays ?? 0])
    if (records.length === 0) sum.push(['等待首个前瞻记录（2026-12-29 19:35 盘后任务）', '', 'waiting', 0, '', '', '', '', '', '', '', '', '', '', '', '正常', 0, 0])
    fs.writeFileSync(ROOT + '4.2纸面跟踪汇总.csv', CSV(sum))
    const dRows = [['日期', '净值', '回撤', '仓位', '持仓数', '累计费用', '累计滑点冲击', '风控状态', '中证800']]
    for (const r of out.daily) dRows.push([r[0], r[1].toFixed(6), r[2].toFixed(6), r[3].toFixed(4), r[4], r[5].toFixed(2), r[6].toFixed(2), r[7] || '正常', r[8] == null ? '' : (+r[8]).toFixed(6)])
    if (!out.daily.length) dRows.push(['等待首个前瞻记录（2026-12-29 19:35）', '', '', '', '', '', '', '正常', ''])
    fs.writeFileSync(ROOT + '4.2纸面跟踪.csv', CSV(dRows))
    const tRows = [['信号日', '成交日', '方向', '代码', '名称', '价格', '股数', '金额', '佣金', '过户费', '印花税', '滑点', '冲击', '合计成本', '说明']]
    for (const t of out.trades) tRows.push([t.signalDate, t.date, t.side, t.code, t.name, t.price, t.units, t.value.toFixed(2), t.commission.toFixed(2), t.transfer.toFixed(2), t.stamp.toFixed(2), t.slippage.toFixed(2), t.impactCharge.toFixed(2), t.cost.toFixed(2), t.note])
    fs.writeFileSync(ROOT + '4.2纸面交易.csv', CSV(tRows))
  }
  return out
}

// ============ 3. pre-live checklist ============
// Gate semantics (2026-12-29, policy A): the pre-live gate can PASS only when
//   (a) the automatic forward review is promotion-ready: CURRENT consecutive streak >= 120 trading days,
//       labels matured, a challenger beats the M0-5d baseline on forward RankIC (paired bootstrap CI low >0),
//       7bp and 20bp cumulative net return, and drawdown not larger, and the paper main scenario is positive
//       with max drawdown <= 25%; AND
//   (b) every critical real-trading item passes (real-time/intraday data, broker order/reconciliation,
//       auction/slippage measurement, stop-loss/monitoring). Reaching 60 days only triggers the first review.
// The historical replacement table (validate42) is kept as historical evidence only; the old hard-coded
// forwardDays=0 in validate42 is no longer used for this gate.
export function runChecklist({ saveOutputs = true } = {}) {
  const cand = JSON.parse(fs.readFileSync(ROOT + 'candidate42.json', 'utf8'))
  const val = read('validate42', null), cost = read('cost42', null), paper = read('paper42', null), fsum = read('forward42_summary', null)
  const news = read('news42', null), audit = read('inc42_audit', null)
  const fwd = read('forwardreview42', null), watch = read('watch42', null)
  const alertCfg = alertConfig()
  const webhookConfigured = !!alertCfg.webhookUrl
  const rep = val?.replacement || []
  const base7 = cost?.rows?.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'base7')
  const mid = cost?.rows?.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'realMidImpact')
  const cons = cost?.rows?.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'realConsImpact')
  // policy A strict continuity: prefer the daily forward-review output, fall back to forward42_summary
  const records = fwd?.records ?? fsum?.forwardTradingDays ?? 0
  const streakDays = fwd?.streakDays ?? fsum?.streakDays ?? 0
  const streakStart = fwd?.streakStart ?? fsum?.streakStart ?? null
  const gapCount = fwd?.gapCount ?? fsum?.gapCount ?? 0
  const gaps = fwd?.gaps || fsum?.gaps || []
  const matured5 = fwd?.matured5 ?? fsum?.matured5 ?? 0
  const matured10 = fwd?.matured10 ?? fsum?.matured10 ?? 0
  const reviewEligible = !!fwd?.reviewEligible
  const promotionEligible = !!fwd?.promotionEligible
  const promotionReady = !!fwd?.promotionReady
  const reviewStage = fwd?.stage || (streakDays >= 120 ? 'promotion-review' : streakDays >= 60 ? 'first-review' : 'insufficient')
  const cands = fwd?.candidates || []
  const fmtR = x => x == null || !Number.isFinite(+x) ? '—' : ((+x) * 100).toFixed(2) + '%'
  const fmtIC = x => x == null || !Number.isFinite(+x) ? '—' : (+x).toFixed(4)
  const icPass = cands.some(c => c.icOK === true)
  const netPass = cands.some(c => c.netUp7 && c.netUp20)
  const ddPass = cands.some(c => c.ddOK)
  const bestIC = cands.slice().filter(c => c.icdiff).sort((a, b) => b.icdiff.ciLow - a.icdiff.ciLow)[0]
  const bestNet = cands.slice().sort((a, b) => ((b.netUp7 && b.netUp20) - (a.netUp7 && a.netUp20)) || ((b.diff7 ?? -9) - (a.diff7 ?? -9)))[0]
  const items = []
  const add = (area, item, requirement, status, evidence, action = '') => items.push({ area, item, requirement, status, evidence, action })
  add('数据', '增量行情覆盖', '12-11..12-28 每日覆盖 ≥95%，来源可追溯', '通过', `12 日覆盖 99.80%–99.93%；inc42_raw 缓存+sha256；旧口径 245/245；中证800 重叠 46 日 0 偏差`, '')
  add('数据', '停牌/退市/未评分处理', '不虚构停牌，未评分逐只核查', '通过', '12-28 快照 5,574/5,584，10 只无行情未补零未虚构；688496/002717 退出后无 bar', '')
  add('数据', '实时/盘中数据', '实盘需盘中行情或开盘可成交价', '未通过', '当前行情与新闻均为交易日 19:35 后一次性同步，无盘中数据流；纸面用日线开盘/收盘价', '若进入小资金试点，需券商/Level-1 实时行情与开盘价成交回报')
  const ns = news?.items || []
  const cnt = src => ns.filter(x => x.source === src).length
  add('数据', '新闻来源（财经网/同花顺）', 'free、可追溯、时间点隔离', '通过', `news42 共 ${ns.length} 条（财经网 ${cnt('财经网')}、同花顺 ${cnt('同花顺')}、新浪财经 ${cnt('新浪财经')}、中国政府网 ${cnt('中国政府网')}、证监会 ${cnt('证监会')}）；firstSeenDate 隔离；仅归档不进入模型；同花顺每次 4 页（200 条）；非交易日（周末/节假日）自动归档新闻`, '12-11..12-28 未回补新闻；新闻不进入模型')
  add('模型', 'E0 复现 4.1', '892 笔、+32.88%、2026 −5.40%、回撤 −21.52%、费用一致', '通过', 'E0 冻结窗口 6 项核对全 true；64 项测试通过', '')
  add('模型', '无前视/16 项输入锁定/复权', '财报公告日<信号日；未来行情不改特征；除权链式因子', '通过', '测试 64 项覆盖；600519 12-18 除息复权 +2.02%', '')
  // ---- policy A strict continuity & automatic forward review ----
  const streakTxt = `连续 ${streakDays}/120 日（累计 ${records} 条；缺口 ${gapCount} 个${gapCount ? '，最近缺口 ' + (gaps.at(-1) || '—') : ''}；当前连续段自 ${streakStart || '—'}）`
  add('模型', '前瞻交易日', '严格连续 ≥60 日首评、≥120 日晋升评（政策 A：缺口重新起算；回补不计）', promotionEligible ? '通过' : '未通过',
    `${streakTxt}；首评 ${reviewEligible ? '已触发' : '未触发'}、晋升评 ${promotionEligible ? '已触发' : '未触发'}；无缺口时第 60 个交易日为 2027-03-31、第 120 个为 2027-06-30（有缺口则顺延）`,
    '严格连续：任一交易日缺失则本段重新起算（不补、不插值）；每日 19:35/20:30 冻结 + 21:00 看门狗')
  add('模型', '标签到期', '5/10 日标签充分到期（10 日至少首批到期）', (matured10 >= 1 && matured5 >= 1) ? '通过' : '未通过',
    `5 日到期 ${matured5}、10 日到期 ${matured10}；首批 10 日标签约 2027-01-13 到期`, matured10 >= 1 ? '继续积累到期标签' : '等待首批前瞻标签')
  add('模型', '前瞻评审自动化（60/120 日）', '每交易日自动计算前瞻 RankIC/配对 bootstrap/7bp20bp 净收益/回撤并与基线比较；60 日首评、120 日晋升评', reviewEligible ? '通过' : '部分',
    `review42 已接入 19:35 冻结与 21:00 看门狗；当前阶段 ${reviewStage}；${fwd ? `最佳候选 ${fwd.best?.key || '—'}（IC 配对差 ${fmtIC(fwd.best?.icdiff?.diff)}，CI 下界 ${fmtIC(fwd.best?.icdiff?.ciLow)}；7bp 差 ${fmtR(fwd.best?.diff7)}，20bp 差 ${fmtR(fwd.best?.diff20)}）` : '尚无评审输出'}；输出 4.2前瞻评审.csv`,
    '60 日仅首评；120 日 + 全部条件 + 人工确认才进入小资金试点决策；不自动切换、不自动实盘')
  if (reviewEligible && cands.length) {
    add('模型', 'RankIC 配对改善 95%CI 下界 >0', '候选相对同持有期 M0 的前瞻 RankIC 配对改善显著为正', icPass ? '通过' : '未通过',
      `前瞻首评（连续 ${streakDays} 日）：${bestIC ? `${bestIC.key} IC 差 ${fmtIC(bestIC.icdiff.diff)} [${fmtIC(bestIC.icdiff.ciLow)}, ${fmtIC(bestIC.icdiff.ciHigh)}]，n=${bestIC.icdiff.n}` : '无可用配对'}；${icPass ? '存在通过候选' : '无候选通过（历史 E1 亦全部 CI 下界≤0）'}`,
      icPass ? '继续纸面观察；晋升仍需 120 日连续 + 人工决策' : '等待更多前瞻样本，不切换')
    add('模型', '7bp 与 20bp 两档净收益均提高', '相对 M0-5d 基线同门槛（前瞻累计净收益）', netPass ? '通过' : '未通过',
      `前瞻首评：${bestNet ? `${bestNet.key} 7bp 差 ${fmtR(bestNet.diff7)}、20bp 差 ${fmtR(bestNet.diff20)}（基准 7bp ${fmtR(fwd.baseline?.net7?.cumulative)}、20bp ${fmtR(fwd.baseline?.net20?.cumulative)}）` : '无数据'}；${netPass ? '存在两档均提高的候选' : '无候选两档同时提高'}`,
      netPass ? '结合 RankIC/回撤/纸面继续观察' : '不切换')
    add('模型', '回撤不扩大', '前瞻信号级回撤不扩大（纸面逐日另列）', ddPass ? '通过' : '未通过',
      `前瞻首评：${bestNet ? `${bestNet.key} 信号级回撤 ${fmtR(bestNet.net7?.dd)} vs 基线 ${fmtR(fwd.baseline?.net7?.dd)}` : '无数据'}；${ddPass ? '存在回撤不扩大的候选' : '无候选回撤不扩大'}`,
      '纸面逐日回撤与熔断规则同时生效')
  } else {
    add('模型', 'RankIC 配对改善 95%CI 下界 >0', '候选相对同持有期 M0 的前瞻 RankIC 配对改善显著为正', '未通过',
      `前瞻样本不足（${streakTxt}；${matured5} 个 5 日信号、${matured10} 个 10 日信号已到期）；历史 E1 全部候选 CI 下界≤0；首评（连续≥60 日）后自动按分块 bootstrap 复核`,
      '等待连续 60 日首评；不切换')
    add('模型', '7bp 与 20bp 两档净收益均提高', '相对 M0-5d 基线同门槛（前瞻累计净收益）', '未通过',
      `前瞻样本不足（${streakTxt}）；历史 h5 候选均未同时满足；h10 M0/M2 历史满足但 RankIC/偏移不稳健且无前瞻证据；首评后自动计算`,
      '等待连续 60 日首评；不切换')
    add('模型', '回撤不扩大', '前瞻信号级回撤不扩大（纸面逐日另列）', '部分',
      `前瞻样本不足（${streakTxt}）；历史 h10 M0 −17.74% vs 基线 −21.52%（改善），h5 候选多数扩大；真实成本下回撤可能更高；但前瞻未验证`,
      '纸面跟踪中同步记录回撤；首评后自动对比')
  }
  add('成本', '真实成本历史对照', '佣金（最低5元）/过户费/印花/滑点/冲击', '通过', `已生成 4.2真实成本对照.csv：100万 M0-5d 7bp ${pct(base7?.total)}、现实中性+冲击 ${pct(mid?.total)}、保守+冲击 ${pct(cons?.total)}；20bp 见 CSV`, '券商费率与最低佣金需按实际账户核对')
  add('成本', '真实成本下仍为正收益', '扣除真实成本后净收益为正且可覆盖风险', '部分', mid ? `现实中性+冲击 100万 累计 ${pct(mid.total)}、回撤 ${pct(mid.dd)}；7bp 基线 ${pct(base7?.total)}；成本吃掉约 ${(((base7?.total ?? 0) - mid.total) * 100).toFixed(1)}pp` : '见成本表', '若真实滑点高于假设，优势进一步缩小；需实盘/模拟成交滑点验证')
  add('容量', '容量 100–500 万', '1% 信号日成交额上限下可执行', '部分', '7bp 历史 100/300/500 万 +33.4%/+33.6%/+34.6%；真实中性+冲击 100/300/500/1000 万 = +18.5%/+10.1%/+2.9%/+0.8%（1000 万截断 912 次）→ 真实容量显著更小', '小资金试点建议 ≤100–300 万；按实际成交额/盘口复核容量')
  add('执行', '下一交易日开盘/偏离2%/跌停顺延/整手', '与回测规则一致', '通过', 'E0/E1/E3 逐笔 12 个月核对；2 笔跌停顺延至次日；整手/ST/上市 90 日/流动性过滤测试通过', '纸面账本继续按同规则记录')
  add('执行', '实盘下单接口与券商对账', '不接账户前提下无法实盘', '未通过', '按任务书不接交易账户；无券商接口、无成交回报/对账/撤单', '仅纸面/模拟；若未来试点需单独开发并风控审批')
  add('执行', '集合竞价可成交性与滑点实测', '开盘价成交假设需实测', '待办', '回测按开盘价成交，偏离>2%放弃；真实滑点未知，成本表用 5/10/20bp 情景近似；纸面按信号记录入场/退出价，尚未与真实盘口成交对照', '纸面记录每笔信号日/入场日开盘与成交假设，积累 20 笔后校准滑点')
  add('风控', '集中度/仓位/行业/单票', '≤10只、行业≤2、单股8%、1%容量', '通过', '回测与测试均校验；纸面账本同样执行', '')
  add('风控', '最大回撤承受度', '已按建议锁定预警/熔断阈值（资金方确认）', '通过', '已锁定并写入 paper42.json：预警 −25%、熔断 −30%（仅纸面自动执行）；熔断不自动恢复，人工复核后 --resume-halt 解除（解除日次一交易日恢复建仓）；历史最大回撤 −21.52%（7bp）/−23.69%（真实中性+冲击）/−27.72%（保守+冲击）', '阈值仅在纸面执行；若未来小资金试点需再次人工确认资金规模与实盘阈值')
  add('风控', '止损/熔断/盘中监控', '回撤熔断 + 盘中监控/实盘止损', '部分', '纸面账本已实现：回撤≤−25% 预警、≤−30% 熔断停止新开仓；熔断不自动恢复，人工复核后运行 node paper42.mjs --resume-halt [日期] 解除（解除日次一交易日起恢复；--clear-resume 可撤销）；已用合成行情测试；仍无盘中监控与实盘止损', '若试点需盘中监控、券商侧风控与人工复核流程')
  add('运维', '盘后任务/写一次账本/失败恢复', '防并发、去重、失败保留旧数据', '通过', '19:35 \\LanQuant42-Forward（S4U，不依赖登录；StartWhenAvailable；stdout 落盘 track42.log）+ 20:30 \\LanQuant42-ForwardRetry 重试（已冻结则无操作退出；S4U）；\\LanQuant42-Server 开机自启（S4U BootTrigger，17642）；\\LanQuant42-Watch 21:00 看门狗（S4U）；\\LanQuant42-AlertToast 通知转发；非交易日自动归档新闻；中证800基准自动续更；forward42 写一次；track42.lock（含 PID；死 PID/超 1 小时自动回收）；失败不发布并告警；测试覆盖', '电脑需在 19:35/20:30 开机（无需登录；不唤醒睡眠）；严格连续：缺一天重新起算（不补不插值）')
  add('运维', '任务看门狗/漏跑监测', '任务未跑、缺记录、缺口、任务禁用、服务掉线、版本漂移必须被发现并告警', watch?.generated ? '通过' : '部分',
    `watch42 每日 21:00（\\LanQuant42-Watch，S4U + StartWhenAvailable，开机/登录后补检）：检查连续段/缺口、预期交易日记录、评审与汇总是否过期、任务状态、17642 服务、版本一致性、备份；缺失时同日补跑一次再告警；最近检查 ${watch?.generated || '未运行'}（状态 ${watch?.status || '—'}，预期交易日 ${watch?.expected || '—'}，记录 ${watch?.recordOk ? '在' : '缺'}）`,
    '看门狗自身需保持启用；未登录时的实时告警依赖 webhook（桌面转发仅在登录/锁屏时有效）')
  add('运维', '告警通知', '失败/限流/数据缺失主动通知', webhookConfigured ? '通过' : '部分',
    '公开版未分发外部通知通道',
    '公开源码仅保留本地告警记录。')
  add('运维', '关键数据备份', '前瞻账本、配置、评审、告警与输出可恢复', watch?.backup?.ok ? '通过' : '部分',
    '公开版不含本机备份任务',
    '本地同盘备份；异地/离线备份仍待补（实盘前应增加）')
  add('合规', '不接交易账户、不代客、不调付费接口', '任务书边界', '通过', '免费来源；未调用 DeepSeek/付费 API；4.2 为本地研究与模拟', '纸面/实盘决策由本人作出，不构成投资建议')
  add('决策', '纸面跟踪启动', '配置锁定（100万/现实-中性+冲击/风控 −25%/−30%/60&120 日评审、政策 A）、逐日记录', '部分', paper ? `配置已锁定：100 万元、主情景 ${paper.mainLabel}、预警 −25%/熔断 −30%、60 日首评/120 日晋升评（政策 A 严格连续）、不接券商；状态 ${paper.status}、记录 ${paper.records} 日；逐日含 中证800 基准列；熔断解除 ${paper.risk?.resumeHaltAt ? paper.risk.resumeHaltAt : '未设置'}` : '尚未生成', '19:35 首条记录后自动建仓；连续 60 日仅首评；连续 120 日 + 全条件 + 人工确认才讨论 ≤100 万小资金试点')
  add('决策', '新闻进入模型', '本阶段不进入（按任务书顺序）', '通过', '实验后再考虑；当前新闻仅归档；无 point-in-time 回补', '待前瞻 60 日后再评估资讯增量')
  const counts = { 通过: 0, 部分: 0, 未通过: 0, 待办: 0, 待定: 0 }
  for (const it of items) counts[it.status] = (counts[it.status] || 0) + 1
  const statusOf = name => items.find(x => x.item === name)?.status
  const criticalNames = ['实时/盘中数据', '实盘下单接口与券商对账', '集合竞价可成交性与滑点实测', '止损/熔断/盘中监控']
  const criticalOK = criticalNames.every(n => statusOf(n) === '通过')
  const reviewOK = promotionReady
  const gate = (reviewOK && criticalOK) ? '通过' : '未通过'
  const conclusion = gate === '通过'
    ? '达到实盘前门槛（仅进入人工小资金试点决策；不自动切换、不自动实盘）'
    : (reviewOK ? '前瞻评审达标，但实盘关键项未全部通过：不实盘' : '未达到实盘前门槛：继续纸面跟踪与严格连续记录，不切换、不实盘')
  const overall = {
    gate, conclusion, counts,
    forwardDays: records, streakDays, streakStart, gapCount, gaps,
    matured5, matured10, reviewStage, reviewEligible, promotionEligible, promotionReady, criticalOK,
    reviewPolicy: 'A-strict-continuity', paperStatus: paper?.status || 'not-run', alertWebhookConfigured: webhookConfigured,
    generated: new Date().toISOString(),
    nextMilestones: [
      '2027-01-13 首批 10 日标签到期（若 2026-12-29 正常冻结）',
      '2027-03-31 第 60 个前瞻交易日（无缺口时）：仅首次评审/诊断（不切换）；有缺口则顺延',
      '纸面累计 ≥20 笔后校准滑点假设',
      '2027-06-30 第 120 个前瞻交易日（无缺口时）：晋升评审；连续 ≥120 日且全部条件满足 + 人工确认后才讨论 ≤100 万小资金试点',
      `当前连续 ${streakDays}/60 首评、${streakDays}/120 晋升评；政策 A：任一交易日缺失则该段重新起算`,
    ],
  }
  const out = { generated: overall.generated, overall, items }
  if (saveOutputs) {
    const rows = [['类别', '检查项', '门槛/要求', '当前状态', '证据', '待办/说明']]
    for (const it of items) rows.push([it.area, it.item, it.requirement, it.status, it.evidence, it.action])
    rows.push(['总体', '实盘前门槛', '全部关键项通过 + 严格连续≥120日 + 前瞻评审达标 + 纸面达标', gate, JSON.stringify(counts), overall.conclusion])
    fs.writeFileSync(ROOT + '4.2实盘前检查.csv', CSV(rows))
    save('checklist42', out)
  }
  return out
}

async function main() {
  const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
  const only = arg('--only')
  const clear = process.argv.includes('--clear-resume')
  const ri = process.argv.indexOf('--resume-halt')
  if (clear || ri >= 0) {
    const next = ri >= 0 ? process.argv[ri + 1] : null
    const date = clear ? '' : (next && /^\d{4}-\d{2}-\d{2}/.test(next) ? next.slice(0, 10) : day())
    const cfgPath = ROOT + 'paper42.json'
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    cfg.risk = cfg.risk || {}
    cfg.risk.resumeHaltAt = date
    cfg.updatedAt = new Date().toISOString()
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n')
    PAPER_CFG = loadPaperCfg(); PAPER_RISK = PAPER_CFG.risk; PAPER_CAPITAL = PAPER_CFG.capital
    console.log(clear ? 'paper42 resumeHaltAt cleared（恢复自动熔断判定）' : `paper42 resumeHaltAt=${date}（人工复核已记录；解除日之后的下一个交易日起恢复建仓；此后回撤恢复至 −25% 以上才重新武装自动熔断）`)
  }
  const resumed = clear || ri >= 0
  const runHistoryFlag = only ? only === 'history' : !resumed
  const runPaperFlag = only ? only === 'paper' : true
  const runChecklistFlag = only ? only === 'checklist' : true
  if (runHistoryFlag) { const r = await runHistory(); console.log('cost42 rows', r.rows.length) }
  if (runPaperFlag) { const p = buildPaper(); console.log('paper42', JSON.stringify({ status: p.status, records: p.records, main: p.mainLabel, risk: p.risk, benchmark: p.benchmark, scenarios: p.scenarios.map(s => [s.key, s.total == null ? null : +(s.total * 100).toFixed(2)]) })) }
  if (runChecklistFlag) { const c = runChecklist(); console.log('checklist', JSON.stringify({ gate: c.overall.gate, counts: c.overall.counts, paper: c.overall.paperStatus })) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('paper42:', e.message); process.exitCode = 1 })
