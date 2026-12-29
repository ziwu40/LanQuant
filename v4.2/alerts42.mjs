// Public build: local alert ledger only.
import fs from 'node:fs'
import { read, save, folder, day } from './sources.mjs'

const ROOT = folder + '../'
const LEVELS = { info: 0, warn: 1, error: 2, critical: 3 }
export const ALERT_LEVELS = Object.keys(LEVELS)

export function alertConfig() {return {enabled:true,webhookUrl:'',localToast:false,minLevel:'warn'}}

// Pure: add an alert to a store, dedupe by (code, date, level); newest first; cap 300.
export function appendAlert(store, alert, { cap = 300 } = {}) {
  const s = store && Array.isArray(store.items) ? store : { items: [] }
  const a = { time: new Date().toISOString(), date: day(), level: 'warn', code: 'INFO', message: '', detail: null, ...alert }
  if (!LEVELS.hasOwnProperty(a.level)) a.level = 'warn'
  const dup = s.items.find(x => x.code === a.code && x.date === a.date && x.level === a.level)
  if (dup) return { added: false, alert: dup }
  a.id = `${a.date}-${a.code}-${a.level}`
  s.items = [a, ...s.items].slice(0, cap)
  s.updatedAt = new Date().toISOString()
  return { added: true, alert: a, store: s }
}

function alertsCsv(store) {
  const rows = [['时间', '日期', '级别', '代码', '内容', '详情', '已确认']]
  for (const a of store?.items || []) rows.push([a.time, a.date, a.level, a.code, a.message, a.detail == null ? '' : (typeof a.detail === 'string' ? a.detail : JSON.stringify(a.detail)), a.acknowledged ? '是' : '否'])
  return '\ufeff' + rows.map(r => r.map(x => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n')
}
export function ensureAlertFiles() {
  const store = read('alerts42', { items: [] })
  if (!fs.existsSync(ROOT + '4.2告警记录.csv')) fs.writeFileSync(ROOT + '4.2告警记录.csv', alertsCsv(store))
  return store
}

// External notifications disabled in the public archive.
function notifyLocal() {}
async function sendWebhook() {return {skipped:true}}
export function raiseAlert({ level = 'warn', code = 'INFO', message = '', detail = null, date = day(), notify = true, forceNotify = false, store: storeIn = null } = {}) {
  try {
    const cfg = alertConfig()
    if (!cfg.enabled) return { added: false, disabled: true }
    const store = storeIn || read('alerts42', { items: [] })
    const r = appendAlert(store, { level, code, message: String(message).slice(0, 300), detail, date, acknowledged: false })
    if (!r.added) {
      // A repeated alert is not re-written, but an explicit self-test/high-priority force still notifies.
      if (notify && forceNotify) {
        const a = r.alert
        if (cfg.localToast) notifyLocal(`澜研4.2 告警 · ${a.code}`, a.message)
        sendWebhook(cfg, a).catch(() => {})
      }
      return r
    }
    save('alerts42', store)
    fs.writeFileSync(ROOT + '4.2告警记录.csv', alertsCsv(store))
    const notifyAllowed = (LEVELS[r.alert.level] ?? 0) >= (LEVELS[cfg.minLevel] ?? 1)
    if (notify && (forceNotify || notifyAllowed)) {
      if (cfg.localToast) notifyLocal(`澜研4.2 告警 · ${code}`, message)
      sendWebhook(cfg, r.alert).catch(() => {}) // fire and forget; logged to data/webhook42.log
    }
    return r
  } catch (e) {
    return { added: false, error: String(e.message).slice(0, 120) }
  }
}

export function listAlerts({ limit = 100 } = {}) {
  const store = read('alerts42', { items: [] })
  return { total: store.items.length, unacknowledged: store.items.filter(x => !x.acknowledged).length, items: store.items.slice(0, limit), updatedAt: store.updatedAt || null }
}
export function ackAlerts({ all = false, id = null } = {}) {
  const store = read('alerts42', { items: [] })
  for (const a of store.items) if (all || a.id === id) a.acknowledged = true
  save('alerts42', store)
  fs.writeFileSync(ROOT + '4.2告警记录.csv', alertsCsv(store))
  return listAlerts()
}

