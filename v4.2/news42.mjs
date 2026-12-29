// 4.2 free news collection: existing 4.1 feeds (中国政府网/证监会/新浪财经) + 财经网 (caijing.com.cn) + 同花顺 (news.10jqka.com.cn).
// Point-in-time ledger: every item stores its publication date/time AND the first day 4.2 actually saw it
// (firstSeenDate). Queries must use both: date <= cut AND firstSeenDate <= cut. No paid API, no LLM.
// Outputs: data/news42.gz, 4.2新闻源核对.csv, 4.2新闻样本.csv.
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { read, save, day, folder, feeds } from './sources.mjs'
import { pathToFileURL } from 'node:url'

const ROOT = folder + '../'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
export const CAIJING_CHANNELS = ['www', 'finance', 'stock', 'economy', 'industry', 'tech', 'estate', 'politics']
export const SOURCE_LABELS = { gov: '中国政府网', csrc: '证监会', sina: '新浪财经', caijing: '财经网', ths: '同花顺' }

const idOf = url => createHash('sha1').update(String(url)).digest('hex').slice(0, 16)
const decodeEntities = s => String(s || '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&ldquo;/g, '“').replace(/&rdquo;/g, '”').replace(/&mdash;/g, '—').replace(/&hellip;/g, '…')
const cleanText = (s, n = 200) => decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, n)
const ymd = d => d.replaceAll('-', '')
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10)

async function getText(url, { referer, enc = 'utf-8', timeout = 12000 } = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: referer || url, Accept: 'text/html,application/json,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeout) })
  if (!r.ok) throw Error('HTTP ' + r.status)
  const b = Buffer.from(await r.arrayBuffer())
  return new TextDecoder(enc).decode(b)
}

// ---------- 财经网 (caijing.com.cn) list pages ----------
// Article URLs carry the publication date: https://<channel>.caijing.com.cn/YYYYMMDD/<id>.shtml
export function parseCaijing(html, { channel = 'www', nowDate = day(), days = 7 } = {}) {
  const lo = ymd(addDays(nowDate, -days)), hi = ymd(nowDate)
  const re = /<a[^>]+href="(https?:\/\/(?:[a-z0-9-]+\.)?caijing\.com\.cn\/(\d{8})\/\d+\.shtml)"[^>]*>([\s\S]*?)<\/a>/g
  const out = [], seen = new Set()
  for (const m of String(html).matchAll(re)) {
    const url = m[1].replace(/^http:/, 'https:'), d = m[2]
    let title = cleanText(m[3], 160).replace(/\s*20\d\d-\d{2}-\d{2}\s*$/, '').trim()
    if (d < lo || d > hi || title.length < 6 || /^(更多|登录|注册|关于我们|联系我们)/.test(title)) continue
    if (!/^https:\/\//.test(url) || seen.has(url)) continue
    seen.add(url)
    out.push({
      id: idOf(url), source: '财经网', channel, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, time: '',
      title, summary: '', url, stocks: [], tags: [], ctime: null,
    })
  }
  return out
}
async function fetchCaijingArticleSummary(url) {
  try {
    const html = await getText(url, { referer: 'https://www.caijing.com.cn/', timeout: 9000 })
    const m = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) || html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)
    return m ? cleanText(m[1], 240) : ''
  } catch { return '' }
}
export async function fetchCaijing({ nowDate = day(), days = 7, channels = CAIJING_CHANNELS, summaries = true, maxSummaries = 40, existing = null } = {}) {
  const items = [], errors = []
  for (const ch of channels) {
    const url = ch === 'www' ? 'https://www.caijing.com.cn/' : `https://${ch}.caijing.com.cn/`
    try {
      const html = await getText(url, { referer: 'https://www.caijing.com.cn/' })
      items.push(...parseCaijing(html, { channel: ch, nowDate, days }))
    } catch (e) { errors.push(`${ch}: ${String(e.message).slice(0, 80)}`) }
    await wait(180)
  }
  // dedupe by url (same article may be linked from several channels; keep first channel)
  const map = new Map()
  for (const it of items) if (!map.has(it.url)) map.set(it.url, it)
  const unique = [...map.values()]
  let summarized = 0
  if (summaries) {
    const todo = unique.filter(x => x.date >= addDays(nowDate, -2) && !(existing && existing.has(x.id))).slice(0, maxSummaries)
    for (const it of todo) {
      const s = await fetchCaijingArticleSummary(it.url)
      if (s && s !== it.title) { it.summary = s; summarized++ }
      await wait(120)
    }
  }
  return { items: unique, errors, summarized }
}

