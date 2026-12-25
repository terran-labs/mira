import type { RoadTurnout } from './roadArrivals'
import type { Road } from './roads'
import { visitNearPolyline } from './raster'
import { pavedFrom, turnoutRoadDist, turnoutShapes } from './turnoutPaint'
import { LOOK_ALPINE } from './settings'
import { smoothstep } from './noise'

type Surface = NonNullable<Road['surface']>

/**
 * Pure-data procedural road surface palette per planet look (#319).
 * Plain hex colours and scalars with zero renderer imports so the terrain shader,
 * tests, and tools share one source of truth with zero extra textures.
 */
export interface RoadSurfacePalette {
  /** Fitted causeway primary flagstone tones (dark, light, warm tint). */
  stoneDark: number
  stoneLight: number
  stoneWarm: number
  /** Contrasting secondary stone in fitted causeways (slate, basalt, terracotta, blue-ice). */
  accentDark: number
  accentLight: number
  /** Causeway edge kerb stone tones. */
  kerbDark: number
  kerbLight: number
  /** Causeway mortar / joint dark recess tone. */
  joint: number
  /** Network compacted mineral pass aggregate tones (dark, light). */
  passDark: number
  passLight: number
  /** Exposed underlying bedrock / mineral slab showing through worn pass centres. */
  bedrockDark: number
  bedrockLight: number
  /** Loose shoulder cobble / gravel tones and trodden verge soil/cast. */
  cobbleDark: number
  cobbleLight: number
  vergeSoil: number
  vergeCast: number
  /** Verge vegetation / moss creep tones and strength (0 on arid, volcanic, lunar, or glacial rock). */
  vergeGrowthDark: number
  vergeGrowthLight: number
  vergeGrowthStrength: number
  /** Surface roughness: [causewayStone, passGravel, passBedrock, kerb]. */
  roughness: readonly [number, number, number, number]
  /** Overall pass coverage weight (0.5..1.0; softer on Moon so lunar regolith tracks breathe naturally). */
  passStrength: number
}

export interface PlanetRoadSurfaces {
  network: Surface
  routes?: Partial<Record<Road['kind'], Surface>>
  monument?: Surface
  palette: RoadSurfacePalette
}

// Look indices mirror PALETTES in palettes.ts (0..9).
export const LOOK_VOLCANIC = 0
export const LOOK_DESERT = 1
export const LOOK_ARCHIPELAGO = 3
export const LOOK_GLACIAL = 4
export const LOOK_OBSIDIAN = 5
export const LOOK_BADLANDS = 6
export const LOOK_MOON = 7
export const LOOK_SWAMP = 8
export const LOOK_MARS = 9

/**
 * Signed-off Alpine road palette (#319): weathered granite-and-slate flagstone causeways
 * leading to the monolith, crushed granite mountain passes with exposed bedrock elsewhere.
 */
const ALPINE_ROAD_PALETTE: RoadSurfacePalette = {
  stoneDark: 0x57534c,
  stoneLight: 0x7b766c,
  stoneWarm: 0x74695a,
  accentDark: 0x3d3833,
  accentLight: 0x514a42,
  kerbDark: 0x716d64,
  kerbLight: 0x959085,
  joint: 0x1d1b18,
  passDark: 0x564f42,
  passLight: 0x7c7462,
  bedrockDark: 0x6d6960,
  bedrockLight: 0x8d897e,
  cobbleDark: 0x4c483f,
  cobbleLight: 0x77726a,
  vergeSoil: 0x4b4439,
  vergeCast: 0x8a857a,
  vergeGrowthDark: 0x34401f,
  vergeGrowthLight: 0x4c552b,
  vergeGrowthStrength: 1.0,
  roughness: [0.86, 0.94, 0.66, 0.78],
  passStrength: 1.0,
}

