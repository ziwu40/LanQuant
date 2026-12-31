// 4.2 independent read-only research server. Binds 127.0.0.1:17642. No paid API, no task execution.
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { read, folder, day } from './sources.mjs'
import { history42 } from './history42.mjs'
import { openDay, nextDate } from './market4.mjs'
import { newsStats } from './news42.mjs'
import { listAlerts } from './alerts42.mjs'

const port = Number(process.env.LQ42_PORT || 17642), host = '127.0.0.1:' + port
const ROOT = folder + '../'
const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] }
const db = history42()
const lab = read('lab42')
const val = read('validate42')
const resample = read('resample42', null)
const tracking = read('tracking42', null)
const fsum = read('forward42_summary', null)
const exps = JSON.parse(readFileSync(ROOT + 'experiments.json', 'utf8'))
const candidate = JSON.parse(readFileSync(ROOT + 'candidate42.json', 'utf8'))
const models = read('models42', null)
let forwardCache = { at: 0, records: [] }

function localNow() { const t = Date.now() + 28800000; return { date: new Date(t).toISOString().slice(0, 10), hour: new Date(t).getUTCHours() } }
function expectedForwardDate() {
  const { date, hour } = localNow()
  let d = date
  if (!openDay(d) || (d === date && hour < 15)) { do { d = new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10) } while (!openDay(d)) }
  if (d < '2026-12-29') return '2026-12-29'
  return d
}
import fs from 'node:fs'
import { gunzipSync } from 'node:zlib'
function listForward(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.gz$/.test(f)).sort().map(f => [f.slice(0, 10), JSON.parse(gunzipSync(fs.readFileSync(dir + '/' + f)))])
}
function forward() {
  if (Date.now() - forwardCache.at < 15000) return forwardCache.records
  const records = listForward(folder + 'forward42').map(([date, x]) => ({ date, expected: x.expected, covered: x.covered, scored: x.scored, guardPass: x.guardPass, flow: x.flow, warnings: x.warnings || [], time: x.time, version: x.version, picks: Object.fromEntries(Object.entries(x.picks || {}).map(([k, v]) => [k, v.map(p => p.code)])), top20: x.top20 || {} }))
  forwardCache = { at: Date.now(), records }
  return records
}
function csvList() {
  const fixed = ['4.2模型对照.csv', '4.2组合实验.csv', '4.2逐笔执行.csv', '4.2降频偏移.csv', '4.2容量实验.csv', '4.2缓冲实验.csv', '4.2验证汇总.csv', '4.2逐日评估.csv', '4.2净值.csv', '4.2bootstrap.csv', '4.2分环境.csv', '4.2替换门槛评估.csv', '4.2同分打乱.csv', '4.2同行业等金额对照.csv', '4.2增量覆盖审计.csv', '4.2增量缺失明细.csv', '4.2旧口径核对.csv', '4.2未评分核查.csv', '4.2快照对账.csv', '4.2新闻源核对.csv', '4.2新闻样本.csv', '4.2同花顺核对.csv', '4.2同花顺逐笔核对.csv', '4.2同花顺全市场核对.csv', '4.2同花顺全市场异常.csv', '4.2真实成本对照.csv', '4.2纸面跟踪.csv', '4.2纸面跟踪汇总.csv', '4.2纸面交易.csv', '4.2实盘前检查.csv', '4.2告警记录.csv', '4.2前瞻记录.csv', '4.2前瞻评估.csv', '4.2前瞻汇总.csv', '4.2前瞻评审.csv', '4.2测试报告.txt', '4.2数据源健康.csv', '4.2首日运行核验.csv', '4.2开盘可执行性观察.csv', '4.2开盘可执行性观察_试点.csv', '4.2故障注入与恢复测试.csv', '4.2成交可执行性历史统计.csv', '4.2增量缺失逐条核实.csv', '4.2增量缺失原因汇总.csv', '4.2增量缺失代码跨源核对.csv', '4.2复权与公司行动复核.csv', '4.2复权与公司行动THS复核.csv', '4.2量价单位与跨源核对.csv', '4.2财务公告时点复核.csv', '4.2历史ST状态复核.csv', '4.2退市与退出样本复核.csv', '4.2窗口与哈希完整性核对.csv']
  return fixed.filter(f => existsSync(ROOT + f))
}
function readJson(name, fallback = null) { try { return JSON.parse(readFileSync(ROOT + name, 'utf8')) } catch { return fallback } }
function verifySummary() {
  const s = readJson('data/verify42_state.json', null)
  if (!s) return null
  const phases = Object.values(s.phases || {}).map(p => ({ phase: p.phase, date: p.date, at: p.at, pass: p.ok, fail: p.fail, warn: p.warn, facts: p.facts || null }))
  return { updatedAt: s.updatedAt || null, phases, file: '4.2首日运行核验.csv' }
}
function observeSummary() {
  const base = ROOT + 'data/obs42/'
  const out = { pilot: null, latest: null }
  try {
    for (const d of fs.readdirSync(base).sort()) {
      const p = base + d + '/summary_pilot.json'; if (fs.existsSync(p)) out.pilot = { date: d, ...JSON.parse(fs.readFileSync(p, 'utf8')) }
      const q = base + d + '/summary.json'; if (fs.existsSync(q)) out.latest = { date: d, ...JSON.parse(fs.readFileSync(q, 'utf8')) }
    }
  } catch {}
  return out
}
function info() {
  const records = forward()
  const { date, hour } = localNow()
  const expected = expectedForwardDate()
  const last = records.at(-1)?.date || null
  const stale = records.length === 0 || last < expected
  const first = db.index[0]?.[0], lastData = db.index.at(-1)?.[0]
  return {
    version: '4.2', port, title: '澜研 4.2 · A 股量化研究（独立研究版）',
    today: date, localHour: hour, dataWindow: { first, last: lastData, indexRows: db.index.length, securities: Object.keys(db.stocks).length, source: '冻结 4.1 库 2019-01-02..2026-12-10 + 增量 2026-12-11..2026-12-28（Sohu/已核验快照/中证800 Sohu）', backfillNotForward: candidate.forward.backfillNotForward },
    candidate: { id: candidate.id, name: candidate.name, frozenAt: candidate.frozenAt, status: candidate.status, version: candidate.version, primary: candidate.primary, paidCalls: candidate.paidCalls, reviewCriteria: candidate.reviewCriteria },
    experiments: { id: exps.id, writtenAt: exps.writtenAt, writtenBefore: exps.writtenBefore, primaryMetrics: exps.primaryMetrics, replacementCriteria: exps.replacementCriteria },
    models: models ? { generated: models.generated, end: models.end, config: models.config, M0_h5: { t: models.results[5].M0.t, prior: models.results[5].M0.prior, scale: models.results[5].M0.scale, valBrier: models.results[5].M0.valBrier, trees: models.results[5].M0.trees.length }, M0_h10: { t: models.results[10].M0.t, prior: models.results[10].M0.prior, scale: models.results[10].M0.scale, trees: models.results[10].M0.trees.length }, M1_h5: { t: models.results[5].M1.t }, M2_h5: { uT: models.results[5].M2.uT, dT: models.results[5].M2.dT }, M1RIDGE_h5: { lambda: models.results[5].M1RIDGE.lambda } } : null,
    tracking: { stage: tracking?.stage || null, time: tracking?.time || null, date: tracking?.date || null },
    forward: { records: records.length, firstDate: records[0]?.date || null, lastDate: last, expectedDate: expected, stale, staleReason: stale ? (records.length ? `最新冻结 ${last}，应截至 ${expected}；等待盘后免费跟踪（每日 19:35 冻结，20:30 重试）` : `尚无前瞻记录；2026-12-11..12-28 为回补，不计前瞻；首日前瞻为 2026-12-29`) : '', matured5: fsum?.matured5 ?? 0, matured10: fsum?.matured10 ?? 0, eligibleForReview: fsum?.eligibleForReview ?? false, minForwardDays: 60 },
    replacement: val ? { forwardDays: val.forwardDays, labelsMatured: val.labelsMatured, rows: val.replacement } : null,
    news: { ...newsStats(), thsCheck: read('ths42_check', null)?.summary || null },
    paper: (() => { const p = read('paper42', null); return p ? { status: p.status, records: p.records, mainLabel: p.mainLabel, risk: p.risk || null, benchmark: p.benchmark || null, scenarios: p.scenarios.map(s => ({ key: s.key, label: s.label, total: s.total, dd: s.dd })) } : null })(),
    checklist: read('checklist42', null)?.overall || null,
    alerts: (() => { const a = listAlerts({ limit: 1 }); return { total: a.total, unacknowledged: a.unacknowledged, updatedAt: a.updatedAt } })(),
    review: (() => { const r = read('forwardreview42', null); return r ? { stage: r.stage, policy: r.policy, records: r.records, streakDays: r.streakDays, streakStart: r.streakStart, gapCount: r.gapCount, reviewEligible: r.reviewEligible, promotionEligible: r.promotionEligible, promotionReady: r.promotionReady, paperOk: r.paper?.ok ?? null, versionOk: r.versionCheck?.ok ?? null, best: r.best ? { key: r.best.key, gate: r.best.gate, criteriaMet: r.best.criteriaMet, icLow: r.best.icdiff?.ciLow ?? null, diff7: r.best.diff7, diff20: r.best.diff20 } : null } : null })(),
    watch: (() => { const w = read('watch42', null); return w ? { generated: w.generated, status: w.status, expected: w.expected, recordOk: w.recordOk, streakDays: w.streakDays, gapCount: w.gapCount, tasksOk: w.tasksOk, server: w.server, backup: w.backup } : null })(),
    health: read('sourcehealth42', null),
    thsFull: read('ths42_full_check', null)?.summary || null,
    observe: observeSummary(),
    verify: verifySummary(),
    research: readJson('research_phase2/results/4.2_归因摘要.json', null),
    files: csvList(),
    disclaimer: '2025-2026 为已看过的历史诊断，不是未知测试；回补 2026-12-11..12-28 不计前瞻；4.2 不接交易账户、不调用付费接口。',
  }
}

