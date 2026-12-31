import type { BladeCluster, Shelf } from './layout'

/** Paint only the few cells under each silhouette. Keep the gaps between
 * the opposing banks visible, even where a whole lip is one map cell. */
export function obsidianMap(clusters: readonly BladeCluster[], shelves: readonly Shelf[], size: number, n: number) {
  if (!(clusters.length || shelves.length)) return
  const mask = new Uint8Array(n * n), cell = size / n
  const mark = (x: number, z: number, reach: number, inside: (dx: number, dz: number) => boolean) => {
    const i = Math.floor(x / cell + n / 2), j = Math.floor(z / cell + n / 2)
    const r = Math.ceil(reach / cell)
    for (let b = j - r; b <= j + r; b++) for (let a = i - r; a <= i + r; a++) {
      if (inside((a + 0.5 - n / 2) * cell - x, (b + 0.5 - n / 2) * cell - z)) {
        mask[((b + n) % n) * n + (a + n) % n] = 1
      }
    }
  }
  for (const c of clusters) {
    const sn = Math.sin(c.lean), cs = Math.cos(c.lean)
    mark(c.x, c.z, c.radius, (x, z) => Math.abs(x * sn + z * cs) + 1.25 * Math.abs(x * cs - z * sn) <= c.radius)
  }
  for (const s of shelves) {
    const sn = Math.sin(s.heading), cs = Math.cos(s.heading)
    mark(s.x, s.z, Math.hypot(s.length, s.width / 2), (x, z) => {
      const d = x * sn + z * cs
      return d <= 0 && d >= -s.length && Math.abs(x * cs - z * sn) <= s.width / 2
    })
  }
  return mask
}
