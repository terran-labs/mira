/**
 * Futuristic Arabian Nights Desert Sanctuary procedural archetypes (#546, extending #542).
 *
 * Celebrates classic Islamic / Arabian Nights sacred temple geometry (ribbed bulbous onion domes,
 * pointed ogee & horseshoe drive-through arches, fluted cantilevered minaret sky-spires,
 * procedural 8-fold & 12-fold girih star filigree, and reflective turquoise oasis courts) fused
 * with playful futuristic sci-fi drivability (Omega Leviathan clearance >= 4.2 m half-width,
 * >= 4.0 m ceiling, <= 26 deg ramp slope).
 *
 * Previews first (NOT wired into default live Desert world generation yet until owner selection).
 *
 * Three distinct artistic archetypes:
 *   A  celestial-onion-citadel   Grand ribbed turquoise-and-gold onion dome, 4 towering minarets,
 *                                monumental ogee pishtaq gateways & curved elevated terrace ramp
 *   B  oasis-colonnade-bridge    Twin pearlescent & lapis onion domes linked by a soaring pointed-arch
 *                                colonnade skybridge over a reflective oasis court + twin ramps
 *   C  star-pavilion-biosphere   Gilded onion-dome star pavilion linked by railed skybridges to twin
 *                                Buckminster Fuller oasis biosphere greenhouse domes + spiral ramp
 */
import {
  DOME_LANE,
  type ArchPalette,
  type ArchPrimitive,
  type BiosphereSpec,
  type DesertSanctuaryId,
  type SpaceBasePlan,
  archRng,
  buildLandingArcRampPoints,
  buildStraightRampPoints,
  findClearSpot,
  isClearOfDrivables,
  range,
  rangeInt,
} from './grammar'

export const DESERT_SANCTUARY_PALETTES: Readonly<Record<'celestialAlabaster' | 'lapisGold' | 'gildedOasis', ArchPalette>> = {
  celestialAlabaster: {
    id: 'celestialAlabaster',
    label: 'Celestial Alabaster, Turquoise & Gold',
    shell: '#f5ede0',
    deck: '#e2d0b4',
    glass: '#5ce0ec',
    glow: '#ffcf66',
    trim: '#138299',
    accent: '#e6b144',
    foliage: '#2eb872',
    soil: '#6b4a30',
    blossom: '#ff9642',
    mist: '#74f0e8',
    skyTop: '#1f4b82',
    skyHorizon: '#f4c58a',
    ground: '#c99b68',
  },
  lapisGold: {
    id: 'lapisGold',
    label: 'Pearlescent Marble, Persian Lapis & Starlight',
    shell: '#f4ece1',
    deck: '#dcc5a4',
    glass: '#54d4e6',
    glow: '#ffca57',
    trim: '#1b4d96',
    accent: '#efb846',
    foliage: '#2eb57a',
    soil: '#63432d',
    blossom: '#ff8a54',
    mist: '#7adcf5',
    skyTop: '#1a3f78',
    skyHorizon: '#efb87c',
    ground: '#c49462',
  },
  gildedOasis: {
    id: 'gildedOasis',
    label: 'Sunlit Sandstone, Burnished Gold & Oasis Emerald',
    shell: '#f6ecdc',
    deck: '#e0c9a8',
    glass: '#64e6eb',
    glow: '#52f2de',
    trim: '#167c8c',
    accent: '#e8aa42',
    foliage: '#2cc26e',
    soil: '#6a492e',
    blossom: '#ffaa46',
    mist: '#88f5e6',
    skyTop: '#24588e',
    skyHorizon: '#f5cb92',
    ground: '#cc9d6a',
  },
}

function makeOasisBiosphere(next: () => number, seed: number, radius: number, mistColor: string): BiosphereSpec {
  const sc = Math.max(0.7, radius / 9.2)
  return {
    seed: (seed ^ Math.floor(next() * 0x7fffffff)) >>> 0,
    terraces: radius >= 8.5 ? 3 : 2,
    ferns: Math.max(8, Math.round(13 * sc)),
    succulents: Math.max(6, Math.round(11 * sc)),
    blossoms: Math.max(6, Math.round(10 * sc)),
    butterflies: Math.max(12, Math.round(22 * sc)),
    mistColor,
  }
}

