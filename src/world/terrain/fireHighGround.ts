/** Exposed sections of the forest deposit. The direction of a rise is
 * uphill. A bluff faces the glass and a terrace follows a natural climb. */
import type { TerrainData } from './generate'
import type { newLand } from './fireSinksStudy'
import { launchHalfWidth, touchesLaunch } from './launchCorridor'
import { length2D, perlin, rng, smoothstep as ease, subSeed } from './noise'
import { wrapDelta } from '../../../shared/wrap'

type Point = { x: number; z: number }
export type SoilRise = Point & {
  dx: number
  dz: number
  kind: 'bluff' | 'terrace'
  rise: number
  span: number
}

/** Two wrapped sliding box filters remove the short broken rock profile
 * from the soil. Retain the long slope and round the last quarter into
 * a lip. Road grades, launch triangles and the drainage stay fixed. */
export function rollingSoil(d: TerrainData, land: ReturnType<typeof newLand>, blend: Float32Array) {
  const { resolution: n, cell, heights: h, size } = d
  const { country, bound } = land
  const fixed = new Uint8Array(h.length)
  for (const c of country.corridors) {
    const reach = Math.max(c.run, c.end) + c.width + 32
    bound(c, reach, (k, x, z) => {
      const along = x * c.dirX + z * c.dirZ
      if (along < -c.run - 36 || along > c.end + 36) return
      if (touchesLaunch(c, c.x + x, c.z + z, 6, size)) {
        blend[k] = 0
        fixed[k] = 255
      } else if (touchesLaunch(c, c.x + x, c.z + z, 24, size)) {
        const cross = Math.abs(x * c.dirZ - z * c.dirX) - launchHalfWidth(c, along)
        const w = ease(6, 24, Math.max(-c.run - along, along - c.end, cross))
        blend[k] *= w
        fixed[k] = Math.max(fixed[k], Math.round(255 * (1 - w)))
      }
    })
  }
  const m = n - 1,
    tmp = new Float32Array(h.length),
    roll = new Float32Array(h.length)
  function blur(src: Float32Array, dst: Float32Array, r: number) {
    const factor = 1 / (2 * r + 1)
    for (let j = 0; j < m; j++) {
      const row = j * n
      let sum = 0
      for (let i = -r; i <= r; i++) sum += src[row + (i < 0 ? i + m : i)]
      let left = m - r,
        right = r + 1
      for (let i = 0; i < m; i++) {
        dst[i * n + j] = sum * factor
        sum += src[row + right] - src[row + left]
        if (++left === m) left = 0
        if (++right === m) right = 0
      }
    }
  }
  const radius = Math.max(1, Math.round(41 / cell))
  blur(h, tmp, radius)
  blur(tmp, roll, radius)
  blur(roll, tmp, radius)
  blur(tmp, roll, radius)
  // Keep a broad travelling swell on the long slopes. A soft toe
  // feeds a late steepening at the crown. Both axes wrap, including
  // the domain warp, so a hill straddling the seam stays continuous.
  const wave = land.swells
  for (let k = 0; k < h.length; k++) {
    // Keep the relief of the outer glass shoulders when the soil has
    // settled. Preserve the old seam, roads, drainage and launch masks.
    if (h[k] > 35 && land.sea[k] > 0 && land.space[k] > 5 && land.apron[k] > 8) {
      const lift = 10 * ease(35, 57, h[k]) * ease(0, 28, land.sea[k])
      h[k] += lift * ease(5, 26, land.space[k]) * ease(8, 38, land.apron[k]) * (1 - fixed[k] / 255)
    }
    if (!blend[k]) continue
    const u = wave[k]
    const y = roll[k] + 1.9 * ease(25, 57, roll[k]) + u * 9.5 + 7.8 * ease(0.083, 0.39, u)
    h[k] += (y - h[k]) * blend[k]
  }
}

