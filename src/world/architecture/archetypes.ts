/**
 * Four playful, non-militant, explorational utopian sci-fi procedural base archetypes (#542).
 *
 * Strictly prototype / preview core in Phase 1 (NOT wired into live world generation yet so the
 * owner can inspect multi-seed visual previews and lock shape & direction first).
 *
 * Archetypes:
 *   A  mire-spire-atrium   Sweeping bioluminescent Mire swamp-monolith spire atrium + multi-level ramps
 *   B  geodesic-overpass   Classic utopian geodesic observatory dome + elevated overpass loop + twin spires
 *   C  spiral-skydeck      Playful multi-layer spiral ribbon sky-deck & jump sanctuary + beacon towers
 *   D  pavilion-hangar     Enclosed drive-in canyon/marsh outpost hangar + skylight + interior balconies + roof ramps
 */
import {
  ARCH_PALETTES,
  type ArchPalette,
  type ArchPrimitive,
  type BaseArchetypeId,
  type SpaceBasePlan,
  archRng,
  buildArcRampPoints,
  buildStraightRampPoints,
  range,
  rangeInt,
} from './grammar'

/**
 * Archetype A: Mire Bioluminescent Monolith Spire-Atrium.
 * Sweeping curved glowing gateway monolith arches surround a multi-level circular sanctuary
 * with sweeping outer deck ramps and a soaring central bioluminescent spire.
 */
function buildMireSpireAtrium(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x1a2b3c4d)
  const primitives: ArchPrimitive[] = []

  const plazaR = range(next, 24, 29)
  const upperY = range(next, 7.2, 9.2)
  const upperOuterR = plazaR + range(next, 6.5, 9.5)
  const upperInnerR = upperOuterR - range(next, 9.5, 11.2)
  const archCount = rangeInt(next, 3, 5)
  const chirality = next() < 0.5 ? 1 : -1
  const baseYaw = range(next, 0, Math.PI * 2)

  // Ground sanctuary plaza + raised glowing ring sky-deck above.
  primitives.push({
    kind: 'deck', x: 0, y: 0.35, z: 0, radius: plazaR, sides: 24, thickness: 0.7, glowRim: true,
  })
  primitives.push({
    kind: 'deck',
    x: 0, y: upperY, z: 0,
    radius: upperOuterR, innerRadius: upperInnerR,
    sides: 28, thickness: 1.15, columns: archCount * 2, glowRim: true,
  })

  // Sweeping curved Mire monolith gateway arches radiating around the sanctuary.
  for (let i = 0; i < archCount; i++) {
    const a = baseYaw + (i / archCount) * Math.PI * 2
    const archR = plazaR * 0.72
    const halfSpan = range(next, 6.2, 7.6)
    const archH = upperY + range(next, 7.5, 12.5)
    primitives.push({
      kind: 'arch',
      x: Math.cos(a) * archR,
      y: 0,
      z: Math.sin(a) * archR,
      yaw: -a + Math.PI * 0.5,
      halfSpan,
      height: archH,
      thickness: range(next, 1.8, 2.5),
      sweep: range(next, 4.5, 7.5),
      glowSpine: true,
    })
  }

  // Twin sweeping outer ribbon ramps climbing from ground level onto the elevated ring deck.
  const rampArc = Math.PI * 0.52
  const rampR = upperOuterR + 5.5
  for (let i = 0; i < 2; i++) {
    const aStart = baseYaw + i * Math.PI + 0.35
    const aEnd = aStart + chirality * rampArc
    primitives.push({
      kind: 'ramp',
      points: buildArcRampPoints({
        cx: 0, cz: 0,
        rStart: rampR + 4.5,
        rEnd: (upperOuterR + upperInnerR) * 0.5,
        yStart: 0.15,
        yEnd: upperY,
        aStart,
        aEnd,
        steps: 16,
      }),
      halfWidth: 4.8,
      thickness: 0.9,
      curbHeight: 0.4,
      supportEvery: 4,
      glowRails: true,
    })
  }

  // Playful cantilevered launch overlook jutting off the upper ring deck.
  const jumpA = baseYaw + Math.PI * 0.5
  const deckMidR = (upperOuterR + upperInnerR) * 0.5
  primitives.push({
    kind: 'ramp',
    points: buildStraightRampPoints({
      x0: Math.cos(jumpA) * deckMidR,
      y0: upperY,
      z0: Math.sin(jumpA) * deckMidR,
      x1: Math.cos(jumpA) * (upperOuterR + 14),
      y1: upperY + 3.2,
      z1: Math.sin(jumpA) * (upperOuterR + 14),
      steps: 6,
    }),
    halfWidth: 4.6,
    thickness: 0.95,
    curbHeight: 0.35,
    supportEvery: 3,
    glowRails: true,
  })

  // Central soaring bioluminescent beacon spire + glowing sanctuary mini-spires on the rim.
  const mainSpireH = range(next, 46, 62)
  primitives.push({
    kind: 'spire',
    x: 0, y: 0.5, z: 0,
    baseRadius: range(next, 3.0, 3.8),
    height: mainSpireH,
    fins: rangeInt(next, 4, 6),
    haloRings: rangeInt(next, 3, 5),
  })
  const outerSpireCount = rangeInt(next, 3, 5)
  for (let i = 0; i < outerSpireCount; i++) {
    const a = baseYaw + ((i + 0.5) / outerSpireCount) * Math.PI * 2
    const sr = upperOuterR + 1.4
    primitives.push({
      kind: 'spire',
      x: Math.cos(a) * sr,
      y: upperY,
      z: Math.sin(a) * sr,
      baseRadius: range(next, 1.3, 1.8),
      height: range(next, 18, 28),
      fins: 4,
      haloRings: rangeInt(next, 2, 3),
      leanX: -Math.cos(a) * 1.4,
      leanZ: -Math.sin(a) * 1.4,
    })
  }

  const entryA = baseYaw + 0.35
  return {
    archetype: 'mire-spire-atrium',
    title: 'A · Mire Spire Atrium',
    subtitle: 'Sweeping glowing monolith arches, ring sky-deck & soaring beacon spire',
    seed,
    palette,
    primitives,
    scaleVehiclePose: {
      x: Math.cos(entryA) * (rampR + 9.5),
      y: 0,
      z: Math.sin(entryA) * (rampR + 9.5),
      yaw: -entryA - Math.PI * 0.5,
    },
  }
}