/**
 * Archetype A: Celestial Onion-Dome Citadel & Courtyard.
 * Grand central ribbed turquoise-and-gold onion dome flanked by four towering fluted minarets,
 * monumental pointed ogee drive-through pishtaq gateways, reflective oasis forecourt, and a
 * sweeping curved elevated terrace ramp wrapping around the sanctuary.
 */
function buildCelestialOnionCitadel(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x546a1001)
  const primitives: ArchPrimitive[] = []

  const plazaR = range(next, 31, 35)
  const domeR = range(next, 13.4, 15.2)
  const drumH = range(next, 8.6, 10.0)
  const domeH = range(next, 16.5, 19.5)
  const ribs = rangeInt(next, 8, 10) * 2 // 16, 18, or 20 crisp symmetric ribs
  const turretH = range(next, 44, 54)
  const baseYaw = range(next, -0.22, 0.22)
  const chirality = next() < 0.5 ? 1 : -1

  // Seamless plinth skirt + grand octagonal sanctuary courtyard deck
  primitives.push({
    kind: 'plinth', x: 0, y: 0.4, z: 0,
    topRadius: plazaR + 2.5, bottomRadius: plazaR + 11.0, depth: 9.0, sides: 16, yaw: baseYaw,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.4, z: 0,
    radius: plazaR, sides: 16, thickness: 0.8, yaw: baseYaw, glowRim: true,
  })

  // Grand central ribbed turquoise-and-gold bulbous onion dome with 4-way Leviathan drive-through portals aligned to baseYaw
  primitives.push({
    kind: 'onion-dome',
    x: 0, y: 0.4, z: 0,
    yaw: -baseYaw,
    radius: domeR,
    domeHeight: domeH,
    drumHeight: drumH,
    ribs,
    swell: range(next, 1.18, 1.24),
    finialHeight: range(next, 7.5, 9.5),
    domeRole: 'trim',
    ribRole: 'accent',
    portalHalfWidth: 5.4,
    portalHeight: 7.2,
    portalAxes: 4,
    glowClerestory: true,
  })

  // Glowing 12-fold girih courtyard star rosette inlaid at the sanctuary center
  primitives.push({
    kind: 'girih-rosette',
    x: 0, y: 0.44, z: 0,
    radius: domeR * 0.62,
    points: 12,
    orientation: 'horizontal',
    yaw: baseYaw,
    glowCenter: true,
  })

  // Monumental pointed ogee pishtaq drive-through gateways framing the 4 cardinal sanctuary axes
  const gateDist = domeR + 6.8
  for (let i = 0; i < 4; i++) {
    const a = baseYaw + (i * Math.PI) * 0.5
    const isHero = i === 0 || i === 2
    primitives.push({
      kind: 'ogee-arch',
      x: Math.cos(a) * gateDist,
      y: 0.4,
      z: Math.sin(a) * gateDist,
      yaw: -a + Math.PI * 0.5,
      halfSpan: isHero ? 6.0 : 5.2,
      height: isHero ? 10.6 : 9.0,
      depth: isHero ? 3.4 : 2.6,
      frameWidth: isHero ? 2.8 : 2.2,
      pishtaq: true,
      lantern: true,
      horseshoe: true,
    })
  }

  // Four towering fluted minaret sky-spires at the 4 diagonal citadel corners
  const minaretR = plazaR - 3.5
  for (let i = 0; i < 4; i++) {
    const a = baseYaw + Math.PI * 0.25 + (i * Math.PI) * 0.5
    primitives.push({
      kind: 'minaret',
      x: Math.cos(a) * minaretR,
      y: 0.4,
      z: Math.sin(a) * minaretR,
      baseRadius: range(next, 2.2, 2.6),
      height: turretH + (i % 2 === 0 ? 3.0 : -2.0),
      flutes: 14,
      balconies: rangeInt(next, 2, 3),
      haloRings: rangeInt(next, 2, 3),
      finialHeight: 6.5,
    })
  }

  // Reflective octagonal turquoise oasis basin in the front approach court
  const foreA = baseYaw
  const oasisDist = plazaR + 11.5
  const ox = Math.cos(foreA) * oasisDist
  const oz = Math.sin(foreA) * oasisDist
  primitives.push({
    kind: 'plinth', x: ox, y: 0.3, z: oz,
    topRadius: 11.0, bottomRadius: 16.5, depth: 8.0, sides: 8,
  })
  primitives.push({
    kind: 'deck', x: ox, y: 0.3, z: oz,
    radius: 10.5, sides: 8, thickness: 0.6, glowRim: true,
  })
  primitives.push({
    kind: 'oasis-pool',
    x: ox, y: 0.32, z: oz,
    radius: 7.2,
    sides: 8,
    fountain: true,
  })

  // Sweeping curved sandstone-and-gold elevated terrace ramp wrapping around the citadel to a high cupola deck
  const upperY = range(next, 8.2, 9.4)
  const rampStartA = baseYaw + chirality * 0.62
  const rampEndA = rampStartA + chirality * Math.PI * 0.68
  const deckA = rampEndA + chirality * 0.26
  const deckDist = plazaR + 9.5
  const tx = Math.cos(deckA) * deckDist
  const tz = Math.sin(deckA) * deckDist
  const citadelRampPts = buildLandingArcRampPoints({
    cx: 0, cz: 0,
    rStart: plazaR + 15.0,
    rClear: deckDist + 2.5,
    rLand: deckDist,
    yStart: 0.2,
    yEnd: upperY + 0.02,
    aStart: rampStartA,
    aEnd: deckA - chirality * 0.21,
    steps: 18,
  })
  primitives.push({
    kind: 'ramp',
    points: citadelRampPts,
    halfWidth: 4.8,
    thickness: 1.0,
    curbHeight: 0.4,
    supportEvery: 4,
    glowRails: true,
    guardRails: true,
    railGaps: [{ x: tx, z: tz, radius: 12.2 }],
  })
  const rampTip = citadelRampPts[citadelRampPts.length - 1]
  const citadelEntryAngle = Math.atan2(rampTip[2] - tz, rampTip[0] - tx)
  primitives.push({
    kind: 'deck',
    x: tx, y: upperY, z: tz,
    radius: 12.0, sides: 12, thickness: 1.1, columns: 5, glowRim: true,
    guardRails: true,
    railOpenings: [
      { angle: citadelEntryAngle, halfArc: 0.62 },
      { angle: deckA, halfArc: 0.48 },
    ],
  })
  // Companion pearlescent ribbed onion cupola crowning the elevated lookout balcony (4-way portals aligned with deckA!)
  primitives.push({
    kind: 'onion-dome',
    x: tx, y: upperY + 0.1, z: tz,
    yaw: -deckA,
    radius: 5.2,
    domeHeight: 7.4,
    drumHeight: 4.8,
    ribs: 12,
    swell: 1.20,
    finialHeight: 4.0,
    domeRole: 'shell',
    ribRole: 'accent',
    portalHalfWidth: 4.3,
    portalHeight: 4.4,
    portalAxes: 4,
    glowClerestory: true,
  })
  // Playful desert sky-jump launch wing starting cleanly at the outer terrace rim (zero mid-deck overlap!)
  primitives.push({
    kind: 'ramp',
    points: buildStraightRampPoints({
      x0: tx + Math.cos(deckA) * 11.2,
      y0: upperY + 0.02,
      z0: tz + Math.sin(deckA) * 11.2,
      x1: tx + Math.cos(deckA) * 26.0,
      y1: upperY + 3.4,
      z1: tz + Math.sin(deckA) * 26.0,
      steps: 6,
    }),
    halfWidth: 4.6,
    thickness: 0.9,
    curbHeight: 0.35,
    supportEvery: 3,
    glowRails: true,
    guardRails: true,
    openTip: true,
  })

  // Park Omega Leviathan beside the grand front ogee archway for scale
  const scaleA = foreA + 0.28
  const scaleR = plazaR + 5.5
  return {
    archetype: 'celestial-onion-citadel',
    title: 'A · Celestial Onion-Dome Citadel',
    subtitle: 'Grand ribbed turquoise-and-gold onion dome, 4 towering minarets, ogee pishtaqs & curved terrace ramp',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(deckDist + 23),
    scaleVehiclePose: {
      x: Math.cos(scaleA) * scaleR,
      y: 0.4,
      z: Math.sin(scaleA) * scaleR,
      yaw: -foreA + Math.PI * 0.5,
    },
  }
}

