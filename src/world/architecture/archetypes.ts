/**
 * Four playful, non-militant, explorational utopian sci-fi procedural space base archetypes (#542).
 *
 * Phase 2 upgrades every approved archetype into a multi-structure station:
 *  - Ground plinth foundation skirts for seamless terrain seating
 *  - Connected satellite platforms linked by elevated drivable skybridges with futuristic guard rails
 *  - Multiple larger Buckminster Fuller icosahedral geodesic domes (16-24 m hero domes + companions)
 *  - Living Biosphere Greenhouse Showcase Domes housing terraced ferns, succulents, glowing
 *    botanicals, gently swirling interior atmospheres, and animated fluttering butterflies
 *
 * Archetypes:
 *   A  mire-spire-atrium   Sweeping bioluminescent Mire monolith spire atrium + railed skybridge + biosphere wings
 *   B  geodesic-overpass   Grand Buckminster biosphere dome + 360-deg overpass + twin linked satellite domes
 *   C  spiral-skydeck      Cascading helical sky-ramp + railed skybridge annex + twin biosphere domes
 *   D  pavilion-hangar     Drive-in skylight hangar + railed roof skybridge + twin geodesic conservatory domes
 */
import {
  ARCH_PALETTES,
  BASE_ARCHETYPE_IDS,
  DESERT_SANCTUARY_IDS,
  type ArchPalette,
  type ArchPrimitive,
  type BaseArchetypeId,
  type BiosphereSpec,
  type DeckSpec,
  type RampSpec,
  type DesertSanctuaryId,
  type RailGap,
  type SpaceBaseArchetypeId,
  type SpaceBasePlan,
  DOME_LANE,
  archRng,
  buildLandingArcRampPoints,
  buildStraightRampPoints,
  arcAvoids,
  rampsConflict,
  isClearOfDrivables,
  placeClear,
  paletteForLook,
  range,
  rangeInt,
} from './grammar'
import { generateDesertSanctuary } from './desertSanctuary'
import { buildAresRailhead } from './aresRailhead'
import { buildTropicHarbour } from './tropicHarbour'
import { buildShardCrown } from './shardCrown'

function angleDist(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d < -Math.PI) d += Math.PI * 2
  return Math.abs(d)
}

/** Attach the second greenhouse beside the existing wing without grading another ground pad. */
function addCompanionBiosphere(
  primitives: ArchPrimitive[], wing: DeckSpec, domeRadius: number, biosphere: BiosphereSpec,
): number {
  const halfWidth = 4.6
  const radius = domeRadius + 5.2
  const separation = wing.radius + radius + 3.5
  const bearing = Math.atan2(wing.z, wing.x)
  const at = (angle: number, distance: number) => ({
    x: wing.x + Math.cos(angle) * distance, z: wing.z + Math.sin(angle) * distance,
  })
  const other = primitives.filter(p => p !== wing)
  // A tangent is compact. Test both sides and slight turns before using the outer face of the wing.
  const offsets = [1.75, -1.75, Math.PI / 2, -Math.PI / 2, 1.30, -1.30, 0.92, -0.92, 0]
  const angle = offsets.map(offset => bearing + offset).find(candidate => {
    const center = at(candidate, separation)
    if (!isClearOfDrivables(center.x, center.z, radius + 0.6, other)) return false
    for (let d = wing.radius - 1.4; d < separation - radius + 1.4; d += 1) {
      const q = at(candidate, d)
      if (!isClearOfDrivables(q.x, q.z, halfWidth + 0.4, other)) return false
    }
    return true
  }) ?? bearing
  const center = at(angle, separation)
  const from = at(angle, wing.radius - 1.4)
  const to = at(angle, separation - radius + 1.4)
  const opening = (r: number) => Math.asin((halfWidth + 0.45) / r) + Math.PI / 16
  const index = primitives.indexOf(wing)
  primitives[index] = {
    ...wing,
    railOpenings: [...(wing.railOpenings ?? []), { angle, halfArc: opening(wing.radius) }],
  }
  primitives.push(
    {
      kind: 'skybridge', from: [from.x, wing.y + 0.015, from.z], to: [to.x, wing.y + 0.015, to.z],
      halfWidth, thickness: 0.95, pylons: 0, guardRails: true, glowRails: true,
    },
    {
      kind: 'deck', ...center, y: wing.y, radius, sides: 24, thickness: 1.0, columns: 5,
      guardRails: true, glowRim: true, railOpenings: [{ angle: angle + Math.PI, halfArc: opening(radius) }],
    },
    {
      kind: 'dome', ...center, y: wing.y + 0.1, radius: radius - DOME_LANE, subdivisions: 2, haloRing: true, biosphere,
    },
  )
  return Math.hypot(center.x, center.z) + radius
}

function makeBiosphere(next: () => number, seed: number, radius: number, mistColor: string): BiosphereSpec {
  const scale = Math.max(0.65, radius / 9.5)
  return {
    seed: (seed ^ Math.floor(next() * 0x7fffffff)) >>> 0,
    terraces: radius >= 8.5 ? 3 : 2,
    ferns: Math.max(6, Math.round(12 * scale)),
    succulents: Math.max(5, Math.round(10 * scale)),
    blossoms: Math.max(5, Math.round(9 * scale)),
    butterflies: Math.max(10, Math.round(22 * scale)),
    mistColor,
  }
}

/**
 * Archetype A: Mire Bioluminescent Monolith Spire-Atrium + Linked Biosphere Sanctuary.
 */