export const PLANET_ROAD_SURFACES: Partial<Record<number, PlanetRoadSurfaces>> = {
  // 0 Fire / Volcanic: scorched basalt cinder pass + fitted dark basalt causeway on caldera rim.
  [LOOK_VOLCANIC]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x2e2522,
      stoneLight: 0x4a3b36,
      stoneWarm: 0x6a4332,
      accentDark: 0x1f1918,
      accentLight: 0x332926,
      kerbDark: 0x76513e,
      kerbLight: 0x9c6e54,
      joint: 0x16100e,
      passDark: 0x4b352a,
      passLight: 0x725140,
      bedrockDark: 0x2c221f,
      bedrockLight: 0x473832,
      cobbleDark: 0x382822,
      cobbleLight: 0x64483a,
      vergeSoil: 0x3d281e,
      vergeCast: 0x785644,
      vergeGrowthDark: 0x3d281e,
      vergeGrowthLight: 0x56392a,
      vergeGrowthStrength: 0,
      roughness: [0.82, 0.92, 0.60, 0.76],
      passStrength: 0.96,
    },
  },
  // 1 Desert: compacted ochre sandstone pass + carved sandstone & terracotta flagstone causeway on rim.
  [LOOK_DESERT]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x9e7144,
      stoneLight: 0xcfa06a,
      stoneWarm: 0xc47e48,
      accentDark: 0x7c462b,
      accentLight: 0xa25f3c,
      kerbDark: 0xc5a06e,
      kerbLight: 0xe6c694,
      joint: 0x523620,
      passDark: 0x94683d,
      passLight: 0xc4925a,
      bedrockDark: 0xb2814e,
      bedrockLight: 0xd9ad76,
      cobbleDark: 0x825732,
      cobbleLight: 0xb68652,
      vergeSoil: 0x8d6238,
      vergeCast: 0xd4ae78,
      vergeGrowthDark: 0x8d6238,
      vergeGrowthLight: 0xb2844c,
      vergeGrowthStrength: 0,
      roughness: [0.88, 0.95, 0.74, 0.80],
      passStrength: 0.96,
    },
  },
  // 2 Alpine: signed-off granite mountain passes and stone causeway monument approach (preserved bit-exact).
  [LOOK_ALPINE]: {
    network: 'granite',
    monument: 'causeway',
    palette: ALPINE_ROAD_PALETTE,
  },
  // 3 Tropic / Archipelago: crushed coral-sand & volcanic earth pass + sun-bleached coral-limestone causeway on rim.
  [LOOK_ARCHIPELAGO]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0xa89b80,
      stoneLight: 0xd4c8ac,
      stoneWarm: 0xc2ae84,
      accentDark: 0x6b6658,
      accentLight: 0x8b8574,
      kerbDark: 0xbcb096,
      kerbLight: 0xe2d8c0,
      joint: 0x454236,
      passDark: 0x9c8b68,
      passLight: 0xc9b892,
      bedrockDark: 0xb4a88e,
      bedrockLight: 0xd8ceb4,
      cobbleDark: 0x84765a,
      cobbleLight: 0xb8aa8e,
      vergeSoil: 0x6d6146,
      vergeCast: 0xc6baa0,
      vergeGrowthDark: 0x346b2c,
      vergeGrowthLight: 0x5a943c,
      vergeGrowthStrength: 0.9,
      roughness: [0.84, 0.92, 0.70, 0.76],
      passStrength: 0.96,
    },
  },
  // 4 Glacial / Ice: frost-packed lunar slate & blue-ice pass + cut frosted-quartzite causeway on rim.
  [LOOK_GLACIAL]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x607384,
      stoneLight: 0x8ca2b6,
      stoneWarm: 0x7e94a6,
      accentDark: 0x3c5064,
      accentLight: 0x567088,
      kerbDark: 0x9ab4c8,
      kerbLight: 0xc4dce8,
      joint: 0x263544,
      passDark: 0x5a6b7a,
      passLight: 0x8094a6,
      bedrockDark: 0x7ea4be,
      bedrockLight: 0xb0d0e4,
      cobbleDark: 0x526474,
      cobbleLight: 0x8499ac,
      vergeSoil: 0x4e5f6e,
      vergeCast: 0x9eb4c6,
      vergeGrowthDark: 0x4e5f6e,
      vergeGrowthLight: 0x7a92a4,
      vergeGrowthStrength: 0,
      roughness: [0.74, 0.86, 0.50, 0.68],
      passStrength: 0.94,
    },
  },
  // 5 Obsidian: crushed volcanic glass cinder pass + fitted obsidian-glass flagstone causeway on rim.
  [LOOK_OBSIDIAN]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x2d2638,
      stoneLight: 0x483e58,
      stoneWarm: 0x5a4468,
      accentDark: 0x1e1928,
      accentLight: 0x332b42,
      kerbDark: 0x5e4d6e,
      kerbLight: 0x846c98,
      joint: 0x15101c,
      passDark: 0x3a3246,
      passLight: 0x584d68,
      bedrockDark: 0x241e2e,
      bedrockLight: 0x3e3550,
      cobbleDark: 0x2f283b,
      cobbleLight: 0x524664,
      vergeSoil: 0x2a2334,
      vergeCast: 0x5d516e,
      vergeGrowthDark: 0x2a2334,
      vergeGrowthLight: 0x423850,
      vergeGrowthStrength: 0,
      roughness: [0.56, 0.78, 0.36, 0.52],
      passStrength: 0.94,
    },
  },
  // 6 Badlands: compacted red-clay & banded sandstone canyon pass + carved sandstone flagstone causeway on rim.
  [LOOK_BADLANDS]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x804430,
      stoneLight: 0xb06648,
      stoneWarm: 0xc27c54,
      accentDark: 0x5e2c1e,
      accentLight: 0x82402c,
      kerbDark: 0xc09068,
      kerbLight: 0xe0b68c,
      joint: 0x3e1e14,
      passDark: 0x783d2b,
      passLight: 0xa45b3e,
      bedrockDark: 0xb07652,
      bedrockLight: 0xd69e74,
      cobbleDark: 0x6b3424,
      cobbleLight: 0x9e593e,
      vergeSoil: 0x663122,
      vergeCast: 0xc08a66,
      vergeGrowthDark: 0x663122,
      vergeGrowthLight: 0x8a4832,
      vergeGrowthStrength: 0,
      roughness: [0.88, 0.94, 0.74, 0.80],
      passStrength: 0.96,
    },
  },
  // 7 Moon: compacted lunar regolith rover track pass + sintered regolith-slab causeway on crater rim.
  [LOOK_MOON]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x5c5c62,
      stoneLight: 0x7e7e86,
      stoneWarm: 0x6e6e74,
      accentDark: 0x3e3e44,
      accentLight: 0x54545c,
      kerbDark: 0x7a7a82,
      kerbLight: 0x9e9ea6,
      joint: 0x2a2a2e,
      passDark: 0x54545a,
      passLight: 0x74747c,
      bedrockDark: 0x6e6e74,
      bedrockLight: 0x909098,
      cobbleDark: 0x4c4c52,
      cobbleLight: 0x76767e,
      vergeSoil: 0x48484e,
      vergeCast: 0x86868e,
      vergeGrowthDark: 0x48484e,
      vergeGrowthLight: 0x686870,
      vergeGrowthStrength: 0,
      roughness: [0.90, 0.96, 0.82, 0.86],
      passStrength: 0.78,
    },
  },
  // 8 Mire / Swamp: damp peat-mud & gravel pass + mossy sunken flagstone swamp causeway on rim.
  [LOOK_SWAMP]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x4b4a34,
      stoneLight: 0x6e6c4e,
      stoneWarm: 0x665e3d,
      accentDark: 0x333524,
      accentLight: 0x494b34,
      kerbDark: 0x626046,
      kerbLight: 0x848262,
      joint: 0x222616,
      passDark: 0x423e24,
      passLight: 0x605a36,
      bedrockDark: 0x4e4d32,
      bedrockLight: 0x6d6a46,
      cobbleDark: 0x3a3822,
      cobbleLight: 0x5e5c3c,
      vergeSoil: 0x36341c,
      vergeCast: 0x6a6846,
      vergeGrowthDark: 0x324218,
      vergeGrowthLight: 0x566226,
      vergeGrowthStrength: 1.15,
      roughness: [0.68, 0.76, 0.56, 0.64],
      passStrength: 0.94,
    },
  },
  // 9 Ares IV / Mars: iron-oxide regolith & basalt-gravel rover pass + fitted Martian basalt-tile causeway on rim.
  [LOOK_MARS]: {
    network: 'granite',
    routes: { rim: 'causeway' },
    palette: {
      stoneDark: 0x4c342b,
      stoneLight: 0x704e3e,
      stoneWarm: 0x8a5438,
      accentDark: 0x32221e,
      accentLight: 0x4a342c,
      kerbDark: 0x8a563a,
      kerbLight: 0xb27452,
      joint: 0x241714,
      passDark: 0x683d2a,
      passLight: 0x945a3c,
      bedrockDark: 0x3c2c28,
      bedrockLight: 0x5c423a,
      cobbleDark: 0x4c3126,
      cobbleLight: 0x7c4e38,
      vergeSoil: 0x583424,
      vergeCast: 0x9a6446,
      vergeGrowthDark: 0x583424,
      vergeGrowthLight: 0x7c4c34,
      vergeGrowthStrength: 0,
      roughness: [0.86, 0.94, 0.68, 0.80],
      passStrength: 0.92,
    },
  },
}

