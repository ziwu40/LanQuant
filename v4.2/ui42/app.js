const $ = id => document.getElementById(id)
const fx = (x, d = 4) => (x == null || !Number.isFinite(+x)) ? '—' : (+x).toFixed(d)
const pct = (x, d = 2) => (x == null || !Number.isFinite(+x)) ? '—' : ((+x) * 100).toFixed(d) + '%'
const pp = (x, d = 2) => (x == null || !Number.isFinite(+x)) ? '—' : ((+x) * 100 >= 0 ? '+' : '') + ((+x) * 100).toFixed(d) + 'pp'
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
const table = (head, rows) => '<table><thead><tr>' + head.map(h => '<th>' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' + rows.map(r => '<tr>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table>'
const kv = pairs => '<div class="kv">' + pairs.map(([k, v]) => '<div><b>' + esc(k) + '</b><span>' + v + '</span></div>').join('') + '</div>'
const chip = (ok, yes, no) => '<span class="' + (ok ? 'good' : 'bad') + '">' + (ok ? yes : no) + '</span>'
function parseCsv(text) {
  const lines = text.replace(/^\ufeff/, '').trim().split(/\r?\n/)
  const split = l => { const out = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (c === '"') { if (q && l[i + 1] === '"') { cur += '"'; i++ } else q = !q } else if (c === ',' && !q) { out.push(cur); cur = '' } else cur += c } out.push(cur); return out }
  const head = split(lines[0]); return lines.slice(1).map(l => { const a = split(l); return Object.fromEntries(head.map((h, i) => [h, a[i] ?? ''])) })
}
async function getJson(url) { const r = await fetch(url); const j = await r.json(); if (j.error) throw Error(j.error); return j }

