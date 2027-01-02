/** Exposed sections of the forest deposit. The direction of a rise is
 * uphill. A bluff faces the glass and a terrace follows a natural climb. */
import type { TerrainData } from './generate'
import type { newLand } from './fireSinksStudy'
import { touchesLaunch } from './launchCorridor'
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
      if (slope < 2 || slope > 22) continue
      const dx = a / slope,
        dz = b / slope
      const foot = at(x - dx * 24, z - dz * 24),
        crown = at(x + dx * 24, z + dz * 24)
      const gain = h[crown] - h[foot]
      if (gain < 2 || gain > 19 || soil[crown] < 210) continue
      const cliff = soil[foot] < 72
      if (!cliff && soil[foot] < 210) continue
      const room = Math.min(space[k], apron[k], 68)
      const merit = room * 0.13 - Math.abs(gain - (cliff ? 10 : 6)) + draw() * 4
      candidates.push({ x, z, dx, dz, cliff, merit })
    }
  }
  candidates.sort((a, b) => b.merit - a.merit)

  // A pair or a small family stands back from a scarp. Seat the hard
  // tops at grid vertices so a wheel and the material see the same lip.
  function pillars(p: SoilRise) {
    const group = []
    const count = 2 + Math.floor(draw() * 2)
    for (let i = 0; i < count; i++) {
      const q = off(p, 20 + draw() * 7, (i - (count - 1) / 2) * 20 - 10)
      const k = at(q.x, q.z)
      if (soil[k] < 180 || space[k] < 16 || apron[k] < 16 || free[k] < 0.8) continue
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
      })
      caps.push(cap)
    }
  }

  let bluffs = 0,
    terraces = 0
  for (const { x, z, dx, dz, cliff } of candidates) {
    if (cliff ? bluffs >= 7 : terraces >= 9) continue
    if (rises.some((p) => gap({ x, z }, p) < 145)) continue
    const reach = cliff ? 72 : 60
    if (corridors.some((c) => touchesLaunch(c, x, z, reach + 2 * cell, size))) continue
    const span = (cliff ? 42 : 32) + draw() * 16
    // The gentle flank must fit without running into a protected grade.
    let lane = true
    for (let u = -24; u <= 24; u += 8) {
      const q = off({ x, z, dx, dz }, u, span * 0.6)
      const k = at(q.x, q.z)
      if (space[k] < 26 || apron[k] < 26) lane = false
    }
    if (!lane) continue
    const steps = draw() < 0.5 ? 2 : 3
    const rise = cliff ? 9.5 + draw() * 6 : steps * (1.9 + draw() * 0.85)
    const p: SoilRise = { x, z, dx, dz, span, rise, kind: cliff ? 'bluff' : 'terrace' }
    const pitch = 12 + 7 * draw(),
      id = salt + rises.length
    const centre = h[at(x, z)]
    // The long side is the way up. Blend back to the original hillside
    // there, leaving the other flank broken by short heads and gullies.
    bound(p, reach, (k, a, b) => {
      const u = a * dx + b * dz,
        v = b * dx - a * dz
      if (Math.abs(v) >= span || Math.abs(u) >= 48) return
      const clear = ease(4, 20, Math.min(space[k], apron[k]))
      if (!clear) return
      const width = ease(-span, -span * 0.68, v) * ease(span, span * 0.78, v)
      const w = clear * width * ease(48, 26, Math.abs(u)) * ease(reach, reach - 12, length2D(a, b))
      const warp = perlin(v / 33, u / 44, id)
      const t = u + 5 * warp
      let profile = 0
      if (cliff) {
        const phase = (v + 5 * warp) / pitch
        const groove = ease(0.43, 0.05, Math.abs(phase - Math.floor(phase + 0.5)))
        const cut = t - 6 * groove + 3
        profile = (ease(-8, 8, cut) - 0.5) * rise - 1.3 * groove * ease(22, 6, Math.abs(t))
      } else {
        for (let i = 0; i < steps; i++) {
          const lip = t - (i - (steps - 1) / 2) * 16
          profile += (rise / steps) * (ease(-5, 3, lip) - 0.5 + 0.08 * ease(8, 2, Math.abs(lip - 3)))
        }
      }
      // Reserve a through route around the high side. Keep the full
      // tread on the grid, with room for a wheel on either side.
      const flank = ease(0.2 * span, 0.44 * span, v)
      const grade = Math.min(0.26, rise / 46)
      const target = centre + (profile + 0.025 * u + 0.6 * warp) * (1 - flank) + flank * grade * u
      h[k] += (target - h[k]) * w
    })
    rises.push(p)
    if (cliff) {
      bluffs++
      if (caps.length < 7) pillars(p)
    } else terraces++
    if (bluffs === 7 && terraces === 9) break
  }
  const m = resolution - 1
  for (let i = 0; i <= m; i++) {
    h[i * resolution + m] = h[i * resolution]
    h[m * resolution + i] = h[i]
  }
}