export function carveHighGround(d: TerrainData, land: ReturnType<typeof newLand>, soil: Uint8Array) {
  const { country, at, bound, off, space, apron, free } = land
  const { heights: h, size, cell, resolution } = d
  const { caps, rises, corridors } = country
  const salt = subSeed(d.seed, 19994),
    draw = rng(salt)
  const gap = (a: Point, b: Point) => length2D(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size))
  const candidates = []
  // Examine a sparse grid. Read the direction of the slope across a
  // whole hillside, then keep only the parts with room for both flanks.
  const stride = Math.max(1, Math.floor(12 / cell))
  for (let j = 0; j < resolution - 1; j += stride) {
    const z = j * cell - size / 2
    for (let i = 0; i < resolution - 1; i += stride) {
      const k = j * resolution + i
      if (soil[k] < 210 || free[k] < 0.7 || space[k] < 32 || apron[k] < 36) continue
      const x = i * cell - size / 2
      const a = h[at(x + 20, z)] - h[at(x - 20, z)]
      const b = h[at(x, z + 20)] - h[at(x, z - 20)]
      const slope = length2D(a, b)
      if (slope < 1.6 || slope > 22) continue
      const dx = a / slope,
        dz = b / slope
      const foot = at(x - dx * 24, z - dz * 24),
        crown = at(x + dx * 24, z + dz * 24)
      const gain = h[crown] - h[foot]
      if (gain < 1.6 || gain > 22 || soil[crown] < 210) continue
      const cliff = soil[foot] < 72
      if (!cliff && soil[foot] < 210) continue
      const room = Math.min(space[k], apron[k], 96)
      if (cliff && gain < 6) continue
      const merit = room * 0.13 - Math.abs(gain - (cliff ? 10 : 6)) + draw() * 4
      candidates.push({ x, z, dx, dz, cliff, merit })
    }
  }
  candidates.sort((a, b) => b.merit - a.merit)

  // A pair or a small family stands back from a scarp. Seat the hard
  // tops at grid vertices so a wheel and the material see the same lip.
  function pillars(p: SoilRise, flank: number) {
    const group = []
    const count = 3 + Math.floor(draw() * 2)
    for (let i = 0; i < count; i++) {
      const q = off(p, -16 - draw() * 4, (i - (count - 1) / 2) * 20 - (flank > 0 ? 19 : -19))
      const k = at(q.x, q.z)
      if (space[k] < 16 || apron[k] < 16) continue
      const x = (k % resolution) * cell - size / 2,
        z = Math.floor(k / resolution) * cell - size / 2
      const radius = 4.2 + draw() * 1.5
      const top = h[k] + 4.7 + 3.7 * draw()
      group.push({ x, z, radius, top })
    }
    if (group.length < 2) return
    for (const cap of group) {
      bound(cap, 12, (k, x, z) => {
        const radius = length2D(x + z * 0.18, z)
        const rim = cap.radius + perlin(x / 7, z / 6, salt)
        const mask = ease(10.8, rim, radius)
        h[k] += Math.max(0, cap.top - h[k]) * mask
        if (mask > 0.02) country.faces.push(k)
      })
      caps.push(cap)
    }
  }

  let bluffs = 0,
    terraces = 0
  // Follow a contour across the hillside. Fade the rise into a rounded
  // spur rather than cutting out a rectangular platform at each end.
  for (const { x, z, dx, dz, cliff } of candidates) {
    if (cliff ? bluffs >= 3 : terraces >= 6) continue
    const span = (cliff ? 77 : 49) + draw() * (cliff ? 41 : 30)
    if (rises.some((p) => gap({ x, z }, p) < p.span + span)) continue
    const reach = length2D(span, 48)
    if (corridors.some((c) => touchesLaunch(c, x, z, reach + 2 * cell, size))) continue
    if (cliff) {
      let available = true
      for (const v of [-60, -40, 40, 60]) {
        const q = off({ x, z, dx, dz }, 0, v),
          k = at(q.x, q.z)
        if (space[k] < 16 || apron[k] < 16) available = false
      }
      if (!available) continue
    }
    // Find the clear end of the landform for the climb. No cap sits
    // on that side. Choose by the room available across the whole tread.
    let flank = 0,
      room = 0
    for (const ratio of [0.68, 0.58, 0.48, 0.38, -0.7, -0.57]) {
      const v = ratio * span
      let width = Infinity
      for (let u = -24; u <= 24; u += 8) {
        const q = off({ x, z, dx, dz }, u, v),
          k = at(q.x, q.z)
        width = Math.min(width, space[k], apron[k])
      }
      if (width > room) {
        room = width
        flank = v
      }
      if (room >= 27) break
    }
    if (room < 19) continue
    const steps = draw() < 0.5 ? 2 : 3
    const rise = cliff ? 10 + draw() * 5 : steps * (1.8 + draw() * 0.62)
    const p: SoilRise = { x, z, dx, dz, span, rise, kind: cliff ? 'bluff' : 'terrace' }
    const pitch = 12 + 7 * draw(),
      id = salt + rises.length
    const centre = h[at(x, z)]
    const bow = (draw() < 0.5 ? -1 : 1) * (12 + draw() * 15)
    bound(p, reach, (k, a, b) => {
      const u = a * dx + b * dz,
        v = b * dx - a * dz
      const clear = ease(5, 20, Math.min(space[k], apron[k]))
      if (!clear || Math.abs(v) > span) return
      const warp = perlin(v / 37, u / 64, id)
      const curve = bow * (v / span) * (v / span) + warp * 8
      const hill = h[k] - centre
      const t = cliff ? u + curve : 0.53 * (u + curve) + 0.47 * hill * 7
      const taper = ease(span, span * (v > 0 ? 0.38 : 0.69), Math.abs(v))
      const width = cliff ? 32 : 30 + 7 * warp
      if (Math.abs(t) >= width) return
      if (cliff) {
        const phase = (v + 5 * warp) / pitch
        const groove = ease(0.42, 0.05, Math.abs(phase - Math.floor(phase + 0.5)))
        const cut = t - 6 * groove + 3
        if (cut > -15 && cut < 11 && clear * taper > 0.23) country.faces.push(k)
        const face = (ease(-7, 7, cut) - 0.5) * rise - 1.6 * groove * ease(18, 6, Math.abs(t))
        const target = face + 0.04 * t + 1.8 * warp
        h[k] += clear * taper * ease(width, 10, Math.abs(t)) * (target - hill)
      } else {
        // Quantise elevation along the curved hill, with broad landings
        // between the lips. Both step count and spacing vary per terrace.
        let profile = 0
        const stride = 14 + 4 * warp
        for (let i = 0; i < steps; i++) {
          const lip = t - (i - (steps - 1) / 2) * stride
          profile += (rise / steps) * (ease(-5, 3, lip) - 0.5 + 0.08 * ease(8, 2, Math.abs(lip - 3)))
        }
        h[k] += clear * taper * ease(width, width * 0.55, Math.abs(t)) * (profile - 0.13 * t)
      }
    })
    const lane = off(p, 0, flank)
    const shoulder = h[at(lane.x, lane.z)]
    const grade = Math.min(0.24, rise / 48)
    bound(lane, 44, (k, a, b) => {
      const u = a * dx + b * dz,
        v = b * dx - a * dz
      const dist = length2D(u * 0.14, v - 0.002 * u * u)
      const w = ease(23, 9, dist) * ease(42, 24, Math.abs(u)) * ease(3, 12, Math.min(space[k], apron[k]))
      if (w) h[k] += w * (shoulder + grade * u - h[k])
    })
    rises.push(p)
    if (cliff) {
      bluffs++
      if (caps.length < 7) pillars(p, flank)
    } else terraces++
    if (bluffs === 3 && terraces === 6) break
  }
  const m = resolution - 1
  for (let i = 0; i <= m; i++) {
    h[i * resolution + m] = h[i * resolution]
    h[m * resolution + i] = h[i]
  }
}