// ---- phase-2 UI helpers: progress bars, SVG charts, scale/health/verify panels ----
const hhmm = iso => { const t = Date.parse(iso); if (!Number.isFinite(t)) return '—'; const d = new Date(t + 28800000); return d.toISOString().slice(0, 16).replace('T', ' ') + '（本地）' }
function bar(v, max, label) { const p = Math.max(0, Math.min(1, (+v || 0) / max)); return '<div class="bar" title="' + esc((+v || 0) + ' / ' + max) + '"><span style="width:' + (p * 100).toFixed(1) + '%"></span></div><span class="muted">' + (label == null ? '' : esc(label)) + '</span>' }
function svgNav(daily) {
  if (!daily || daily.length < 2) return '<p class="note">净值曲线待首个前瞻记录与次日建仓后生成（至少 2 个交易日点）。当前：' + (daily?.length ? '1 个点（首日净值 1.0000）' : '尚无记录') + '</p>'
  const W = 940, H = 250, L = 56, R = 16, T = 14, B = 26
  const nav = daily.map(r => +r[1]), ben = daily.map(r => r[8] == null ? null : +r[8]), dd = daily.map(r => +r[2])
  const all = [...nav, ...ben.filter(x => x != null)]
  let lo = Math.min(...all), hi = Math.max(...all)
  if (hi - lo < 1e-6) { hi += 0.01; lo -= 0.01 }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad
  const x = i => L + (W - L - R) * (i / (daily.length - 1))
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo))
  const line = arr => arr.map((v, i) => v == null ? null : x(i).toFixed(1) + ',' + y(v).toFixed(1)).filter(Boolean).join(' ')
  let grid = ''
  for (let k = 0; k <= 4; k++) { const v = lo + (hi - lo) * k / 4; grid += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v).toFixed(1) + '" y2="' + y(v).toFixed(1) + '" stroke="#2a3442" stroke-dasharray="3 4"/><text x="' + (L - 8) + '" y="' + (y(v) + 4).toFixed(1) + '" fill="#93a3b8" font-size="10" text-anchor="end">' + v.toFixed(3) + '</text>' }
  const d0 = esc(daily[0][0]), dN = esc(daily.at(-1)[0])
  const benchLine = ben.some(v => v != null) ? '<polyline fill="none" stroke="#fbbf24" stroke-width="1.6" points="' + line(ben) + '"/>' : ''
  return '<div class="chart"><svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="纸面净值与中证800基准曲线">' + grid +
    '<polyline fill="none" stroke="#5cc8ff" stroke-width="2" points="' + line(nav) + '"/>' + benchLine +
    '<text x="' + L + '" y="' + (H - 8) + '" fill="#93a3b8" font-size="10">' + d0 + '</text><text x="' + (W - R) + '" y="' + (H - 8) + '" fill="#93a3b8" font-size="10" text-anchor="end">' + dN + '</text>' +
    '</svg><div class="legend"><span><i style="background:#5cc8ff"></i>纸面主情景净值（' + nav.at(-1).toFixed(4) + '）</span><span><i style="background:#fbbf24"></i>中证800（' + (ben.at(-1) == null ? '—' : ben.at(-1).toFixed(4)) + '，基期=1）</span><span class="muted">回撤 ' + pct(dd.at(-1)) + ' · 累计费用 ' + fx(daily.at(-1)[5], 0) + ' 元 · 滑点/冲击 ' + fx(daily.at(-1)[6], 0) + ' 元</span></div></div>'
}
function svgDD(daily) {
  if (!daily || daily.length < 2) return ''
  const W = 940, H = 90, L = 56, R = 16, T = 8, B = 16
  const dd = daily.map(r => +r[2]); const lo = Math.min(...dd, -0.01)
  const x = i => L + (W - L - R) * (i / (daily.length - 1)); const y = v => T + (H - T - B) * (1 - v / lo)
  const pts = dd.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ')
  return '<div class="chart"><svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="纸面回撤曲线"><line x1="' + L + '" x2="' + (W - R) + '" y1="' + T + '" y2="' + T + '" stroke="#2a3442"/><polyline fill="none" stroke="#f87171" stroke-width="1.6" points="' + pts + '"/><text x="' + (L - 8) + '" y="' + (T + 4) + '" fill="#93a3b8" font-size="10" text-anchor="end">0%</text><text x="' + (L - 8) + '" y="' + (H - 4) + '" fill="#93a3b8" font-size="10" text-anchor="end">' + pct(lo) + '</text></svg><div class="legend"><span><i style="background:#f87171"></i>回撤（相对历史峰值；预警 −25% / 熔断 −30%，仅纸面）</span></div></div>'
}
function tradeStats(trades) {
  const t = trades || []
  const cnt = side => t.filter(x => x.side === side).length
  const blocked = t.filter(x => x.side === '买入受阻')
  const reasons = {}
  for (const x of blocked) { const k = String(x.note || '未注明').replace(/[-+]?\d+(\.\d+)?%/g, 'x%'); reasons[k] = (reasons[k] || 0) + 1 }
  const sum = k => t.reduce((s, x) => s + (+x[k] || 0), 0)
  const buys = t.filter(x => x.side === '买入'), sells = t.filter(x => x.side === '卖出')
  return { n: t.length, buys: buys.length, sells: sells.length, blocked: blocked.length, reasons, fees: sum('commission') + sum('transfer') + sum('stamp'), slip: sum('slippage'), impact: sum('impactCharge'), totalCost: sum('cost'), notional: sum('value') }
}
function renderScale(info) {
  const c = info.candidate, fw = info.forward, p = info.paper
  const modelRows = [
    ['M0（5/10 日）', '概率刻度：P(未来 5/10 日方向上涨)，0–1，prior 0.5', '旧 4.1 概率口径；4.2 主候选排序分（M0-5d 胜出）', '分数越大越看多；实际分布集中在约 0.42–0.52，顶部 0.519 附近'],
    ['M1 / M1-10d', '收益刻度：未来 5/10 日相对等权市场的期望超额收益（小数，非概率）', '候选对照（E1）；可作为“最低预期收益”门槛', '样本中位约 −0.015%、p95 约 +0.125%/期；与概率不可直接比较'],
    ['M1IND', '收益刻度：行业中性期望超额收益', '候选对照', '同 M1，行业中性化'],
    ['M1RIDGE', '收益刻度：岭回归基线', '候选对照', '线性基线；防止把树模型复杂度当作优势'],
    ['M2', '收益刻度：两阶段 E = p·u − (1−p)·d（校准概率 × 涨跌幅度）', '候选对照（E1/M2 阶段 1 分类 + 阶段 2 回归）', '不是概率；其 p 经 2024 等渗校准'],
  ]
  const html = kv([
    ['模型版本 / 冻结', esc(c.name) + ' · 版本 <code>' + esc(c.version) + '</code> · frozenAt ' + esc(c.frozenAt)],
    ['数据日期', esc(info.dataWindow.first) + ' ～ ' + esc(info.dataWindow.last) + '（冻结库 + 增量 12-11..12-28）' + (fw?.lastDate ? ' · 最新前瞻记录 ' + esc(fw.lastDate) : ' · 前瞻记录待 19:35 首冻')],
    ['预测期限', '5 日（主候选 M0-5d；每 5 个交易日换仓，信号日次一交易日开盘建仓、信号日+5 收盘/跌停顺延卖出）与 10 日（M0-10d 等并行观察）'],
    ['证据来源', 'E0 精确复现 4.1、E1–E4、模型对照/验证/RankIC/AUC/校准、10,000 次日期分块 bootstrap、200 次同分打乱/同行业配对、真实成本与容量、前瞻自动评审（政策 A）；原始 CSV 见本页底部可下载列表'],
    ['排名规则（4.2 排序分）', '同一模型内：分数降序 → 信号日成交额降序 → 换手率升序 → 价格升序；再按行业≤2、ST/停牌跳过、整手、单票 8%、信号日成交额 1% 容量、开盘偏离 &gt;2% 放弃等规则执行'],
    ['旧概率 → 4.2 排序分', 'M0 保留旧 4.1 概率刻度并直接作为排序分（不是把概率换算成另一个数）；M1/M2 为收益刻度，只能与同刻度模型比较，或比较 RankIC/净收益等排序质量指标；界面不再把 M1/M2 数值称作“概率”。'],
    ['风险声明', '<span class="bad">历史回测不代表未来；2025–2026 为已看过的诊断样本，不是新样本外；纸面≠实盘；免费源无历史盘口/逐笔，滑点与容量尚未实盘验证；不接券商、不自动切换、不自动实盘；任何实盘前门槛均未通过。</span>'],
  ])
  return html + table(['模型', '分数刻度与含义', '用途', '读数提示'], modelRows) + '<p class="note">依据：<code>candidate42.json</code>、<code>4.2模型对照.csv</code>、<code>4.2验证汇总.csv</code>、<code>4.2前瞻评审.csv</code>；模型/规则自 2026-12-29 13:36 未变，候选版本因运维源码/元数据在 15:15:31 重算，早于 19:35 首次前瞻冻结。</p>'
}
function renderHealth(info) {
  const h = info.health, fw = info.forward || {}, rv = info.review || {}, ck = info.checklist || {}, th = info.thsFull, ob = info.observe
  const streak = rv.streakDays ?? fw.records ?? 0
  const statusChip = s => s === '正常' ? '<span class="good">正常</span>' : s === '异常' ? '<span class="bad">异常</span>' : s === '待运行' ? '<span class="muted">待运行</span>' : '<span style="color:var(--warn)">' + esc(s || '—') + '</span>'
  let html = kv([
    ['数据源健康', h ? `更新 ${hhmm(h.generated)} · 正常 ${h.checks.filter(c => c.status === '正常').length} / 异常 ${h.checks.filter(c => c.status === '异常').length} / 其余 ${h.checks.filter(c => !['正常', '异常'].includes(c.status)).length}` : '尚未运行 health42（每日 19:35 后或手动）'],
    ['连续前瞻（政策 A）', `当前连续 ${streak} 日（缺口 ${rv.gapCount ?? 0}；缺口后重新起算）· 5 日标签到期 ${rv.matured5 ?? fw.matured5 ?? 0} / 10 日 ${rv.matured10 ?? fw.matured10 ?? 0} · 评审阶段 ${esc(rv.stage || 'insufficient')}`],
    ['60 日首评（仅评审）', bar(streak, 60, streak + ' / 60 日' + (rv.reviewEligible ? '（已触发评审）' : '（未触发）'))],
    ['120 日晋升评', bar(streak, 120, streak + ' / 120 日' + (rv.promotionEligible ? '（已触发）' : '（未触发）')) + '<span class="muted">晋升达标：' + (rv.promotionReady ? '是' : '否') + ' · 纸面达标：' + (rv.paper?.ok ? '是' : '否') + ' · 版本一致：' + ((rv.versionOk ?? rv.versionCheck?.ok) == null ? '—' : (rv.versionOk ?? rv.versionCheck?.ok) ? '是' : '否') + '</span>'],
    ['下一里程碑', (ck.nextMilestones || []).map(esc).join('；') || '—'],
    ['实盘前门槛', '<span class="bad">' + esc(ck.gate || '未通过') + '</span> · ' + esc(ck.conclusion || '') + ' · 4 个实盘关键项（实时数据/券商/滑点实测/盘中监控）未全部通过'],
    ['看门狗（21:00）', info.watch ? `${esc(info.watch.status)} · 预期 ${esc(info.watch.expected)} · 记录 ${info.watch.recordOk ? '在' : '缺'} · 任务 ${info.watch.tasksOk ? '正常' : '异常'} · 服务 ${info.watch.server?.ok ? '正常' : '异常'} · 备份 ${info.watch.backup?.ok ? '成功' : '—'}` : '尚未运行'],
  ])
  if (h?.checks?.length) {
    html += '<h3>数据源健康明细（<code>4.2数据源健康.csv</code>）</h3>' + table(['时间', '数据源 / 检查项', '状态', '详情'], h.checks.map(c => [hhmm(c.at), esc(c.source + ' · ' + c.item), statusChip(c.status), esc(c.detail)]))
  }
  if (th) {
    html += '<h3>同花顺全市场交叉核对（断点续传；遵守访问限制）</h3>' + kv([
      ['覆盖进度', bar(th.fetched, th.targetCodes, `${th.fetched} / ${th.targetCodes} 只（${pct(th.fetched / th.targetCodes, 1)}）`)],
      ['结果', `OHLCV/量额通过 ${th.pass} · 不一致 ${th.mismatch} · 换手口径差异 ${th.turnDeviationCodes ?? '—'} 只 · 抓取失败 ${th.errors} · 待续传 ${th.pending}`],
      ['限制/中止', esc(th.blocked || '无') + ' · 最近运行 ' + hhmm(th.checkedAt)],
    ]) + '<p class="note">同花顺与东方财富的自由流通股本基数不同，部分股票仅换手率相差 0.06–0.29pp（OHLC/量/额一致）；已分开统计，未覆盖部分不代表通过。</p>'
  }
  if (ob?.pilot || ob?.latest) {
    html += '<h3>开盘可执行性观察（只读）</h3>' + kv([
      ['12-29 试点（12-28 回放候选，非正式前瞻）', ob.pilot ? `${ob.pilot.date} · ${ob.pilot.ok}/${ob.pilot.targets} 成功 · 见 <a href="/csv/4.2开盘可执行性观察_试点.csv">4.2开盘可执行性观察_试点.csv</a>` : '—'],
      ['正式观察', ob.latest ? `${ob.latest.date} · ${ob.latest.ok}/${ob.latest.targets} 成功` : '12-30 09:14 起由 \\LanQuant42-Observe（S4U）自动采集集合竞价/盘口/分钟 VWAP；10:05 后落盘'],
    ])
  }
  return html
}
function renderVerify(info) {
  const v = info.verify
  if (!v || !v.phases?.length) return '<p class="note">尚无真实运行核验记录。19:40 首轮、20:32 重试、21:07 看门狗核验由 <code>\\LanQuant42-Verify</code>（19:45 / 21:08）写入 <code>4.2首日运行核验.csv</code>；核验只读，不触发 track42。</p>'
  const label = { first: '首轮冻结（19:35）', retry: '20:30 重试', watch: '21:00 看门狗', nextday: '次日模拟成交' }
  return table(['阶段', '日期', '核验时间', '通过', '失败', '提示', '前瞻记录', '纸面', '告警'], v.phases.map(p => [esc(label[p.phase] || p.phase), esc(p.date), hhmm(p.at), p.pass, p.fail, p.warn, p.facts?.records ?? '—', esc(p.facts?.paperStatus || '—'), (p.facts?.alerts || []).map(a => a.level + '/' + a.code).join(' ') || '无'])) +
    '<p class="note">只读核验：不调用 track42、不改账本。完整逐项证据见 <a href="/csv/4.2首日运行核验.csv">4.2首日运行核验.csv</a> 与 <code>4.2首日运行核验.md</code>；真实等待 19:35/20:30/21:00 后生成，不伪造时间。</p>'
}