/**
 * Archetype B: Utopian Geodesic Observatory & Overpass Loop.
 * Large central drive-through geodesic dome surrounded by a sweeping elevated drivable overpass
 * circuit, wide approach ramps, and tall luminous utopian sky spires.
 */
function buildGeodesicOverpass(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x2b3c4d5e)
  const primitives: ArchPrimitive[] = []

  const domeR = range(next, 14.5, 17.5)
  const loopR = domeR + range(next, 14.0, 18.5)
  const loopY = range(next, 8.6, 10.6)
  const rampCount = rangeInt(next, 2, 3)
  const baseYaw = range(next, 0, Math.PI * 2)
  const spireCount = rangeInt(next, 2, 4)

  // Ground courtyard pad + central drive-through utopian geodesic observatory dome.
  primitives.push({
    kind: 'deck', x: 0, y: 0.3, z: 0, radius: domeR + 8.5, sides: 24, thickness: 0.6, glowRim: true,
  })
  primitives.push({
    kind: 'dome',
    x: 0, y: 0.4, z: 0,
    radius: domeR,
    subdivisions: 2,
    portalHalfWidth: 5.2,
    portalHeight: 6.2,
    portalAxes: 4,
    haloRing: true,
  })

  // Sweeping elevated 360-degree drivable overpass loop ringing the geodesic dome.
  const loopSteps = 32
  const loopPts: [number, number, number][] = []
  for (let i = 0; i < loopSteps; i++) {
    const a = baseYaw + (i / loopSteps) * Math.PI * 2
    // Playful gentle wave height modulation along the sky loop (keeps slope well below 10 deg).
    const wave = Math.sin(a * 2) * 1.15
    loopPts.push([Math.cos(a) * loopR, loopY + wave, Math.sin(a) * loopR])
  }
  primitives.push({
    kind: 'overpass',
    points: loopPts,
    closed: true,
    halfWidth: 4.9,
    thickness: 1.05,
    underClearance: loopY - 2.2,
    pylons: 8,
    glowRails: true,
  })

  // Sweeping approach ramps from ground onto the elevated overpass ring + cantilevered observation deck.
  for (let i = 0; i < rampCount; i++) {
    const aJoin = baseYaw + (i / rampCount) * Math.PI * 2
    const joinY = loopY + Math.sin(aJoin * 2) * 1.15
    const aStart = aJoin - 0.88
    primitives.push({
      kind: 'ramp',
      points: buildArcRampPoints({
        cx: 0, cz: 0,
        rStart: loopR + 13.5,
        rEnd: loopR,
        yStart: 0.15,
        yEnd: joinY,
        aStart,
        aEnd: aJoin,
        steps: 14,
      }),
      halfWidth: 4.6,
      thickness: 0.9,
      curbHeight: 0.38,
      supportEvery: 4,
      glowRails: true,
    })
  }

  // Secondary playful mini-dome observatory perched on an elevated side deck off the loop.
  const podA = baseYaw + Math.PI * 0.5
  const podR = loopR + 9.5
  const podY = loopY + Math.sin(podA * 2) * 1.15
  primitives.push({
    kind: 'deck',
    x: Math.cos(podA) * podR,
    y: podY,
    z: Math.sin(podA) * podR,
    radius: 9.2,
    sides: 12,
    thickness: 1.0,
    columns: 4,
    glowRim: true,
  })
  primitives.push({
    kind: 'dome',
    x: Math.cos(podA) * podR,
    y: podY + 0.5,
    z: Math.sin(podA) * podR,
    radius: 6.2,
    subdivisions: 1,
    haloRing: true,
  })

  // Tall glowing sky spires flanking the overpass loop.
  for (let i = 0; i < spireCount; i++) {
    const a = baseYaw + ((i + 0.35) / spireCount) * Math.PI * 2
    const sr = loopR + range(next, 7.5, 11.0)
    primitives.push({
      kind: 'spire',
      x: Math.cos(a) * sr,
      y: 0,
      z: Math.sin(a) * sr,
      baseRadius: range(next, 2.2, 3.0),
      height: range(next, 38, 56),
      fins: rangeInt(next, 3, 5),
      haloRings: rangeInt(next, 3, 5),
    })
  }

  const entryA = baseYaw - 0.88
  return {
    archetype: 'geodesic-overpass',
    title: 'B · Geodesic Observatory & Overpass',
    subtitle: 'Drive-through geodesic dome, 360° sky-loop & utopian beacon spires',
    seed,
    palette,
    primitives,
    scaleVehiclePose: {
      x: Math.cos(entryA) * (loopR + 18),
      y: 0,
      z: Math.sin(entryA) * (loopR + 18),
      yaw: -entryA - Math.PI * 0.5,
    },
  }
}