/**
 * Archetype B: Multi-Dome Oasis Colonnade & Minaret Bridge.
 * Twin pearlescent-and-lapis ribbed onion domes perched on opposite terraces joined by a soaring
 * elevated railed colonnade skybridge lined with pointed ogee arches and glowing twilight lanterns,
 * spanning over a reflective desert oasis courtyard with sweeping twin approach ramps.
 */
function buildOasisColonnadeBridge(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x546b2002)
  const primitives: ArchPrimitive[] = []

  const spanHalf = range(next, 24.5, 28.0)
  const bridgeY = range(next, 9.2, 10.6)
  const domeLeftR = range(next, 10.6, 12.2)
  const domeRightR = range(next, 9.2, 10.6)
  const deckLeftR = domeLeftR + 6.5
  const deckRightR = domeRightR + 6.0
  const ribs = rangeInt(next, 8, 10) * 2
  const yaw = range(next, -0.18, 0.18)
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const toW = (lx: number, ly: number, lz: number): [number, number, number] => [
    lx * cosY + lz * sinY, ly, -lx * sinY + lz * cosY,
  ]

  // Central ground courtyard oasis lagoon + broad sandstone court apron
  primitives.push({
    kind: 'plinth', x: 0, y: 0.3, z: 0,
    topRadius: spanHalf + deckLeftR - 2, bottomRadius: spanHalf + deckLeftR + 7, depth: 9.0, sides: 20, yaw,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.3, z: 0,
    radius: spanHalf + deckLeftR - 4, sides: 20, thickness: 0.65, glowRim: true,
  })
  primitives.push({
    kind: 'oasis-pool',
    x: 0, y: 0.32, z: 0,
    radius: range(next, 12.5, 14.5),
    sides: 12,
    fountain: true,
  })
  // Ground-level welcoming pointed ogee portal framing the oasis lagoon view
  const [gwX, , gwZ] = toW(0, 0.3, 18.5)
  primitives.push({
    kind: 'ogee-arch',
    x: gwX, y: 0.3, z: gwZ,
    yaw,
    halfSpan: 6.2,
    height: 10.2,
    depth: 3.0,
    frameWidth: 2.6,
    pishtaq: true,
    lantern: true,
    horseshoe: true,
  })

  // Twin elevated sanctuary terrace decks supporting the twin ribbed onion domes
  const [lx, , lz] = toW(-spanHalf, bridgeY, 0)
  const [rx, , rz] = toW(spanHalf, bridgeY, 0)
  primitives.push({
    kind: 'deck',
    x: lx, y: bridgeY, z: lz,
    radius: deckLeftR, sides: 16, thickness: 1.2, columns: 6, glowRim: true,
    guardRails: true,
    railOpenings: [
      { angle: yaw, halfArc: 0.45 },
      { angle: yaw + Math.PI * 0.5, halfArc: 0.42 },
    ],
  })
  primitives.push({
    kind: 'deck',
    x: rx, y: bridgeY, z: rz,
    radius: deckRightR, sides: 16, thickness: 1.2, columns: 6, glowRim: true,
    guardRails: true,
    railOpenings: [
      { angle: yaw + Math.PI, halfArc: 0.45 },
      { angle: yaw - Math.PI * 0.5, halfArc: 0.42 },
    ],
  })

  // West Grand Pearlescent Alabaster & Gold Onion Dome (drive-through portals aligned with skybridge yaw!)
  primitives.push({
    kind: 'onion-dome',
    x: lx, y: bridgeY + 0.1, z: lz,
    yaw,
    radius: domeLeftR,
    domeHeight: domeLeftR * 1.48,
    drumHeight: 6.4,
    ribs,
    swell: 1.20,
    finialHeight: 7.4,
    domeRole: 'shell',
    ribRole: 'accent',
    portalHalfWidth: 5.0,
    portalHeight: 5.8,
    portalAxes: 4,
    glowClerestory: true,
  })
  // East Grand Deep Lapis / Turquoise & Gold Onion Dome (drive-through portals aligned with skybridge yaw!)
  primitives.push({
    kind: 'onion-dome',
    x: rx, y: bridgeY + 0.1, z: rz,
    yaw,
    radius: domeRightR,
    domeHeight: domeRightR * 1.52,
    drumHeight: 6.0,
    ribs,
    swell: 1.22,
    finialHeight: 6.8,
    domeRole: 'trim',
    ribRole: 'accent',
    portalHalfWidth: 4.8,
    portalHeight: 5.4,
    portalAxes: 4,
    glowClerestory: true,
  })

  // Soaring elevated drivable colonnade skybridge connecting the twin onion domes over the oasis (flush rim junction)
  const bridgeFrom = toW(-spanHalf + deckLeftR - 0.35, bridgeY + 0.015, 0)
  const bridgeTo = toW(spanHalf - deckRightR + 0.35, bridgeY + 0.015, 0)
  primitives.push({
    kind: 'skybridge',
    from: bridgeFrom,
    to: bridgeTo,
    halfWidth: 4.8,
    thickness: 1.15,
    pylons: 2,
    guardRails: true,
    glowRails: true,
  })

  // Rhythmic colonnade of pointed ogee arches + glowing twilight lanterns spanning along the skybridge!
  const arcadeCount = 3
  for (let i = 0; i < arcadeCount; i++) {
    const t = (i + 0.5) / arcadeCount
    const ax = bridgeFrom[0] + (bridgeTo[0] - bridgeFrom[0]) * t
    const az = bridgeFrom[2] + (bridgeTo[2] - bridgeFrom[2]) * t
    const archCamber = Math.sin(t * Math.PI) * 0.45
    primitives.push({
      kind: 'ogee-arch',
      x: ax, y: bridgeY + archCamber, z: az,
      yaw: yaw + Math.PI * 0.5,
      halfSpan: 4.6,
      height: 7.2,
      depth: 1.4,
      frameWidth: 1.4,
      pishtaq: i === 1,
      lantern: true,
      horseshoe: false,
    })
  }

  // Twin sweeping curved approach ramps climbing smoothly outside each elevated sanctuary before landing flush
  for (const side of [-1, 1]) {
    const cx = side < 0 ? lx : rx
    const cz = side < 0 ? lz : rz
    const deckR = side < 0 ? deckLeftR : deckRightR
    const endA = yaw + (side < 0 ? Math.PI * 0.52 : -Math.PI * 0.48)
    const startA = endA + Math.PI * 0.88
    primitives.push({
      kind: 'ramp',
      points: buildLandingArcRampPoints({
        cx, cz,
        rStart: deckR + 15.0,
        rClear: deckR + 5.4,
        rLand: deckR - 0.8,
        yStart: 0.2,
        yEnd: bridgeY,
        aStart: startA,
        aEnd: endA,
        steps: 18,
      }),
      halfWidth: 4.7,
      thickness: 0.95,
      curbHeight: 0.4,
      supportEvery: 4,
      glowRails: true,
      guardRails: true,
    })
  }

  // Four soaring fluted minaret sky-spires flanking the twin dome sanctuaries (strictly clear of curved ramps!)
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const baseR = range(next, 1.9, 2.3)
      const h = range(next, 40, 48)
      let [mx, , mz] = toW(sx * (spanHalf + 11.5), 0.3, sz * 15.5)
      if (!isClearOfDrivables(mx, mz, baseR * 1.5 + 3.5, primitives)) {
        ;[mx, , mz] = toW(sx * (spanHalf + 24.0), 0.3, sz * 26.0)
      }
      if (!isClearOfDrivables(mx, mz, baseR * 1.5 + 2.5, primitives)) {
        // Still in a route: search round for the nearest clear spot rather than dropping it (#542).
        const spot = findClearSpot(0, 0, Math.atan2(mz, mx), Math.hypot(mx, mz), baseR * 1.5 + 2.5, primitives)
        if (!spot) continue
        mx = spot.x; mz = spot.z
      }
      primitives.push({
        kind: 'minaret',
        x: mx, y: 0.3, z: mz,
        baseRadius: baseR,
        height: h,
        flutes: 12,
        balconies: 2,
        haloRings: 2,
        finialHeight: 6.0,
      })
    }
  }

  // Glowing 8-fold girih star rosettes flanking the oasis court
  for (const sx of [-1, 1]) {
    const [gx, , gz] = toW(sx * 16.5, 0.34, 15.0)
    primitives.push({
      kind: 'girih-rosette',
      x: gx, y: 0.34, z: gz,
      radius: 4.2,
      points: 8,
      orientation: 'horizontal',
      yaw,
      glowCenter: true,
    })
  }

  const [vx, , vz] = toW(8.5, 0.3, 21.5)
  return {
    archetype: 'oasis-colonnade-bridge',
    title: 'B · Oasis Colonnade & Minaret Bridge',
    subtitle: 'Twin ribbed onion domes, pointed-arch colonnade skybridge, oasis lagoon & sweeping ramps',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(spanHalf + deckLeftR + 16),
    scaleVehiclePose: { x: vx, y: 0.3, z: vz, yaw: yaw - 0.35 },
  }
}