function buildMireSpireAtrium(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x1a2b3c4d)
  const primitives: ArchPrimitive[] = []

  const plazaR = range(next, 24, 28)
  const upperY = range(next, 7.2, 8.8)
  const upperOuterR = plazaR + range(next, 6.5, 9.0)
  const upperInnerR = upperOuterR - range(next, 9.5, 11.0)
  const archCount = rangeInt(next, 3, 5)
  const chirality = next() < 0.5 ? 1 : -1
  const baseYaw = range(next, 0, Math.PI * 2)

  // Seamless terrain-seating plinth skirt under the sanctuary plaza.
  primitives.push({
    kind: 'plinth', x: 0, y: 0.35, z: 0,
    topRadius: plazaR + 2.5, bottomRadius: plazaR + 10.5, depth: 9.0, sides: 24,
  })

  // Ground sanctuary plaza + raised glowing ring sky-deck above with futuristic guard railings.
  primitives.push({
    kind: 'deck', x: 0, y: 0.35, z: 0, radius: plazaR, sides: 24, thickness: 0.7, glowRim: true,
  })
  // Ramp landings sit 0.56 rad round from the jump and the wing skybridge whichever the chirality;
  // a fixed +0.35 put one of them within 0.3 rad of the wing bridge's root on mirrored seeds (#542).
  const rampJoinA0 = baseYaw + chirality * (Math.PI * 0.52 + 0.5)
  const rampJoinA1 = rampJoinA0 + Math.PI
  const jumpA = baseYaw + Math.PI * 0.5
  const wingA = baseYaw - Math.PI * 0.5
  // Each ramp sweeps whichever way keeps it clear of the jump and the wing skybridge: on some seeds
  // the usual way passed beneath the jump kicker with under half a metre to spare (#542).
  const rampArc = Math.PI * 0.60
  const rampSweep = [rampJoinA0, rampJoinA1].map(aEnd =>
    arcAvoids(aEnd - chirality * rampArc, aEnd, [jumpA, wingA], 0.5) ? -chirality : chirality)
  const upperRingDeck: DeckSpec = {
    kind: 'deck',
    x: 0, y: upperY, z: 0,
    radius: upperOuterR, innerRadius: upperInnerR,
    sides: 28, thickness: 1.15, columns: archCount * 2, glowRim: true,
    guardRails: true, railHeight: 1.05,
    railOpenings: [
      { angle: rampJoinA0 + rampSweep[0] * 0.06, halfArc: 0.34 },
      { angle: rampJoinA1 + rampSweep[1] * 0.06, halfArc: 0.34 },
      { angle: jumpA, halfArc: 0.24 },
      { angle: wingA, halfArc: 0.24 },
    ],
  }
  primitives.push(upperRingDeck)

  // Sweeping curved Mire monolith gateway arches radiating strictly inside the open atrium court (clear of upper ring deck).
  for (let i = 0; i < archCount; i++) {
    const a = baseYaw + (i / archCount) * Math.PI * 2
    const archR = Math.min(plazaR * 0.58, upperInnerR - 3.4)
    const halfSpan = range(next, 5.6, 6.8)
    const archH = upperY + range(next, 7.5, 11.5)
    primitives.push({
      kind: 'arch',
      x: Math.cos(a) * archR,
      y: 0,
      z: Math.sin(a) * archR,
      yaw: -a + Math.PI * 0.5,
      halfSpan,
      height: archH,
      thickness: range(next, 1.6, 2.1),
      sweep: range(next, 3.8, 5.8),
      glowSpine: true,
    })
  }

  // Twin sweeping outer ribbon ramps climbing outside the upper ring deck before landing flush (#552).
  const rampR = upperOuterR + 6.0
  for (let i = 0; i < 2; i++) {
    const aEnd = i === 0 ? rampJoinA0 : rampJoinA1
    const aStart = aEnd + rampSweep[i] * rampArc
    primitives.push({
      kind: 'ramp',
      points: buildLandingArcRampPoints({
        cx: 0, cz: 0,
        rStart: rampR + 6.0,
        rClear: upperOuterR + 5.6,
        rLand: upperOuterR - 0.6,
        yStart: 0.15,
        yEnd: upperY + 0.02,
        aStart,
        aEnd,
        steps: 18,
      }),
      halfWidth: 4.8,
      thickness: 0.9,
      curbHeight: 0.4,
      supportEvery: 4,
      glowRails: true,
      guardRails: true,
    })
  }

  // Cantilevered launch overlook jutting cleanly from the outer rim of the upper ring deck (zero mid-deck overlap!).
  primitives.push({
    kind: 'ramp',
    points: buildStraightRampPoints({
      x0: Math.cos(jumpA) * (upperOuterR - 0.6),
      y0: upperY + 0.02,
      z0: Math.sin(jumpA) * (upperOuterR - 0.6),
      x1: Math.cos(jumpA) * (upperOuterR + 15.0),
      y1: upperY + 3.2,
      z1: Math.sin(jumpA) * (upperOuterR + 15.0),
      steps: 6,
    }),
    halfWidth: 4.6,
    thickness: 0.95,
    curbHeight: 0.35,
    supportEvery: 3,
    glowRails: true,
    guardRails: true,
    openTip: true,
  })

  // Connected elevated Biosphere Greenhouse Wing linked via a railed skybridge (flush rim junction, zero coplanar overlap).
  const bioRadius = range(next, 8.6, 10.4) // its glass, less the lane: 14-17 m across
  const bioDeckR = bioRadius + 5.6
  const bioDist = upperOuterR + bioDeckR + 13.5
  const bioX = Math.cos(wingA) * bioDist
  const bioZ = Math.sin(wingA) * bioDist
  primitives.push({
    kind: 'skybridge',
    from: [Math.cos(wingA) * (upperOuterR - 0.35), upperY + 0.015, Math.sin(wingA) * (upperOuterR - 0.35)],
    to: [Math.cos(wingA) * (bioDist - bioDeckR + 0.35), upperY + 0.015, Math.sin(wingA) * (bioDist - bioDeckR + 0.35)],
    halfWidth: 4.6,
    thickness: 1.0,
    pylons: 2,
    guardRails: true,
    glowRails: true,
  })
  const greenhouseWing: DeckSpec = {
    kind: 'deck',
    x: bioX, y: upperY, z: bioZ,
    radius: bioDeckR, sides: 16, thickness: 1.15, columns: 6, glowRim: true,
    guardRails: true,
    railOpenings: [{ angle: wingA + Math.PI, halfArc: 0.44 }],
  }
  primitives.push(greenhouseWing)
  primitives.push({
    kind: 'dome',
    x: bioX, y: upperY + 0.1, z: bioZ,
    radius: bioDeckR - DOME_LANE,
    subdivisions: 2,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x51a7, bioRadius, palette.mist),
  })

  const companionRadius = range(next, 5.8, 7.0)
  const companionExtent = addCompanionBiosphere(primitives, greenhouseWing, companionRadius,
    makeBiosphere(next, seed ^ 0x82b3, companionRadius, palette.mist))

  // Central soaring bioluminescent beacon spire + glowing sanctuary mini-spires clear of every deck opening.
  const mainSpireH = range(next, 46, 60)
  primitives.push({
    kind: 'spire',
    x: 0, y: 0.5, z: 0,
    baseRadius: range(next, 3.0, 3.8),
    height: mainSpireH,
    fins: rangeInt(next, 4, 6),
    haloRings: rangeInt(next, 3, 5),
  })
  const blockedRimAngles = [rampJoinA0, rampJoinA1, jumpA, wingA]
  // Reserve the straight ground-entry exit ray leaving each outer ramp toe so grounded outer spires
  // never encroach on districtLayout.groundExit()'s 5.8 m half-width avenue corridor (#542).
  const rampExitRays = primitives
    .filter((p): p is RampSpec => p.kind === 'ramp' && !p.openTip && p.points.length >= 2)
    .map(p => {
      const [toe, up] = p.points
      const dx = toe[0] - up[0], dz = toe[2] - up[2]
      const len = Math.hypot(dx, dz) || 1
      return [toe[0], toe[2], toe[0] + (dx / len) * 40, toe[2] + (dz / len) * 40] as const
    })
  const distToSeg = (px: number, pz: number, ax: number, az: number, bx: number, bz: number) => {
    const dx = bx - ax, dz = bz - az
    const l2 = dx * dx + dz * dz
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0
    return Math.hypot(px - (ax + t * dx), pz - (az + t * dz))
  }
  // Check ramps, jump, skybridge, and wing decks at ground level; upper ring deck rim clearance
  // is guaranteed directly by sr = upperOuterR + 2.2 (> upperOuterR + topRadius).
  const drivableCheckPrims = primitives.filter(p => p !== upperRingDeck)
  const outerSpires: [number, number][] = []
  const outerSpireCount = rangeInt(next, 3, 4)
  for (let i = 0; i < outerSpireCount; i++) {
    let a = baseYaw + ((i + 0.5) / outerSpireCount) * Math.PI * 2
    const baseR = range(next, 1.3, 1.8)
    // Keep outer beacons at y = upperY outside upperOuterR (preserving Mire gardenDesign forked
    // fascia tie-backs on featured bases, #542) and seat each one on a tapered ground-rooted
    // plinth pedestal so non-featured world spires never float in mid-air, while keeping both
    // twin ramp ground-entry exit rays open for districtLayout.groundExit().
    const sr = upperOuterR + 2.2
    const spireLean = 1.0
    const plinthBottomR = baseR * 1.38
    const exitClearance = baseR + spireLean + 1.0 + 5.8 + 0.8
    const spireH = range(next, 18, 26)
    const rings = rangeInt(next, 2, 3)
    // Search along the rim for the nearest bearing clear of deck openings, ramp exit corridors,
    // other outer spires, and every drivable route (#542).
    let sx = 0, sz = 0, found = false
    for (let k = 0; k <= 36 && !found; k++) {
      for (const sgn of k === 0 ? [1] : [1, -1]) {
        const b = a + sgn * k * 0.08
        const x = Math.cos(b) * sr, z = Math.sin(b) * sr
        if (
          blockedRimAngles.every(r => angleDist(b, r) >= 0.42) &&
          rampExitRays.every(([ax, az, bx, bz]) => distToSeg(x, z, ax, az, bx, bz) >= exitClearance) &&
          outerSpires.every(([ox, oz]) => Math.hypot(x - ox, z - oz) >= 7.0) &&
          isClearOfDrivables(x, z, plinthBottomR + 1.6, drivableCheckPrims, 0)
        ) {
          a = b; sx = x; sz = z; found = true; break
        }
      }
    }
    if (!found) continue
    outerSpires.push([sx, sz])
    primitives.push({
      kind: 'plinth',
      x: sx,
      y: upperY,
      z: sz,
      topRadius: baseR * 1.08,
      bottomRadius: plinthBottomR,
      depth: upperY + 5.0,
      sides: 10,
    })
    primitives.push({
      kind: 'spire',
      x: sx,
      y: upperY,
      z: sz,
      baseRadius: baseR,
      height: spireH,
      fins: 4,
      haloRings: rings,
      leanX: -Math.cos(a) * spireLean,
      leanZ: -Math.sin(a) * spireLean,
    })
  }

  const entryA = baseYaw + 0.35
  return {
    archetype: 'mire-spire-atrium',
    title: 'A · Mire Spire Atrium',
    subtitle: 'Sweeping glowing monolith arches, ring sky-deck, railed biosphere wing & beacon spire',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(Math.max(bioDist + bioDeckR + 4, companionExtent)),
    scaleVehiclePose: {
      x: Math.cos(entryA) * (rampR + 9.5),
      y: 0,
      z: Math.sin(entryA) * (rampR + 9.5),
      yaw: -entryA - Math.PI * 0.5,
    },
  }
}