function renderOverview(info) {
  const f = info.forward
  const st = $('status')
  st.className = 'status ' + (f.stale ? 'stale' : 'ok')
  st.textContent = f.stale ? '数据待更新 · ' + f.staleReason : '最新 · 前瞻记录截至 ' + (f.lastDate || '—')
  const gate = info.replacement ? info.replacement.rows.some(x => x.gate) : false
  $('overview-body').innerHTML = kv([
    ['版本', '4.2 独立研究版 · 端口 ' + info.port + '（4.1 仍在 17641）'],
    ['候选', esc(info.candidate.name) + '<br><span class="muted">主候选 M0-5d（概率刻度）；预测期限 5/10 日；4.2 排序分口径见下方专卡</span>'],
    ['候选冻结', esc(info.candidate.frozenAt) + '<br><span class="muted">版本 <code>' + esc(info.candidate.version) + '</code></span>'],
    ['数据窗口', esc(info.dataWindow.first) + ' ～ ' + esc(info.dataWindow.last) + '<br><span class="muted">' + info.dataWindow.securities + ' 只证券 · ' + info.dataWindow.indexRows + ' 个交易日 · ' + esc(info.dataWindow.source) + '</span>'],
    ['前瞻进度', '记录 ' + f.records + ' / 60 个新交易日 · 5日到期 ' + f.matured5 + ' · 10日到期 ' + f.matured10 + '<br><span class="muted">首日 ' + (f.firstDate || '待 2026-12-29 收盘') + ' · 回补 12-11～12-28 不计前瞻 · 缺口重新起算（政策 A）</span>'],
    ['模型版本 / 数据日期 / 期限', '版本 ' + esc(info.candidate.version.slice(0, 12)) + '… · 数据至 ' + esc(info.dataWindow.last) + ' · 5/10 日；分数含义与风险声明见“模型版本、分数口径与风险声明”'],
    ['替换门槛', gate ? '<span class="good">有候选达到（仅触发评审）</span>' : '<span class="bad">未达到：继续观察，不切换</span>'],
    ['付费调用', info.candidate.paidCalls ? '有' : '无（训练/回测/跟踪均免费）'],
    ['免费跟踪任务', '19:35 盘后 · ' + esc(info.tracking?.stage || '尚未运行') + (info.tracking?.time ? ' · ' + esc(info.tracking.time) : '')],
  ])
  $('files-body').innerHTML = '<h3>可下载原始 CSV / 报告</h3><div class="files">' + info.files.map(f => '<a href="/csv/' + encodeURIComponent(f) + '">' + esc(f) + '</a>').join('') + '</div>'
}

function renderReplacement(info, val) {
  if (!info.replacement) { $('replacement-body').textContent = '尚未生成验证结果'; return }
  const rep = info.replacement
  const rows = rep.rows.map(x => [
    'h=' + x.h, x.model, pct(x.total7), pp(x.diff7), pct(x.total20), pp(x.diff20), pct(x.dd), chip(x.ddOK, '是', '否'),
    x.icdiff ? pp(x.icdiff.diff) + ' [' + pp(x.icdiff.ciLow, 2) + ', ' + pp(x.icdiff.ciHigh, 2) + ']' : '不适用', chip(x.gate, '达到', '否'),
  ])
  $('replacement-body').innerHTML =
    kv([
      ['冻结后前瞻交易日', '<span class="bad">' + rep.forwardDays + ' / 60</span>'],
      ['标签到期', chip(rep.labelsMatured, '已到期', '未到期')],
      ['结论', '<span class="bad">证据不足：不切换，4.1 保持默认；4.2 候选冻结并继续免费跟踪</span>'],
    ]) +
    table(['持有期', '候选模型', '累计7bp', 'vs 4.1', '累计20bp', 'vs 4.1', '回撤', '回撤不扩大', 'RankIC配对差 vs M0 [95%CI]', '达到门槛'], rows) +
    '<p class="note">表中累计为 2025-01-02..2026-12-28 历史诊断（各自全量覆盖，本金 100 万元）；基准为 E0 4.1 全样本（含增量回补）7bp/20bp。RankIC 配对差为同持有期候选减 M0，日期分块 bootstrap（块长 4，10,000 次）。</p>'
}

