// Phase-2 I6: export the frozen 16-feature panel (panel42.buildPanel) as binary for a fair LightGBM/CatBoost comparison.
// Same features, same labels (y5 direction, r5 next-open -> +5 close return), same eligibility mask, same date split
// (train 2019-2023, val 2024, test 2025-2026 diagnostic only) as the M0 baseline. READ-ONLY on project data.
import fs from 'node:fs'
import { read, folder } from '../../sources.mjs'
import { buildPanel } from '../../panel42.mjs'
import { fields as names, point } from '../../dailyModel.mjs'

const ROOT = folder + '../'
const CACHE = ROOT + 'research_phase2/cache/'
fs.mkdirSync(CACHE, { recursive: true })
const t0 = Date.now()
const panel = buildPanel()
const { db, dates, ss, K, N, X, ids, y5, r5, elig, src, groups } = panel
const groupsOut = groups.map(g => ({ idx: g.idx, j: g.j, d: g.d, year: +g.d.slice(0, 4), y5: g.yearOK[5], y10: g.yearOK[10] }))
// M0 / M1 scores from the frozen scores42_5 (test dates only overlap; NaN elsewhere)
const s5 = read('scores42_5')
const sByJ = new Map()
for (const [j, rows] of s5.rows) sByJ.set(j, new Map(rows.map(r => [r[0], r])))
const m0 = new Float32Array(N).fill(NaN), m1 = new Float32Array(N).fill(NaN)
const gid = new Uint16Array(N), sid = new Uint16Array(N)
// Reconstruct the (stock t, group g) mapping with the exact same walk as panel42 (x invalid -> skipped, no n++).
{
  let n = 0
  for (let t = 0; t < ss.length; t++) {
    const s = ss[t]
    for (const g of groups) {
      const i = s.pos(g.d); if (!(i >= 1)) continue
      const b = s.at(i), prev = s.at(i - 1); if (!b || !prev || !(prev[4] > 0)) continue
      const delta = Math.round((b[4] / prev[4] - 1) * 1e4) / 1e4
      if (!point(s, b, delta)) continue
      if (ids[n] !== t) throw Error(`panel mapping mismatch at n=${n} t=${t} g=${g.idx}`)
      gid[n] = g.idx; sid[n] = t
      const m = sByJ.get(g.j); if (m) { const row = m.get(s.code); if (row) { m0[n] = row[1]; m1[n] = row[2] } }
      n++
    }
  }
  if (n !== panel.usable) throw Error(`panel mapping count mismatch n=${n} usable=${panel.usable}`)
}
const wf = (name, arr) => fs.writeFileSync(CACHE + name, Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength))
// row-major X: write N*K float32 interleaved
{
  const out = new Float32Array(N * K)
  for (let k = 0; k < K; k++) { const xk = X[k]; for (let i = 0; i < N; i++) out[i * K + k] = xk[i] }
  wf('panel_X.f32', out)
}
wf('panel_y5.i8', y5); wf('panel_r5.f32', r5); wf('panel_elig.u8', elig); wf('panel_src.u8', src)
wf('panel_gid.u16', gid); wf('panel_sid.u16', sid); wf('panel_m0.f32', m0); wf('panel_m1.f32', m1)
const meta = { generated: new Date().toISOString(), N, K, names, groups: groupsOut, stocks: ss.map(s => ({ code: s.code, name: s.name, sector: s.sector || '未分类', venue: s.venue })), usable: panel.usable, skipped: panel.skipped, reason: panel.reason, dates: [dates[0], dates.at(-1)] }
fs.writeFileSync(CACHE + 'panel_meta.json', JSON.stringify(meta))
const counts = { total: N, src: 0, elig: 0, y5: 0, train: 0, val: 0, test: 0 }
for (let i = 0; i < N; i++) {
  if (!src[i]) continue; counts.src++
  if (elig[i] && y5[i] >= 0) { counts.y5++; const y = groupsOut[gid[i]].year; if (y <= 2023) counts.train++; else if (y === 2024) counts.val++; else if (y >= 2025) counts.test++ }
}
console.log('export_panel done', JSON.stringify({ ...counts, seconds: ((Date.now() - t0) / 1000).toFixed(1), filesMB: +(fs.statSync(CACHE + 'panel_X.f32').size / 1e6).toFixed(1) }))