function api(path) {
  switch (path) {
    case 'info': return info()
    case 'lab': {
      if (!lab) return { error: '尚未生成 lab42' }
      const { dailies, ...rest } = lab
      return rest
    }
    case 'validate': {
      if (!val) return { error: '尚未生成 validate42' }
      const { modelSummary, dirTables, tradeFull, thresholds, bootstrap, regime, replacement, e2, e3, e4, forwardDays, labelsMatured, testSignalDates } = val
      return { thresholds, bootstrap, modelSummary, dirTables, tradeFull, regime, replacement, testSignalDates, forwardDays, labelsMatured, e2Summary: e2 ? { note: e2.note, s5: e2['5dscore']?.summary, s10: e2['10dscore']?.summary, s5_20: e2['5dscore']?.summary20, s10_20: e2['10dscore']?.summary20 } : null, e3, e4 }
    }
    case 'resample': {
      if (!resample) return { error: '尚未生成 resample42' }
      return resample
    }
    case 'forward': {
      const records = forward()
      return { tracking, summary: fsum, expected: expectedForwardDate(), records: records.slice(-90), candidateForward: candidate.forward }
    }
    case 'news': {
      const store = read('news42', { items: [] })
      return { stats: newsStats(), latest: store.items.slice(0, 80), thsCheck: read('ths42_check', null) ? { summary: read('ths42_check').summary, datesSummary: read('ths42_check').datesSummary, mismatches: read('ths42_check').mismatches } : null }
    }
    case 'paper': {
      return { paper: read('paper42', null), cost: read('cost42', null), checklist: read('checklist42', null), alerts: listAlerts({ limit: 60 }), review: read('forwardreview42', null), watch: read('watch42', null), alertConfig: (() => { try { const c = JSON.parse(readFileSync(ROOT + 'alert42.json', 'utf8')); return { enabled: c.enabled !== false, webhookConfigured: !!String(c.webhookUrl || '').trim(), webhookType: c.webhookType || 'wecom', localToast: c.localToast !== false, minLevel: c.minLevel || 'warn' } } catch { return null } })() }
    }
    case 'alerts': {
      return listAlerts({ limit: 100 })
    }
    case 'health': {
      return { health: read('sourcehealth42', null), thsFull: read('ths42_full_check', null)?.summary || null, observe: observeSummary() }
    }
    case 'verify': {
      return { verify: verifySummary(), first: readJson('data/verify42_state.json', null) }
    }
    default: throw Error('未识别操作')
  }
}

