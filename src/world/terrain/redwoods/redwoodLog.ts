import { rng } from '../noise'
import { barkUV } from '../conifers/coniferAtlasPaint'
import { limb } from '../conifers/broadleafTree'
import { MeshOut, add, norm, v3, type ConiferLevel } from '../conifers/coniferTree'
import { barkTint, DEFAULT_REDWOOD_LOOK, type RedwoodLook } from './redwoodLook'

/** Fallen along X with the torn root plate at the negative end. */
export function redwoodLog(seed: number, level: ConiferLevel, look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const out = new MeshOut()
  const random = rng(seed)
  const phase = random() * Math.PI * 2
  const crown = { center: v3(-8, 1.35, 0), radius: v3(1, 3, 3) }
  const sides = 32
  if (level !== 'detail') {
    const xs = [-8, -7.6, -7, -6, -4, 0, 4, 8]
    for (let j = 0; j < sides; j++) {
      const sector = (k: number, x: number) => {
        const a = k * 2 * Math.PI / sides
        const flap = Math.sin(7 * a + phase)
        const plate = Math.max(0, 1 - (x + 8) / 1.4) ** 2
        const r = 1.24 - 0.02 * x + 0.038 * flap + plate * (0.96 + 0.36 * flap + 0.27 * Math.cos(11 * a))
        const n = norm(v3(0.02 + plate, Math.cos(a), Math.sin(a)))
        const p = v3(x + (x === 8 ? 0.16 * flap : 0), 1.18 - x * 0.02 + r * Math.cos(a), r * Math.sin(a))
        return { a, n, p }
      }
      for (let i = 1; i < xs.length; i++) {
        const start = out.position.length / 3
        for (const k of [j, j + 1]) for (const x of [xs[i - 1], xs[i]]) {
          const { p, n, a } = sector(k, x)
          const moss = barkTint(look, a, 0.6 + Math.sin(a * 3 + x) + 0.6 * Math.cos(x * 1.6), 0.4)
          const v = xs[i] <= -4 ? (x + 8) / 4 : (x - xs[i - 1]) / 4
          out.vertex(p, n, 0.78, moss, barkUV('redwood', (j % 8 + k - j) / 8, v), 0)
        }
        out.quad(start, start + 2, start + 3, start + 1)
      }
      for (const x of [-8, 8]) {
        const root = x < 0
        const n = v3(Math.sign(x), 0, 0)
        const disk = [v3(x, 1.18 - x * 0.02, 0), sector(j, x).p, sector(j + 1, x).p]
        const ids = disk.map((p, i) => out.vertex(p, n, root ? 0.33 : i ? 1.25 : 0.56, [1, 0.78, 0.58],
          barkUV('redwood', 0.5 + p.z * 0.14, 0.5 + (p.y - 1.34) * 0.14), 0))
        out.tri(ids[0], ids[root ? 2 : 1], ids[root ? 1 : 2])
      }
    }
  }
  for (let i = 0; i < 19; i++) {
    const a = i * 2.4 + phase
    const d = v3(0, Math.cos(a), Math.sin(a))
    const start = add(crown.center, d, 0.83)
    const elbow = add(add(start, d, 0.94), v3(-0.37, 0, 0))
    const tip = add(add(elbow, d, 0.84 + random() * 0.92), v3(-random(), 0.27, 0.2))
    if (level !== 'detail') limb(out, crown, [start, elbow, tip], 0.32, 0.055, 'redwood')
    if (level !== 'mid') limb(out, crown, [elbow, add(tip, v3(-0.3, -0.55, 0.51))], 0.095, 0.01, 'redwood')
  }
  return out.build()
}
