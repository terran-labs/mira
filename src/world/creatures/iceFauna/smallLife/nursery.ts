/** A sheltered patch in the first usable opening from the materialization point. */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../../shared/wrap'
import { localHabitatSuitability, resolveBiomeContext } from '../../../biomeCanon'
import type { FloePlan } from '../../../terrain/floes/plan'
import type { TerrainData } from '../../../terrain/generate'
import { leadEdgeAt, shelfDrop, type LeadPlan } from '../../../terrain/seaLeads'
import { worldSeaKind } from '../../../terrain/settings'
import { inlandBodyClaims, waterBodiesForData, waterPropertiesAt } from '../../../water/waterProperties'
import { SEA_BODY } from '../../../water/localSurface'
import type { NarwhalPod } from '../narwhals'

export interface Point { x: number; z: number }
export interface Nursery extends Point {
  size: number
  sea: number
  radius: number
  depth: number
  seed: number
}

export const ANGELS = 10
export const CLUSTERS = 2
export const COD = 30
export const ROOM = 7
export const MARGIN = .36

/** Whether a slab that stays where it is lies over any of this water, its swell and its rim included. */
function underHeld(x: number, z: number, radius: number, floes?: FloePlan) {
  if (floes?.held) for (let i = 0; i < floes.count; i++) {
    if (floes.held[i] && wrapDistance(x,z,floes.homeX[i],floes.homeZ[i],floes.size) < radius+floes.radius[i]+4) return true
  }
  return false
}

/** Check both possible banks of the narwhals' run and the outer track of the beluga family. */
function outsideLanes(x: number, z: number, size: number, radius: number, pod: NarwhalPod | null, beluga?: Point | null) {
  if (beluga && wrapDistance(x,z,beluga.x,beluga.z,size) < radius + 26) return false
  if (!pod) return true
  for (let i = 0; i < pod.line.length; i += 2) {
    const a = pod.line[i], b = pod.line[i+1]
    const d = wrapDistance(a,b,x,z,size)
    if (d < radius + 17) return false
    for (const bank of pod.shores) {
      if (d < radius + 17 + wrapDistance(a,b,bank[i],bank[i+1],size)) return false
    }
  }
  return true
}

/** The same vertex heights as iceTopGrid. Include every grid triangle touching the disc,
 * even at the wrap. The shallowest corner bounds the entire interpolated floor. */
function waterRoom(data: TerrainData, leads: LeadPlan, x: number, z: number, radius: number) {
  const { cell, resolution, heights, size } = data
  const n = resolution - 1
  const gx = (x + size/2)/cell, gz = (z + size/2)/cell
  let depth = Infinity
  for (let j = Math.floor(gz-radius/cell); j <= Math.ceil(gz+radius/cell); j++) {
    for (let i = Math.floor(gx-radius/cell); i <= Math.ceil(gx+radius/cell); i++) {
      const dx = Math.max(0, Math.abs(i-gx)-1)*cell, dz = Math.max(0, Math.abs(j-gz)-1)*cell
      if (dx*dx + dz*dz > radius*radius) continue
      const u = (i%n+n)%n, v = (j%n+n)%n
      const edge = leadEdgeAt(leads, u*cell-size/2, v*cell-size/2)
      depth = Math.min(depth, leads.sea-heights[v*resolution+u], shelfDrop(edge+cell,leads.shelf))
      if (depth < 1.15) return 0
    }
  }
  return depth
}

/** `floes`: the slabs. Those adrift pass over; one that is held would stay (terrain/floes/plan.ts HELD). */
export function planNursery(data: TerrainData, leads: LeadPlan | null, arrival: Point | undefined,
  pod: NarwhalPod | null, beluga?: Point | null, floes?: FloePlan): Nursery | null {
  if (!leads?.count) return null
  const { size, seed } = data, { caps, sea } = leads
  const ctx = resolveBiomeContext({ settings:data.settings, layout:data.layout, sea,
    seaFrozen:true, hasOpenLeads:true, seaKind:worldSeaKind.value })
  if (!ctx.hasSolidSeaIce || ctx.recipeId !== 'ice' || ctx.freshwater) return null
  const water = waterBodiesForData(data,sea)
  const start = arrival ?? data.layout.spawns[0] ?? {x:0,z:0}
  const sites: (Point & { distance: number })[] = []
  for (let i = 0; i < caps.length; i += 5) {
    const a = caps[i], b = caps[i+1], vx = caps[i+2]-a, vz = caps[i+3]-b
    const dx = wrapDelta(a,start.x,size), dz = wrapDelta(b,start.z,size)
    const t = Math.max(0,Math.min(1,(dx*vx+dz*vz)/(vx*vx+vz*vz || 1)))
    const length = Math.hypot(vx,vz)
    const reach = Math.max(0,caps[i+4] - ROOM - leads.shelf - 2*data.cell)
    function add(x: number, z: number) {
      sites.push({ x:wrapCoord(x,size), z:wrapCoord(z,size), distance:wrapDistance(x,z,start.x,start.z,size) })
    }
    // Also try the ends. A whale lane may pass through the closest point.
    for (const k of length ? [t,0,.5,1] : [0]) {
      const x = a + k*vx, z = b + k*vz
      add(x,z)
      if (reach > 0) {
        const ux = dx-k*vx, uz = dz-k*vz, d = Math.hypot(ux,uz) || 1
        for (const s of [-1,1]) {
          add(x+s*reach*ux/d,z+s*reach*uz/d)
          add(x+s*reach*uz/d,z-s*reach*ux/d)
        }
      }
    }
  }
  sites.sort((a,b) => a.distance-b.distance)
  // A narrow lead gets a shorter circuit and a shallower shoal.
  for (const [radius, least] of [[ROOM,2.8],[5,2],[3,1.4],[1.8,1.15]]) {
    for (const {x,z} of sites) {
      if (!outsideLanes(x,z,size,radius+MARGIN,pod,beluga) || underHeld(x,z,radius+MARGIN,floes)) continue
      const depth = waterRoom(data,leads,x,z,radius+MARGIN)
      if (depth < least || inlandBodyClaims(water,x,z,sea,radius+MARGIN)) continue
      const body = waterPropertiesAt(water,x,z,{body:SEA_BODY,level:sea,depth})
      if (body?.class !== 'ocean' || body.temperature !== 'cold' || body.salinityProxy < 1) continue
      if (!localHabitatSuitability(ctx,'fauna:glacial-ice',{ bodyClass:'ice-lead', phase:'liquid',
        temperature:body.temperature, salinity:body.salinityProxy, depth }).suitable) continue
      return { x,z,size,seed,sea,depth,radius }
    }
  }
  return null
}
