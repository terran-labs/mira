import { REDWOOD_LOG } from '../forestKinds'
import { rng } from '../noise'
import { barkUV, rootSoilUV } from '../conifers/coniferAtlasPaint'
import { MeshOut, add, cross, len, norm, sub, v3, type Vec, type ConiferLevel } from '../conifers/coniferTree'
import { barkTint, DEFAULT_REDWOOD_LOOK, type RedwoodLook } from './redwoodLook'

const tau = 2 * Math.PI
const radial = (x: number, a: number, r: number) => v3(x, REDWOOD_LOG.axisY + r * Math.cos(a), r * Math.sin(a))
const plate = radial(REDWOOD_LOG.rootAt, 0, 0)

// Keep even the torn tips inside the root ball in REDWOOD_LOG.
function fit(p: Vec) {
  const d = sub(p, plate)
  return len(d) > REDWOOD_LOG.rootRadius ? add(plate, norm(d), REDWOOD_LOG.rootRadius) : p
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
    if (radii[i] === 0) {
      const tip = out.vertex(fit(p), axis, 0.58, [1, 1, 1], barkUV('redwood', 0.4, 1), 0)
      for (let j = 0; j < sides; j++) out.tri(tip - sides + j, tip - sides + (j + 1) % sides, tip)
      return
    }
    for (let j = 0; j < sides; j++) {
      const a = (j + 0.5) * tau / sides
      const n = add(add(v3(0, 0, 0), across, Math.cos(a)), up, Math.sin(a))
      const point = fit(add(p, n, radii[i]))
      const k = out.vertex(point, n, i ? 0.78 : 0.51, [1, 0.88, 0.72], barkUV('redwood', 0.32 + j * radii[0] / sides, 0.1 + i / last * 0.65), 0)
      const next = j + 1 === sides ? k - j : k + 1
      if (i) out.quad(k - sides, next - sides, next, k)
    }
  }
  if (sides >= 4) {
    const end = start + last * sides
    const axis = norm(sub(path[last], path[last - 1]))
    const point = out.vertex(fit(add(path[last], axis, 0.065)), axis, 1.3, [1, 1, 0.8], barkUV('redwood', 0.4, 1), 0)
    for (let j = 0; j < sides; j++) out.tri(end + j, end + (j + 1) % sides, point)
  }
}

// A partly buried stone or clod, anchored to a high point on the torn face.
function clod(out: MeshOut, p: Vec, a: number, r: number, sides = 6) {
  const tint = [1, 1.85, 2.86] as const
  const tip = out.vertex(fit(add(p, v3(-r, 0, 0))), v3(-1, 0, 0), 1.15, tint, rootSoilUV(0.5, 0.5), 0)
  for (let j = 0; j < sides; j++) {
    const angle = a + tau * j / sides
    const n = norm(v3(-0.4, Math.cos(angle), 0.7 * Math.sin(angle)))
    const foot = add(add(p, v3(0.72 * r, 0, 0)), n, r * (1.1 + 0.24 * Math.sin(3 * angle)))
    const k = out.vertex(fit(foot), n, 0.38, tint, rootSoilUV(0.5 + n.y * 0.4, 0.5 + n.z * 0.4), 0)
    out.tri(tip, j === sides - 1 ? tip + 1 : k + 1, k)
  }
}