function renderLab(lab) {
  if (!lab || lab.error) { $('lab-body').textContent = lab?.error || '尚未生成 lab42'; return }
  const e0 = lab.e0
  const rowStats = (name, s) => [name, pct(s.total), pct(s.first), pct(s.second), pct(s.dd), s.closed, fx(s.fees, 0), fx(s.sideTurnover, 2), pct(s.exposure, 1), s.flat]
  $('lab-body').innerHTML =
    '<h3>E0 基线复现与延伸（本金 100 万元，5 日信号/5 日持有，下一交易日开盘买入）</h3>' +
    table(['情景', '累计净收益', '2025', '2026段', '最大回撤', '平仓笔数', '费用(元)', '双边成交额/本金', '平均仓位', '空仓日'], [
      rowStats('E0 4.1 复现-7bp（冻结至12-10）', e0.frozen), rowStats('E0 4.1 复现-20bp（冻结至12-10）', e0.frozen20),
      rowStats('E0 4.1 全样本-7bp（含增量至12-28）', e0.full), rowStats('E0 4.1 全样本-20bp（含增量至12-28）', e0.full20),
    ]) +
    '<p class="note">E0 冻结窗口核对 4.1：892 笔平仓、累计 +32.88%、2026 段 −5.40%、最大回撤 −21.52%、费用 173,264.80 元（' +
    (Object.values(e0.check?.match || {}).every(Boolean) ? '<span class="good">全部一致</span>' : '<span class="bad">存在不一致</span>') + '）。</p>' +
    '<h3>E1 目标对照：M0 / M1 / M1IND / M1RIDGE / M2（共同日期+共同可交易样本 → 各自全量覆盖）</h3>' +
    table(['持有期', '模型', '7bp 共同样本累计', '7bp 共同2026', '7bp 共同回撤', '7bp 全量累计', '7bp 全量2026', '7bp 全量回撤', '20bp 全量累计', '20bp 全量2026', '20bp 全量平仓'], [5, 10].flatMap(h => ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2'].map(m => {
      const c7 = lab.e1[`h${h}_${m}_7bp`], f7 = lab.e1[`h${h}_${m}_full_7bp`], f20 = lab.e1[`h${h}_${m}_full_20bp`]
      return ['h=' + h, m, pct(c7.total), pct(c7.second), pct(c7.dd), pct(f7.total), pct(f7.second), pct(f7.dd), pct(f20.total), pct(f20.second), f20.closed]
    }))) +
    '<p class="note">共同样本：' + lab.common.groups + ' 个共同信号日（' + (lab.common.signalDates?.[0] || '') + ' 起），共同可交易代码；10 日持有在 5 日信号日历下只在前一持有期到期后补位，因此有效换仓约每 10 个交易日一次，起始偏移敏感性见 E2。</p>'

  const e2 = lab.e2
  let e2html = ''
  if (e2 && e2['5dscore']) {
    const offs = (v) => table(['偏移', '信号数', '累计', '2025', '2026段', '回撤', '平仓', '双边成交额/本金', '费用'], v.offsets.map(o => [o.offset, o.signals, pct(o.total), pct(o.first), pct(o.second), pct(o.dd), o.closed, fx(o.sideTurnover, 2), fx(o.fees, 0)]))
    $('lab2-body').innerHTML =
      '<h3>E2 十日调仓/持有：5 日分数降频 vs 10 日标签重训（10 个起始偏移，7bp）</h3>' +
      table(['变体', '偏移数', '7bp累计均值', '7bp累计最小', '7bp累计最大', '7bp 2026均值', '7bp回撤均值', '20bp累计均值', '20bp 2026均值', '20bp回撤均值'], ['5dscore', '10dscore'].map(k => { const s = e2[k].summary, s20 = e2[k].summary20 || {}; return [k === '5dscore' ? '5日分数降频（M0-5d）' : '10日标签重训（M0-10d）', s.offsets, pct(s.meanTotal), pct(s.minTotal), pct(s.maxTotal), pct(s.mean2026), pct(s.meanDD), pct(s20.meanTotal), pct(s20.mean2026), pct(s20.meanDD)] })) +
      '<details><summary class="pill">展开 5 日分数降频 10 个偏移</summary>' + offs(e2['5dscore']) + '</details>' +
      '<details><summary class="pill">展开 10 日标签重训 10 个偏移</summary>' + offs(e2['10dscore']) + '</details>' +
      '<h3>E3 缓冲（前20续持，空位前10补；对照同样次日开盘全换）</h3>' +
      table(['情景', '基点', '累计', '2025', '2026段', '回撤', '平仓', '续持次数', '双边成交额/本金', '费用', '平均仓位', '空仓日', '受阻'], [['7bp', '7bp'], ['20bp', '20bp']].flatMap(([l, k]) => [['对照 次日开盘全换', lab.e3['control_' + k]], ['缓冲 前20续持', lab.e3['buffer_' + k]]].map(([name, s]) => [name, l, pct(s.total), pct(s.first), pct(s.second), pct(s.dd), s.closed, s.retained, fx(s.sideTurnover, 2), fx(s.fees, 0), pct(s.exposure, 1), s.flat, s.blocked]))) +
      '<p class="note">E3 用开盘换仓模式（对照与缓冲一致）；对照换手更高，缓冲通过减少成交额换取延续性。</p>' +
      '<h3>E4 容量（信号日成交额 1% vs 20 日均额 1%；本金 100/300/500/1000 万）</h3>' +
      table(['本金', '口径', '基点', '累计', '2026段', '回撤', '容量截断', '容量不足', '受阻合计', '双边成交额/本金', '平均仓位'], lab.e4.rows.map(r => [Math.round(r.capital / 1e4) + '万', r.basis === 'signal' ? '信号日额1%' : '20日均额1%', r.bp, pct(r.total), pct(r.second), pct(r.dd), r.capTrim, r.capBlocked, r.blocked, fx(r.sideTurnover, 2), pct(r.exposure, 1)])) +
      '<p class="note">容量敏感性：1000 万本金下另测 0.5% 与 2% 上限（见容量表中其余行）。</p>'
  } else {
    $('lab2-body').innerHTML = '<p class="note">E2 未运行：' + esc(e2?.note || '缺少 dailyscores42') + '</p>'
  }
}

function renderValidate(val) {
  if (!val || val.error) { $('validate-body').textContent = val?.error || '尚未生成 validate42'; return }
  const ms = val.modelSummary
  const rows = []
  for (const h of [5, 10]) for (const m of ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2']) for (const y of ['2025', '2026', 'all']) {
    const r = ms[h][m][y], d = (m === 'M0' || m === 'M2') ? ms[h][m].direction?.[y] : null
    const cal = m === 'M2' ? ms[h].M2.pCalibration?.[y] : null
    rows.push(['h=' + h, m, y, r.days, fx(r.rankIC_trad.mean), fx(r.rankIC_trad.sd), pct(r.rankIC_trad.pos, 1), fx(r.rankIC_all.mean), fx(r.decileSpread),
      d ? fx(d.aucAgg, 4) : '—', d ? fx(d.dailyAUC, 4) : '—', d ? pct(d.accuracy, 1) : '—', d ? pct(d.majority, 1) : '—', d ? fx(d.brier, 4) : '—', d ? pct(d.hit, 1) : '—', cal ? fx(cal.brierCal, 4) : '—', cal ? pct(cal.hitCal, 1) : '—'])
  }
  const tf = val.tradeFull || {}
  const trows = [5, 10].flatMap(h => ['M0', 'M1', 'M1IND', 'M1RIDGE', 'M2'].map(m => { const t = tf[`${h}_${m}`] || {}; return ['h=' + h, m, t.trades ?? '—', pct(t.gross), pct(t.net), pct(t.win, 1), pct(t.chainTotal), pct(t.chainDD)] }))
  $('validate-body').innerHTML =
    table(['持有期', '模型', '年份', '信号日', 'RankIC均值', '波动', '正占比', '全样本IC', '前十分位价差', 'AUC合并', '日均AUC', '准确率', '多数类', 'Brier', '高分组上涨率', '校准Brier', '校准命中'], rows) +
    '<h3>前 10 只加权毛/净收益（全量覆盖逐笔，费用按 7bp 单边+卖出 5bp）</h3>' +
    table(['持有期', '模型', '成交笔数', '加权毛收益', '加权净收益', '胜率', '逐信号日串联累计', '串联最大回撤'], trows) +
    '<p class="note">RankIC 为逐信号日 Spearman 的均值；分层/模型表中 2025、2026、全部均限定于 5 日与 10 日共同日期（' + (val.testSignalDates?.common ?? '—') + ' 个信号日，' + (val.testSignalDates?.h5 ?? '—') + '/' + (val.testSignalDates?.h10 ?? '—') + ' 个各自信号日）。M2 的校准 Brier/命中基于 2024 年等渗校准后的 p；期望收益校准表见 data/validate42.gz。</p>' +
    '<h3>M0 方向模型校准表（按预测分 10 档；全期）</h3>' +
    table(['档位', '样本数', '预测均值', '实际上涨率'], (val.dirTables?.[5]?.M0?.all || []).map(c => [c.bin, c.n, fx(c.xMean), pct(c.upRate, 1)])) +
    '<h3>M2 预期毛收益校准（按 E 分 10 档；全期）</h3>' +
    table(['档位', '样本数', '预测均值', '实际收益均值', '实际上涨率'], (val.dirTables?.[5]?.M2expected || []).map(c => [c.bin, c.n, fx(c.xMean), pct(c.realMean), pct(c.upRate, 1)]))
}