/**
 * Archetype B: Grand Buckminster Biosphere Observatory & Overpass Loop + Twin Linked Satellite Domes.
 */
function buildGeodesicOverpass(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x2b3c4d5e)
  const primitives: ArchPrimitive[] = []

  // Hero central Buckminster Fuller Biosphere Greenhouse Dome (20-24 m diameter, frequency-3!).
  const domeR = range(next, 10.2, 12.0)
  const loopR = domeR + range(next, 14.5, 17.5)
  const loopY = range(next, 8.4, 10.0)
  const rampCount = rangeInt(next, 2, 3)
  const baseYaw = range(next, 0, Math.PI * 2)
  const spireCount = rangeInt(next, 2, 4)

  primitives.push({
    kind: 'plinth', x: 0, y: 0.35, z: 0,
    topRadius: domeR + 9.5, bottomRadius: domeR + 17.0, depth: 9.0, sides: 24,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.35, z: 0, radius: domeR + 8.5, sides: 24, thickness: 0.65, glowRim: true,
  })
  primitives.push({
    kind: 'dome',
    x: 0, y: 0.45, z: 0,
    radius: domeR,
    subdivisions: 3,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x319a, domeR, palette.mist),
  })

  // Precompute ramp and satellite skybridge junction angles so the 360-degree overpass opens its outer rail cleanly!
  const rampAngles: number[] = []
  for (let i = 0; i < rampCount; i++) {
    rampAngles.push(baseYaw + (i / rampCount) * Math.PI * 2)
  }
  const satAngles = [baseYaw + Math.PI * 0.5, baseYaw - Math.PI * 0.5]
  const overpassRailGaps: RailGap[] = [
    // Open outer rail around each approach ramp landing (keeps inner safety rail intact!).
    ...rampAngles.map(aJoin => ({
      x: Math.cos(aJoin) * (loopR + 4.7),
      z: Math.sin(aJoin) * (loopR + 4.7),
      radius: 7.4,
    })),
    // Open outer rail around both satellite skybridge mouths (keeps inner safety rail intact!).
    ...satAngles.map(podA => ({
      x: Math.cos(podA) * (loopR + 4.7),
      z: Math.sin(podA) * (loopR + 4.7),
      radius: 6.4,
    })),
  ]

  // Sweeping elevated 360-degree drivable overpass loop with open junction rail gaps.
  const loopSteps = 32
  const loopHalfWidth = 4.9, rampHalfWidth = 4.6
  const loopPts: [number, number, number][] = []
  for (let i = 0; i < loopSteps; i++) {
    const a = baseYaw + (i / loopSteps) * Math.PI * 2
    const wave = Math.sin(a * 2) * 1.05
    loopPts.push([Math.cos(a) * loopR, loopY + wave, Math.sin(a) * loopR])
  }
  primitives.push({
    kind: 'overpass',
    points: loopPts,
    closed: true,
    halfWidth: loopHalfWidth,
    thickness: 1.05,
    underClearance: loopY - 2.2,
    pylons: 8,
    glowRails: true,
    guardRails: true,
    railGaps: overpassRailGaps,
  })

  // Sweeping approach ramps climbing strictly outside the overpass before landing flush through its rail gaps.
  const usedArcs: [number, number][] = []
  const placedRamps: { points: readonly (readonly [number, number, number])[]; halfWidth: number }[] = []
  for (let i = 0; i < rampCount; i++) {
    const aJoin = rampAngles[i]
    const joinY = loopY + Math.sin(aJoin * 2) * 1.05
    // Sweep the climb away from both satellite skybridges: a ramp arcing round beneath a bridge
    // left the Leviathan no headroom and stopped every vehicle under it (#542). The arc may come no
    // closer than 0.5 rad to a satellite's bearing (its deck, bridge and the ramp's own width).
    // It must also keep 0.3 rad from the ramps already placed: flipping one alone put its toe 8 m
    // from its neighbour's on some seeds, two ramps across each other.
    const taken = usedArcs.flatMap(([f, t]) => Array.from({ length: 21 }, (_, k) => f + (t - f) * (k / 20)))
    // The full 0.96 rad sweep where it fits either way; where neither way is clear (three ramps
    // and two satellites on one ring), the shortest shortening that fits, down to 0.65 rad (about
    // 24 degrees at the steepest).
    // The level landing lies across the overpass, so it follows the overpass's own wave there;
    // held flat at the join height it stood up to 0.3 m proud of the loop beside it, a ledge
    // across the overpass lane (#542).
    const build = (from: number): [number, number, number][] => {
      // Keep the surveyed toe and quarter turn fixed. As the ramp rises, its
      // inside rail must clear the outside of the ring until the level landing.
      const turnRadius = loopR + 7.2
      const landingRadius = loopR + 1.2
      const shoulderClearance = loopR + loopHalfWidth + rampHalfWidth + 1
      const blendStart = loopR + 16
      const climb = buildLandingArcRampPoints({
        cx: 0, cz: 0,
        rStart: loopR + 17.5,
        rClear: turnRadius,
        rLand: landingRadius,
        yStart: 0.15,
        yEnd: joinY + 0.02,
        aStart: from,
        aEnd: aJoin,
        steps: 18,
      })
      const end = climb.length - 1, bend = end - 5
      for (let k = 0; k <= bend; k++) {
        const [x, y, z] = climb[k]
        const r = Math.hypot(x, z)
        if (r >= blendStart) continue
        const t = (blendStart - r) / (blendStart - turnRadius)
        const weight = t * t * (3 - 2 * t)
        const scale = 1 + (shoulderClearance - turnRadius) * weight / r
        climb[k] = [x * scale, y, z * scale]
      }
      // Ease into the radial landing before the climb ends. A tight turn at
      // the crest folded the inside shoulder and its guard back into the lane.
      const [sx, , sz] = climb[bend], [ex, , ez] = climb[end]
      const cx = shoulderClearance * Math.cos(aJoin), cz = shoulderClearance * Math.sin(aJoin)
      for (let k = bend + 1; k <= end; k++) {
        const t = (k - bend) / (end - bend), u = 1 - t
        const x = u * u * sx + 2 * u * t * cx + t * t * ex
        const z = u * u * sz + 2 * u * t * cz + t * t * ez
        const y = climb[k][1]
        const height = y >= joinY + 0.02 - 1e-6 ? loopY + Math.sin(Math.atan2(z, x) * 2) * 1.05 + 0.02 : y
        climb[k] = [x, height, z]
      }
      // A level lead-in, a quarter turn of LEAD_R, so the toe faces straight out from the base:
      // the climb starts along the ring, and a toe facing along it sent each ramp's approach
      // across its neighbour's low end on three-ramp rings (#542).
      const LEAD_R = 12
      const [p0, p1] = climb
      const l = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) || 1
      const tx = (p1[0] - p0[0]) / l, tz = (p1[2] - p0[2]) / l
      const r0 = Math.hypot(p0[0], p0[2]) || 1
      const ux = p0[0] / r0, uz = p0[2] / r0
      const lead: [number, number, number][] = []
      for (let k = 4; k >= 1; k--) {
        const phi = (k / 4) * Math.PI * 0.5
        lead.push([
          p0[0] + ux * LEAD_R - (ux * Math.cos(phi) + tx * Math.sin(phi)) * LEAD_R,
          p0[1],
          p0[2] + uz * LEAD_R - (uz * Math.cos(phi) + tz * Math.sin(phi)) * LEAD_R,
        ])
      }
      return [...lead, ...climb]
    }
    // Clear too of the ramps already placed, approach lanes included: one ramp's straight approach
    // crossed its neighbour's low end on real terrain and stopped every vehicle (#542).
    const clear = (f: number) => arcAvoids(f, aJoin, satAngles, 0.5) && arcAvoids(f, aJoin, taken, 0.3)
      && !rampsConflict({ points: build(f), halfWidth: rampHalfWidth }, placedRamps)
    let aStart = aJoin - 0.96
    for (const span of [0.96, 0.85, 0.75, 0.65]) {
      if (clear(aJoin - span)) { aStart = aJoin - span; break }
      if (clear(aJoin + span)) { aStart = aJoin + span; break }
    }
    usedArcs.push([aStart, aJoin])
    const landed = build(aStart)
    placedRamps.push({ points: landed, halfWidth: rampHalfWidth })
    primitives.push({
      kind: 'ramp',
      points: landed,
      halfWidth: rampHalfWidth,
      thickness: 0.9,
      curbHeight: 0.38,
      supportEvery: 4,
      glowRails: true,
      guardRails: true,
      railGaps: [{
        x: Math.cos(aJoin) * loopR,
        z: Math.sin(aJoin) * loopR,
        radius: 6.4,
      }],
    })
  }

  // Twin linked satellite Buckminster Biosphere Dome observatories connected by railed skybridges!
  let maxExtent = loopR + 36 // ramp lead-ins reach loopR + 17.5 + 12 (#542)
  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const podA = satAngles[sIdx]
    const satDomeR = sIdx === 0 ? range(next, 7.6, 9.0) : range(next, 6.2, 7.4)
    const satDeckR = satDomeR + 5.4
    const podDist = loopR + satDeckR + 13.5
    const podY = loopY + Math.sin(podA * 2) * 1.05
    const px = Math.cos(podA) * podDist
    const pz = Math.sin(podA) * podDist
    maxExtent = Math.max(maxExtent, podDist + satDeckR + 3)

    primitives.push({
      kind: 'skybridge',
      from: [Math.cos(podA) * (loopR + 4.2), podY + 0.015, Math.sin(podA) * (loopR + 4.2)],
      to: [Math.cos(podA) * (podDist - satDeckR + 0.35), podY + 0.015, Math.sin(podA) * (podDist - satDeckR + 0.35)],
      halfWidth: 4.5,
      thickness: 1.0,
      pylons: 2,
      guardRails: true,
      glowRails: true,
    })
    primitives.push({
      kind: 'deck',
      x: px, y: podY, z: pz,
      radius: satDeckR, sides: 16, thickness: 1.05, columns: 5, glowRim: true,
      guardRails: true,
      railOpenings: [{ angle: podA + Math.PI, halfArc: 0.48 }],
    })
    primitives.push({
      kind: 'dome',
      x: px, y: podY + 0.1, z: pz,
      radius: satDeckR - DOME_LANE,
      subdivisions: 2,
      haloRing: true,
      biosphere: makeBiosphere(next, seed ^ (0x6701 + sIdx * 997), satDomeR, palette.mist),
    })
  }

  // Tall glowing sky spires flanking the overpass loop (verified strictly clear of ramps & skybridges).
  for (let i = 0; i < spireCount; i++) {
    const a = baseYaw + ((i + 0.35) / spireCount) * Math.PI * 2
    let sr = loopR + range(next, 9.5, 13.0)
    const baseR = range(next, 2.2, 2.9)
    const spireH = range(next, 38, 54)
    const fins = rangeInt(next, 3, 5)
    const rings = rangeInt(next, 3, 5)
    let sx = Math.cos(a) * sr
    let sz = Math.sin(a) * sr
    if (!isClearOfDrivables(sx, sz, baseR + 4.5, primitives)) {
      sr = loopR + 24.5
      sx = Math.cos(a) * sr
      sz = Math.sin(a) * sr
    }
    const spot = placeClear(sx, sz, baseR + 3.5, primitives)
    if (!spot) continue
    sx = spot.x; sz = spot.z
    primitives.push({
      kind: 'spire',
      x: sx,
      y: 0,
      z: sz,
      baseRadius: baseR,
      height: spireH,
      fins,
      haloRings: rings,
    })
  }

  const entryA = baseYaw - 0.88
  return {
    archetype: 'geodesic-overpass',
    title: 'B · Geodesic Biosphere Observatory',
    subtitle: 'Grand Buckminster biosphere dome, 360-deg sky-loop & twin linked conservatory wings',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(maxExtent),
    scaleVehiclePose: {
      x: Math.cos(entryA) * (loopR + 18),
      y: 0,
      z: Math.sin(entryA) * (loopR + 18),
      yaw: -entryA - Math.PI * 0.5,
    },
  }
}