/**
 * Archetype C: Spiral Ribbon Sky-Deck & Jump Sanctuary.
 * Playful multi-layer helical ribbon ramp coiling around a luminous central crystal beacon tower,
 * linking stacked sky-decks with sweeping launch jump wings.
 */
function buildSpiralSkydeck(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x3c4d5e6f)
  const primitives: ArchPrimitive[] = []

  const chirality = next() < 0.5 ? 1 : -1
  const tierCount = rangeInt(next, 2, 3)
  const tierStepY = range(next, 7.6, 8.8)
  const spiralR = range(next, 20.5, 24.5)
  const baseYaw = range(next, 0, Math.PI * 2)

  // Ground entry plaza.
  primitives.push({
    kind: 'deck', x: 0, y: 0.35, z: 0, radius: spiralR - 4.5, sides: 20, thickness: 0.7, glowRim: true,
  })

  // Continuous sweeping multi-turn spiral ribbon ramp climbing all the way to the top sky-deck.
  const totalRise = tierCount * tierStepY
  const totalTurns = tierCount * 0.78
  const spiralSteps = tierCount * 22
  primitives.push({
    kind: 'ramp',
    points: buildArcRampPoints({
      cx: 0, cz: 0,
      rStart: spiralR + 5.0,
      rEnd: spiralR - 2.5,
      yStart: 0.15,
      yEnd: totalRise,
      aStart: baseYaw,
      aEnd: baseYaw + chirality * totalTurns * Math.PI * 2,
      steps: spiralSteps,
    }),
    halfWidth: 4.8,
    thickness: 1.0,
    curbHeight: 0.45,
    supportEvery: 5,
    glowRails: true,
  })

  // Intermediate cantilevered viewing/jump decks and top crown sky-deck.
  for (let t = 1; t <= tierCount; t++) {
    const y = t * tierStepY
    const a = baseYaw + chirality * (t * 0.78) * Math.PI * 2
    const isTop = t === tierCount
    const deckR = isTop ? range(next, 14.5, 17.5) : range(next, 10.5, 12.5)
    const offsetR = isTop ? 0 : spiralR - 3.0
    primitives.push({
      kind: 'deck',
      x: isTop ? 0 : Math.cos(a) * offsetR,
      y,
      z: isTop ? 0 : Math.sin(a) * offsetR,
      radius: deckR,
      innerRadius: isTop ? 5.2 : 0,
      sides: isTop ? 16 : 10,
      thickness: 1.1,
      columns: isTop ? 6 : 3,
      glowRim: true,
    })

    // Playful sweeping launch jump kicker wing extending off each sky-deck.
    const jumpA = a + chirality * 0.55
    const startR = isTop ? deckR - 2.0 : offsetR
    const startX = isTop ? Math.cos(jumpA) * startR : Math.cos(a) * offsetR
    const startZ = isTop ? Math.sin(jumpA) * startR : Math.sin(a) * offsetR
    primitives.push({
      kind: 'ramp',
      points: buildStraightRampPoints({
        x0: startX, y0: y, z0: startZ,
        x1: startX + Math.cos(jumpA) * 16.5,
        y1: y + 3.6,
        z1: startZ + Math.sin(jumpA) * 16.5,
        steps: 6,
      }),
      halfWidth: 4.5,
      thickness: 0.9,
      curbHeight: 0.35,
      supportEvery: 3,
      glowRails: true,
    })
  }

  // Central sky-reaching beacon spire rising through the hollow top sky-deck oculus.
  primitives.push({
    kind: 'spire',
    x: 0, y: 0.4, z: 0,
    baseRadius: 3.4,
    height: totalRise + range(next, 26, 38),
    fins: rangeInt(next, 4, 6),
    haloRings: rangeInt(next, 4, 6),
  })

  // Surrounding playful beacon needle towers marking the jump landing zone.
  const towerCount = rangeInt(next, 3, 4)
  for (let i = 0; i < towerCount; i++) {
    const a = baseYaw + ((i + 0.4) / towerCount) * Math.PI * 2
    const tr = spiralR + range(next, 11, 15)
    primitives.push({
      kind: 'spire',
      x: Math.cos(a) * tr,
      y: 0,
      z: Math.sin(a) * tr,
      baseRadius: range(next, 1.5, 2.2),
      height: range(next, 24, 38),
      fins: 3,
      haloRings: rangeInt(next, 2, 4),
    })
  }

  return {
    archetype: 'spiral-skydeck',
    title: 'C · Spiral Ribbon Sky-Deck',
    subtitle: 'Cascading helical sky-ramp, stacked jump decks & beacon towers',
    seed,
    palette,
    primitives,
    scaleVehiclePose: {
      x: Math.cos(baseYaw) * (spiralR + 10.5),
      y: 0,
      z: Math.sin(baseYaw) * (spiralR + 10.5),
      yaw: -baseYaw - chirality * Math.PI * 0.5,
    },
  }
}