/**
 * Archetype C: Celestial Star-Pavilion & Oasis Biosphere Sanctuary.
 * Blends a grand gilded-gold ribbed onion dome star-pavilion with flanking Buckminster Fuller
 * oasis biosphere greenhouse domes (visible lush ferns, desert succulents & blossoms inside!),
 * elevated spiraling ramp terrace, railed skybridges, and delicate star-filigree minarets.
 */
function buildStarPavilionBiosphere(seed: number, palette: ArchPalette): SpaceBasePlan {
  const next = archRng(seed ^ 0x546c3003)
  const primitives: ArchPrimitive[] = []

  const plazaR = range(next, 27, 30)
  const domeR = range(next, 11.4, 13.0)
  const drumH = range(next, 8.2, 9.2)
  const domeH = range(next, 15.2, 17.6)
  const upperY = range(next, 8.0, 9.2)
  const upperOuterR = plazaR + 4.5
  const upperInnerR = domeR + 5.8
  const ribs = rangeInt(next, 8, 10) * 2
  const baseYaw = range(next, -0.25, 0.25)
  const chirality = next() < 0.5 ? 1 : -1

  // Ground plinth & courtyard plaza + 12-fold glowing girih central star floor
  primitives.push({
    kind: 'plinth', x: 0, y: 0.35, z: 0,
    topRadius: plazaR + 2.5, bottomRadius: plazaR + 10.5, depth: 9.0, sides: 20, yaw: baseYaw,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.35, z: 0,
    radius: plazaR, sides: 20, thickness: 0.7, yaw: baseYaw, glowRim: true,
  })
  primitives.push({
    kind: 'girih-rosette',
    x: 0, y: 0.39, z: 0,
    radius: domeR * 0.68,
    points: 12,
    orientation: 'horizontal',
    yaw: baseYaw,
    glowCenter: true,
  })

  // Central gilded burnished-gold & turquoise ribbed onion dome drive-through pavilion (portals aligned to baseYaw)
  primitives.push({
    kind: 'onion-dome',
    x: 0, y: 0.35, z: 0,
    yaw: -baseYaw,
    radius: domeR,
    domeHeight: domeH,
    drumHeight: drumH,
    ribs,
    swell: range(next, 1.17, 1.23),
    finialHeight: 8.2,
    domeRole: 'accent',
    ribRole: 'trim',
    portalHalfWidth: 5.2,
    portalHeight: 7.0,
    portalAxes: 4,
    glowClerestory: true,
  })

  // Elevated star-ring terrace encircling the central onion dome with futuristic guard rails
  const bioA0 = baseYaw + Math.PI * 0.5
  const bioA1 = baseYaw - Math.PI * 0.5
  const rampEndA = baseYaw + chirality * Math.PI * 0.82
  const terraceThickness = 1.1
  primitives.push({
    kind: 'deck',
    x: 0, y: upperY, z: 0,
    radius: upperOuterR, innerRadius: upperInnerR,
    sides: 24, thickness: terraceThickness, columns: 8, glowRim: true,
    guardRails: true,
    railOpenings: [
      { angle: bioA0, halfArc: 0.30 },
      { angle: bioA1, halfArc: 0.30 },
      { angle: rampEndA + chirality * 0.06, halfArc: 0.38 },
    ],
  })

  // Fit the curved crown under the ring. The rectangular pishtaq and its lantern
  // need more headroom. Keep the same outer span so site selection stays put.
  const gateY = 0.35
  const frameWidth = 1.4
  const crownRise = frameWidth * 0.75 // emitOgeeArch, unframed profile
  const gateHeight = upperY - terraceThickness - gateY - crownRise - 0.15
  for (const end of [0, Math.PI]) {
    const a = baseYaw + end
    primitives.push({
      kind: 'ogee-arch',
      x: Math.cos(a) * (domeR + 6.4),
      y: gateY,
      z: Math.sin(a) * (domeR + 6.4),
      yaw: -a + Math.PI * 0.5,
      halfSpan: 8.3 - frameWidth,
      height: gateHeight,
      depth: 3.0,
      frameWidth,
      pishtaq: false,
      lantern: false,
      horseshoe: true,
    })
  }

  // Twin flanking Buckminster Fuller Oasis Biosphere Greenhouse Domes linked by railed skybridges!
  let maxExtent = upperOuterR + 18
  for (let bIdx = 0; bIdx < 2; bIdx++) {
    const ba = bIdx === 0 ? bioA0 : bioA1
    const bioR = bIdx === 0 ? range(next, 9.0, 10.4) : range(next, 7.6, 8.8)
    const bioDeckR = bioR + 5.4
    const bioDist = upperOuterR + bioDeckR + 13.0
    const bx = Math.cos(ba) * bioDist
    const bz = Math.sin(ba) * bioDist
    maxExtent = Math.max(maxExtent, bioDist + bioDeckR + 3)

    const bridgeFrom: [number, number, number] = [Math.cos(ba) * (upperOuterR - 0.35), upperY + 0.015, Math.sin(ba) * (upperOuterR - 0.35)]
    const bridgeTo: [number, number, number] = [Math.cos(ba) * (bioDist - bioDeckR + 0.35), upperY + 0.015, Math.sin(ba) * (bioDist - bioDeckR + 0.35)]
    primitives.push({
      kind: 'skybridge',
      from: bridgeFrom,
      to: bridgeTo,
      halfWidth: 4.6,
      thickness: 1.0,
      pylons: 2,
      guardRails: true,
      glowRails: true,
    })
    // Pointed ogee lantern gateway crowning the midpoint of each biosphere skybridge!
    primitives.push({
      kind: 'ogee-arch',
      x: (bridgeFrom[0] + bridgeTo[0]) * 0.5,
      y: upperY + 0.45,
      z: (bridgeFrom[2] + bridgeTo[2]) * 0.5,
      yaw: -ba + Math.PI * 0.5,
      halfSpan: 4.5,
      height: 6.8,
      depth: 1.4,
      frameWidth: 1.4,
      pishtaq: false,
      lantern: true,
    })
    primitives.push({
      kind: 'deck',
      x: bx, y: upperY, z: bz,
      radius: bioDeckR, sides: 16, thickness: 1.1, columns: 6, glowRim: true,
      guardRails: true,
      railOpenings: [{ angle: ba + Math.PI, halfArc: 0.44 }],
    })
    primitives.push({
      kind: 'dome',
      x: bx, y: upperY + 0.1, z: bz,
      radius: bioDeckR - DOME_LANE,
      subdivisions: bIdx === 0 ? 3 : 2,
      haloRing: true,
      biosphere: makeOasisBiosphere(next, seed ^ (0x5460 + bIdx * 331), bioR, palette.mist),
    })
  }

  // Sweeping spiraling sandstone-and-gold ramp climbing outside the star-ring before landing flush at upperY (#552)
  // The climb sweeps round the back of the ring, away from both biosphere skybridges: sweeping
  // towards baseYaw it passed beneath one with under 3 m of headroom and stopped every vehicle
  // (#542). From 0.82 pi to 1.37 pi it stays 0.4 rad clear of the far bridge and its deck.
  const rampStartA = rampEndA + chirality * Math.PI * 0.55
  primitives.push({
    kind: 'ramp',
    points: buildLandingArcRampPoints({
      cx: 0, cz: 0,
      rStart: upperOuterR + 14.5,
      rClear: upperOuterR + 5.5,
      rLand: upperOuterR - 0.8,
      yStart: 0.18,
      yEnd: upperY,
      aStart: rampStartA,
      aEnd: rampEndA,
      steps: 20,
    }),
    halfWidth: 4.7,
    thickness: 0.95,
    curbHeight: 0.4,
    supportEvery: 4,
    glowRails: true,
    guardRails: true,
  })

  // Four delicate geometric star-filigree minarets framing the diagonal corners (pushed clear of the spiraling ramp!)
  for (let i = 0; i < 4; i++) {
    const a = baseYaw + Math.PI * 0.25 + (i * Math.PI) * 0.5
    const baseR = range(next, 1.85, 2.25)
    const h = range(next, 38, 48)
    const rings = rangeInt(next, 2, 3)
    let mr = upperOuterR + 3.2
    let mx = Math.cos(a) * mr
    let mz = Math.sin(a) * mr
    if (!isClearOfDrivables(mx, mz, baseR * 1.5 + 3.5, primitives)) {
      mr = upperOuterR + 19.5
      mx = Math.cos(a) * mr
      mz = Math.sin(a) * mr
    }
    if (!isClearOfDrivables(mx, mz, baseR * 1.5 + 2.5, primitives)) {
      // Still in a route: search round for the nearest clear spot rather than dropping it (#542).
      const spot = findClearSpot(0, 0, a, mr, baseR * 1.5 + 2.5, primitives)
      if (!spot) continue
      mx = spot.x; mz = spot.z
    }
    primitives.push({
      kind: 'minaret',
      x: mx,
      y: 0.35,
      z: mz,
      baseRadius: baseR,
      height: h,
      flutes: 12,
      balconies: 2,
      haloRings: rings,
      finialHeight: 6.2,
    })
  }

  const scaleA = baseYaw + 0.22
  return {
    archetype: 'star-pavilion-biosphere',
    title: 'C · Star-Pavilion & Oasis Biosphere',
    subtitle: 'Gilded ribbed onion-dome pavilion, Buckminster oasis biosphere domes & star-filigree minarets',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(maxExtent),
    scaleVehiclePose: {
      x: Math.cos(scaleA) * (plazaR + 5.0),
      y: 0.35,
      z: Math.sin(scaleA) * (plazaR + 5.0),
      yaw: -baseYaw + Math.PI * 0.5,
    },
  }
}

/** Generate a deterministic procedural Arabian Nights Desert Sanctuary `SpaceBasePlan`. */
export function generateDesertSanctuary(
  archetype: DesertSanctuaryId,
  seed: number,
  paletteOverride?: ArchPalette,
): SpaceBasePlan {
  const s = seed | 0
  switch (archetype) {
    case 'celestial-onion-citadel':
      return buildCelestialOnionCitadel(s, paletteOverride ?? DESERT_SANCTUARY_PALETTES.celestialAlabaster)
    case 'oasis-colonnade-bridge':
      return buildOasisColonnadeBridge(s, paletteOverride ?? DESERT_SANCTUARY_PALETTES.lapisGold)
    case 'star-pavilion-biosphere':
      return buildStarPavilionBiosphere(s, paletteOverride ?? DESERT_SANCTUARY_PALETTES.gildedOasis)
  }
}
