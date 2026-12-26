import { type SliceStep } from '../../../core/sliced'
import { wrapDelta } from '../../../../shared/wrap'
import { planCreatureSteps, type CreatureGroup, type CreatureWorld, type GroupSpec } from '../plan'
import type { ResolvedFreshwaterHabitat } from './lakeHabitat'

type Clear = NonNullable<CreatureWorld['clear']>

/**
 * The beavers have different clocks from their neighbours. Reserve the
 * neighbours' whole rounds when choosing ground, including the turns and
 * the stops. Neither animal then has to dodge somebody on a planted step.
 */
export function* beaverSteps(world: CreatureWorld, spec: GroupSpec, free: Clear) {
  const clear: Clear = (x, z, r) => free(x, z, r) && (world.clear?.(x, z, r) ?? true)
  // In a narrow cove the usual patch can be entirely spoken for. Search
  // the adjacent patches in their own planning steps before standing still.
  const { x, z, radius } = spec.home
  let resting: CreatureGroup | undefined
  const patches = [[0,0], [-1,0], [1,0], [0,-1], [0,1], [-1,1], [1,1], [-1,-1], [1,-1]]
  // On narrow banks the deer can occupy the entire first strip.
  if (!spec.swim) for (let i = -2; i <= 2; i++) {
    patches.push([i,-2], [i,2])
    if (Math.abs(i) < 2) patches.push([-2,i], [2,i])
  }
  for (const [a, b] of patches) {
    const home = { x: x + radius*a, z: z + radius*b, radius }
    const { groups: [group] } = yield* planCreatureSteps({ ...world, clear }, [{ ...spec, home }])
    if (group.members[0].legs.length) return { group, home }
    const m = group.members[0]
    if (!resting && clear(m.x, m.z, m.spec.species.radius) &&
        (spec.swim ? world.ground(m.x,m.z) < world.water - spec.swim : world.ground(m.x,m.z) > world.water + .06)) resting = group
  }
  // No walkable grid anywhere: retain the original planner's solitary
  // fallback only if there was not even a suitable place to stand.
  const group = resting ?? (yield* planCreatureSteps(world, [spec])).groups[0]
  return { group, home: { x: group.members[0].x, z: group.members[0].z, radius } }
}

/** Rasterise only the parts of the deer paths close to the beaver's
 * bank. One bit of ground per half metre, discarded after this plan. */
export function* besideDeer(herd: CreatureGroup, { home }: GroupSpec, size: number): Generator<SliceStep, Clear> {
  const half = Math.ceil(2 * (3 * home.radius + 1)), side = half * 2 + 1
  const taken = new Uint8Array(side * side)
  const local = (a: number, b: number) => half + 2 * (size > 0 ? wrapDelta(a, b, size) : b - a)
  for (const m of herd.members) {
    // A lowered muzzle reaches well past the shoulder. Include the
    // beaver's tail, half a diagonal and a half step between samples.
    const room = 2 * (1.15 * m.spec.scale + .7 + .36 + .18)
    function reserve(x: number, z: number) {
      const u = local(home.x, x), v = local(home.z, z)
      if (u < -room || v < -room || u > side + room || v > side + room) return
      for (let j = Math.max(0, Math.ceil(v-room)); j < side && j <= v+room; j++)
        for (let i = Math.max(0, Math.ceil(u-room)); i < side && i <= u+room; i++)
          if ((u-i)**2 + (v-j)**2 <= room*room) taken[j*side+i] = 1
    }
    if (!m.legs.length) reserve(m.x, m.z)
    for (const { path } of m.legs) {
      const step = Math.max(1, Math.floor(.36 / path.ds))
      for (let i = 0; i < path.n; i += step) reserve(path.x[i], path.z[i])
      reserve(path.x[path.n-1], path.z[path.n-1])
    }
    yield
  }
  return (x, z) => !taken[Math.round(local(home.z, z))*side + Math.round(local(home.x, x))]
}

/** Both otters trace the same figure eight with different phases. Its
 * largest half spans along and across the log are 5.2 and 1.55 metres. */
export function besideOtters({ otterHome: home, sunkenLogs: [log] }: ResolvedFreshwaterHabitat, size: number): Clear {
  if (!home) return () => true
  const cx = log ? (log.start.x + log.end.x) / 2 : home.x
  const cz = log ? (log.start.z + log.end.z) / 2 : home.z
  const dx = log ? log.end.x - log.start.x : 1, dz = log ? log.end.z - log.start.z : 0
  const length = Math.sqrt(dx*dx + dz*dz)
  const ax = length > .2 ? dx/length : 1, az = length > .2 ? dz/length : 0
  return (x, z, r) => {
    const u = size > 0 ? wrapDelta(cx, x, size) : x - cx
    const v = size > 0 ? wrapDelta(cz, z, size) : z - cz
    const room = 1.6 + r
    return Math.abs(u*ax + v*az) > 5.2 + room || Math.abs(v*ax - u*az) > 1.55 + room
  }
}