/**
 * Archetype C: Spiral Ribbon Sky-Deck & Linked Biosphere Sanctuary.
 */
function buildSpiralSkydeck(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x3c4d5e6f)
  const primitives: ArchPrimitive[] = []

  const chirality = next() < 0.5 ? 1 : -1
  const tierCount = rangeInt(next, 2, 3)
  const tierStepY = range(next, 7.4, 8.4)
  const spiralR = range(next, 20.5, 24.0)
  const baseYaw = range(next, 0, Math.PI * 2)

  primitives.push({
    kind: 'plinth', x: 0, y: 0.35, z: 0,
    topRadius: spiralR - 2.0, bottomRadius: spiralR + 6.5, depth: 9.0, sides: 20,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.35, z: 0, radius: spiralR - 4.5, sides: 20, thickness: 0.7, glowRim: true,
  })

  // Continuous sweeping multi-turn spiral ribbon ramp climbing cleanly onto the top sky-deck,
  // with open outer rail gaps where intermediate overlook decks branch off cleanly (#542).
  const totalRise = tierCount * tierStepY
  const totalTurns = tierCount * 0.78
  const spiralSteps = tierCount * 22
  const deckTopR = range(next, 15.0, 17.0)
  const spiralStartR = spiralR + 5.5
  const spiralEndR = deckTopR - 1.0
  const spiralEndA = baseYaw + chirality * totalTurns * Math.PI * 2
  const spiralRailGaps: RailGap[] = []
  // The climb stays outside the top deck's rim (its own width and a margin clear of it) and levels
  // out before sweeping in onto the deck. Spiralling straight in, it climbed its last turn beneath
  // the deck's edge, and the Leviathan's flank met the slab (#542).
  const rClear = deckTopR + 4.8 + 1.8
  const LAND = 0.84
  const spiralAt = (u: number): { r: number; y: number; a: number } => {
    const a = baseYaw + chirality * totalTurns * Math.PI * 2 * u
    if (u <= LAND) {
      const v = u / LAND
      const smooth = v * v * (3 - 2 * v)
      return { a, y: 0.15 + (totalRise + 0.02 - 0.15) * (v * 0.72 + smooth * 0.28), r: spiralStartR + (rClear - spiralStartR) * v }
    }
    const v = (u - LAND) / (1 - LAND)
    return { a, y: totalRise + 0.02, r: rClear + (spiralEndR - rClear) * v * v * (3 - 2 * v) }
  }

  // Precompute intermediate tier branch gaps along the outer spiral rim.
  const tierInfos: { t: number; y: number; a: number; rAtT: number; deckR: number }[] = []
  for (let t = 1; t <= tierCount; t++) {
    const at = spiralAt(t / tierCount)
    const y = t === tierCount ? totalRise : at.y
    const a = at.a
    const rAtT = at.r
    const deckR = t === tierCount ? deckTopR : range(next, 10.8, 12.2)
    tierInfos.push({ t, y, a, rAtT, deckR })
    if (t < tierCount) {
      spiralRailGaps.push({
        x: Math.cos(a) * (rAtT + 4.7),
        z: Math.sin(a) * (rAtT + 4.7),
        radius: 6.8,
      })
    }
  }
  // Open the spiral tip rail where it merges flush onto the top sky-deck.
  spiralRailGaps.push({
    x: Math.cos(spiralEndA) * deckTopR,
    z: Math.sin(spiralEndA) * deckTopR,
    radius: 6.4,
  })

  primitives.push({
    kind: 'ramp',
    points: Array.from({ length: spiralSteps + 1 }, (_, i): [number, number, number] => {
      const { r, y, a } = spiralAt(i / spiralSteps)
      return [Math.cos(a) * r, y, Math.sin(a) * r]
    }),
    halfWidth: 4.8,
    thickness: 1.0,
    curbHeight: 0.45,
    supportEvery: 5,
    glowRails: true,
    guardRails: true,
    railGaps: spiralRailGaps,
  })

  let maxExtent = spiralR + 18
  let greenhouseAnnex: DeckSpec | undefined
  for (const info of tierInfos) {
    const { t, y, a, rAtT, deckR } = info
    const isTop = t === tierCount
    // Intermediate overlook decks sit cleanly tangent OUTSIDE the spiral ramp (zero self-intersection!).
    const offsetR = isTop ? 0 : rAtT + deckR + 5.8
    const dx = isTop ? 0 : Math.cos(a) * offsetR
    const dz = isTop ? 0 : Math.sin(a) * offsetR
    const jumpA = isTop ? a + chirality * 0.85 : a + chirality * 0.65

    if (!isTop) {
      // Short level connector bridge from the spiral ramp's outer rail gap onto the overlook deck.
      primitives.push({
        kind: 'skybridge',
        from: [Math.cos(a) * (rAtT + 4.2), y + 0.015, Math.sin(a) * (rAtT + 4.2)],
        to: [Math.cos(a) * (offsetR - deckR + 0.35), y + 0.015, Math.sin(a) * (offsetR - deckR + 0.35)],
        halfWidth: 4.5,
        thickness: 0.95,
        pylons: 0,
        guardRails: true,
        glowRails: true,
      })
    }

    const openings = isTop
      ? [
          { angle: a, halfArc: 0.52 },
          { angle: jumpA, halfArc: 0.40 },
        ]
      : [
          { angle: a + Math.PI, halfArc: 0.48 },
          { angle: jumpA, halfArc: 0.40 },
          ...(t === 1 ? [{ angle: a, halfArc: 0.44 }] : []),
        ]

    primitives.push({
      kind: 'deck',
      x: dx, y, z: dz,
      radius: deckR,
      innerRadius: isTop ? 5.2 : 0,
      sides: isTop ? 16 : 12,
      thickness: 1.1,
      columns: isTop ? 6 : 4,
      glowRim: true,
      guardRails: true,
      railOpenings: openings,
    })

    // Playful sweeping launch jump kicker wing extending cleanly from the OUTER rim of each sky-deck (zero mid-deck wall!).
    const startX = dx + Math.cos(jumpA) * (deckR - 0.6)
    const startZ = dz + Math.sin(jumpA) * (deckR - 0.6)
    primitives.push({
      kind: 'ramp',
      points: buildStraightRampPoints({
        x0: startX, y0: y + 0.02, z0: startZ,
        x1: startX + Math.cos(jumpA) * 16.0,
        y1: y + 3.4,
        z1: startZ + Math.sin(jumpA) * 16.0,
        steps: 6,
      }),
      halfWidth: 4.5,
      thickness: 0.9,
      curbHeight: 0.35,
      supportEvery: 3,
      glowRails: true,
      guardRails: true,
      openTip: true,
    })
    maxExtent = Math.max(maxExtent, Math.hypot(startX + Math.cos(jumpA) * 16, startZ + Math.sin(jumpA) * 16) + 4)

    // From tier 1, connect an elevated railed skybridge out to a grand Buckminster Biosphere Annex!
    if (t === 1) {
      const annexA = a
      const annexDomeR = range(next, 8.8, 10.4)
      const annexDeckR = annexDomeR + 5.4
      const annexDist = offsetR + deckR + annexDeckR + 13.5
      const ax = Math.cos(annexA) * annexDist
      const az = Math.sin(annexA) * annexDist
      maxExtent = Math.max(maxExtent, annexDist + annexDeckR + 3)

      primitives.push({
        kind: 'skybridge',
        from: [Math.cos(annexA) * (offsetR + deckR - 0.35), y + 0.015, Math.sin(annexA) * (offsetR + deckR - 0.35)],
        to: [Math.cos(annexA) * (annexDist - annexDeckR + 0.35), y + 0.015, Math.sin(annexA) * (annexDist - annexDeckR + 0.35)],
        halfWidth: 4.6,
        thickness: 1.0,
        pylons: 2,
        guardRails: true,
        glowRails: true,
      })
      greenhouseAnnex = {
        kind: 'deck',
        x: ax, y, z: az,
        radius: annexDeckR, sides: 16, thickness: 1.1, columns: 6, glowRim: true,
        guardRails: true,
        railOpenings: [{ angle: annexA + Math.PI, halfArc: 0.44 }],
      }
      primitives.push(greenhouseAnnex)
      primitives.push({
        kind: 'dome',
        x: ax, y: y + 0.1, z: az,
        radius: annexDeckR - DOME_LANE,
        subdivisions: 2,
        haloRing: true,
        biosphere: makeBiosphere(next, seed ^ 0x912d, annexDomeR, palette.mist),
      })
    }
  }

  if (greenhouseAnnex) {
    const companionRadius = range(next, 6.4, 7.8)
    maxExtent = Math.max(maxExtent, addCompanionBiosphere(primitives, greenhouseAnnex, companionRadius,
      makeBiosphere(next, seed ^ 0x44f1, companionRadius, palette.mist)))
  }

  // Central sky-reaching beacon spire rising through the hollow top sky-deck oculus.
  primitives.push({
    kind: 'spire',
    x: 0, y: 0.4, z: 0,
    baseRadius: 3.4,
    height: totalRise + range(next, 26, 36),
    fins: rangeInt(next, 4, 6),
    haloRings: rangeInt(next, 4, 6),
  })

  const towerCount = rangeInt(next, 3, 4)
  for (let i = 0; i < towerCount; i++) {
    const a = baseYaw + ((i + 0.4) / towerCount) * Math.PI * 2
    const tr = spiralR + range(next, 14.5, 18.0)
    const baseR = range(next, 1.5, 2.2)
    const spireH = range(next, 24, 36)
    const rings = rangeInt(next, 2, 4)
    const spot = placeClear(Math.cos(a) * tr, Math.sin(a) * tr, baseR + 4.5, primitives)
    if (!spot) continue
    const sx = spot.x, sz = spot.z
    primitives.push({
      kind: 'spire',
      x: sx,
      y: 0,
      z: sz,
      baseRadius: baseR,
      height: spireH,
      fins: 3,
      haloRings: rings,
    })
  }

  return {
    archetype: 'spiral-skydeck',
    title: 'C · Spiral Sky-Deck & Biosphere',
    subtitle: 'Cascading railed helical sky-ramp, jump decks & linked geodesic biosphere annex',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(maxExtent),
    scaleVehiclePose: {
      x: Math.cos(baseYaw) * (spiralR + 10.5),
      y: 0,
      z: Math.sin(baseYaw) * (spiralR + 10.5),
      yaw: -baseYaw - chirality * Math.PI * 0.5,
    },
  }
}

