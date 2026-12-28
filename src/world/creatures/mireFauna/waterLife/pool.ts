import { Vector3 } from 'three/webgpu'
import { CREATURE_PLANS, CREATURE_PLAN_SHAPES } from '../../../../../shared/creatureEvents'
import { worldLavaAltitude } from '../../../../../shared/params'
import { wrapCoord, wrapDistance } from '../../../../../shared/wrap'
import type { SliceStep } from '../../../../core/sliced'
import { hash2 } from '../../../terrain/noise'
import { materializationPointOf } from '../../../terrain/spawn'
import { livesAtSteps, type HomeRecipe } from '../../home'
import { shorePlaces } from '../../meet'
import type { WorldFaunaContext } from '../../worldFauna'
import { mireHomeSteps } from '../bank'

export interface Pool {
  x: number; z: number; water: number; size: number
  dx: number; dz: number; phase: number
  floor: number; foot: number
}
type LilyPool = Pool & { slot: number }
export const SCHOOL = 2.92
export const RANGE = 32

export function padStands(p: Pool, ctx: WorldFaunaContext) {
  const plants = ctx.grove?.plants
  return (!plants || plants.some(q => q.floating && q.x === p.x && q.z === p.z)) &&
    ctx.clear?.(p.x,p.z,1.14) !== false && ctx.clear?.(p.x+p.dx*SCHOOL,p.z+p.dz*SCHOOL,1.19) !== false
}

export const LILY_HOME: HomeRecipe<LilyPool[]> = {
  family: 'mire-water-life',
  plan: lilyPools,
  stands: (pools, untouched, ctx) => pools.every(p => padStands(p,ctx) && untouched(p.x,p.z,5)),
}

/** Seek open water beside an actual pad. The unoccupied side faces the
 * fish. Keep a dive lane below each group and a bank within visiting distance. */
export function* lilyPools(ctx: WorldFaunaContext): Generator<SliceStep, LilyPool[]> {
  const { sampler, data: { size, seed } } = ctx
  const { pads, free } = yield* mireHomeSteps(ctx)
  const start = materializationPointOf(sampler), water = worldLavaAltitude.value
  const fromStart = (p: { x: number; z: number }) => wrapDistance(p.x,p.z,start.x,start.z,size)
  const places = CREATURE_PLAN_SHAPES[CREATURE_PLANS.mireWater].length
  const pools: (Pool | undefined)[] = Array(places).fill(undefined)
  const ordered = pads.slice().sort((a,b) => fromStart(a) - fromStart(b))
  const depth = (x: number, z: number) => water - sampler.heightAt(x,z)

  function poolAt(x: number, z: number, dx: number, dz: number, phase: number, least: number) {
    const fx = wrapCoord(x+dx*SCHOOL,size), fz = wrapCoord(z+dz*SCHOOL,size)
    if (depth(fx,fz) < least || !free(fx,fz,1.19)) return
    let floor = -Infinity
    for (let k=-2; k<=8; k++) for (let l=-2; l<=2; l++) {
      const u = x+.48*(k*dx-l*dz), v = z+.48*(k*dz+l*dx)
      floor = Math.max(floor,sampler.heightAt(u,v))
    }
    if (water-floor < least) return
    const foot = sampler.heightAt(x+1.46*dx+1.18*dz,z+1.46*dz-1.18*dx)
    return {x,z,dx,dz,size,phase,water,floor,foot}
  }

  // The room addresses a visit by pool number. Reserve every surviving
  // pad in its original slot before giving away a displaced family's place.
  if (ctx.data.made) {
    const original = yield* livesAtSteps(ctx,{...LILY_HOME, stands: () => true})
    for (const p of original ?? []) {
      if (!padStands(p,ctx) || !pads.some(q => q.x === p.x && q.z === p.z)) continue
      pools[p.slot] = poolAt(p.x,p.z,p.dx,p.dz,p.phase,1.05)
    }
  }
  const filled = () => pools.flatMap((pool,slot) => pool ? [{...pool,slot}] : [])
  let slot = pools.indexOf(undefined)
  if (slot < 0) return filled()

  // The visitor needs a whole dry vehicle footprint, not just one bit
  // of bank above the water. Use the link's own rings and slope checks.
  const up = new Vector3()
  const ground = {
    size, clear: free, lavaAt: () => false, liquidHeightAt: () => water,
    heightAt: (x: number,z: number) => sampler.heightAt(x,z),
    upAt: (x: number,z: number) => sampler.normalAt(x,z,up).y,
  }
  let fallback: Pool | undefined

  // Prefer deeper pads with a dry approach, then allow sheltered shallows.
  for (const deep of [true,false]) {
    const least = deep ? 2.25 : 1.05
    for (let i=0; i<ordered.length; i++) {
      if (i % 8 === 0) yield
      const { x, z, scale } = ordered[i]
      if (scale < .68 || depth(x,z) < least || ctx.clear?.(x,z,1.14) === false ||
          pools.some(p => p && wrapDistance(x,z,p.x,p.z,size) < 2*RANGE+10)) continue
      const phase = hash2(i,24,seed) % 24
      let bank: boolean | undefined
      for (let j=0; j<12; j++) {
        const a = phase + j*Math.PI/6, dx = Math.cos(a), dz = Math.sin(a)
        const pool = poolAt(x,z,dx,dz,phase,least)
        if (!pool) continue
        if (slot === 0) {
          const fx = wrapCoord(x+dx*SCHOOL,size), fz = wrapCoord(z+dz*SCHOOL,size)
          fallback ??= pool
          bank ??= (yield* shorePlaces(pool,ground,true,true)).length > 0
          if (!bank) break
          if (!(yield* shorePlaces({x:fx,z:fz,water},ground,true,true)).length) continue
        }
        pools[slot] = pool
        slot = pools.indexOf(undefined)
        if (slot < 0) return filled()
        break
      }
    }
  }
  // A sealed or flooded bank still has its animals, even without a link.
  pools[0] ??= fallback
  return filled()
}