function renderRegime(val) {
  if (!val || val.error) { $('regime-body').textContent = '尚未生成验证结果'; return }
  const th = val.thresholds
  const rows = (val.regime || []).map(r => [r.dim, r.layer, r.n, fx(r.rankIC_M0_5), fx(r.rankIC_M1_5), fx(r.rankIC_M2_5), fx(r.rankIC_M0_10, 4), pct(r.net_M0_5), pct(r.net_M1_5), pct(r.net_M2_5), pct(r.net_M0_10), pct(r.dd_M0_5), pct(r.dd_M0_10), pp(r.diff_M1_M0_5), pp(r.diff_M2_M0_5), pp(r.diff_buf_ctl)])
  $('regime-body').innerHTML =
    kv([
      ['指数20日趋势阈值（低/高）', fx(th.trend.q1, 4) + ' / ' + fx(th.trend.q2, 4) + '（训练期 n=' + th.n + '）'],
      ['指数20日波动阈值（年化）', fx(th.vol.q1, 4) + ' / ' + fx(th.vol.q2, 4)],
      ['上涨家数占比阈值', fx(th.up.q1, 4) + ' / ' + fx(th.up.q2, 4)],
    ]) +
    table(['维度', '层', '信号日', 'IC M0-5', 'IC M1-5', 'IC M2-5', 'IC M0-10', '净收益 M0-5', '净收益 M1-5', '净收益 M2-5', '净收益 M0-10', '回撤 M0-5', '回撤 M0-10', '配对差 M1−M0', '配对差 M2−M0', '配对差 缓冲−对照'], rows) +
    '<p class="note">阈值仅由 2019–2023 训练期信号日（n=' + th.n + '）的 1/3、2/3 分位确定；测试期分层只套用阈值，不训练状态切换模型。净收益为逐信号日加权净收益均值（7bp）；回撤为层内信号日按顺序串联曲线的最大回撤；缓冲−对照为日度净值 5 日窗口收益的配对差（同信号日）。小样本层只作描述。</p>'
}

function renderResample(res) {
  if (!res || res.error) { $('resample-body').textContent = '尚未生成 resample42'; return }
  const t = res.tie, m = res.match || {}
  $('resample-body').innerHTML =
    '<h3>同分随机打乱 200 次（复现 4.1：E0 冻结窗口、7bp、close 模式）</h3>' +
    table(['指标', '均值', '中位', 'P5', 'P95', '4.1 参考中位'], [
      ['累计净收益', pct(t.total.mean), pct(t.total.median), pct(t.total.p5), pct(t.total.p95), t.ref41?.total ? pct(t.ref41.total[2]) : '—'],
      ['2026段', pct(t.second.mean), pct(t.second.median), pct(t.second.p5), pct(t.second.p95), t.ref41?.second ? pct(t.ref41.second[2]) : '—'],
      ['最大回撤', '—', pct(t.dd.median), pct(t.dd.p5), pct(t.dd.p95), t.ref41?.dd ? pct(t.ref41.dd[2]) : '—'],
    ]) +
    '<p class="note">与 4.1 基准重合率 ' + pct(t.overlapMean, 1) + '；与 4.0 代码序重合率 ' + pct(t.overlap40Mean, 1) + '；随机打乱 2026 段 ≤ 4.1 基准的比例 ' + pct(t.shareLEbase41, 1) + '（≤4.0代码序比例 ' + pct(t.shareLEcode40, 1) + '）。200 个种子仅为同分次序重抽样，不是 200 组独立市场样本。</p>' +
    '<h3>同行业同金额配对 200 次（E0 冻结 7bp 实际持仓 vs 同行业、成交额 0.5–2 倍、可成交未买入对照）</h3>' +
    table(['年份', '实际买入数', '配对数(中位)', '实际五日加权毛收益(均值)', '对照(均值)', '差额均值', '差额 P5', '差额中位', '差额 P95', '差额>0占比'], ['2025', '2026'].map(y => {
      const x = m[y] || {}; return [y, x.total ?? '—', x.count?.[1] ?? '—', pct(x.actualMean), pct(x.controlMean), pp(x.diffMean), pp(x.diffQ?.[0]), pp(x.diffQ?.[1]), pp(x.diffQ?.[2]), pct(x.sharePositive, 1)]
    })) +
    '<p class="note">配对规则与 4.1 match41 相同：同一信号日、同一行业、实际投入金额 100 倍以内的成交额下限、开盘可买整手、成交额比在 0.5–2 倍之间；每轮不放回抽样。配对只做归因，不是可交易净值。</p>'
}

function renderForward(fw, info) {
  if (!fw) { $('forward-body').textContent = '前瞻跟踪尚未运行'; return }
  const s = fw.summary
  let html = kv([
    ['跟踪阶段', esc(fw.tracking?.stage || '尚未运行') + (fw.tracking?.time ? ' · ' + esc(fw.tracking.time) : '')],
    ['前瞻记录', (s?.forwardRecords ?? 0) + ' 日（首日 ' + (s?.firstDate || '—') + '，末日 ' + (s?.lastDate || '—') + '）'],
    ['连续前瞻日', (s?.consecutiveFromFirst ?? 0) + ' / 60 触发评审；首日之后缺口 ' + (s?.gapAfterFirst ?? 0) + ' 日'],
    ['到期标签', '5日 ' + (s?.matured5 ?? 0) + ' 个 · 10日 ' + (s?.matured10 ?? 0) + ' 个'],
    ['是否可评审', chip(s?.eligibleForReview === true, '是（仅触发评审，不自动切换）', '否：证据不足，继续观察')],
  ])
  if (s && s.rows && s.rows.length) {
    const rows = s.rows.filter(r => r.set === 'E1_h5' || r.set === 'E1_h10' || r.offset === 0).map(r => [r.set, r.offset, r.key, r.maturedSignals, pct(r.icAll), pct(r.icAllPos, 1), pct(r.pickGross), pct(r.pickNet7), pct(r.pickNet20), pct(r.cumNet7), pct(r.cumNet20), r.bufNet7 == null ? '—' : pct(r.bufNet7), r.pickMissing])
    html += '<h3>前瞻评估（按冻结模型与规则，费用由毛收益扣 19/45bp 近似）</h3>' + table(['集合', '偏移', '评分', '到期信号', 'IC', 'IC正占比', '前10毛', '前10净7', '前10净20', '累计净7', '累计净20', '缓冲净7', '未成交'], rows)
  } else {
    html += '<p class="note">尚无到期前瞻标签。2026-12-11～12-28 的 12 个交易日为回补数据，不计前瞻；首日前瞻记录为 2026-12-29 收盘（19:35 免费采集）。</p>'
  }
  if (fw.records && fw.records.length) {
    html += '<h3>每日冻结记录（最近 ' + fw.records.length + ' 日）</h3>' + table(['日期', '预期', '覆盖', '有效评分', '通过风控', 'M0_5 买入数', 'M0_5 代码', '冻结时间', '警告'], fw.records.slice(-30).map(r => [r.date, r.expected, r.covered, r.scored, r.guardPass, (r.picks?.M0_5 || []).length, (r.picks?.M0_5 || []).join(' '), r.time, (r.warnings || []).join('；')]))
  }
  $('forward-body').innerHTML = html
}

