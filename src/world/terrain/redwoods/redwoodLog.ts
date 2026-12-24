import { rng } from '../noise'
import { barkUV } from '../conifers/coniferAtlasPaint'
import { MeshOut, add, cross, len, norm, sub, v3, type Vec, type ConiferLevel } from '../conifers/coniferTree'
import { barkTint, DEFAULT_REDWOOD_LOOK, type RedwoodLook } from './redwoodLook'

const tau = 2 * Math.PI
const radial = (x: number, a: number, r: number) => v3(x, 1.18 + r * Math.cos(a), r * Math.sin(a))
const plate = radial(-7.4, 0, 0)

// Keep even the torn tips inside the root ball in REDWOOD_LOG.
function fit(p: Vec) {
  const d = sub(p, plate)
  return len(d) > 2.3 ? add(plate, norm(d), 2.3) : p
}

/** Sweep a root over the rim. Carry the section around the bend so the bark
 * grain follows the wood even where the root curls back on itself. */
function root(out: MeshOut, path: Vec[], radii: number[], sides: number) {
  let across = v3(1, 0, 0)
  const start = out.leaf.length
  const last = path.length - 1
  for (const [i, p] of path.entries()) {
    const axis = norm(sub(path[Math.min(last, i + 1)], path[Math.max(0, i - 1)]))
    if (!i && Math.abs(axis.x) > 0.9) across = v3(0, 1, 0)
    const up = norm(cross(axis, across))
    across = cross(up, axis)
    for (let j = 0; j < sides; j++) {
      const a = j * tau / sides
      const n = add(add(v3(0, 0, 0), across, Math.cos(a)), up, Math.sin(a))
      const point = fit(add(p, n, radii[i]))
      const k = out.vertex(point, n, i ? 0.78 : 0.51, [1, 0.88, 0.72], barkUV('redwood', j / sides, i / last), 0)
      const next = j + 1 === sides ? k - j : k + 1
      if (i) out.quad(k - sides, next - sides, next, k)
    }
  }
  if (sides === 4) {
    const end = start + last * sides
    const axis = norm(sub(path[last], path[last - 1]))
    const point = out.vertex(fit(add(path[last], axis, 0.065)), axis, 1.3, [1, 1, 0.8], barkUV('redwood', 0.4, 1), 0)
    for (let j = 0; j < sides; j++) out.tri(end + j, end + (j + 1) % sides, point)
  }
}

// A partly buried stone or clod, anchored to a high point on the torn face.
function clod(out: MeshOut, p: Vec, a: number, r: number) {
  const tint = [0.54, 0.88, 1.09] as const
  const tip = out.vertex(fit(add(p, v3(-r, 0, 0))), v3(-1, 0, 0), 0.78, tint, barkUV('redwood', 0.5, 0.5), 0)
  for (let j = 0; j < 6; j++) {
    const angle = a + tau * j / 6
    const n = norm(v3(-0.4, Math.cos(angle), 0.7 * Math.sin(angle)))
    const foot = add(add(p, v3(0.72 * r, 0, 0)), n, r * (1.1 + 0.24 * Math.sin(3 * angle)))
    const k = out.vertex(fit(foot), n, 0.38, tint, barkUV('redwood', 0.5 + n.y * 0.1, 0.5 + n.z * 0.1), 0)
    out.tri(tip, j === 5 ? tip + 1 : k + 1, k)
  }
}