/** Fallen along X with the torn root plate at the negative end. */
export function redwoodLog(seed: number, level: ConiferLevel, look: RedwoodLook = DEFAULT_REDWOOD_LOOK) {
  const out = new MeshOut()
  const random = rng(seed)
  const phase = random() * tau
  const sides = 28
  const base = level !== 'detail', detail = level !== 'mid'
  // From the packed earth at the centre, over the root flare, down the
  // trunk and back inside the snapped end. Every fourth sector carries a rib.
  const sections = Array.from({ length: sides }, (_, j) => {
    const a = phase + j * tau / sides
    const rib = Math.cos(j * Math.PI / 2)
    const radius = 1.64 + 0.17 * rib + 0.62 * (random() - 0.5)
    const split = 7.48 + random() * (j % 2 ? 1.2 : 0.35)
    return [
      radial(-8.93 - random() * 0.35, a + 0.09, 0.45 + random() * 0.37),
      fit(radial(-8.27 - random() * 0.59, a - 0.08, radius * (0.62 + 0.22 * random()))),
      radial(-7.25 - random() * 0.68, a, radius),
      radial(-6.26, a + 0.08, 1.4 + 0.16 * rib),
      // This ring lies in both solids, so the faces between rings fit too.
      radial(-5.61, a + 0.12, 1.265 + 0.032 * rib),
      radial(2, a + 0.16, 1.18 + 0.03 * rib),
      radial(split, a + 0.18, 1.02 + 0.06 * rib),
      radial(split - 0.15 - random() * 0.52, a + 0.18, 0.71 + random() * 0.18),
    ]
  })
  if (base) {
    // Split at the lip so the bark never interpolates into the soil.
    const earth = out.vertex(radial(-9.34, phase, 0.16), v3(-1, 0, 0), 0.87, [1, 1, 1], rootSoilUV(0.5 + 0.035 * Math.sin(phase), 0.5 + 0.035 * Math.cos(phase)), 0)
    const heart = out.vertex(radial(7.36, phase, 0.19), v3(1, 0, 0), 0.52, [1, 0.78, 0.58], barkUV('pine', 0.5, 0.5), 0)
    const at = (j: number, i: number) => sections[(j + sides) % sides][i]
    const grain = [0, 0, 0.4, 0.6, 1, 0, 1]
    for (const [from, to] of [[0, 2], [2, 6], [6, 7]]) {
      const stride = to - from + 1
      for (let sector = 0; sector < 4; sector++) for (let step = 0; step <= 7; step++) {
        const j = sector * 7 + step
        const a = phase + j * tau / sides
        for (let i = from; i <= to; i++) {
          const p = at(j, i)
          const around = sub(at(j + 1, i), at(j - 1, i))
          const along = sub(at(j, Math.min(to, i + 1)), at(j, Math.max(from, i - 1)))
          const n = norm(cross(around, along))
          let k: number
          if (from === 0) {
            const normal = norm(add(v3(-1, p.y - plate.y, p.z), n, 0.27))
            const shade = 0.46 + (-p.x - 8) * 0.24 + 0.14 * Math.cos(9 * a + i)
            const uv = rootSoilUV(0.5 + 0.22 * p.z, 0.5 + 0.22 * (p.y - plate.y))
            k = out.vertex(p, normal, shade, [1, 1, 1], uv, 0)
          } else if (from === 6) {
            const uv = barkUV('pine', 0.5 + 0.37 * p.z, 0.5 + 0.37 * (p.y - plate.y))
            k = out.vertex(p, n, i === 6 ? 0.86 : 1.36, [1.1, 0.97, 0.82], uv, 0)
          } else {
            const moss = barkTint(look, a, 0.6 + Math.sin(a * 3 + p.x) + 0.6 * Math.cos(p.x * 1.6), 0.4)
            k = out.vertex(p, n, 0.78, moss, barkUV('redwood', step / 7, grain[i]), 0)
          }
          if (step === 7) continue
          const next = k + stride
          if (i > from) out.quad(k - 1, next - 1, next, k)
          if (i === 0) out.tri(earth, next, k)
          if (i === 7) out.tri(heart, k, next)
        }
      }
    }
  }
  for (let i = 0; i < 7; i++) {
    const a = phase + i * tau / 7
    const turn = (i % 2 ? 1 : -1) * (0.12 + random() * 0.48)
    const short = i === 1 || i === 3 || i === 6
    const height = 1.66 + 0.31 * random()
    const width = short ? 0.38 : 0.28 + random() * 0.18
    const heel = radial(-6.09, a + 0.08, 1.11)
    const shoulder = radial(-7.07, a, height * 0.86)
    const rim = radial(-7.88, a + turn * 0.17, height)
    const bend = radial(-8.64, a + turn * 0.48, height * 0.81)
    const end = radial(-9.14 - random() * 0.38, a + turn, 0.42 + random() * 0.74)
    const snap = radial(-7.64 - random() * 0.66, a + turn * 0.34, height + random() * 0.27)
    const fork = radial(-7.65 - random() * 0.68, a - turn * 0.37, height + 0.16)
    const broken = radial(-7.14 - random() * 1.47, a - turn * 1.21, 2.35)
    const forked = i !== 1 && i !== 6
    if (base) {
      if (short) root(out, [heel, shoulder, snap], [width, 0.31, 0.14], 4)
      else root(out, [heel, shoulder, rim, bend, end], [width, width * 0.9, 0.25, 0.17, 0.057], 5)
      if (forked) root(out, [short ? snap : rim, fork, broken], [0.13, 0.086, 0], 3)
    }
    // The fine roots fall under their own weight from different points
    // along a fork. Draw the same random numbers for each layer.
    const starts = [short ? snap : bend]
    if (forked) starts.push(fork)
    for (const start of starts) {
      const length = 0.34 + random() * 0.94
      const mid = add(start, v3(-0.24, -0.37 * length, turn * 0.34))
      const tip = add(mid, v3(0.18 * random() - 0.09, -0.63 * length, turn * 0.13))
      if (detail) root(out, [start, mid, tip], [0.053, 0.025, 0], 3)
    }
  }
  if (base) clod(out, sections[1][1], 0, 0.26, 7)
  if (detail) for (let i = 0; i < 10; i++) {
    clod(out, sections[i * 11 % sides][i % 2], i * 2.4, 0.12 + 0.12 * Math.sin(i) ** 2)
  }
  return out.build()
}