function renderNews(n) {
  if (!n || n.error) { $('news-body').textContent = n?.error || '新闻模块尚未运行'; return }
  const st = n.stats || {}
  const by = st.bySource || {}
  const rows = (n.latest || []).slice(0, 25).map(x => [
    esc(x.date) + (x.time ? ' ' + esc(x.time) : ''),
    esc(x.source), '<a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.title) + '</a>',
    esc((x.stocks || []).map(s => s.code + s.name).join(' ')), esc((x.tags || []).join(' ')), esc(x.firstSeenDate),
  ])
  const srcRows = Object.entries(by).map(([k, v]) => [esc(k), v])
  const ths = n.thsCheck?.summary
  let thsHtml = '<p class="note">同花顺日线交叉核对尚未运行。可运行 <code>node ths42.mjs --check</code>（免费、未登录；若遇 d.10jqka 限流会明确记录失败，不影响行情与账本）。</p>'
  if (ths) thsHtml = kv([
    ['同花顺日线核对', `${ths.pass}/${ths.compared} 通过（${pct(ths.passRate, 1)}）；${ths.codes} 只 × ${ths.dates.length} 个交易日`],
    ['最大偏差', 'OHLC ' + fx(Math.max(ths.max.o || 0, ths.max.c || 0, ths.max.h || 0, ths.max.l || 0), 5) + ' 元 · 量 ' + pct(ths.max.volRel, 4) + ' · 额 ' + pct(ths.max.amtRel, 4) + ' · 换手 ' + fx(ths.max.turnDiff, 4) + 'pp'],
    ['来源', '同花顺 d.10jqka.com.cn/v6/line/hs_&lt;code&gt;/00/2026.js（不复权日线）'],
  ])
  $('news-body').innerHTML =
    kv([
      ['新闻库', (st.total ?? 0) + ' 条 · 首次收录 ' + esc(st.firstRunDate || '—') + ' · 更新 ' + esc(st.updatedAt || '—')],
      ['来源分布', Object.entries(by).map(([k, v]) => esc(k) + ' ' + v).join(' · ') || '—'],
    ['采集通道', '中国政府网/证监会/新浪财经（4.1 既有 RSS/JSON 接口） + 财经网 8 频道列表页（新文章抓 meta 摘要） + 同花顺新闻 JSON API（每页 50 条、默认 4 页=200 条，含相关股票与标签）；交易日 19:35 与休市日（周末/节假日）自动归档'],
      ['时间点规则', '仅使用 <code>date ≤ 信号日</code> 且 <code>firstSeenDate ≤ 信号日</code> 的条目（日粒度，保守）；回补日 12-11..12-28 的新闻未被收录，不用于前瞻以前样本'],
    ]) + thsHtml +
    '<h3>记录来源</h3>' + table(['来源', '库内条数'], srcRows) +
    '<h3>最新新闻（最多 25 条，完整见 <a href="/csv/' + encodeURIComponent('4.2新闻样本.csv') + '">4.2新闻样本.csv</a> / <a href="/csv/' + encodeURIComponent('4.2新闻源核对.csv') + '">4.2新闻源核对.csv</a>）</h3>' +
    table(['日期时间', '来源', '标题', '相关股票', '标签', '首次收录日'], rows) +
    '<p class="note">同花顺：新闻 JSON API（news.10jqka.com.cn）与日线/分时接口（d.10jqka.com.cn）均已实测可访问（未登录、免费）；日线用于增量数据独立交叉核对（见 <a href="/csv/' + encodeURIComponent('4.2同花顺核对.csv') + '">4.2同花顺核对.csv</a>），短时间高频抓取可能触发 IP 限流（403），失败时明确记录、不静默回退。本机同花顺客户端 history 目录仅有一个指数日线 1A0001.day 与少量 .ext 缓存，无法用于个股批量数据。新闻仅归档与留痕，未进入 E1–E4 模型或当前候选。</p>'
}

