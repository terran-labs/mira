/**
 * Sierra residents as clients of the ground animal system (`world/creatures`). Lengths are
 * metres at unit scale in the body frame: +X forward, +Y up from the ground, +Z right. Legs
 * are listed fore right, fore left, hind right, hind left.
 */
import { planCreatures, type CreaturePlan, type GroupSpec, type SpeciesSpec } from '../plan'
import type { CreatureGround } from '../pose'
import { sierraBasinFrame, type SierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { defaultTerrainSettings } from '../../terrain/settings'
import type { TerrainData } from '../../terrain/generate'
import type { HeightSampler } from '../../terrain/sampler'
import { freshwaterLakesOf } from '../../terrain/forestLayout'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'

/**
 * What the fauna reads from the basin frame (sierraBasinFrame.ts) or a multi-lake world's
 * primary pad-side lake (`multiLakeFaunaFrame`). Every home below is a frame-local point,
 * sent through `toWorld`; at revision 0 the frame is the identity, so every saved world keeps
 * its animals exactly where they were.
 */
export type FaunaFrame = Pick<SierraBasinFrame, 'origin' | 'toWorld' | 'toLocal' | 'dirToWorld' | 'pad' | 'inlet' | 'lake'> & {
  /** Settled water surface elevation (m) for this frame's lake (0 on rev 0-1 basin frames). */
  readonly waterY?: number
}

let identity: FaunaFrame | undefined
/** The revision 0 frame: local is world. Built once, by the frame module itself. */
export function identityFaunaFrame(): FaunaFrame {
  return identity ??= sierraBasinFrame({ seed: 0, settings: { ...defaultTerrainSettings(), alpineRevision: 0 }, size: 2048 })
}

/**
 * Build a surface-relative `FaunaFrame` anchored to the primary pad-side freshwater lake on
 * multi-lake worlds (Alpine rev >= 2), so deer, small shore residents, beaver, otters, pond
 * turtles, and the diving loon inhabit the real elevated lake shore beside the arrival pad.
 */
export function multiLakeFaunaFrame(data: TerrainData, sampler: HeightSampler): FaunaFrame {
  const lakes = freshwaterLakesOf(data)
  const primary = lakes.find(l => l.primary) ?? lakes[0]
  if (!primary) return sierraBasinFrame(data)
  const size = data.size
  const sp = data.layout.spawns[0] ?? { x: 0, z: 0, dirX: 0, dirZ: 1 }
  const dx = wrapDelta(sp.x, primary.x, size)
  const dz = wrapDelta(sp.z, primary.z, size)
  const dist = Math.hypot(dx, dz) || 1
  const ux = dx / dist, uz = dz / dist // unit vector from pad into primary lake (local -z)
  const rx = -uz, rz = ux              // right-hand tangent along the shore (local +x)
  const lakeX = sp.x + dx
  const lakeZ = sp.z + dz

  // Walk from the pad toward the lake center to find the exact dry shoreline crossing.
  let shoreDist = Math.max(30, dist - primary.radius * 0.72)
  for (let d = 28; d < dist; d += 2) {
    if (sampler.heightAt(sp.x + ux * d, sp.z + uz * d) < primary.elevation) {
      shoreDist = Math.max(28, d - 2)
      break
    }
  }
  const shoreX = sp.x + ux * shoreDist
  const shoreZ = sp.z + uz * shoreDist
  // Local origin sits ~10 m inland from the waterline (between pad and shore) so local z = -10
  // is the water's edge, local z > -10 is dry meadow, and local z < -10 is open lake water.
  const originDist = Math.max(26, shoreDist - 10)
  const originX = wrapCoord(sp.x + ux * originDist, size)
  const originZ = wrapCoord(sp.z + uz * originDist, size)
  // Express lake centre & inlet continuously relative to wrapped origin.
  const lakeRelX = originX + wrapDelta(originX, lakeX, size)
  const lakeRelZ = originZ + wrapDelta(originZ, lakeZ, size)
  const shoreRelX = originX + wrapDelta(originX, shoreX, size)
  const shoreRelZ = originZ + wrapDelta(originZ, shoreZ, size)

  return {
    origin: { x: originX, z: originZ },
    waterY: primary.elevation,
    toWorld: (p) => ({ x: originX + rx * p.x - ux * p.z, z: originZ + rz * p.x - uz * p.z }),
    dirToWorld: (d) => ({ x: rx * d.x - ux * d.z, z: rz * d.x - uz * d.z }),
    toLocal: (w) => {
      const vx = wrapDelta(originX, w.x, size)
      const vz = wrapDelta(originZ, w.z, size)
      return { x: vx * rx + vz * rz, z: -(vx * ux + vz * uz) }
    },
    pad: { x: sp.x, z: sp.z, dirX: sp.dirX, dirZ: sp.dirZ, radius: 26, keepOut: 26 },
    inlet: { x: shoreRelX + ux * 8, z: shoreRelZ + uz * 8, flowX: ux, flowZ: uz },
    lake: { centre: { x: lakeRelX, z: lakeRelZ }, outline: [], radius: primary.radius },
  }
}

/** A group's home: its frame-local centre carried into the world, radius unchanged. */
export function homeIn(frame: FaunaFrame, spec: GroupSpec): GroupSpec {
  return { ...spec, home: { ...frame.toWorld(spec.home), radius: spec.home.radius } }
}

// The shoulder pivot sits inside the chest and the hip inside the haunch, so the long bones
// fold in a Z as a deer's do and a stride never straightens them.
const fore = { hipX: .36, hipY: .84, upper: .27, lower: .32, cannon: .26, ankle: .06, footX: .35, fore: true }
const hind = { hipX: -.37, hipY: .86, upper: .27, lower: .31, cannon: .30, ankle: .06, footX: -.396, fore: false }

export const MULE_DEER: SpeciesSpec = {
  legs: [
    { ...fore, hipZ: .08, footZ: .119 }, { ...fore, hipZ: -.08, footZ: -.119 },
    { ...hind, hipZ: .085, footZ: .128 }, { ...hind, hipZ: -.085, footZ: -.128 },
  ],
  radius: .72,
  // Lateral sequence walk: left hind, left fore, right hind, right fore.
  walk: { phases: [.75, .25, .5, 0], duty: .64, stride: .78, speed: .95, lift: .09, bob: .006, bobRate: 2, rock: 0 },
  // Trot: diagonal pairs together.
  fast: { phases: [0, .5, .5, 0], duty: .46, stride: 1.22, speed: 2.2, lift: .13, bob: .018, bobRate: 2, rock: 0 },
  turnRadius: 1.1,
  hurryOver: 14,
  // A quarter of its walk: far enough to read as a step, near enough that the leg still reaches.
  shore: .195,
}

/**
 * The arrival pad and its apron, kept clear of animals (SIERRA_PAD in sierraForest.ts), at
 * revision 0. Animals keep further off than plants do: the frame's own keepOut is the plants'.
 */
export const SIERRA_PAD_KEEP_OUT = { x: 0, z: 24, radius: 26 }

/** The pad keep-out in a frame: the frame's pad, and the wider of its keep-out and the animals'. */
export function padKeepOut(frame: FaunaFrame): { x: number; z: number; radius: number } {
  return { x: frame.pad.x, z: frame.pad.z, radius: Math.max(frame.pad.keepOut, SIERRA_PAD_KEEP_OUT.radius) }
}

/**
 * The deer family's plan on a world: the one herd, at its home in the frame (the shore of the
 * lake beside the pad), kept off the pad and out of whatever `clear` refuses. The game's own
 * call, kept here so that a test of the herd plans it where the game does: the link's test once
 * planned it at the world's origin, on a mountainside, and judged the link by ground no deer
 * stands on (#1065, 24 December 2026).
 */
export function planDeerFamily(seed: number, frame: FaunaFrame, ground: CreatureGround, water: number,
  clear?: (x: number, z: number, radius: number) => boolean, wrapSize = 0): CreaturePlan {
  const pad = padKeepOut(frame), wraps = wrapSize > 0 && Number.isFinite(wrapSize)
  const off = (from: number, to: number) => wraps ? wrapDelta(from, to, wrapSize) : to - from
  return planCreatures({
    seed, ground, water,
    clear: (x, z, r) => Math.hypot(off(x, pad.x), off(z, pad.z)) > pad.radius + r && (clear?.(x, z, r) ?? true),
  }, [homeIn(frame, SIERRA_DEER_FAMILY)])
}

/** The deer family. `home` is frame-local (and the world at revision 0): see `homeIn`. */
export const SIERRA_DEER_FAMILY = {
  id: 1,
  home: { x: 18, z: -6, radius: 44 },
  // The doe leads. Her fawn sets off a moment late and trots to keep up; the buck follows.
  members: [
    { species: MULE_DEER, scale: .91, lag: 0, side: 0 },
    { species: MULE_DEER, scale: .57, lag: 1.6, side: .95 },
    { species: MULE_DEER, scale: 1.01, lag: 3.6, side: 2.1 },
  ],
  stops: 5,
  drinks: true,
  // At a tight grazing stop the buck may be standing in the fawn's way.
  flexibleLag: true,
  shallows: .91,
  linger: [16, 32],
  cell: .5,
  reach: 22,
  maxSlope: .36,
  canopy: 5,
} satisfies GroupSpec