/**
 * Archetype D: Enclosed Drive-In Outpost Pavilion Hangar + Railed Conservatory Wing.
 */
function buildPavilionHangar(seed: number, palette: ArchPalette): SpaceBasePlan {
  const lunar = palette.id === 'moon'
  const next = archRng(seed ^ 0x4d5e6f7a)
  const primitives: ArchPrimitive[] = []

  const halfW = range(next, 13.5, 16.0)
  const length = range(next, 34, 40)
  const ceilingH = range(next, 12.2, 14.4)
  const ribCount = rangeInt(next, 5, 7)
  const yaw = range(next, -0.35, 0.35)
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const toW = (lx: number, ly: number, lz: number): [number, number, number] => [
    lx * cosY + lz * sinY, ly, -lx * sinY + lz * cosY,
  ]

  const apronR = Math.max(halfW, length * 0.5) + 12
  primitives.push({
    kind: 'plinth', x: 0, y: 0.25, z: 0,
    topRadius: apronR + 2.0, bottomRadius: apronR + 10.0, depth: 9.0, sides: 16, yaw,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.25, z: 0, radius: apronR, sides: 16, thickness: 0.5, glowRim: true,
  })

  // Exact roof top elevation matches emitRoom (`room.y + ceilingHeight + 1.0`).
  const roomY = 0.35
  const roofY = roomY + ceilingH + 1.0
  const flankSide = next() < 0.5 ? 1 : -1
  const rampLandZ = length * 0.32
  const bridgeZ = -length * 0.24

  // Open roof side guardrails at BOTH exterior ramp landings and the flanking biosphere skybridge mouth!
  const [bridgeGapX, , bridgeGapZ] = toW(flankSide * (halfW * 0.96), 0, bridgeZ)
  const roomRailGaps: RailGap[] = [
    { x: bridgeGapX, z: bridgeGapZ, radius: 6.4 },
    // Only the far side's ramp lands on the roof; the flank side's ramp joins the skybridge (below).
    ...([-flankSide] as const).map((side) => {
      const [gx, , gz] = toW(side * (halfW * 0.96), 0, rampLandZ)
      return { x: gx, z: gz, radius: 7.2 }
    }),
  ]

  // Main enclosed drive-through pavilion hangar hall with skylight oculus, interior balconies & open roof rail gaps.
  primitives.push({
    kind: 'room',
    x: 0, y: roomY, z: 0,
    yaw,
    halfWidth: halfW,
    length,
    ceilingHeight: ceilingH,
    wallThickness: 2.2,
    portalHalfWidth: 6.4,
    portalHeight: 7.8,
    skylight: true,
    ribCount,
    interiorBalconies: true,
    railGaps: roomRailGaps,
  })

  // Dramatic sweeping gateway arches framing both hangar drive-through portals.
  for (const end of [-1, 1]) {
    const [ax, , az] = toW(0, 0, end * (length * 0.5 + (lunar ? 13 : 4.5)))
    primitives.push({
      kind: 'arch',
      x: ax, y: 0, z: az,
      yaw: yaw + (end < 0 ? Math.PI : 0),
      halfSpan: 7.2,
      height: ceilingH + 3.2,
      thickness: 2.0,
      sweep: 4.0,
      glowSpine: true,
    })
  }

  // Twin sweeping exterior ramps climbing outside the hangar walls. The far side's turns inward at
  // `roofY + 0.02` onto the flat roof terrace. The flank side's cannot: the skybridge crosses its
  // path, and climbing beneath it left about 3.5 m of headroom, which stopped the Leviathan (#542).
  // It climbs from the other end of the hall instead and arrives level onto the skybridge's side.
  for (const side of [-1, 1]) {
    if (side === flankSide) {
      const zA = length * 0.5 + 30
      const zB = bridgeZ + 4.6
      const pts: [number, number, number][] = []
      for (let i = 0; i <= 18; i++) {
        const u = i / 18
        const smooth = u * u * (3 - 2 * u)
        pts.push(toW(side * (halfW + 10.5), 0.15 + (roofY + 0.015 - 0.15) * smooth, zA + (zB - zA) * u))
      }
      primitives.push({
        kind: 'ramp', points: pts, halfWidth: 4.7, thickness: 0.95, curbHeight: 0.4,
        supportEvery: 4, glowRails: true, guardRails: true,
      })
      continue
    }
    const rampPts: [number, number, number][] = []
    const zStart = -length * 0.5 - 16.0
    const zTurnStart = rampLandZ - 8.0
    const climbSteps = 14
    const outerX = side * (halfW + 10.5)
    for (let i = 0; i <= climbSteps; i++) {
      const u = i / climbSteps
      const smooth = u * u * (3 - 2 * u)
      const yBlend = u * 0.74 + smooth * 0.26
      const lz = zStart + (zTurnStart - zStart) * u
      const lx = outerX + side * Math.sin(u * Math.PI) * 2.4
      rampPts.push(toW(lx, 0.15 + (roofY + 0.02 - 0.15) * yBlend, lz))
    }
    // Level 90-degree inward curve landing flush onto the roof terrace through the open room railGap.
    const turnSteps = 5
    const landX = side * (halfW * 0.72)
    for (let k = 1; k <= turnSteps; k++) {
      const u = k / turnSteps
      const ang = u * Math.PI * 0.5
      const lx = outerX + (landX - outerX) * (1 - Math.cos(ang))
      const lz = zTurnStart + (rampLandZ - zTurnStart) * Math.sin(ang)
      rampPts.push(toW(lx, roofY + 0.02, lz))
    }
    const [tipX, , tipZ] = toW(landX, roofY + 0.02, rampLandZ)
    primitives.push({
      kind: 'ramp',
      points: rampPts,
      halfWidth: 4.7,
      thickness: 0.95,
      curbHeight: 0.4,
      supportEvery: 4,
      glowRails: true,
      guardRails: true,
      railGaps: [{ x: tipX, z: tipZ, radius: 6.2 }],
    })
  }

  // Rooftop Buckminster Fuller Biosphere Conservatory Dome seated flush at `roofY + 0.06` (clear of skylight center & ramps).
  const roofDomeR = range(next, 5.0, 5.8)
  const [dx, , dz] = toW(0, 0, -length * 0.34)
  // Leave the Moon's skylight terrace open. Its second greenhouse lives on the district satellite.
  const roofGarden = makeBiosphere(next, seed ^ 0x208c, roofDomeR, palette.mist)
  if (!lunar) primitives.push({
    kind: 'dome',
    x: dx, y: roofY + 0.06, z: dz,
    radius: roofDomeR,
    subdivisions: 2,
    haloRing: true,
    biosphere: roofGarden,
  })

  // Connected flanking elevated Grand Biosphere Greenhouse Wing linked from the roof terrace at `roofY`!
  const flankDomeR = range(next, 9.0, 10.8) // its glass, less the lane: 14-18 m across
  const flankDeckR = flankDomeR + 5.4
  const flankLX = flankSide * (halfW + flankDeckR + (lunar ? 30 : 19.5))
  const [bridgeFromX, , bridgeFromZ] = toW(flankSide * (halfW - 0.35), roofY + 0.015, bridgeZ)
  const [bridgeToX, , bridgeToZ] = toW(flankLX - flankSide * (flankDeckR - 0.35), roofY + 0.015, bridgeZ)
  const [fx, , fz] = toW(flankLX, roofY, bridgeZ)

  primitives.push({
    kind: 'skybridge',
    from: [bridgeFromX, roofY + 0.015, bridgeFromZ],
    to: [bridgeToX, roofY + 0.015, bridgeToZ],
    halfWidth: 4.6,
    thickness: 1.0,
    pylons: 2,
    guardRails: true,
    glowRails: true,
  })
  primitives.push({
    kind: 'deck',
    x: fx, y: roofY, z: fz,
    radius: flankDeckR, sides: 16, thickness: 1.15, columns: 6, glowRim: true,
    guardRails: true,
    railOpenings: [{ angle: Math.atan2(bridgeFromZ - fz, bridgeFromX - fx), halfArc: 0.48 }],
  })
  primitives.push({
    kind: 'dome',
    x: fx, y: roofY + 0.1, z: fz,
    radius: flankDeckR - DOME_LANE,
    subdivisions: 3,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x77b2, flankDomeR, palette.mist),
  })

  // Flanking beacon spires positioned strictly outside the exterior ramps and skybridge.
  // Opposite ends of the long elevation. A beacon beside each ramp lined up into
  // a single needle when seen across the hangar, even when both feet were clear.
  if (lunar) {
    const [bx, , bz] = toW(flankSide * 12, 0, -57)
    const [ox, , oz] = toW(flankSide * 46, 0, 39)
    primitives.push(
      { kind: 'spire', x: bx, y: 0, z: bz, baseRadius: 2.6, height: range(next, 46, 52), fins: 4, haloRings: 3 },
      { kind: 'spire', x: ox, y: 0, z: oz, baseRadius: 2.3, height: 26, fins: 3, haloRings: 0, orreryRadius: 11 },
    )
  }
  const spireSideCount = lunar ? 0 : rangeInt(next, 2, 4)
  for (let i = 0; i < spireSideCount; i++) {
    const sx = (i % 2 === 0 ? -1 : 1) * (halfW + range(next, 18.5, 21.5))
    const sz = (i < 2 ? -1 : 1) * (length * 0.44 + range(next, 5, 9))
    const baseR = range(next, 1.9, 2.7)
    const spireH = range(next, 34, 50)
    const fins = rangeInt(next, 3, 5)
    const rings = rangeInt(next, 3, 5)
    const [tx, , tz] = toW(sx, 0, sz)
    const spot = placeClear(tx, tz, baseR + 4.5, primitives)
    if (!spot) continue
    const wx = spot.x, wz = spot.z
    primitives.push({
      kind: 'spire',
      x: wx, y: 0, z: wz,
      baseRadius: baseR,
      height: spireH,
      fins,
      haloRings: rings,
    })
  }

  const [vx, , vz] = toW(0, 0, length * 0.5 + 12.5)
  return {
    archetype: 'pavilion-hangar',
    title: 'D · Pavilion Hangar & Conservatory',
    subtitle: lunar ? 'Open skylight terrace, greenhouse skybridge and freestanding orrery'
      : 'Enclosed skylight hall, railed roof skybridge & twin Buckminster biosphere domes',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(Math.abs(flankLX) + flankDeckR + 3),
    scaleVehiclePose: { x: vx, y: 0, z: vz, yaw },
  }
}