function renderPaper(p) {
  if (!p || p.error) { $('paper-body').textContent = p?.error || '纸面/成本模块尚未运行'; return }
  const chk = p.checklist, cost = p.cost, paper = p.paper, alerts = p.alerts, acfg = p.alertConfig
  const ov = chk?.overall
  const statusClass = ov?.gate === '通过' ? 'good' : 'bad'
  const stChip = s => s === '通过' ? '<span class="good">通过</span>' : s === '未通过' ? '<span class="bad">未通过</span>' : s === '部分' ? '<span style="color:var(--warn)">部分</span>' : '<span class="muted">' + esc(s || '') + '</span>'
  let html = ''
  if (ov) html += kv([
    ['实盘前门槛', '<span class="' + statusClass + '">' + esc(ov.gate) + '</span> · ' + esc(ov.conclusion)],
    ['检查项统计', Object.entries(ov.counts || {}).map(([k, v]) => k + ' ' + v).join(' · ')],
    ['前瞻/标签', `前瞻 ${ov.forwardDays}/120 日 · 10日标签到期 ${ov.matured10} 个 · 60日首评 2027-03-31（仅评审）· 120日晋升评 2027-06-30`],
    ['纸面配置（已锁定）', paper?.config ? `${Math.round(paper.config.capital / 1e4)} 万元 · 主情景 ${esc(paper.mainLabel)} · 预警 ${pct(paper.config.risk.warnDD, 0)} / 熔断 ${pct(paper.config.risk.haltDD, 0)}（仅纸面，熔断须人工复核解除）· 不接券商` : (paper ? `状态 ${esc(paper.status)} · 记录 ${paper.records} 日` : '尚未运行')],
    ['纸面状态', paper ? `状态 ${esc(paper.status)} · 记录 ${paper.records} 日${paper.risk ? ' · 当前风控 ' + esc(paper.risk.state || '正常') + (paper.risk.haltDate ? '（' + esc(paper.risk.haltDate) + ' 熔断）' : '') : ''}` : '尚未运行'],
    ['中证800基准', paper?.benchmark ? `${esc(paper.benchmark.source)} · 基期 ${esc(paper.benchmark.baseDate || '—')} 收盘 ${paper.benchmark.baseClose ?? '—'}（=1）· 最新 ${esc(paper.benchmark.lastDate || '—')}（${paper.benchmark.lastClose ?? '—'}）· 随 19:35 自动续更` : '尚未生成'],
    ['熔断解除', paper?.risk?.resumeHaltAt ? `已设置 resumeHaltAt=${esc(paper.risk.resumeHaltAt)}（解除日之后的下一个交易日起恢复建仓；回撤恢复至 −25% 以上后重新武装）` : '未设置（熔断后保持，人工复核后运行 <code>node paper42.mjs --resume-halt [日期]</code>）'],
    ['告警通道', acfg ? `${acfg.enabled ? '启用' : '停用'} · 本机通知 ${acfg.localToast ? '开' : '关'} · 群机器人 webhook ${acfg.webhookConfigured ? '已配置' : '未配置（留空则仅本机）'} · 阈值 ${esc(acfg.minLevel)} · 未确认 ${alerts?.unacknowledged ?? 0} / 共 ${alerts?.total ?? 0} 条` : '未配置 alert42.json'],
    ['前瞻评审（政策 A 严格连续）', p.review ? `${esc(p.review.stage)} · 当前连续 ${p.review.streakDays} 日（首评需 60、晋升评需 120；缺口 ${p.review.gapCount} 个，缺口后重新起算）· 首评 ${p.review.reviewEligible ? '已触发' : '未触发'} · 晋升评 ${p.review.promotionEligible ? '已触发' : '未触发'} · 晋升达标 ${p.review.promotionReady ? '是' : '否'} · 纸面达标 ${p.review.paper?.ok ? '是' : '否'} · 版本一致 ${p.review.versionCheck?.ok == null ? '—' : p.review.versionCheck.ok ? '是' : '否'}` : '尚未生成（19:35 首条记录后自动计算）'],
    ['看门狗（21:00）', p.watch ? `${esc(p.watch.generated)} · 状态 ${esc(p.watch.status)} · 预期交易日 ${esc(p.watch.expected)} · 记录 ${p.watch.recordOk ? '在' : '缺'} · 任务 ${p.watch.tasksOk ? '正常' : '异常'} · 服务 ${p.watch.server?.ok ? '正常' : '异常'} · 备份 ${p.watch.backup?.ok ? '成功' : '—'} · 连续 ${p.watch.streakDays} 日 / 缺口 ${p.watch.gapCount}` : '尚未运行（每日 21:00；缺失记录/缺口/任务/服务/版本/备份检查）'],
  ])
  // phase-2: risk banner, NAV/benchmark & drawdown charts, positions, execution deviations
  if (paper) {
    const rs = paper.risk || {}, cfgRisk = paper.config?.risk || {}, ts = tradeStats(paper.trades)
    const rstate = rs.state || '正常'
    const cls = rstate === '熔断' ? 'bad' : rstate === '预警' ? 'warn' : 'good'
    html += '<div class="banner ' + cls + '"><b>纸面风控：' + esc(rstate) + '</b> · 预警线 ' + pct(cfgRisk.warnDD ?? -0.25, 0) + ' / 熔断线 ' + pct(cfgRisk.haltDD ?? -0.30, 0) + '（仅纸面；回撤相对历史峰值）· 熔断后停止新开仓，<b>须人工复核</b>后运行 <code>node paper42.mjs --resume-halt [日期]</code> 解除（不自动恢复、不自动切换、不自动实盘）' +
      (paper.risk?.resumeHaltAt ? ' · 已设 resumeHaltAt=' + esc(paper.risk.resumeHaltAt) : ' · resumeHaltAt 未设置') + (rs.haltDate ? ' · 熔断日 ' + esc(rs.haltDate) : '') + '</div>'
    html += '<h3>纸面净值曲线 vs 中证800 基准（主情景；基期=首次前瞻记录日收盘=1）</h3>' + svgNav(paper.daily) + svgDD(paper.daily)
    html += '<h3>纸面成交偏差与成本（主情景；完整见 <a href="/csv/4.2纸面交易.csv">4.2纸面交易.csv</a>）</h3>' + kv([
      ['成交/受阻', ts.n ? `共 ${ts.n} 条记录：买入 ${ts.buys}、卖出 ${ts.sells}、买入受阻 ${ts.blocked}` : (paper.records === 0 ? '尚无前瞻记录：首日只登记信号，次一交易日开盘建仓；12-30 起产生成交/受阻记录' : '暂无成交记录')],
      ['受阻原因（说明列）', Object.keys(ts.reasons).length ? Object.entries(ts.reasons).map(([k, v]) => esc(k) + ' × ' + v).join('；') : (ts.blocked ? '见 4.2纸面交易.csv 说明列' : '无')],
      ['费用与冲击', ts.n ? `佣金+过户+印花 ${fx(ts.fees, 2)} 元 · 滑点 ${fx(ts.slip, 2)} 元 · 冲击 ${fx(ts.impact, 2)} 元 · 合计 ${fx(ts.totalCost, 2)} 元 · 成交额 ${fx(ts.notional, 0)} 元` : '待建仓后累计'],
      ['成交假设', '信号日次一交易日开盘价成交；开盘偏离 &gt;2% 放弃；停牌/ST 跳过；整手（688 为 200 股）；行业≤2、单票 8%、≤10 只、信号日成交额 1% 容量；卖出信号日+5 收盘、跌停/停牌顺延；滑点/冲击按成本情景扣除（不含盘中实际成交价）'],
    ])
    if (paper.positions?.length) {
      html += '<h3>当前持仓（' + paper.positions.length + ' 只）</h3>' + table(['代码', '名称', '股数', '建仓价', '最新价', '市值(元)', '浮盈'], paper.positions.map(p => [esc(p.code), esc(p.name), p.units, fx(p.entryPrice, 2), fx(p.lastPrice, 2), fx(p.units * p.lastPrice, 0), pct(p.entryPrice > 0 ? p.lastPrice / p.entryPrice - 1 : null)]))
    } else if (paper.records > 0 && ts.buys === 0) {
      html += '<p class="note">当前无持仓：首日（' + esc(paper.firstDate || '') + '）仅登记信号，尚未到次一交易日开盘建仓；12-30 开盘后纸面账本自动买入 M0-5d 候选。</p>'
    }
    if (ts.n) {
      html += '<h3>最近成交/受阻记录（最多 15 条）</h3>' + table(['信号日', '成交日', '方向', '代码', '名称', '价格', '股数', '金额', '合计成本', '说明'], paper.trades.slice(-15).map(t => [esc(t.signalDate), esc(t.date), esc(t.side), esc(t.code), esc(t.name), fx(t.price, 2), t.units, fx(t.value, 0), fx(t.cost, 2), esc(t.note || '')]))
    }
  }
  if (paper && paper.scenarios?.length) {
    html += '<h3>纸面跟踪（冻结记录驱动；买入次日开盘、卖出信号日+5收盘；同一套成交按 8 种成本情景并列）</h3>' +
      table(['情景', '往返成本', '累计', '最大回撤', '费用', '滑点/冲击', '总成本', '平仓', '未平仓'], paper.scenarios.map(s => [esc(s.label), esc(s.roundTrip), s.total == null ? '<span class="muted">' + esc(s.status || '等待') + '</span>' : pct(s.total), s.dd == null ? '—' : pct(s.dd), fx(s.fees, 2), fx(s.impact, 2), fx(s.totalCost, 2), s.closed ?? '—', s.open ?? '—'])) +
      (paper.records === 0 ? '<p class="note">尚无前瞻记录：2026-12-11..12-28 为回补，不计前瞻；首条记录由 19:35 任务在 2026-12-29 收盘后写入，随后纸面账本自动建仓（次日开盘）。</p>' : '')
  }
  if (paper?.daily?.length) {
    const recent = paper.daily.slice(-10)
    html += '<h3>纸面逐日（最近 ' + recent.length + ' 日；主情景；含 中证800 基准，完整见 <a href="/csv/' + encodeURIComponent('4.2纸面跟踪.csv') + '">4.2纸面跟踪.csv</a>）</h3>' +
      table(['日期', '净值', '回撤', '仓位', '持仓数', '累计费用', '累计滑点冲击', '风控状态', '中证800'], recent.map(r => [esc(r[0]), (+r[1]).toFixed(4), pct(r[2]), pct(r[3], 1), r[4], fx(r[5], 2), fx(r[6], 2), esc(r[7] || '正常'), r[8] == null ? '—' : (+r[8]).toFixed(4)]))
  }
  if (p.review?.candidates?.length) {
    const rv = p.review, ic = x => x == null || !Number.isFinite(+x) ? '—' : (+x).toFixed(4)
    const yn = b => b == null ? '—' : b ? '是' : '否'
    html += '<h3>前瞻自动评审（政策 A：严格连续，缺一天重新起算；60 日仅首评、120 日 + 全条件 + 人工决策才进入小资金试点；不自动切换/实盘）</h3>' +
      table(['候选', '持有期', '信号数', 'RankIC均值', 'IC配对差', 'CI下界', '累计7bp', '累计20bp', '信号级回撤', '对比基线7bp', '对比基线20bp', '7bp提高', '20bp提高', '回撤不扩大', 'IC改善', '达标', '说明'],
        rv.candidates.map(c => [esc(c.key), c.h, c.signals, ic(c.ic.mean), c.icdiff ? ic(c.icdiff.diff) : '不适用', c.icdiff ? ic(c.icdiff.ciLow) : '—', pct(c.net7.cumulative), pct(c.net20.cumulative), pct(c.net7.dd), pct(c.diff7), pct(c.diff20), yn(c.netUp7), yn(c.netUp20), yn(c.ddOK), yn(c.icOK), c.gate ? '<span class="good">是</span>' : '否', esc(c.note || '')])) +
      '<p class="note">基线 M0-5d：' + rv.baseline.signals + ' 个 5 日信号，累计 7bp ' + pct(rv.baseline.net7.cumulative) + '、20bp ' + pct(rv.baseline.net20.cumulative) + '、信号级回撤 ' + pct(rv.baseline.net7.dd) + '、RankIC 均值 ' + ic(rv.baseline.ic.mean) + '。纸面主情景：累计 ' + pct(rv.paper?.total) + '、回撤 ' + pct(rv.paper?.dd) + '、纸面达标 ' + yn(rv.paper?.ok) + '。完整见 <a href="/csv/' + encodeURIComponent('4.2前瞻评审.csv') + '">4.2前瞻评审.csv</a>；记录版本一致 ' + yn(rv.versionCheck?.ok) + '。' + esc(rv.policyNote || '') + '</p>'
  }
  if (cost?.rows?.length) {
    const rows = cost.rows.filter(r => (r.model === 'M0-5d') || r.costKey === 'realMidImpact')
    html += '<h3>历史真实成本对照（2025-01-09..2026-12-28；佣金万2.5最低5元+过户0.001%双边+印花0.05%卖出+滑点/冲击；冲击=15bp/1%参与率）</h3>' +
      table(['模型', '本金', '成本情景', '往返成本', '累计', '2025', '2026段', '回撤', '费用', '滑点/冲击', '总成本', '成交额/本金', '平仓'], rows.map(r => [esc(r.model), Math.round(r.capital / 1e4) + '万', esc(r.costLabel), esc(r.roundTrip), pct(r.total), pct(r.first), pct(r.second), pct(r.dd), fx(r.fees, 0), fx(r.impact, 0), fx(r.totalCost, 0), fx(r.sideTurnover, 1), r.closed])) +
      '<p class="note">7bp 假设（基线）明显低估真实成本：100万 M0-5d 现实中性+冲击累计 ' + pct(cost.rows.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'realMidImpact')?.total) + '（基线 ' + pct(cost.rows.find(r => r.model === 'M0-5d' && r.capital === 1e6 && r.costKey === 'base7')?.total) + '）；1000万在冲击下仅 ' + pct(cost.rows.find(r => r.model === 'M0-5d' && r.capital === 1e7 && r.costKey === 'realMidImpact')?.total) + '，500万 ' + pct(cost.rows.find(r => r.model === 'M0-5d' && r.capital === 5e6 && r.costKey === 'realMidImpact')?.total) + ' → 真实容量远小于回测所示。完整见 <a href="/csv/' + encodeURIComponent('4.2真实成本对照.csv') + '">4.2真实成本对照.csv</a>。</p>'
  }
  if (chk?.items?.length) {
    html += '<h3>实盘前检查清单</h3>' + table(['类别', '检查项', '门槛/要求', '状态', '证据', '待办/说明'], chk.items.map(it => [esc(it.area), esc(it.item), esc(it.requirement), stChip(it.status), esc(it.evidence), esc(it.action)])) +
      '<p class="note">总体：' + esc(ov?.gate) + '（' + esc(ov?.conclusion) + '）。完整见 <a href="/csv/' + encodeURIComponent('4.2实盘前检查.csv') + '">4.2实盘前检查.csv</a>；纸面对账 <a href="/csv/' + encodeURIComponent('4.2纸面跟踪汇总.csv') + '">4.2纸面跟踪汇总.csv</a>、<a href="/csv/' + encodeURIComponent('4.2纸面跟踪.csv') + '">4.2纸面跟踪.csv</a>、<a href="/csv/' + encodeURIComponent('4.2纸面交易.csv') + '">4.2纸面交易.csv</a>。</p>'
  }
  if (alerts?.items?.length) {
    const lv = l => l === 'critical' || l === 'error' ? '<span class="bad">' + esc(l) + '</span>' : l === 'warn' ? '<span style="color:var(--warn)">' + esc(l) + '</span>' : '<span class="muted">' + esc(l) + '</span>'
    html += '<h3>自动告警记录（最近 ' + Math.min(10, alerts.items.length) + ' 条；完整见 <a href="/csv/' + encodeURIComponent('4.2告警记录.csv') + '">4.2告警记录.csv</a>）</h3>' +
      table(['时间(UTC)', '日期', '级别', '代码', '内容', '已确认'], alerts.items.slice(0, 10).map(a => [esc(String(a.time || '').replace('T', ' ').slice(0, 19)), esc(a.date), lv(a.level), esc(a.code), esc(a.message), a.acknowledged ? '是' : '否'])) +
      '<p class="note">告警来源：冻结失败(FREEZE_FAIL)、新闻失败(NEWS_FAIL/NEWS_PARTIAL)、同花顺限流/失败(THS_*)、中证800基准失败/过期(BENCH_*)、纸面回撤预警/熔断/解除(PAPER_WARN/PAPER_HALT/PAPER_RESUMED)、纸面异常(PAPER_FAIL)；按 code+日期+级别去重；所有级别写入账本，minLevel 及以上触发本机通知与可选 webhook。人工确认可运行 <code>node alerts42.mjs --ack-all</code>。</p>'
  }
  $('paper-body').innerHTML = html || '<p class="note">暂无数据，请运行 node paper42.mjs</p>'
}

