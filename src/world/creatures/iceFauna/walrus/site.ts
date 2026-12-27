import { wrapCoord, wrapDistance } from '../../../../../shared/wrap'
import type { SliceStep } from '../../../../core/sliced'
import type { FloePlan } from '../../../terrain/floes/plan'
import type { TerrainData } from '../../../terrain/generate'
import { leadEdgeAt, RAGGED_AMP, shelfSampler } from '../../../terrain/seaLeads'
import { apart, BELUGA_RADIUS, type BelugaHome } from '../belugas'
import type { LeadCrossing } from '../leadPenguins'
import type { NarwhalPod } from '../narwhals'
import type { IcePlan, IceRoute, IceWorld } from '../plan'

export interface HaulOut {
  x: number
  z: number
  nx: number
  nz: number
  sea: number
  size: number
  phase: number
  // Relative to the water, in the same triangles the tyres rest on.
  floor: (x: number, z: number) => number
}

export const MARGIN = 8
// Includes the turn in the water, the paddles, and the calf's wider return.
const reserve = 17 + MARGIN
export const LANE = 3.65
export function bankPoint(h: HaulOut, u: number, v: number) {
  return { x: wrapCoord(h.x + u * h.nx - v * h.nz, h.size), z: wrapCoord(h.z + u * h.nz + v * h.nx, h.size) }
}

function clearOfRoutes(world: IceWorld, plan: IcePlan, crossings: LeadCrossing[], x: number, z: number) {
  // The cast folds the bears' and Yetis' entire home discs into clear.
  if (world.clear?.(x, z, reserve) === false) return false
  const near = (a: number, b: number, r: number) => wrapDistance(a, b, x, z, world.size) < reserve + r
  function touches({ pts }: IceRoute) {
    for (let j = 0; j < pts.length; j += 3) if (near(pts[j], pts[j + 2], 12)) return true
    return false
  }
  for (const f of plan.files) if (touches(f.up) || touches(f.slide) || touches(f.back)) return false
  for (const fox of plan.foxes) if (touches(fox.route)) return false
  for (const s of plan.seals) if (near(...s.a, 12) || near(...s.b, 12)) return false
  for (const c of crossings) if (near(c.mx, c.mz, c.r + 23)) return false
  return true
}

// Both lanes have to carry the full belly from deep water across the
// shallow shelf to a level turning space. Don't approximate the collider
// with the painted waterline. It starts a cell further into the lead.
function usable(h: HaulOut, world: IceWorld) {
  for (const u of [2, 4, 6, 8, 10])
    for (let v = -7; v <= 7; v += 1) {
      const { x, z } = bankPoint(h, u, v)
      if (leadEdgeAt(world.leads!, x, z) < 0.15 || Math.abs(world.ground(x, z) - h.sea) > 0.025 || h.floor(x, z) < -0.025)
        return false
    }
  for (const lane of [-LANE, LANE])
    for (const side of [-3, -1, 0, 1, 2.5]) {
      let last = 0
      for (let u = 1; u >= -15; u--) {
        const { x, z } = bankPoint(h, u, lane + side)
        const y = h.floor(x, z)
        if (y > last + 0.17 || (u <= -9 && y > -1.15) || (u <= -5 && y > -0.28)) return false
        last = y
      }
    }
  return true
}

export function* walrusSiteSteps(
  data: TerrainData,
  world: IceWorld,
  plan: IcePlan,
  crossings: LeadCrossing[],
  pod: NarwhalPod | null,
  floes: FloePlan | undefined,
  whales: BelugaHome | null,
): Generator<SliceStep, HaulOut | null> {
  const leads = world.leads
  if (!leads?.count || !Number.isFinite(world.ice)) return null
  const { size, sea, caps } = leads,
    top = shelfSampler(data, leads)
  const pad = RAGGED_AMP * leads.ragged + 1
  for (let i = 0; i < caps.length; i += 5) {
    const r = caps[i + 4]
    if (r < 12) continue
    for (let j = 0; j < 48; j++) {
      if (j % 4 === 0) yield
      const a = (j * Math.PI) / 24,
        nx = Math.cos(a),
        nz = Math.sin(a)
      const end = (caps[i + 2] - caps[i]) * nx + (caps[i + 3] - caps[i + 1]) * nz > 0 ? i + 2 : i
      const bx = caps[end] + r * nx,
        bz = caps[end + 1] + r * nz
      const ice = (t: number) => leadEdgeAt(leads, bx + nx * t, bz + nz * t) >= 0
      let lo = -pad,
        hi = pad
      if (!ice(hi) || ice(lo)) continue
      for (let k = 0; k < 7; k++) {
        const mid = (hi + lo) / 2
        if (ice(mid)) hi = mid
        else lo = mid
      }
      const x = wrapCoord(bx + nx * hi, size),
        z = wrapCoord(bz + nz * hi, size)
      if (whales && wrapDistance(x, z, whales.x, whales.z, size) < reserve + Math.max(BELUGA_RADIUS, whales.advance) + 4) continue
      if (!apart(x, z, size, pod, floes, reserve) || !clearOfRoutes(world, plan, crossings, x, z)) continue
      const h: HaulOut = { x, z, nx, nz, size, sea, phase: (data.seed >>> 0) % 270, floor: (px, pz) => top(px, pz) - sea }
      yield
      if (usable(h, world)) return h
    }
  }
  return null
}
