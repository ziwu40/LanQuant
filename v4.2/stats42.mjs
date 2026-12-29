// Small deterministic resampling helpers shared by validate42.mjs and test42.mjs.
export function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 } }
export const qSorted = (arr, p) => { const s = Float64Array.from(arr).sort(); const pos = (s.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos); return s[lo] + (s[hi] - s[lo]) * (pos - lo) }
// Circular moving-block bootstrap over the order of observations.
// If b is given, the two series are paired (same sampled blocks) and the returned `diff` is mean(a)-mean(b).
export function boot(a, b = null, { block = 4, reps = 10000, seed = 42 } = {}) {
  const n = a.length
  if (!n) return null
  if (b && b.length !== n) throw Error('boot: paired series length mismatch')
  const rnd = lcg(seed)
  const sa = new Float64Array(reps), sb = b ? new Float64Array(reps) : null
  for (let r = 0; r < reps; r++) {
    let x = 0, y = 0, cnt = 0
    while (cnt < n) {
      const start = Math.floor(rnd() * n)
      for (let k = 0; k < block && cnt < n; k++) { const idx = (start + k) % n; x += a[idx]; if (b) y += b[idx]; cnt++ }
    }
    sa[r] = x / n; if (b) sb[r] = y / n
  }
  const meanA = a.reduce((p, c) => p + c, 0) / n
  if (!b) return { n, meanA, ciLow: qSorted(sa, 0.025), ciHigh: qSorted(sa, 0.975), pLE0: sa.filter(x => x <= 0).length / reps }
  const meanB = b.reduce((p, c) => p + c, 0) / n
  const diffs = new Float64Array(reps); for (let r = 0; r < reps; r++) diffs[r] = sa[r] - sb[r]
  return { n, meanA, meanB, diff: meanA - meanB, ciLow: qSorted(diffs, 0.025), ciHigh: qSorted(diffs, 0.975), pLE0: diffs.filter(x => x <= 0).length / reps }
}
export const meanOf = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null
export const sdOf = a => { if (a.length < 2) return null; const m = meanOf(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)) }
export const quantileOf = (arr, q) => { const a = arr.slice().sort((x, y) => x - y); if (!a.length) return null; const pos = (a.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos); return a[lo] + (a[hi] - a[lo]) * (pos - lo) }