/**
 * Biome-aware deterministic archetype selection.
 *
 * On Desert worlds (`look === 1`, #546), selects from all three approved Arabian Nights geometric
 * onion-dome sanctuaries (`star-pavilion-biosphere`, `celestial-onion-citadel`,
 * `oasis-colonnade-bridge`), featuring the owner's favorite `star-pavilion-biosphere` prominently
 * (guaranteed primary station on default Desert seed 1 and canonical Desert worlds, and paired
 * with a distinct companion sanctuary on every 2-station Desert world).
 */
export function selectSpaceBaseArchetype(
  look: number,
  slotIndex: number,
  seed: number,
  worldSeedValue?: number,
): SpaceBaseArchetypeId {
  const next = archRng((seed | 0) ^ ((look + 1) * 0x45d9f3b) ^ 0x9e3779b9)
  if (Math.round(look) === 1) {
    const others: readonly DesertSanctuaryId[] = ['celestial-onion-citadel', 'oasis-colonnade-bridge']
    const forceStar = worldSeedValue === 1 || seed === 1
    const r0 = next()
    const pick0: DesertSanctuaryId = forceStar || r0 < 0.60
      ? 'star-pavilion-biosphere'
      : r0 < 0.80
        ? 'celestial-onion-citadel'
        : 'oasis-colonnade-bridge'
    if (slotIndex === 0) return pick0
    if (pick0 !== 'star-pavilion-biosphere') return 'star-pavilion-biosphere'
    return others[Math.floor(next() * others.length) % others.length]
  }
  let preferred: readonly BaseArchetypeId[]
  switch (Math.round(look)) {
    case 8: // Mire
      preferred = ['mire-spire-atrium', 'pavilion-hangar', 'geodesic-overpass', 'spiral-skydeck']
      break
    case 2: // Alpine
    case 4: // Ice
      preferred = ['spiral-skydeck', 'geodesic-overpass', 'pavilion-hangar', 'mire-spire-atrium']
      break
    case 3: // Archipelago
      preferred = ['geodesic-overpass', 'spiral-skydeck', 'mire-spire-atrium', 'pavilion-hangar']
      break
    case 6: // Badlands
    case 9: // Ares IV
      preferred = ['pavilion-hangar', 'geodesic-overpass', 'spiral-skydeck', 'mire-spire-atrium']
      break
    default: // Volcanic, Obsidian, Moon
      preferred = ['geodesic-overpass', 'mire-spire-atrium', 'spiral-skydeck', 'pavilion-hangar']
      break
  }
  const pick0 = next() < 0.72 ? preferred[0] : preferred[1]
  if (slotIndex === 0) return pick0
  const remaining = BASE_ARCHETYPE_IDS.filter(id => id !== pick0)
  const altPref = preferred.find(id => id !== pick0) ?? remaining[0]
  return next() < 0.65 ? altPref : remaining[Math.floor(next() * remaining.length) % remaining.length]
}