/**
 * Archetype D: Enclosed Drive-In Outpost Pavilion Hangar.
 * Curved-rib sunlit exploration hangar with huge arched drive-through portals, an open skylight
 * oculus, interior balcony mezzanines, and sweeping exterior ramps climbing onto the roof deck.
 */
function buildPavilionHangar(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x4d5e6f7a)
  const primitives: ArchPrimitive[] = []

  const halfW = range(next, 13.5, 16.5)
  const length = range(next, 34, 42)
  const ceilingH = range(next, 12.5, 15.0)
  const ribCount = rangeInt(next, 5, 8)
  const yaw = range(next, -0.35, 0.35)
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const toW = (lx: number, ly: number, lz: number): [number, number, number] => [
    lx * cosY + lz * sinY, ly, -lx * sinY + lz * cosY,
  ]

  // Broad ground apron pad around the hangar.
  primitives.push({
    kind: 'deck', x: 0, y: 0.25, z: 0, radius: Math.max(halfW, length * 0.5) + 12, sides: 16, thickness: 0.5, glowRim: true,
  })

  // Main enclosed drive-through pavilion hangar hall with skylight oculus & interior balconies.
  primitives.push({
    kind: 'room',
    x: 0, y: 0.35, z: 0,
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
  })

  // Dramatic sweeping gateway arches framing both hangar drive-through portals.
  for (const end of [-1, 1]) {
    const [ax, , az] = toW(0, 0, end * (length * 0.5 + 4.5))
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

  // Twin sweeping exterior ramps climbing from ground level onto the hangar roof sky-terrace.
  const roofY = ceilingH + 0.8
  for (const side of [-1, 1]) {
    const rampPts: [number, number, number][] = []
    const steps = 16
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const smooth = t * t * (3 - 2 * t)
      const yBlend = t * 0.74 + smooth * 0.26
      // Sweep from front-flank outward and curve smoothly up onto the roof edge.
      const lx = side * (halfW + 9.0 + Math.sin(t * Math.PI) * 5.5 - t * 6.5)
      const lz = side * (length * 0.5 + 14.0 - t * (length + 14.0))
      rampPts.push(toW(lx, 0.15 + roofY * yBlend, lz))
    }
    primitives.push({
      kind: 'ramp',
      points: rampPts,
      halfWidth: 4.7,
      thickness: 0.95,
      curbHeight: 0.4,
      supportEvery: 4,
      glowRails: true,
    })
  }

  // Playful rooftop glass conservatory dome + twin sky-reaching beacon spires flanking the hangar.
  const [dx, , dz] = toW(0, 0, -length * 0.28)
  primitives.push({
    kind: 'dome',
    x: dx, y: roofY + 0.2, z: dz,
    radius: range(next, 5.5, 7.2),
    subdivisions: 1,
    haloRing: true,
  })
  const spireSideCount = rangeInt(next, 2, 4)
  for (let i = 0; i < spireSideCount; i++) {
    const sx = (i % 2 === 0 ? -1 : 1) * (halfW + range(next, 7.5, 11.5))
    const sz = (i < 2 ? -1 : 1) * (length * 0.35 + range(next, 2, 8))
    const [wx, , wz] = toW(sx, 0, sz)
    primitives.push({
      kind: 'spire',
      x: wx, y: 0, z: wz,
      baseRadius: range(next, 1.9, 2.7),
      height: range(next, 34, 52),
      fins: rangeInt(next, 3, 5),
      haloRings: rangeInt(next, 3, 5),
    })
  }

  const [vx, , vz] = toW(0, 0, length * 0.5 + 12.5)
  return {
    archetype: 'pavilion-hangar',
    title: 'D · Drive-In Pavilion Hangar',
    subtitle: 'Enclosed skylight hall, interior balconies, rooftop dome & sweeping side ramps',
    seed,
    palette,
    primitives,
    scaleVehiclePose: { x: vx, y: 0, z: vz, yaw },
  }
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