/** Fallen along X with the torn root plate at the negative end. */
export function redwoodLog(seed: number, level: ConiferLevel, look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const out = new MeshOut()
  const random = rng(seed)
  const phase = random() * tau
  const sides = 28
  const base = level !== 'detail', detail = level !== 'mid'
  // From the recessed earth at the centre, over the root flare, down the
  // trunk and back inside the snapped end. Every fourth sector carries a rib.
  const sections = Array.from({ length: sides }, (_, j) => {
    const a = phase + j * tau / sides
    const rib = Math.cos(j * Math.PI / 2)
    const radius = 1.7 + 0.16 * rib + 0.44 * (random() - 0.5)
    const split = 7.48 + random() * (j % 2 ? 1.2 : 0.35)
    return [
      radial(-8.21 - random() * 0.87, a + 0.09, 0.45 + random() * 0.37),
      fit(radial(-8.02 - random() * 0.92, a - 0.08, radius * (0.62 + 0.22 * random()))),
      radial(-7.25 - random() * 0.68, a, radius),
      radial(-6.26, a + 0.08, 1.4 + 0.16 * rib),
      radial(-4, a + 0.12, 1.265 + 0.032 * rib),
      radial(2, a + 0.16, 1.18 + 0.03 * rib),
      radial(split, a + 0.18, 1.02 + 0.06 * rib),
      radial(split - 0.15 - random() * 0.52, a + 0.18, 0.71 + random() * 0.18),
    ]
  })
  if (base) {
    const earth = out.vertex(radial(-8.17, phase, 0.16), v3(-1, 0, 0), 0.19, [1, 1, 1], barkUV('redwood', 0.5, 0.5), 0)
    const heart = out.vertex(radial(7.36, phase, 0.19), v3(1, 0, 0), 0.54, [1, 0.78, 0.58], barkUV('redwood', 0.5, 0.5), 0)
    const at = (j: number, i: number) => sections[(j + sides) % sides][i]
    const grain = [0, 0.2, 0.4, 0.6, 1, 0, 1, 0.82]
    for (let sector = 0; sector < 4; sector++) for (let step = 0; step <= 7; step++) {
      const j = sector * 7 + step
      for (let i = 0; i < 8; i++) {
        const p = at(j, i)
        const around = sub(at(j + 1, i), at(j - 1, i))
        const along = sub(at(j, Math.min(7, i + 1)), at(j, Math.max(0, i - 1)))
        const n = norm(cross(around, along))
        const a = phase + j * tau / sides
        const soil = i < 2, wood = i === 7
        const tint = soil ? [0.72, 0.75, 0.62] as const : wood ? [1.45, 1.31, 1.04] as const
          : barkTint(look, a, 0.6 + Math.sin(a * 3 + p.x) + 0.6 * Math.cos(p.x * 1.6), 0.4)
        const shade = soil ? 0.26 + (-p.x - 8) * 0.48 : wood ? 1.13 : 0.78
        const k = out.vertex(p, n, shade, tint, barkUV('redwood', step / 7, grain[i]), 0)
        if (step === 7) continue
        const next = k + 8
        if (i) out.quad(k - 1, next - 1, next, k)
        else out.tri(earth, next, k)
        if (wood) out.tri(heart, k, next)
      }
    }
  }
  for (let i = 0; i < 7; i++) {
    const a = phase + i * tau / 7
    const turn = (i % 2 ? 1 : -1) * (0.15 + random() * 0.32)
    const heel = radial(-6.06, a + 0.08, 1.22)
    const rim = radial(-7.29, a, 1.84 + random() * 0.32)
    const bend = radial(-8.18 - random() * 0.45, a + turn * 0.62, 1.74 + random() * 0.27)
    const end = radial(-8.62 - random() * 0.7, a + turn, 0.83 + random() * 0.94)
    const fork = radial(-7.8 - random() * 0.77, a - turn * 0.72, 2.15)
    const snap = radial(-7.19 - random() * 1.92, a - turn * 1.4, 2.32)
    const width = 0.26 + random() * 0.18
    if (base) {
      root(out, [heel, rim, bend, end], [width, width * 0.86, 0.18, 0.076], 4)
      root(out, [rim, fork, snap], [0.16, 0.09, 0.012], 3)
    }
    const hang = 0.37 + random() * 0.62
    if (detail) {
      const twig = radial(-8.95, a + turn * 1.5, 1.29)
      root(out, [bend, twig, add(twig, v3(-0.09, -hang, turn))], [0.066, 0.037, 0.005], 3)
    }
  }
  for (let i = 0; i < 16; i++) {
    if (i < 2 ? base : detail) clod(out, sections[i * 11 % sides][i % 2], i * 2.4, i < 2 ? 0.21 : 0.08 + 0.08 * Math.sin(i) ** 2)
  }
  return out.build()
}
