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
  type DesertSanctuaryId,
  type SpaceBaseArchetypeId,
  type SpaceBasePlan,
  archRng,
  buildArcRampPoints,
  buildLandingArcRampPoints,
  buildStraightRampPoints,
  paletteForLook,
  range,
  rangeInt,
} from './grammar'
import { generateDesertSanctuary } from './desertSanctuary'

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
  const rampJoinA0 = baseYaw + 0.35 + chirality * Math.PI * 0.52
  const rampJoinA1 = baseYaw + Math.PI + 0.35 + chirality * Math.PI * 0.52
  const jumpA = baseYaw + Math.PI * 0.5
  const wingA = baseYaw - Math.PI * 0.5
  primitives.push({
    kind: 'deck',
    x: 0, y: upperY, z: 0,
    radius: upperOuterR, innerRadius: upperInnerR,
    sides: 28, thickness: 1.15, columns: archCount * 2, glowRim: true,
    guardRails: true, railHeight: 1.05,
    railOpenings: [
      { angle: rampJoinA0 - chirality * 0.06, halfArc: 0.34 },
      { angle: rampJoinA1 - chirality * 0.06, halfArc: 0.34 },
      { angle: jumpA, halfArc: 0.24 },
      { angle: wingA, halfArc: 0.24 },
    ],
  })

  // Sweeping curved Mire monolith gateway arches radiating around the sanctuary.
  for (let i = 0; i < archCount; i++) {
    const a = baseYaw + (i / archCount) * Math.PI * 2
    const archR = plazaR * 0.72
    const halfSpan = range(next, 6.2, 7.6)
    const archH = upperY + range(next, 7.5, 12.0)
    primitives.push({
      kind: 'arch',
      x: Math.cos(a) * archR,
      y: 0,
      z: Math.sin(a) * archR,
      yaw: -a + Math.PI * 0.5,
      halfSpan,
      height: archH,
      thickness: range(next, 1.8, 2.4),
      sweep: range(next, 4.5, 7.2),
      glowSpine: true,
    })
  }

  // Twin sweeping outer ribbon ramps climbing outside the upper ring deck before landing flush (#552).
  const rampArc = Math.PI * 0.60
  const rampR = upperOuterR + 6.0
  for (let i = 0; i < 2; i++) {
    const aEnd = i === 0 ? rampJoinA0 : rampJoinA1
    const aStart = aEnd - chirality * rampArc
    primitives.push({
      kind: 'ramp',
      points: buildLandingArcRampPoints({
        cx: 0, cz: 0,
        rStart: rampR + 6.0,
        rClear: upperOuterR + 5.6,
        rLand: upperOuterR - 0.8,
        yStart: 0.15,
        yEnd: upperY,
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

  // Cantilevered launch overlook jutting off the upper ring deck (open jump tip!).
  const deckMidR = (upperOuterR + upperInnerR) * 0.5
  primitives.push({
    kind: 'ramp',
    points: buildStraightRampPoints({
      x0: Math.cos(jumpA) * deckMidR,
      y0: upperY,
      z0: Math.sin(jumpA) * deckMidR,
      x1: Math.cos(jumpA) * (upperOuterR + 14),
      y1: upperY + 3.0,
      z1: Math.sin(jumpA) * (upperOuterR + 14),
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

  // Connected elevated Biosphere Greenhouse Wing linked via a railed skybridge!
  const bioRadius = range(next, 8.6, 10.4) // 17-21 m diameter Buckminster dome
  const bioDeckR = bioRadius + 4.8
  const bioDist = upperOuterR + bioDeckR + 13.5
  const bioX = Math.cos(wingA) * bioDist
  const bioZ = Math.sin(wingA) * bioDist
  primitives.push({
    kind: 'skybridge',
    from: [Math.cos(wingA) * (upperOuterR - 1.5), upperY, Math.sin(wingA) * (upperOuterR - 1.5)],
    to: [Math.cos(wingA) * (bioDist - bioDeckR + 1.5), upperY, Math.sin(wingA) * (bioDist - bioDeckR + 1.5)],
    halfWidth: 4.6,
    thickness: 1.0,
    pylons: 2,
    guardRails: true,
    glowRails: true,
  })
  primitives.push({
    kind: 'deck',
    x: bioX, y: upperY, z: bioZ,
    radius: bioDeckR, sides: 16, thickness: 1.15, columns: 6, glowRim: true,
    guardRails: true,
    railOpenings: [{ angle: wingA + Math.PI, halfArc: 0.42 }],
  })
  primitives.push({
    kind: 'dome',
    x: bioX, y: upperY + 0.1, z: bioZ,
    radius: bioRadius,
    subdivisions: 2,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x51a7, bioRadius, palette.mist),
  })

  // Companion ground-terrace mini-biosphere dome flanking the sanctuary.
  const subA = wingA + chirality * 0.72
  const subDomeR = range(next, 5.8, 7.0)
  const subDist = upperOuterR + 14.5
  const subX = Math.cos(subA) * subDist
  const subZ = Math.sin(subA) * subDist
  primitives.push({
    kind: 'plinth', x: subX, y: 0.45, z: subZ,
    topRadius: subDomeR + 2.6, bottomRadius: subDomeR + 6.8, depth: 8.5, sides: 16,
  })
  primitives.push({
    kind: 'deck', x: subX, y: 0.45, z: subZ, radius: subDomeR + 2.2, sides: 16, thickness: 0.7, glowRim: true,
  })
  primitives.push({
    kind: 'dome',
    x: subX, y: 0.55, z: subZ,
    radius: subDomeR,
    subdivisions: 2,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x82b3, subDomeR, palette.mist),
  })

  // Central soaring bioluminescent beacon spire + glowing sanctuary mini-spires on the rim.
  const mainSpireH = range(next, 46, 60)
  primitives.push({
    kind: 'spire',
    x: 0, y: 0.5, z: 0,
    baseRadius: range(next, 3.0, 3.8),
    height: mainSpireH,
    fins: rangeInt(next, 4, 6),
    haloRings: rangeInt(next, 3, 5),
  })
  const outerSpireCount = rangeInt(next, 3, 4)
  for (let i = 0; i < outerSpireCount; i++) {
    const a = baseYaw + ((i + 0.5) / outerSpireCount) * Math.PI * 2
    const sr = upperOuterR + 1.4
    primitives.push({
      kind: 'spire',
      x: Math.cos(a) * sr,
      y: upperY,
      z: Math.sin(a) * sr,
      baseRadius: range(next, 1.3, 1.8),
      height: range(next, 18, 26),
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
    subtitle: 'Sweeping glowing monolith arches, ring sky-deck, railed biosphere wing & beacon spire',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(bioDist + bioDeckR + 4),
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

  // Sweeping elevated 360-degree drivable overpass loop with futuristic guard railings.
  const loopSteps = 32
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
    halfWidth: 4.9,
    thickness: 1.05,
    underClearance: loopY - 2.2,
    pylons: 8,
    glowRails: true,
    guardRails: true,
  })

  // Sweeping approach ramps from ground onto the elevated overpass ring.
  for (let i = 0; i < rampCount; i++) {
    const aJoin = baseYaw + (i / rampCount) * Math.PI * 2
    const joinY = loopY + Math.sin(aJoin * 2) * 1.05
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
      guardRails: true,
    })
  }

  // Twin linked satellite Buckminster Biosphere Dome observatories connected by railed skybridges!
  let maxExtent = loopR + 16
  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const podA = baseYaw + (sIdx === 0 ? Math.PI * 0.5 : -Math.PI * 0.5)
    const satDomeR = sIdx === 0 ? range(next, 7.6, 9.0) : range(next, 6.2, 7.4)
    const satDeckR = satDomeR + 4.4
    const podDist = loopR + satDeckR + 12.5
    const podY = loopY + Math.sin(podA * 2) * 1.05
    const px = Math.cos(podA) * podDist
    const pz = Math.sin(podA) * podDist
    maxExtent = Math.max(maxExtent, podDist + satDeckR + 3)

    primitives.push({
      kind: 'skybridge',
      from: [Math.cos(podA) * (loopR + 2.5), podY, Math.sin(podA) * (loopR + 2.5)],
      to: [Math.cos(podA) * (podDist - satDeckR + 1.5), podY, Math.sin(podA) * (podDist - satDeckR + 1.5)],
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
      railOpenings: [{ angle: podA + Math.PI, halfArc: 0.45 }],
    })
    primitives.push({
      kind: 'dome',
      x: px, y: podY + 0.1, z: pz,
      radius: satDomeR,
      subdivisions: 2,
      haloRing: true,
      biosphere: makeBiosphere(next, seed ^ (0x6701 + sIdx * 997), satDomeR, palette.mist),
    })
  }

  // Tall glowing sky spires flanking the overpass loop.
  for (let i = 0; i < spireCount; i++) {
    const a = baseYaw + ((i + 0.35) / spireCount) * Math.PI * 2
    const sr = loopR + range(next, 7.5, 10.5)
    primitives.push({
      kind: 'spire',
      x: Math.cos(a) * sr,
      y: 0,
      z: Math.sin(a) * sr,
      baseRadius: range(next, 2.2, 2.9),
      height: range(next, 38, 54),
      fins: rangeInt(next, 3, 5),
      haloRings: rangeInt(next, 3, 5),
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

  // Continuous sweeping multi-turn spiral ribbon ramp with guard railings.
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
    guardRails: true,
  })

  let maxExtent = spiralR + 18
  for (let t = 1; t <= tierCount; t++) {
    const y = t * tierStepY
    const a = baseYaw + chirality * (t * 0.78) * Math.PI * 2
    const isTop = t === tierCount
    const deckR = isTop ? range(next, 14.5, 17.0) : range(next, 10.5, 12.2)
    const offsetR = isTop ? 0 : spiralR - 3.0
    const dx = isTop ? 0 : Math.cos(a) * offsetR
    const dz = isTop ? 0 : Math.sin(a) * offsetR
    const jumpA = a + chirality * 0.55

    primitives.push({
      kind: 'deck',
      x: dx, y, z: dz,
      radius: deckR,
      innerRadius: isTop ? 5.2 : 0,
      sides: isTop ? 16 : 12,
      thickness: 1.1,
      columns: isTop ? 6 : 3,
      glowRim: true,
      guardRails: true,
      railOpenings: [
        { angle: jumpA, halfArc: 0.38 },
        { angle: a + Math.PI, halfArc: 0.45 },
      ],
    })

    // Playful sweeping launch jump kicker wing extending off each sky-deck (open jump lip).
    const startR = isTop ? deckR - 2.0 : offsetR
    const startX = isTop ? Math.cos(jumpA) * startR : dx
    const startZ = isTop ? Math.sin(jumpA) * startR : dz
    primitives.push({
      kind: 'ramp',
      points: buildStraightRampPoints({
        x0: startX, y0: y, z0: startZ,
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

    // From tier 1, connect an elevated railed skybridge out to a grand Buckminster Biosphere Annex!
    if (t === 1) {
      const annexA = a
      const annexDomeR = range(next, 8.8, 10.4)
      const annexDeckR = annexDomeR + 4.6
      const annexDist = offsetR + deckR + annexDeckR + 13.5
      const ax = Math.cos(annexA) * annexDist
      const az = Math.sin(annexA) * annexDist
      maxExtent = Math.max(maxExtent, annexDist + annexDeckR + 3)

      primitives.push({
        kind: 'skybridge',
        from: [Math.cos(annexA) * (offsetR + deckR - 1.5), y, Math.sin(annexA) * (offsetR + deckR - 1.5)],
        to: [Math.cos(annexA) * (annexDist - annexDeckR + 1.5), y, Math.sin(annexA) * (annexDist - annexDeckR + 1.5)],
        halfWidth: 4.6,
        thickness: 1.0,
        pylons: 2,
        guardRails: true,
        glowRails: true,
      })
      primitives.push({
        kind: 'deck',
        x: ax, y, z: az,
        radius: annexDeckR, sides: 16, thickness: 1.1, columns: 6, glowRim: true,
        guardRails: true,
        railOpenings: [{ angle: annexA + Math.PI, halfArc: 0.42 }],
      })
      primitives.push({
        kind: 'dome',
        x: ax, y: y + 0.1, z: az,
        radius: annexDomeR,
        subdivisions: 2,
        haloRing: true,
        biosphere: makeBiosphere(next, seed ^ 0x912d, annexDomeR, palette.mist),
      })
    }
  }

  // Ground companion geodesic biosphere conservatory beside the entry plaza.
  const groundBioA = baseYaw + Math.PI * 0.95
  const groundBioR = range(next, 6.4, 7.8)
  const groundBioDist = spiralR + 12.5
  const gbx = Math.cos(groundBioA) * groundBioDist
  const gbz = Math.sin(groundBioA) * groundBioDist
  maxExtent = Math.max(maxExtent, groundBioDist + groundBioR + 5)
  primitives.push({
    kind: 'plinth', x: gbx, y: 0.4, z: gbz,
    topRadius: groundBioR + 2.8, bottomRadius: groundBioR + 7.2, depth: 8.5, sides: 16,
  })
  primitives.push({
    kind: 'deck', x: gbx, y: 0.4, z: gbz, radius: groundBioR + 2.5, sides: 16, thickness: 0.7, glowRim: true,
  })
  primitives.push({
    kind: 'dome',
    x: gbx, y: 0.5, z: gbz,
    radius: groundBioR,
    subdivisions: 2,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x44f1, groundBioR, palette.mist),
  })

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
    const tr = spiralR + range(next, 11, 14.5)
    primitives.push({
      kind: 'spire',
      x: Math.cos(a) * tr,
      y: 0,
      z: Math.sin(a) * tr,
      baseRadius: range(next, 1.5, 2.2),
      height: range(next, 24, 36),
      fins: 3,
      haloRings: rangeInt(next, 2, 4),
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

  // Twin sweeping exterior ramps with guard railings climbing onto the hangar roof sky-terrace.
  const roofY = ceilingH + 0.8
  for (const side of [-1, 1]) {
    const rampPts: [number, number, number][] = []
    const steps = 16
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const smooth = t * t * (3 - 2 * t)
      const yBlend = t * 0.74 + smooth * 0.26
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
      guardRails: true,
    })
  }

  // Rooftop Buckminster Fuller Biosphere Conservatory Dome.
  const roofDomeR = range(next, 6.2, 7.6)
  const [dx, , dz] = toW(0, 0, -length * 0.26)
  primitives.push({
    kind: 'dome',
    x: dx, y: roofY + 0.15, z: dz,
    radius: roofDomeR,
    subdivisions: 2,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x208c, roofDomeR, palette.mist),
  })

  // Connected flanking elevated Grand Biosphere Greenhouse Wing linked from the roof terrace by a railed skybridge!
  const flankSide = next() < 0.5 ? 1 : -1
  const flankDomeR = range(next, 9.0, 10.8) // 18-22 m diameter
  const flankDeckR = flankDomeR + 4.5
  const flankLX = flankSide * (halfW + flankDeckR + 15.5)
  const [bridgeFromX, , bridgeFromZ] = toW(flankSide * (halfW - 0.5), roofY, 0)
  const [bridgeToX, , bridgeToZ] = toW(flankLX - flankSide * (flankDeckR - 1.5), roofY, 0)
  const [fx, , fz] = toW(flankLX, roofY, 0)

  primitives.push({
    kind: 'skybridge',
    from: [bridgeFromX, roofY, bridgeFromZ],
    to: [bridgeToX, roofY, bridgeToZ],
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
    railOpenings: [{ angle: Math.atan2(bridgeFromZ - fz, bridgeFromX - fx), halfArc: 0.45 }],
  })
  primitives.push({
    kind: 'dome',
    x: fx, y: roofY + 0.1, z: fz,
    radius: flankDomeR,
    subdivisions: 3,
    haloRing: true,
    biosphere: makeBiosphere(next, seed ^ 0x77b2, flankDomeR, palette.mist),
  })

  const spireSideCount = rangeInt(next, 2, 4)
  for (let i = 0; i < spireSideCount; i++) {
    const sx = (i % 2 === 0 ? -1 : 1) * (halfW + range(next, 7.5, 11.0))
    const sz = (i < 2 ? -1 : 1) * (length * 0.38 + range(next, 3, 8))
    const [wx, , wz] = toW(sx, 0, sz)
    primitives.push({
      kind: 'spire',
      x: wx, y: 0, z: wz,
      baseRadius: range(next, 1.9, 2.7),
      height: range(next, 34, 50),
      fins: rangeInt(next, 3, 5),
      haloRings: rangeInt(next, 3, 5),
    })
  }

  const [vx, , vz] = toW(0, 0, length * 0.5 + 12.5)
  return {
    archetype: 'pavilion-hangar',
    title: 'D · Pavilion Hangar & Conservatory',
    subtitle: 'Enclosed skylight hall, railed roof skybridge & twin Buckminster biosphere domes',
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
  return generateBaseArchetype(archetype, seed, paletteForLook(look))
}