async function main() {
  try {
    const info = await getJson('/api/info')
    const [lab, val, res, fw, nw, paperData] = await Promise.all([getJson('/api/lab').catch(e => ({ error: e.message })), getJson('/api/validate').catch(e => ({ error: e.message })), getJson('/api/resample').catch(e => ({ error: e.message })), getJson('/api/forward').catch(e => ({ error: e.message })), getJson('/api/news').catch(e => ({ error: e.message })), getJson('/api/paper').catch(e => ({ error: e.message }))])
    const lastRec = fw.records && fw.records.length ? fw.records[fw.records.length - 1] : null
    if (lastRec) {
      if (!info.tracking || !info.tracking.date || lastRec.date >= info.tracking.date) info.tracking = { stage: '已冻结当日分数', date: lastRec.date, time: lastRec.time }
      if (fw.tracking) fw.tracking = { ...fw.tracking, stage: '已冻结当日分数', date: lastRec.date, time: lastRec.time }
      if (info.forward) {
        info.forward.records = fw.records.length
        info.forward.firstDate = fw.records[0].date
        info.forward.lastDate = lastRec.date
        if (fw.expected && lastRec.date >= fw.expected) { info.forward.stale = false; info.forward.expectedDate = fw.expected; info.forward.staleReason = '' }
      }
    }
    renderOverview(info)
    renderReplacement(info, val)
    renderLab(lab)
    renderValidate(val)
    renderRegime(val)
    renderResample(res)
    renderForward(fw, info)
    renderNews(nw)
    renderPaper(paperData)
    try { $('scale-body').innerHTML = renderScale(info) } catch (e) { $('scale-body').textContent = '口径面板生成失败：' + e.message }
    try { $('health-body').innerHTML = renderHealth(info) } catch (e) { $('health-body').textContent = '健康/进度面板生成失败：' + e.message }
    try { $('verify-body').innerHTML = renderVerify(info) } catch (e) { $('verify-body').textContent = '核验面板生成失败：' + e.message }
    try {
      const rows = parseCsv(await (await fetch('/csv/4.2bootstrap.csv')).text()).filter(r => r['块长'] === '4' && r['年份'] === 'all' && (r['类别'] === 'RankIC' || r['类别'].startsWith('净收益')) && r['统计量'] === '配对差')
      $('boot-body').innerHTML = table(['类别', '持有期', '模型A', '模型B', '样本数', '均值A', '均值B', '差', '95%CI下界', '95%CI上界', '差≤0占比'], rows.map(r => [r['类别'], r['持有期'], r['模型A'], r['模型B'], r['样本数'], pct(+r['均值A']), pct(+r['均值B']), pp(+r['差']), pp(+r['CI下界']), pp(+r['CI上界']), pct(+r['差≤0占比'], 1)])) + '<p class="note">10,000 次圆形块重抽样（主块长 4 个信号日；2、6 为敏感性，完整结果见 CSV）。配对差共用同一组区块；CI 为 2.5%/97.5% 分位。</p>'
    } catch (e) { $('boot-body').textContent = 'bootstrap CSV 读取失败: ' + e.message }
  } catch (e) {
    $('status').textContent = '加载失败：' + e.message
    $('status').className = 'status stale'
  }
}
main()