/** Generate a deterministic procedural `SpaceBasePlan` from archetype id and integer seed. */
export function generateBaseArchetype(
  archetype: BaseArchetypeId,
  seed: number,
  paletteOverride?: ArchPalette,
): SpaceBasePlan {
  const s = seed | 0
  switch (archetype) {
    case 'mire-spire-atrium':
      return buildMireSpireAtrium(s, paletteOverride ?? ARCH_PALETTES.mire)
    case 'geodesic-overpass':
      return buildGeodesicOverpass(s, paletteOverride ?? ARCH_PALETTES.utopian)
    case 'spiral-skydeck':
      return buildSpiralSkydeck(s, paletteOverride ?? ARCH_PALETTES.alpine)
    case 'pavilion-hangar':
      return buildPavilionHangar(s, paletteOverride ?? ARCH_PALETTES.desert)
  }
}

function isDesertSanctuary(id: SpaceBaseArchetypeId): id is DesertSanctuaryId {
  return (DESERT_SANCTUARY_IDS as readonly string[]).includes(id)
}

/** Generate a biome-harmonized deterministic `SpaceBasePlan` for a live world placement. */
export function generateWorldSpaceBase(
  archetype: SpaceBaseArchetypeId,
  look: number,
  seed: number,
): SpaceBasePlan {
  if (isDesertSanctuary(archetype)) {
    return generateDesertSanctuary(archetype, seed)
  }
  if (archetype === 'ares-railhead') return buildAresRailhead(seed)
  if (archetype === 'tropic-harbour') return buildTropicHarbour(seed)
  if (archetype === 'shard-crown') return buildShardCrown(seed, paletteForLook(look))
  return generateBaseArchetype(archetype, seed, paletteForLook(look))
}
