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
  type ArchPalette, type ArchPrimitive, type AresBaseId, type SpaceBasePlan,
} from './grammar'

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
      thickness: 1.3 + i * 0.12, sweep, glowSpine: true,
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
