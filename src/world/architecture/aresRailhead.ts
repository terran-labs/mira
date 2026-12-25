/**
 * Ares Railhead (#542): the featured space base of Mars.
 *
 * One straight causeway climbs out of the dust to a small railed lookout on tall legs. Hoops of
 * growing size straddle it like the rings of a launch rail, a mast stands beside the lookout and a
 * sealed greenhouse sits on the ground plaza beneath. Seen from a kilometre away it is a single
 * diagonal line aimed at the sky, which no other base is.
 *
 * Everything is built from the existing primitives (plinth, deck, ramp, arch, dome, spire), so the
 * mesh builder, the guard solver and the collider treat it like any other base.
 */
import {
  archRng, range,
  type ArchPalette, type ArchPrimitive, type AresBaseId, type RampSpec, type SpaceBasePlan,
  type SpireSpec, type SweepingArchSpec,
} from './grammar'
import type { BaseDetail } from './meshBuilder'

/** Rust and bone under a butterscotch sky, lit the cold blue of a Martian sunset. */
export const ARES_PALETTE: ArchPalette = {
  id: 'ares',
  label: 'Ares Railhead',
  shell: '#e9dccb',
  deck: '#c9b8a4',
  glass: '#7fd0d8',
  glow: '#8fd4ff',
  trim: '#5a2f24',
  accent: '#c2603a',
  foliage: '#3fae6e',
  soil: '#4a2c22',
  blossom: '#ffd27a',
  mist: '#bfe6ff',
  skyTop: '#6f5a4a',
  skyHorizon: '#d9a877',
  ground: '#8a4b33',
}

/** Half the causeway's drivable width (m): two Leviathans pass. */
export const RAILHEAD_HALF_WIDTH = 5.6
/**
 * The lookout's radius (m). It stays under the 9 m at which the district treats a raised deck as a
 * dock: a district road leaving a deck this high would have to drop too steeply, so the district
 * leaves from the causeway's foot along the ground instead.
 */
export const RAILHEAD_LOOKOUT_RADIUS = 8.8
/** Clear height (m) kept between the causeway surface and the inside of every hoop. */
export const RAILHEAD_HOOP_CLEARANCE = 7.5

/**
 * Segments round each hoop at the nearest level of detail. At the default 24 a driver passing
 * under one saw a dozen straight facets (frames of 24 December 2026); at 64 each turns under 3 degrees.
 * Costs 320 triangles a hoop, at that level only.
 */
export const RAILHEAD_HOOP_SEGMENTS = 64

export interface RailheadSize {
  /** Horizontal run of the climb (m). */
  readonly run: number
  /** Height of the lookout above the plaza (m). */
  readonly rise: number
}

/** The long design, and the shorter one kept for ground that will not seat it. */
export const RAILHEAD_SIZES = {
  long: { run: 110, rise: 22 },
  short: { run: 90, rise: 18 },
} as const satisfies Record<string, RailheadSize>

export const RAILHEAD_SIZE: RailheadSize = RAILHEAD_SIZES.long

