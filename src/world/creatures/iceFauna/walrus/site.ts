import { wrapCoord, wrapDelta, wrapDistance } from '../../../../../shared/wrap'
import type { SliceStep } from '../../../../core/sliced'
import { onTongueWay, type FloePlan } from '../../../terrain/floes/plan'
import { currentSeaLeads, seaLeadWalls } from '../../../terrain/seaIce'
import { leadEdgeAt, RAGGED_AMP, shelfSampler, WALL_TILE, type WallTile } from '../../../terrain/seaLeads'
import type { HomeRecipe } from '../../home'
import type { WorldFaunaContext } from '../../worldFauna'
import { apart, BELUGA_RADIUS, type BelugaHome } from '../belugas'
import type { LeadCrossing } from '../leadPenguins'
import type { NarwhalPod } from '../narwhals'
import type { IcePlan, IceRoute } from '../plan'

// Position on the snowy top and tangent across the two tusk tips, in bank coordinates.
interface Purchase {
  u: number
  y: number
  du: number
  dy: number
}

export interface HaulOut {
  purchase?: Partial<Record<number, Purchase>>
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
export const WALRUS_ROOM = 17 + MARGIN
export const LANE = 3.65
export type Bank = Omit<HaulOut, 'purchase' | 'floor'>
export function bankPoint(h: Bank, u: number, v: number) {
  return { x: wrapCoord(h.x + u * h.nx - v * h.nz, h.size), z: wrapCoord(h.z + u * h.nz + v * h.nx, h.size) }
}

// The shelf used by tyres runs under the water. The visible snow lip sits
// on a separate strip of triangles. Read that strip once at the chosen bank.
function purchase(h: HaulOut, walls: readonly WallTile[], lane: number): Purchase | undefined {
  let hit: Purchase | undefined
  for (const tile of walls) {
    if (wrapDistance(h.x, h.z, tile.cx, tile.cz, h.size) > WALL_TILE) continue
    const a = tile.positions
    // Each end has three vertices, from snow to crest to submerged foot.
    // Set the tusks just behind the crest, on the upper face.
    const top = (j: number) => a[j + 3] + 0.12 * (a[j] - a[j + 3])
    for (let j = 0; j < a.length; j += 18) {
      const x = wrapDelta(h.x, top(j), h.size), z = wrapDelta(h.z, top(j + 2), h.size)
      const dx = top(j + 9) - top(j), dz = top(j + 11) - top(j + 2)
      const dv = dz * h.nx - dx * h.nz
      if (Math.abs(dv) < 1e-6) continue
      const f = (lane - (z * h.nx - x * h.nz)) / dv
      if (f < 0 || f > 1) continue
      const u = (x + f * dx) * h.nx + (z + f * dz) * h.nz
      if (Math.abs(u) > 2 || (hit && u >= hit.u)) continue
      const dy = top(j + 10) - top(j + 1)
      hit = { u, y: top(j + 1) + f * dy - h.sea, du: (dx * h.nx + dz * h.nz) / dv, dy: dy / dv }
    }
  }
  return hit
}

function clearOfRoutes(world: WorldFaunaContext, plan: IcePlan, crossings: LeadCrossing[], x: number, z: number) {
  // The cast folds the bears' and Yetis' entire home discs into clear.
  if (world.clear?.(x, z, WALRUS_ROOM) === false) return false
  const near = (a: number, b: number, r: number) => wrapDistance(a, b, x, z, world.data.size) < WALRUS_ROOM + r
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
function usable(h: Bank, { sampler, leads }: WorldFaunaContext, top: (x: number, z: number) => number) {
  if (!leads || leads.sea !== h.sea) return false
  // The shelf is cut on the terrain grid. A raised bed can break through it.
  sampler.note(h.x, h.z, WALRUS_ROOM)
  for (const u of [2, 4, 6, 8, 10])
    for (let v = -7; v <= 7; v += 1) {
      const { x, z } = bankPoint(h, u, v)
      if (leadEdgeAt(leads, x, z) < 0.15 || sampler.heightAt(x, z) > h.sea + 0.025 || top(x, z) < h.sea - 0.025)
        return false
    }
  for (const lane of [-LANE, LANE])
    for (const side of [-3, -1, 0, 1, 2.5]) {
      let last = 0
      for (let u = 1; u >= -15; u--) {
        const { x, z } = bankPoint(h, u, lane + side)
        const y = Math.max(top(x, z), sampler.heightAt(x, z)) - h.sea
        if (y > last + 0.17 || (u <= -9 && y > -1.15) || (u <= -5 && y > -0.28)) return false
        last = y
      }
    }
  return true
}

// The other ice animals have already chosen their routes. Check their current
// reservations both on a new search and before keeping the original bank.
export function walrusRecipe(
  plan: IcePlan,
  crossings: LeadCrossing[],
  pod: NarwhalPod | null,
  floes: FloePlan | undefined,
  whales: BelugaHome | null,
): HomeRecipe<Bank[]> & { fits: (bank: Bank, ctx: WorldFaunaContext) => boolean } {
  const free = (ctx: WorldFaunaContext, x: number, z: number) => {
    const { size } = ctx.data
    if (floes && onTongueWay(floes, x, z, WALRUS_ROOM)) return false
    if (whales && wrapDistance(x, z, whales.x, whales.z, size) < WALRUS_ROOM + Math.max(BELUGA_RADIUS, whales.advance) + 4) return false
    return apart(x, z, size, pod, floes, WALRUS_ROOM) && clearOfRoutes(ctx, plan, crossings, x, z)
  }
  // A stroke under thick ice may change the bed without touching either lane.
  const fits = (h: Bank, ctx: WorldFaunaContext) =>
    !!ctx.leads?.count && free(ctx, h.x, h.z) && usable(h, ctx, shelfSampler(ctx.data, ctx.leads))
  return {
    family: 'walrus',
    plan: walrusSiteSteps,
    stands: (banks, _untouched, ctx) => banks.some(bank => fits(bank, ctx)),
    fits,
  }
}

// The order depends only on the original shelf. The other ice families can veto a bank,
// but their current routes must not change the order for a player joining after a stroke.
function* walrusSiteSteps(ctx: WorldFaunaContext): Generator<SliceStep, Bank[]> {
  const { data, leads } = ctx, banks: Bank[] = []
  if (!leads?.count) return banks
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
      const bank = { x, z, nx, nz, size, sea, phase: (data.seed >>> 0) % 270 }
      yield
      if (!usable(bank, ctx, top)) continue
      banks.push(bank)
      // A short list bounds the work when the whole occupied bank is buried.
      if (banks.length >= 12 && wrapDistance(x, z, banks[0].x, banks[0].z, size) > WALRUS_ROOM * 2) return banks
    }
  }
  return banks
}

// Only the location is kept. The floor and the tusks' purchase belong to
// the shelf as it stands after the stroke, even if the bank stayed put.
export function haulOut(ctx: WorldFaunaContext, bank: Bank): HaulOut {
  const leads = ctx.leads!
  const top = shelfSampler(ctx.data, leads)
  const h: HaulOut = { ...bank, purchase: undefined, floor: (x, z) => top(x, z) - bank.sea }
  ctx.sampler.note(h.x, h.z, WALRUS_ROOM)
  if (currentSeaLeads() === leads) {
    const walls = seaLeadWalls()
    h.purchase = { 0: purchase(h, walls, -LANE), 2: purchase(h, walls, LANE), 3: purchase(h, walls, LANE + 1.216) }
  }
  return h
}