/** Resolve the procedural road surface palette for a terrain look, defaulting cleanly to Alpine. */
export function roadSurfacePaletteFor(look: number): RoadSurfacePalette {
  return PLANET_ROAD_SURFACES[Math.round(look)]?.palette ?? ALPINE_ROAD_PALETTE
}

/** One filtered weight per map sample. Equal distance means equal shares at
 * a junction. Taking minima makes the result independent of road order. A turnout marked
 * causeway is flagstone all over, and so is the last of the summit road that runs into it. */
export function rasterCauseway(roads: readonly Road[], size: number, resolution: number, out: Uint8Array, turnouts: readonly RoadTurnout[] = []): void {
  out.fill(0)
  if (!Number.isFinite(size) || !(size > 0) || !Number.isFinite(resolution) || resolution < 2) return
  const paved = turnouts.filter(t => t.surface === 'causeway')
  let hasCauseway = paved.length > 0
  for (let i = 0; i < roads.length; i++) {
    if (roads[i].surface === 'causeway') { hasCauseway = true; break }
  }
  if (!hasCauseway) return
  const grid = { size, resolution, cell: size / (resolution - 1) }
  const reach = 24 + grid.cell
  const len = out.length
  const granite = new Float32Array(len).fill(reach)
  const stone = new Float32Array(len).fill(reach)
  const visitStone = (i: number, d: number) => { if (d < stone[i]) stone[i] = d }
  const visitGranite = (i: number, d: number) => { if (d < granite[i]) granite[i] = d }
  for (let r = 0; r < roads.length; r++) {
    const road = roads[r]
    const from = paved.length ? pavedFrom(road, paved) : -1
    if (from >= 0) {
      visitNearPolyline(grid, road.points.slice(0, from + 1), false, reach, visitGranite)
      visitNearPolyline(grid, road.points.slice(from), false, reach, visitStone)
    } else visitNearPolyline(grid, road.points, road.closed, reach, road.surface === 'causeway' ? visitStone : visitGranite)
  }
  for (const shape of turnoutShapes(paved, roads)) {
    const at = (v: number) => Math.max(0, Math.min(resolution - 1, Math.round((v + size / 2) / grid.cell)))
    for (let j = at(shape.minZ - reach); j <= at(shape.maxZ + reach); j++) for (let i = at(shape.minX - reach); i <= at(shape.maxX + reach); i++) {
      visitStone(j * resolution + i, turnoutRoadDist(shape, i * grid.cell - size / 2, j * grid.cell - size / 2))
    }
  }
  for (let i = 0; i < len; i++) {
    const s = stone[i]
    if (s < reach) {
      const diff = granite[i] - s
      if (diff >= 10) out[i] = 255
      else if (diff > -10) out[i] = Math.round(255 * smoothstep(-10, 10, diff))
    }
  }
}