export function buildAresRailhead(
  seed: number, palette: ArchPalette = ARES_PALETTE, size: RailheadSize = RAILHEAD_SIZE,
): SpaceBasePlan {
  const next = archRng(seed ^ 0x5a17a3e5)
  const primitives: ArchPrimitive[] = []
  const hw = RAILHEAD_HALF_WIDTH
  const { run, rise } = size
  // The causeway runs along +z. The origin sits under its middle, where the plaza is.
  const toeZ = -run * 0.53
  const topZ = toeZ + run
  const lookoutR = RAILHEAD_LOOKOUT_RADIUS
  const lookoutZ = topZ + lookoutR + 0.4
  const side = next() < 0.5 ? 1 : -1

  const plazaR = 33
  primitives.push({
    kind: 'plinth', x: 0, y: 0.25, z: 0,
    topRadius: plazaR + 2, bottomRadius: plazaR + 10, depth: 9, sides: 20,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.25, z: 0, radius: plazaR, sides: 20, thickness: 0.5, glowRim: true,
  })

  // Height of the causeway at a distance along it: a steady grade eased in and out.
  const deckY = rise + 0.02
  const heightAt = (z: number) => {
    const t = Math.max(0, Math.min(1, (z - toeZ) / run))
    const smooth = t * t * (3 - 2 * t)
    return 0.15 + (deckY - 0.15) * (t * 0.75 + smooth * 0.25)
  }
  const steps = Math.round(run / 5)
  const points: [number, number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const z = toeZ + run * i / steps
    points.push([0, heightAt(z), z])
  }
  // A level run carries the road across the lookout's rim to just short of its centre.
  const tipZ = lookoutZ - 1.5
  for (let z = topZ + 3; z < tipZ - 0.5; z += 3) points.push([0, deckY, z])
  points.push([0, deckY, tipZ])
  primitives.push({
    kind: 'ramp', points, halfWidth: hw, thickness: 1.1, curbHeight: 0.4,
    supportEvery: 3, glowRails: true, guardRails: true,
    railGaps: [{ x: 0, z: tipZ, radius: hw + 1.6 }],
  })

  primitives.push({
    kind: 'deck', x: 0, y: rise, z: lookoutZ, radius: lookoutR, sides: 20, thickness: 1.15,
    columns: 3, yaw: Math.PI / 2, glowRim: true, guardRails: true,
    railOpenings: [{ angle: -Math.PI / 2, halfArc: Math.asin(Math.min(0.95, (hw + 0.6) / lookoutR)) }],
    railGaps: [{ x: 0, z: lookoutZ - Math.sqrt(lookoutR * lookoutR - hw * hw), radius: hw + 1.2 }],
  })

  // Launch-rail hoops. Each is sized so its inside clears the road beneath it by a fixed height
  // across the whole width of the causeway, guard rails included.
  const hoops = 5
  const firstZ = toeZ + run * 0.2
  const lastZ = topZ - run * 0.07
  for (let i = 0; i < hoops; i++) {
    const z = firstZ + (lastZ - firstZ) * i / (hoops - 1)
    const sweep = 1.2 + i * 0.5
    const roadY = heightAt(z + sweep)
    const halfSpan = 10.5 + roadY * 0.2
    const inside = Math.sqrt(1 - ((hw + 1.2) / halfSpan) ** 2)
    primitives.push({
      kind: 'arch', x: 0, y: 0, z, yaw: 0, halfSpan,
      height: (roadY + RAILHEAD_HOOP_CLEARANCE) / inside,
      thickness: 1.3 + i * 0.12, sweep, glowSpine: true, arcSegments: RAILHEAD_HOOP_SEGMENTS,
    })
  }

  // The greenhouse: the one green thing on the plain, under glass beside the causeway.
  const domeR = range(next, 7.6, 8.4)
  primitives.push({
    kind: 'dome', x: side * 23, y: 0.31, z: -7, radius: domeR, subdivisions: 3, haloRing: true,
    biosphere: {
      seed: seed ^ 0x3a7e51, terraces: 2, ferns: 9, succulents: 14, blossoms: 8, butterflies: 12,
      mistColor: palette.mist,
    },
  })

  // The mast stands off the lookout's shoulder, on the side away from the greenhouse.
  primitives.push({
    kind: 'spire', x: -side * (lookoutR + 9), y: 0, z: lookoutZ - 2,
    baseRadius: 2.5, height: rise * 2.5, fins: 4, haloRings: 4,
  })

  const archetype: AresBaseId = 'ares-railhead'
  return {
    archetype,
    title: 'Ares Railhead',
    subtitle: 'A causeway through launch hoops to a lookout above the dust',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(Math.max(-toeZ + hw, lookoutZ + lookoutR) + 3),
    scaleVehiclePose: { x: -side * (hw + 6), y: 0, z: toeZ - 6, yaw: 0 },
  }
}

/**
 * Dressing drawn only on the featured Mars base: a keel under the causeway, stays fanning from the
 * mast to each hoop's crown, a lamp ring under the lookout and collars at the hoop feet. None of it
 * collides, all of it is far above or below anything driven, and each level of detail draws its
 * own share: everything at 0, keel, stays and ring at 1, the keel alone at 2, nothing at 3.
 */
export const railheadDetail: BaseDetail = (m, plan, lod) => {
  if (plan.archetype !== 'ares-railhead' || lod >= 3) return
  // The district's own roads and arches follow the base's primitives; leave those alone.
  const district = plan.primitives.findIndex(p => p.kind === 'overpass')
  const core = district < 0 ? plan.primitives : plan.primitives.slice(0, district)
  const road = core.find((p): p is RampSpec => p.kind === 'ramp')
  const mast = core.find((p): p is SpireSpec => p.kind === 'spire')
  const hoops = core.filter((p): p is SweepingArchSpec => p.kind === 'arch')
  if (!road) return

  const under = road.thickness + 0.45
  const stride = lod === 2 ? 4 : 1
  for (let i = 0; i + stride < road.points.length; i += stride) {
    const a = road.points[i], b = road.points[Math.min(i + stride, road.points.length - 1)]
    if (a[1] < 2.5) continue
    m.addBeam('trim', [a[0], a[1] - under, a[2]], [b[0], b[1] - under, b[2]], 0.55)
    if (lod > 0) continue
    for (const side of [-1, 1]) {
      const x = side * road.halfWidth * 0.8
      m.addBeam('glow', [x, a[1] - road.thickness - 0.06, a[2]], [x, b[1] - road.thickness - 0.06, b[2]], 0.08)
    }
  }
  if (lod >= 2) return

  if (mast) {
    hoops.forEach((hoop, i) => {
      const from: [number, number, number] = [mast.x, mast.y + mast.height * (0.46 + 0.075 * i), mast.z]
      m.addBeam('accent', from, [hoop.x, hoop.y + hoop.height + hoop.thickness, hoop.z + hoop.sweep], 0.07)
    })
  }
  const lookout = core.find(p => p.kind === 'deck' && p.y > 2.8)
  if (lookout?.kind === 'deck') {
    m.addTorusRing('glow', lookout.x, lookout.y - lookout.thickness - 0.1, lookout.z, lookout.radius * 0.62, 0.16, 20, 5)
  }
  if (lod > 0) return
  for (const hoop of hoops) {
    for (const side of [-1, 1]) {
      m.addCylinder('trim', side * (hoop.halfSpan + hoop.thickness * 0.5), hoop.y - 0.6, hoop.z,
        hoop.thickness * 1.25, hoop.thickness * 0.95, 2.2, 10)
    }
  }
}
