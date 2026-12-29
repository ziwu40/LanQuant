// Daily M0 (5d & 10d) scores for every trading day since 2025-01-02, needed by E2 offset cadences.
import { history42 } from './history42.mjs'
import { point } from './dailyModel.mjs'
import { read, save } from './sources.mjs'

const db = history42()
const dates = db.index.map(x => x[0])
const models = read('models42')
const pick = h => ({ trees: models.results[h].M0.trees, prior: models.results[h].M0.prior, scale: models.results[h].M0.scale })
const m5 = pick(5), m10 = pick(10)
const score = (x, m) => {
  let u = 0
  for (const t of m.trees) { const z = x[t.k] <= t.cut ? t.a : t.b; u += x[z.k] <= z.cut ? z.a : z.b }
  return Math.min(0.88, Math.max(0.12, m.prior + m.scale * u))
}
const ss = Object.values(db.stocks)
const rows = []
console.time('dailyscores')
for (let j = 0; j < dates.length; j++) {
  const d = dates[j]
  if (d < '2025-01-02') continue
  const out = []
  for (const s of ss) {
    const i = s.pos(d); if (!(i >= 1)) continue
    const b = s.at(i), prev = s.at(i - 1); if (!b || !prev || !(prev[4] > 0)) continue
    const delta = Math.round((b[4] / prev[4] - 1) * 1e4) / 1e4
    const x = point(s, b, delta); if (!x) continue
    out.push([s.code, score(x, m5), score(x, m10)])
  }
  rows.push([d, out])
  if (rows.length % 50 === 0) console.log('  ', d, out.length)
}
console.timeEnd('dailyscores')
save('dailyscores42', { version: 'dailyscores42-1', generated: new Date().toISOString(), rows })
console.log('saved dailyscores42', rows.length, 'dates', rows[0]?.[0], '..', rows.at(-1)?.[0])