const server = createServer((req, res) => {
  const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8' }); res.end(JSON.stringify(obj)) }
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (req.headers.host !== host) return json(403, { error: '仅限本地同源访问' })
  if (req.method !== 'GET') return json(405, { error: '只读服务，不支持修改' })
  const url = decodeURIComponent(req.url.split('?')[0])
  if (assets[url]) {
    try { res.writeHead(200, { 'Content-Type': assets[url][1] }); res.end(readFileSync(new URL('./ui42/' + assets[url][0], import.meta.url))); return } catch (e) { return json(500, { error: '界面文件缺失' }) }
  }
  if (url.startsWith('/csv/')) {
    const name = url.slice(5)
    if (!/^(4\.2[^/\\]+\.(csv|txt))$/.test(name) || !csvList().includes(name)) return json(404, { error: '无此文件' })
    try {
      const body = readFileSync(ROOT + name)
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + encodeURIComponent(name) + '"', 'Content-Length': body.length }); res.end(body); return
    } catch { return json(404, { error: '无此文件' }) }
  }
  if (url.startsWith('/api/')) { try { return json(200, api(url.slice(5))) } catch (e) { return json(400, { error: e.message }) } }
  return json(404, { error: '无此路径' })
})
function openPage() {
  if (process.argv.includes('--open') && process.platform === 'win32') execFile('rundll32.exe', ['url.dll,FileProtocolHandler', 'http://' + host + '/'], { windowsHide: true }, e => { if (e) console.log('Please open the URL above.') })
}
server.on('error', async e => {
  if (e.code === 'EADDRINUSE') {
    try { const check = await fetch('http://' + host + '/', { redirect: 'error', signal: AbortSignal.timeout(2000) }); if ((await check.text()).includes('澜研 4.2')) return openPage() } catch {}
  }
  console.error(e.message); process.exitCode = 1
})
server.listen(port, '127.0.0.1', () => { console.log('LanQuant 4.2 • http://' + host + '  |  Ctrl+C to stop'); openPage() })