// ---------- 同花顺 (news.10jqka.com.cn JSON API) ----------
export function parseThsNews(json, { nowDate = day(), days = 7 } = {}) {
  const lo = addDays(nowDate, -days), hi = nowDate
  const list = Array.isArray(json?.data?.list) ? json.data.list : []
  const out = []
  for (const x of list) {
    const ts = Number(x?.ctime)
    if (!Number.isFinite(ts) || ts <= 0) continue
    const local = new Date((ts + 8 * 3600) * 1000).toISOString()
    const date = local.slice(0, 10), time = local.slice(11, 19)
    const url = String(x.url || '').replace(/^http:/, 'https:')
    const title = cleanText(x.title, 160)
    if (date < lo || date > hi || !title || !/^https:\/\/news\.10jqka\.com\.cn\//.test(url)) continue
    const stocks = (Array.isArray(x.stock) ? x.stock : []).filter(s => /^\d{6}$/.test(String(s?.stockCode || ''))).map(s => ({ code: String(s.stockCode), name: cleanText(s.name, 20) }))
    const tags = (Array.isArray(x.tags) ? x.tags : []).map(t => cleanText(t?.name, 20)).filter(Boolean)
    out.push({
      id: idOf(url), source: '同花顺', channel: '财经要闻', date, time, title,
      summary: cleanText(x.digest, 240), url, stocks, tags, ctime: ts,
      media: cleanText(x.source, 40) || '同花顺',
    })
  }
  return out
}
export async function fetchThsNews({ nowDate = day(), days = 7, pages = 4 } = {}) {
  const items = [], errors = []
  for (let p = 1; p <= pages; p++) {
    try {
      const url = `https://news.10jqka.com.cn/tapp/news/push/stock/?page=${p}&tag=&track=website&pagesize=50`
      const txt = await getText(url, { referer: 'https://news.10jqka.com.cn/', timeout: 12000 })
      items.push(...parseThsNews(JSON.parse(txt), { nowDate, days }))
    } catch (e) { errors.push(`ths p${p}: ${String(e.message).slice(0, 80)}`) }
    await wait(250)
  }
  const map = new Map()
  for (const it of items) if (!map.has(it.url)) map.set(it.url, it)
  return { items: [...map.values()], errors }
}

// ---------- existing 4.1 feeds (中国政府网 / 证监会 / 新浪财经) ----------
async function fetchLegacyFeeds({ nowDate = day() } = {}) {
  const res = await feeds()
  const inbox = read('inbox', [])
  const lo = addDays(nowDate, -2)
  const items = []
  for (const e of inbox) {
    if (!e || !e.url || !e.title || !/^\d{4}-\d\d-\d\d$/.test(e.date || '')) continue
    if (e.date > nowDate) continue
    const first = /^\d{4}-\d\d-\d\d$/.test(e.first || '') ? e.first : nowDate
    if (first < lo) continue
    items.push({ id: idOf(e.url), source: e.source || '其他', channel: '滚动', date: e.date, time: '', title: cleanText(e.title, 160), summary: '', url: e.url, stocks: [], tags: [], ctime: null, firstSeenDateLegacy: first })
  }
  return { items, errors: res.errors || [], received: res.received }
}

// ---------- merge into point-in-time ledger ----------
export function mergeNews(store, items, { nowDate = day(), nowIso = new Date().toISOString() } = {}) {
  const old = new Map((store?.items || []).map(x => [x.id, x]))
  let added = 0, updated = 0
  for (const it of items) {
    const prev = old.get(it.id)
    if (prev) {
      // never move firstSeen earlier/later; only fill missing metadata
      const merged = { ...prev }
      let changed = false
      for (const k of ['summary', 'time', 'media', 'ctime']) if (!merged[k] && it[k] != null && it[k] !== '') { merged[k] = it[k]; changed = true }
      if ((!merged.stocks || !merged.stocks.length) && it.stocks?.length) { merged.stocks = it.stocks; changed = true }
      if ((!merged.tags || !merged.tags.length) && it.tags?.length) { merged.tags = it.tags; changed = true }
      if (changed) { old.set(it.id, merged); updated++ }
      continue
    }
    const rec = { ...it, firstSeenDate: it.firstSeenDateLegacy || nowDate, firstSeenAt: nowIso }
    delete rec.firstSeenDateLegacy
    old.set(rec.id, rec); added++
  }
  const cutoff = addDays(nowDate, -180)
  const list = [...old.values()].filter(x => x.date >= cutoff && x.date <= nowDate).sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')) || a.id.localeCompare(b.id))
  return { items: list, added, updated, removed: [...old.values()].length - list.length }
}

// ---------- collection entry ----------
export async function collectNews({ nowDate = day(), days = 7, sources = ['gov', 'csrc', 'sina', 'caijing', 'ths'], thsPages = 4, caijingSummaries = true, saveOutputs = true } = {}) {
  const store = read('news42', { version: 'news42-1', items: [] })
  const existing = new Set((store.items || []).map(x => x.id))
  const nowIso = new Date().toISOString()
  const per = []
  const all = []
  const errors = []
  const want = k => sources.includes(k)
  if (want('gov') || want('csrc') || want('sina')) {
    try {
      const r = await fetchLegacyFeeds({ nowDate })
      const label = '中国政府网/证监会/新浪财经'
      all.push(...r.items)
      per.push({ source: label, channel: '现有4.1源', fetched: r.items.length, errors: r.errors })
      errors.push(...r.errors.map(e => 'feeds: ' + e))
    } catch (e) { errors.push('feeds: ' + String(e.message).slice(0, 100)); per.push({ source: '中国政府网/证监会/新浪财经', channel: '现有4.1源', fetched: 0, errors: [String(e.message).slice(0, 100)] }) }
  }
  if (want('caijing')) {
    try {
      const r = await fetchCaijing({ nowDate, days, summaries: caijingSummaries, existing })
      all.push(...r.items)
      per.push({ source: '财经网', channel: '8个频道列表页' + (caijingSummaries ? ' + 新文章摘要' : ''), fetched: r.items.length, summarized: r.summarized, errors: r.errors })
      errors.push(...r.errors.map(e => 'caijing: ' + e))
    } catch (e) { errors.push('caijing: ' + String(e.message).slice(0, 100)); per.push({ source: '财经网', channel: '8个频道列表页', fetched: 0, errors: [String(e.message).slice(0, 100)] }) }
  }
  if (want('ths')) {
    try {
      const r = await fetchThsNews({ nowDate, days, pages: thsPages })
      all.push(...r.items)
      per.push({ source: '同花顺', channel: `新闻JSON API pages=1..${thsPages}`, fetched: r.items.length, errors: r.errors })
      errors.push(...r.errors.map(e => 'ths: ' + e))
    } catch (e) { errors.push('ths: ' + String(e.message).slice(0, 100)); per.push({ source: '同花顺', channel: `新闻JSON API pages=1..${thsPages}`, fetched: 0, errors: [String(e.message).slice(0, 100)] }) }
  }
  // per-source new counts before merge
  const before = new Set((store.items || []).map(x => x.id))
  const newIds = new Set(all.filter(x => !before.has(x.id)).map(x => x.id))
  const merged = mergeNews(store, all, { nowDate, nowIso })
  const out = {
    version: 'news42-1', updatedAt: nowIso, firstRunDate: store.firstRunDate || nowDate,
    sources: ['中国政府网', '证监会', '新浪财经', '财经网', '同花顺'], items: merged.items,
    lastRun: {
      at: nowIso, nowDate, days, sources,
      fetched: all.length, added: merged.added, updated: merged.updated, total: merged.items.length,
      bySource: per.map(p => ({ ...p, added: new Set((p.items || []).filter(x => newIds.has(x.id)).map(x => x.id)).size })),
      errors,
    },
  }
  // attach per-source added counts (legacy feeds aggregate three source labels under one row)
  const legacyLabels = ['中国政府网', '证监会', '新浪财经']
  for (const p of per) {
    const match = x => x.source === p.source || (p.source.includes('中国政府网') && legacyLabels.includes(x.source))
    p.added = new Set(all.filter(x => newIds.has(x.id) && match(x)).map(x => x.id)).size
  }
  out.lastRun.bySource = per
  if (saveOutputs) {
    delete out.lastRun.sources // keep payload small
    save('news42', out)
    writeNewsCsv(out)
  }
  return out
}

function writeNewsCsv(store) {
  const csv = rows => '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
  const lr = store.lastRun
  const csvRows = [['来源', '渠道/接口', '本次抓取', '本次新增', '错误']]
  for (const p of lr.bySource) csvRows.push([p.source, p.channel, p.fetched, p.added, (p.errors || []).join('；')])
  csvRows.push(['合计', '5个来源', lr.fetched, lr.added, (lr.errors || []).join('；')])
  fs.writeFileSync(ROOT + '4.2新闻源核对.csv', csv(csvRows))
  const sample = [['日期', '时间', '来源', '渠道', '标题', '相关股票', '标签', '摘要(前80字)', 'URL', '首次收录日']]
  for (const x of store.items.slice(0, 80)) sample.push([x.date, x.time, x.source, x.channel, x.title, (x.stocks || []).map(s => s.code + s.name).join(' '), (x.tags || []).join(' '), (x.summary || '').slice(0, 80), x.url, x.firstSeenDate])
  fs.writeFileSync(ROOT + '4.2新闻样本.csv', csv(sample))
}

// ---------- point-in-time query ----------
export function newsAt({ cut = day(), days = 7, code = null, name = null, limit = 30 } = {}) {
  const store = read('news42', { items: [] })
  const lo = addDays(cut, -days)
  const norm = s => String(s || '').replace(/\s+/g, '')
  const codeName = code && name ? norm(name) : ''
  return (store.items || []).filter(x => x.date >= lo && x.date <= cut && x.firstSeenDate <= cut)
    .filter(x => {
      if (!code) return true
      if ((x.stocks || []).some(s => s.code === code)) return true
      const txt = norm(x.title + ' ' + (x.summary || ''))
      return txt.includes(code) || (codeName && txt.includes(codeName))
    })
    .slice(0, limit)
}
export function newsStats() {
  const store = read('news42', null)
  if (!store) return { total: 0, bySource: {}, firstDate: null, lastDate: null, lastRun: null }
  const bySource = {}
  for (const x of store.items || []) bySource[x.source] = (bySource[x.source] || 0) + 1
  return { total: (store.items || []).length, bySource, firstDate: (store.items || []).at(-1)?.date || null, lastDate: (store.items || [])[0]?.date || null, updatedAt: store.updatedAt, lastRun: store.lastRun || null, firstRunDate: store.firstRunDate || null }
}

// ---------- CLI ----------
async function main() {
  const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null }
  if (process.argv.includes('--stats')) { console.log(JSON.stringify(newsStats(), null, 2)); return }
  if (process.argv.includes('--at')) {
    const cut = arg('--at') || day(), code = arg('--code'), name = arg('--name'), days = +(arg('--days') || 7), limit = +(arg('--limit') || 20)
    const rows = newsAt({ cut, days, code, name, limit })
    for (const x of rows) console.log(`${x.date}${x.time ? ' ' + x.time : ''} [${x.source}] ${x.title} | ${x.url} | first=${x.firstSeenDate}${x.stocks?.length ? ' | ' + x.stocks.map(s => s.code + s.name).join(',') : ''}`)
    console.log('matched', rows.length)
    return
  }
  const dry = process.argv.includes('--dry')
  const sources = process.argv.includes('--caijing-only') ? ['caijing'] : process.argv.includes('--ths-only') ? ['ths'] : ['gov', 'csrc', 'sina', 'caijing', 'ths']
  const r = await collectNews({ days: +(arg('--days') || 7), thsPages: +(arg('--pages') || 4), sources, caijingSummaries: !process.argv.includes('--no-summary'), saveOutputs: !dry })
  console.log('news42', dry ? '(dry)' : 'saved', JSON.stringify({ fetched: r.lastRun.fetched, added: r.lastRun.added, total: r.lastRun.total, bySource: r.lastRun.bySource.map(p => ({ source: p.source, fetched: p.fetched, added: p.added })), errors: r.lastRun.errors }))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error('news42:', e.message); process.exitCode = 1 })
