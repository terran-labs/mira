/**
 * Planet maps: an equirectangular texture of a whole planet, painted from the real island
 * generated for a recipe and seed, so the sphere a player clicks in the lobby is a true
 * preview of where they land.
 *
 * A world is a tile that wraps: drive far enough east and you are back where you began. The
 * map lays that tile over the globe twice round the equator and once from pole to pole, so
 * the ground has the same scale both ways there and the whole world shows, its land and sea
 * in their true shares, with the island centred at longitude 0, latitude 0 (the middle of
 * the image; the dive lands there) and again at longitude 180. North on the globe is -z in
 * the world, as on the minimap. Toward the poles, where a turn of longitude shrinks to
 * nothing, the ground continues as seeded noise of the same land share and palette.
 *
 * No three.js or DOM imports: runs in tests, workers and the server.
 */
import { defaultLiquid, type LiquidSample } from './terrain/inlandLiquid'
import { PLANETS, planetById, type PlanetRecipe } from './planetRecipes'
import { seedName as planetName } from './worldName'
import { generateTerrain, type TerrainData } from './terrain/generate'
import { SPECIES, TREE_STRIDE } from './terrain/forest'
import { glacialFieldPhases, LOOK_GLACIAL, sampleGlacialField } from './terrain/glacialFields'
import { GLACIAL_ROCK_LOOK, glacialHold } from './terrain/glacialGround'
import { paletteFor, SEA_ICE } from './terrain/palettes'
import {
  BADLANDS_PROVINCE_COLORS, KALRAITH_OBSIDIAN_COLORS, LOOK_BADLANDS, LOOK_KALRAITH,
  badlandsProvinces, kalraithObsidianZone, type BadlandsProvinces,
} from './terrain/regionalGeology'
import { defaultTerrainSettings, TERRAIN_PARAMS, type TerrainSettings } from './terrain/settings'
import { HeightSampler } from './terrain/sampler'
import { designedArrival } from './terrain/spawn'
import { planetMapSite, primarySite } from './planetMapSite'

/** Grid resolution of the island generated for the map. */
export const MAP_RESOLUTION = 129

export interface PlanetMap {
  /** Primary arrival pad in the globe shader's body coordinates. */
  site: [number, number, number]
  width: number
  height: number
  /** RGBA, row 0 is the north pole, column 0 is longitude -180. */
  data: Uint8ClampedArray
  /** Ground height for directional relief (#747), only when asked for: see PlanetRelief. */
  relief?: PlanetRelief
}

/**
 * Ground height over the same equirectangular uv as the map, at half its size (R8, row 0 the north
 * pole). Each byte is (height - base) / spanM * 255. Liquid (the sea, frozen or not, the lake, a
 * river or a pool) is 0, as is the polar noise beyond the tile, faded through as the colour fades;
 * the polar caldera projection carries its real height, as its colour does.
 */
export interface PlanetRelief {
  data: Uint8Array
  width: number
  height: number
  /** Metres: the sea level, or on a dry world its lowest ground. */
  base: number
  /** Metres from base to the highest ground (1 if the ground is flat or not finite). */
  spanM: number
  /**
   * Nominal globe radius in metres for display scale only: the map lays two tiles round the
   * equator, so one radian of longitude is size / pi metres of ground. Not a physical radius.
   */
  worldRadiusM: number
}

export interface PlanetCard {
  id: string
  label: string
  blurb: string
  centre: string
  name: string
  seed: number
  sea: 'lava' | 'water'
}

/** Include world-scoped terrain controls such as world.spaceBases on a saved planet. */
export function settingsForRecipe(recipe: PlanetRecipe): TerrainSettings {
  const s = defaultTerrainSettings()
  for (const key of Object.keys(TERRAIN_PARAMS) as (keyof TerrainSettings)[]) {
    const value = recipe.values[TERRAIN_PARAMS[key].def.id]
    if (typeof value === 'number') s[key] = value
  }
  return s
}

export function planetCard(recipeId: string, seed: number): PlanetCard {
  const r = planetById(recipeId) ?? PLANETS[0]
  return {
    id: r.id, label: r.label, blurb: r.blurb, centre: r.centre, name: planetName(seed), seed,
    sea: r.values['world.seaKind'] === 0 ? 'lava' : 'water',
  }
}

// ---------------------------------------------------------------------------------------
// Colours. The ground palettes are terrain/palettes.ts, shared with the terrain material.
// ---------------------------------------------------------------------------------------

const TREE = 0x1d3a1a
const LAVA_CRUST = 0x2a0703
const LAVA_HOT = 0xff7a1a
const LAVA_WHITE = 0xffd27a
const FOAM = 0xf2fbff

type RGB = [number, number, number]
const rgb = (hex: number): RGB => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]
const GLACIAL_ICE = {
  depth: rgb(0x78aebf), upper: rgb(0xb8d3d7), pearl: rgb(0xe6e2e7),
  aqua: rgb(0x91c7c3), violet: rgb(0xb2a9cf),
  // Snow from orbit, and what cools the Moon's grey to the slate of the cliffs (glacialGround.ts).
  snow: rgb(0xf1f5fa), slate: [0.93, 0.955, 0.985],
}
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const smooth = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t) }
/** Mix `out` toward `c` by `t`, in place. */
function mixInto(out: RGB, c: RGB, t: number): void {
  out[0] += (c[0] - out[0]) * t; out[1] += (c[1] - out[1]) * t; out[2] += (c[2] - out[2]) * t
}

// ---------------------------------------------------------------------------------------
// Hash noise: 3D value noise on the unit sphere, so there is no seam or polar pinch.
// ---------------------------------------------------------------------------------------

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}

/** Lattice of hashed values, 32 cells each way, wrapping. Built per seed: a table read is
 * much cheaper than hashing eight corners per pixel. The period of 32 cells is longer than
 * the visible side of the globe at the frequencies used, so it never shows. */
const LATTICE = 32
function lattice(seed: number): Float32Array {
  const t = new Float32Array(LATTICE * LATTICE * LATTICE)
  for (let z = 0; z < LATTICE; z++) for (let y = 0; y < LATTICE; y++) for (let x = 0; x < LATTICE; x++) {
    t[(z * LATTICE + y) * LATTICE + x] = hash3(x, y, z, seed)
  }
  return t
}

/** Smooth 3D value noise in 0..1 from a lattice made by `lattice`. */
function valueNoise(t: Float32Array, x: number, y: number, z: number): number {
  const fx0 = Math.floor(x), fy0 = Math.floor(y), fz0 = Math.floor(z)
  let fx = x - fx0, fy = y - fy0, fz = z - fz0
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz)
  const x0 = fx0 & 31, y0 = fy0 & 31, z0 = fz0 & 31, x1 = (x0 + 1) & 31, y1 = (y0 + 1) & 31, z1 = (z0 + 1) & 31
  const r00 = ((z0 << 5) | y0) << 5, r10 = ((z0 << 5) | y1) << 5
  const r01 = ((z1 << 5) | y0) << 5, r11 = ((z1 << 5) | y1) << 5
  const ab = t[r00 + x0] + (t[r00 + x1] - t[r00 + x0]) * fx, cd = t[r10 + x0] + (t[r10 + x1] - t[r10 + x0]) * fx
  const ef = t[r01 + x0] + (t[r01 + x1] - t[r01 + x0]) * fx, gh = t[r11 + x0] + (t[r11 + x1] - t[r11 + x0]) * fx
  const lo = ab + (cd - ab) * fy, hi = ef + (gh - ef) * fy
  return lo + (hi - lo) * fz
}

// ---------------------------------------------------------------------------------------
// Island sampling
// ---------------------------------------------------------------------------------------

/** Mark cells of a coverage grid within `radius` metres of a point. */
function stamp(grid: Float32Array, n: number, half: number, cell: number, x: number, z: number, radius: number, value = 1): void {
  // Not a hard disc but a ramp across its edge (0.5 exactly on it), so the bilinear read
  // back has a round shoreline at any zoom instead of the grid's octagons.
  const invCell = 1 / cell
  const inv3Cell = 1 / (3 * cell)
  const maxDist = radius + 1.5 * cell
  const maxDistSq = maxDist * maxDist
  const r = Math.ceil(radius * invCell) + 2
  const cx = Math.round((x + half) * invCell), cz = Math.round((z + half) * invCell)
  const z0 = Math.max(0, cz - r), z1 = Math.min(n - 1, cz + r)
  const x0 = Math.max(0, cx - r), x1 = Math.min(n - 1, cx + r)
  const dxStart = -half + x0 * cell - x
  let dz = -half + z0 * cell - z
  for (let iz = z0; iz <= z1; iz++, dz += cell) {
    const dz2 = dz * dz
    if (dz2 >= maxDistSq) continue
    const remSq = maxDistSq - dz2
    const row = iz * n
    let dx = dxStart
    for (let ix = x0; ix <= x1; ix++, dx += cell) {
      const dx2 = dx * dx
      if (dx2 >= remSq) continue
      const t = 0.5 + (radius - Math.sqrt(dx2 + dz2)) * inv3Cell
      const v = (t >= 1 ? 1 : t <= 0 ? 0 : t) * value
      if (v > grid[row + ix]) grid[row + ix] = v
    }
  }
}

interface Overlays { n: number; cell: number; liquid: Float32Array; molten: Float32Array; trees: Float32Array }

/** Rivers, pools and the lake as a liquid mask; trees as a density mask. Both on a fine grid. */
function overlays(data: TerrainData): Overlays {
  const n = 257, cell = data.size / (n - 1), half = data.size / 2
  const liquid = new Float32Array(n * n), trees = new Float32Array(n * n)
  const { lake, rivers, pools } = data.lava
  const molten = new Float32Array(n * n)
  const mask = (body: LiquidSample) => (body.liquid ?? defaultLiquid(data.settings)) === 'lava' ? molten : liquid
  if (lake) stamp(mask(lake), n, half, cell, lake.x, lake.z, lake.radius)
  for (const p of pools) stamp(mask(p), n, half, cell, p.x, p.z, p.radius)
  for (const r of rivers) for (const p of r.points) stamp(mask(r), n, half, cell, p.x, p.z, Math.max(r.width * 0.5, cell * 0.75))
  const t = data.trees
  const invCell = 1 / cell
  for (let i = 0; i + TREE_STRIDE - 1 < t.length; i += TREE_STRIDE) {
    // A fallen log is in the list for its collider; it is not a tree on the map.
    if (t[i + 4] === SPECIES.redwoodLog || t[i + 4] === SPECIES.redwoodStump) continue
    const ix = Math.round((t[i] + half) * invCell), iz = Math.round((t[i + 2] + half) * invCell)
    if (ix >= 0 && iz >= 0 && ix < n && iz < n) {
      const idx = iz * n + ix
      trees[idx] = Math.min(1, trees[idx] + 0.5)
    }
  }
  return { n, cell, liquid, molten, trees }
}

const CRATER_LAYERS: readonly (readonly [number, number, number])[] = [[34, 0.45, 11], [90, 0.35, 23]]

function bilerp(grid: Float32Array, n: number, i: number, fx: number, fz: number): number {
  const g00 = grid[i], g01 = grid[i + n]
  const p = g00 + (grid[i + 1] - g00) * fx
  const q = g01 + (grid[i + n + 1] - g01) * fx
  return p + (q - p) * fz
}

/** Share of the tile above the sea, read from the generated heights. */
function landShareOf(data: TerrainData, seaLevel: number): number {
  const heights = data.heights
  let above = 0
  for (let i = 0; i < heights.length; i++) if (heights[i] > seaLevel) above++
  return above / heights.length
}

// ---------------------------------------------------------------------------------------
// The painter
// ---------------------------------------------------------------------------------------

/**
 * Paint a planet as an RGBA equirectangular texture: longitude across (column 0 at -180),
 * latitude down (row 0 at the north pole). Deterministic for the same inputs.
 * Overrides come from the sanitized parameter snapshot; this painter does not mutate it.
 */
export function paintPlanetMap(recipeId: string, seed: number, width = 1024, height = 512, overrides: PlanetRecipe['values'] = {}, resolution = MAP_RESOLUTION, relief = false): PlanetMap {
  const base = planetById(recipeId) ?? PLANETS[0]
  const recipe = { ...base, values: { ...base.values, ...overrides } }
  // A base is a few pixels on a globe, so the lobby maps do not pay to fit one.
  const actual = settingsForRecipe(recipe)
  const settings = { ...actual, spaceBases: 0 }
  const data = generateTerrain(seed, settings, { resolution })
  const isKalraith = settings.look === LOOK_KALRAITH
  const isAlpine = settings.look === 2
  const isArchipelago = settings.look === 3
  const isBadlands = settings.look === LOOK_BADLANDS
  const glacial = recipe.id === 'ice' && settings.look === LOOK_GLACIAL ? glacialFieldPhases(seed) : null
  const badProv: BadlandsProvinces = { painted: 1, alkali: 0, basalt: 0, hoodoo: 0 }
  const pal = paletteFor(settings.look)
  const groundPal = glacial ? paletteFor(GLACIAL_ROCK_LOOK) : pal
  const lavaSea = recipe.values['world.seaKind'] === 0
  // A frozen sea is ice from space too: floes and blue cracks, and dry to the lobby's glints.
  const frozen = !lavaSea && recipe.values['world.seaFrozen'] === true
  const seaWet = frozen ? 0 : 1
  const dry = settings.dry > 0
  // Match the terrain material's threshold; the map still approximates slope and noise.
  const snowy = settings.snowLine < 2
  const snowLine = snowy ? data.layout.summitHeight * settings.snowLine : Infinity
  // A dry world has no sea: its low ground is land all the way down.
  const seaLevel = dry ? -1e6 : Number(recipe.values['world.lavaAltitude'] ?? 0)
  const ov = overlays(data)
  const N = lattice(seed | 0)

  const n = data.resolution, size = data.size, half = size / 2, cell = data.cell, invCell = 1 / cell, maxIdx = n - 1.0001, H = data.heights
  const ovN = ov.n, ovInvCell = 1 / ov.cell, ovMaxIdx = ovN - 1.0001
  // The tile is a wrap: one size of a world is one whole turn of it. Two tiles round the
  // equator and one from pole to pole keep the ground the same scale both ways there.
  const perRadian = size / Math.PI
  const invSize = 1 / size
  const wrap = (v: number) => v - size * Math.floor((v + half) * invSize)
  // Away from the tile's own rows (toward the poles, where a turn of longitude shrinks to
  // nothing), the ground continues as seeded noise of the same land share and palette.
  const share = dry ? 1 : landShareOf(data, seaLevel)
  const shareCut = 0.5 + (0.5 - share) * 0.42

  const C = {
    gd: rgb(groundPal.groundDark), gl: rgb(groundPal.groundLight), rd: rgb(groundPal.rockDark), rl: rgb(groundPal.rockLight),
    ba: rgb(groundPal.darkRockA), bb: rgb(groundPal.darkRockB), shore: rgb(pal.shore), road: rgb(pal.roadLine),
    snow: rgb(pal.snow), tree: rgb(TREE), crust: rgb(LAVA_CRUST), hot: rgb(LAVA_HOT), white: rgb(LAVA_WHITE),
    deep: rgb(pal.seaDeep), shallow: rgb(pal.seaShallow), foam: rgb(FOAM),
    floe: rgb(SEA_ICE.floe), old: rgb(SEA_ICE.old), crack: rgb(SEA_ICE.crack),
    obsDark: rgb(KALRAITH_OBSIDIAN_COLORS.groundDark), obsLight: rgb(KALRAITH_OBSIDIAN_COLORS.groundLight),
    obsSeam: rgb(KALRAITH_OBSIDIAN_COLORS.seamGlow),
    alkaliFlat: rgb(BADLANDS_PROVINCE_COLORS.alkaliFlat), alkaliRim: rgb(BADLANDS_PROVINCE_COLORS.alkaliRim),
    basaltDark: rgb(BADLANDS_PROVINCE_COLORS.basaltDark), basaltLight: rgb(BADLANDS_PROVINCE_COLORS.basaltLight),
    hoodooOchre: rgb(BADLANDS_PROVINCE_COLORS.hoodooOchre), hoodooCream: rgb(BADLANDS_PROVINCE_COLORS.hoodooCream),
  }
  // Light from the north west, a little above the horizon. World: north is -z, west is -x.
  const lx = -0.55, lz = -0.55, ly = 0.63
  const out = new Uint8ClampedArray(width * height * 4)
  const col: RGB = [0, 0, 0]

  // Liquid colour for a pixel. `shore` is 0 in open sea, 1 at the coastline.
  const liquid = (lava: boolean, shore: number, nx: number, ny: number, nz: number) => {
    if (lava) {
      // Crust plates with bright cracks along the noise's mid contour.
      const v = valueNoise(N, nx * 9, ny * 9, nz * 9) * 0.7 + valueNoise(N, nx * 27 + 51.17, ny * 27, nz * 27) * 0.3
      const crack = smooth(0.06, 0.0, Math.abs(v - 0.5))
      col[0] = C.crust[0]; col[1] = C.crust[1]; col[2] = C.crust[2]
      mixInto(col, C.hot, clamp01(crack * 0.85 + shore * 0.75))
      mixInto(col, C.white, shore * shore * 0.6)
    } else if (frozen) {
      const v = valueNoise(N, nx * 11 + 3.3, ny * 11, nz * 11), w = valueNoise(N, nx * 31 + 7.7, ny * 31, nz * 31)
      col[0] = C.old[0]; col[1] = C.old[1]; col[2] = C.old[2]
      mixInto(col, C.floe, smooth(0.35, 0.65, v))
      mixInto(col, C.crack, smooth(0.03, 0, Math.abs(w - 0.5)) * 0.8)
    } else {
      const v = valueNoise(N, nx * 18, ny * 18, nz * 18)
      col[0] = C.deep[0]; col[1] = C.deep[1]; col[2] = C.deep[2]
      // Differentiate Archipelago (vivid tropical turquoise reef lagoons) vs Alpine (cold deep-indigo seas, #545).
      const shallowMix = isArchipelago
        ? clamp01(0.24 + shore * 0.76 + (v - 0.5) * 0.16)
        : isAlpine
          ? clamp01(shore * 0.42 + (v - 0.5) * 0.08)
          : clamp01(shore * 0.85 + (v - 0.5) * 0.12)
      mixInto(col, C.shallow, shallowMix)
      mixInto(col, C.foam, smooth(0.9, 1, shore) * 0.8)
    }
  }

  // Value noise read twice on turned axes and averaged: one read alone shows its lattice as squares.
  const soft = (x: number, y: number, z: number, f: number, o: number) => {
    const f2 = f * 1.37
    return (valueNoise(N, x * f + o, y * f, z * f) + valueNoise(N, (x * 0.8 - z * 0.6) * f2 + o + 17.3, (y * 0.8 + x * 0.36) * f2, (z * 0.8 + x * 0.48 + y * 0.36) * f2)) * 0.5
  }
  // Bare ground for the far side of a world with no sea: the palette mottled at two scales,
  // with dark basins, so it reads as the same dust as the mapped square.
  const farGround = (nx: number, ny: number, nz: number) => {
    const v1 = soft(nx, ny, nz, 5, 80.41)
    const v2 = soft(nx, ny, nz, 40, 95.03)
    col[0] = C.gd[0]; col[1] = C.gd[1]; col[2] = C.gd[2]
    mixInto(col, C.gl, smooth(0.15, 0.85, v1 * 0.7 + v2 * 0.3))
    mixInto(col, C.ba, smooth(0.52, 0.66, valueNoise(N, nx * 2.3 + 12.7, ny * 2.3, nz * 2.3)) * 0.7)
    const pit = valueNoise(N, nx * 22 + 3.1, ny * 22, nz * 22)
    mixInto(col, C.rd, smooth(0.7, 0.8, pit) * 0.6)
    if (isKalraith) {
      const obs = smooth(0.46, 0.64, valueNoise(N, nx * 2.8 + 4.1, ny * 2.8, nz * 2.8))
      if (obs > 0) {
        rock[0] = C.obsDark[0] + (C.obsLight[0] - C.obsDark[0]) * v2
        rock[1] = C.obsDark[1] + (C.obsLight[1] - C.obsDark[1]) * v2
        rock[2] = C.obsDark[2] + (C.obsLight[2] - C.obsDark[2]) * v2
        mixInto(col, rock, obs * 0.9)
      }
    } else if (isBadlands) {
      const alk = smooth(0.56, 0.72, valueNoise(N, nx * 3.1 + 19.3, ny * 3.1, nz * 3.1))
      const bas = smooth(0.58, 0.74, valueNoise(N, nx * 3.4 + 41.7, ny * 3.4, nz * 3.4))
      if (alk > 0) mixInto(col, C.alkaliFlat, alk * 0.72)
      if (bas > 0) mixInto(col, C.basaltDark, bas * 0.68)
    }
    const s = 0.85 + v2 * 0.25
    col[0] *= s; col[1] *= s; col[2] *= s
  }

  // Light and slope at each grid point, from its neighbours across the wrap. Read back with
  // the same bilinear filter as the heights, they shade smoothly: differencing the filtered
  // heights instead drew every grid cell as a flat facet.
  const shadeGrid = new Float32Array(n * n), slopeGrid = new Float32Array(n * n), last = n - 1
  const inv2Cell = 0.5 * invCell
  for (let iz = 0; iz < n; iz++) {
    const zRow = (iz % last) * n
    const zmRow = (((iz - 1 + last) % last)) * n
    const zpRow = (((iz + 1) % last)) * n
    const outRow = iz * n
    for (let ix = 0; ix < n; ix++) {
      const xm = (ix - 1 + last) % last
      const xp = (ix + 1) % last
      const x0 = ix % last
      const gx = (H[zRow + xp] - H[zRow + xm]) * inv2Cell, gz = (H[zpRow + x0] - H[zmRow + x0]) * inv2Cell
      const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1)
      slopeGrid[outRow + ix] = 1 - inv
      shadeGrid[outRow + ix] = 0.6 + 0.6 * clamp01((-gx * lx + ly - gz * lz) * inv)
    }
  }
  const rock: RGB = [0, 0, 0], land: RGB = [0, 0, 0], keepWet: RGB = [0, 0, 0]
  const cratered = settings.craters > 0
  // Glacial uses Moon's crater density for exposed orbital detail without changing height.
  const craterScale = glacial ? 1 : settings.craters / 0.7
  const seedI = seed | 0
  const banded = settings.look === 1 || settings.look === 6 || settings.look === 9
  // Craters too small for the tile's grid, on the sphere itself: a bowl lit from the map's
  // light, a bright rim, a darker floor. Worley cells at two scales, a share of them struck.
  const craterShade = (nx: number, ny: number, nz: number): number => {
    let shade = 1
    for (let li = 0; li < CRATER_LAYERS.length; li++) {
      const layer = CRATER_LAYERS[li]
      const scale = layer[0], thresh = layer[1] * craterScale, salt = layer[2]
      const saltSeed = salt + seedI, s1 = salt + 1, s2 = salt + 2, s3 = salt + 3, s4 = salt + 4
      // A crater reaches at most 0.45 of a cell from its centre: only the cells within that of this point.
      const px = nx * scale, py = ny * scale, pz = nz * scale, ix = Math.floor(px - 0.45), iy = Math.floor(py - 0.45), iz = Math.floor(pz - 0.45)
      const ax = Math.floor(px + 0.45) - ix, ay = Math.floor(py + 0.45) - iy, az = Math.floor(pz + 0.45) - iz
      for (let a = 0; a <= ax; a++) {
        const cx = ix + a
        for (let b = 0; b <= ay; b++) {
          const cy = iy + b
          for (let c = 0; c <= az; c++) {
            const cz = iz + c
            const h = hash3(cx, cy, cz, saltSeed)
            if (h > thresh) continue
            const ox = cx + hash3(cx, cy, cz, s1) - px, oy = cy + hash3(cx, cy, cz, s2) - py, oz = cz + hash3(cx, cy, cz, s3) - pz
            const dSq = ox * ox + oy * oy + oz * oz
            // Max possible maxR is (0.14 + 0.22) * 1.25 = 0.45 (dSq = 0.2025): skip 4th hash outside it.
            if (dSq > 0.2025) continue
            const radius = 0.14 + 0.22 * hash3(cx, cy, cz, s4)
            const maxR = radius * 1.25
            if (dSq > maxR * maxR) continue
            const dist = Math.sqrt(dSq)
            const d = dist / radius
            // Inside: the wall facing the light is in shade. Outside, a fading rim of ejecta.
            const towards = (ox * -0.6 + oy * 0.4 + oz * -0.6) / (dist + 1e-6)
            shade *= d < 1 ? 0.78 + 0.22 * towards * d + 0.16 * smooth(0.75, 1, d) : 1 + 0.18 * smooth(1.25, 1, d)
          }
        }
      }
    }
    return shade
  }
  const iceColor: RGB = [0, 0, 0]
  /** Slate, snow where the slope holds it, and opal ice along the glacier, as the ground's shader lays them (#1441). */
  const shadeGlacialGround = (wx: number, wz: number, nx: number, ny: number, nz: number, light: number, slope: number) => {
    if (!glacial) return
    const held = glacialHold(slope), field = sampleGlacialField(wx, wz, size, glacial), iceCover = field * held
    if (iceCover < 1) {
      // Snow fills the craters, so their shade is a third as deep in it, and bluer.
      const lunar = light * craterShade(nx, ny, nz), soft = 0.67 + 0.33 * lunar
      const bright = clamp01(0.86 + light * 0.14) * soft, cool = clamp01(0.92 + light * 0.08) * (0.8 + 0.2 * lunar)
      for (let i = 0; i < 3; i++) {
        const rocky = col[i] * lunar * GLACIAL_ICE.slate[i]
        const snowy = GLACIAL_ICE.snow[i] * (i === 2 ? cool : bright)
        col[i] = Math.min(255, rocky + (snowy - rocky) * held)
      }
    }
    if (iceCover === 0) return
    // Flow bands pick out deep blue ice, lighter compacted ice, and opal on raised edges.
    // Use body-space detail so striations converge at the poles and never break at longitude ±180.
    const bend = soft(nx, ny, nz, 7, 11.7)
    const band = 0.5 + 0.5 * Math.sin((nz * 1.6 + ny * 0.58) * 44 + bend * 12)
    const face = smooth(0.15, 0.83, band)
    const edge = smooth(0.78, 0.99, band) * smooth(0.37, 0.66, bend)
    const violet = smooth(0.37, 0.63, bend)
    const opal = (1 - face) * 0.45
    iceColor[0] = GLACIAL_ICE.depth[0]; iceColor[1] = GLACIAL_ICE.depth[1]; iceColor[2] = GLACIAL_ICE.depth[2]
    mixInto(iceColor, GLACIAL_ICE.upper, 0.35 + face * 0.65)
    mixInto(iceColor, GLACIAL_ICE.aqua, opal * (1 - violet))
    mixInto(iceColor, GLACIAL_ICE.violet, opal * violet)
    mixInto(iceColor, GLACIAL_ICE.pearl, edge * 0.85)
    const iceLight = 0.76 + light * 0.22
    iceColor[0] *= iceLight; iceColor[1] *= iceLight; iceColor[2] *= iceLight
    mixInto(col, iceColor, iceCover)
  }
  const shadeGlacialCap = (nx: number, ny: number, nz: number) => {
    // Outside the tile's playable projection, continue the cover on a polar tangent plane.
    // The coordinates coalesce at the pole independently of longitude.
    shadeGlacialGround(nz * size * 0.45, nx * size * 0.45, nx, ny, nz, 1, 0)
  }
  // Dry ground at world (x, z), height h, into col. Returns how much a lake or river covers it.
  const groundAt = (h: number, gi: number, fx: number, fz: number, ogi: number, ofx: number, ofz: number, nx: number, ny: number, nz: number): number => {
    const slope = bilerp(slopeGrid, n, gi, fx, fz), shade = bilerp(shadeGrid, n, gi, fx, fz)
    // Mottling on the sphere itself, so it has no seam where the tile wraps.
    // (Finer grain than this is the lobby shader's, at close range: see Galaxy.)
    const v1 = valueNoise(N, nx * 2.6 + 80.41, ny * 2.6, nz * 2.6), v2 = soft(nx, ny, nz, 19, 95.03)
    const light = smooth(0.3, 0.7, v2)
    col[0] = C.gd[0]; col[1] = C.gd[1]; col[2] = C.gd[2]
    mixInto(col, C.gl, smooth(0.15, 0.85, v1 * 0.7 + v2 * 0.3))
    // Rock on cliffs, broken up by noise so a ring of cliffs reads as relief, not a painted band.
    const cliff = smooth(0.1, 0.34, slope) * (0.4 + 0.35 * v2)
    // Sandstone and badland cliffs are banded: strata by height, wavering with the noise.
    const strata = banded ? 0.5 + 0.5 * Math.sin(h * 0.09 + v2 * 5) : light
    const tone = banded ? strata * 0.7 + light * 0.3 : light
    rock[0] = C.rd[0] + (C.rl[0] - C.rd[0]) * tone; rock[1] = C.rd[1] + (C.rl[1] - C.rd[1]) * tone; rock[2] = C.rd[2] + (C.rl[2] - C.rd[2]) * tone
    mixInto(col, rock, cliff)
    const vol = bilerp(data.volcanic, n, gi, fx, fz)
    if (vol > 0) {
      rock[0] = C.ba[0] + (C.bb[0] - C.ba[0]) * light; rock[1] = C.ba[1] + (C.bb[1] - C.ba[1]) * light; rock[2] = C.ba[2] + (C.bb[2] - C.ba[2]) * light
      mixInto(col, rock, clamp01(vol * (0.45 + smooth(0.03, 0.2, slope) * 0.35)) * (0.7 + 0.3 * v2))
    }
    if (isKalraith || isBadlands) {
      const iz = (gi / n) | 0, ix = gi - iz * n
      const wx = -half + (ix + fx) * cell, wz = -half + (iz + fz) * cell
      if (isKalraith) {
        const obs = kalraithObsidianZone(wx, wz, size)
        if (obs > 0.01) {
          rock[0] = C.obsDark[0] + (C.obsLight[0] - C.obsDark[0]) * light
          rock[1] = C.obsDark[1] + (C.obsLight[1] - C.obsDark[1]) * light
          rock[2] = C.obsDark[2] + (C.obsLight[2] - C.obsDark[2]) * light
          mixInto(col, rock, obs * 0.92)
          const seamLine = smooth(0.06, 0, Math.abs(v2 - 0.5)) * obs
          if (seamLine > 0.05) mixInto(col, C.obsSeam, seamLine * 0.38)
        }
      } else {
        badlandsProvinces(wx, wz, size, badProv)
        if (badProv.alkali > 0.02) {
          rock[0] = C.alkaliRim[0] + (C.alkaliFlat[0] - C.alkaliRim[0]) * light
          rock[1] = C.alkaliRim[1] + (C.alkaliFlat[1] - C.alkaliRim[1]) * light
          rock[2] = C.alkaliRim[2] + (C.alkaliFlat[2] - C.alkaliRim[2]) * light
          mixInto(col, rock, badProv.alkali * (1 - cliff * 0.8) * 0.82)
        }
        if (badProv.basalt > 0.02) {
          rock[0] = C.basaltDark[0] + (C.basaltLight[0] - C.basaltDark[0]) * light
          rock[1] = C.basaltDark[1] + (C.basaltLight[1] - C.basaltDark[1]) * light
          rock[2] = C.basaltDark[2] + (C.basaltLight[2] - C.basaltDark[2]) * light
          mixInto(col, rock, clamp01(badProv.basalt * (0.3 + 0.65 * Math.max(cliff, vol))))
        }
        if (badProv.hoodoo > 0.02) {
          rock[0] = C.hoodooOchre[0] + (C.hoodooCream[0] - C.hoodooOchre[0]) * strata
          rock[1] = C.hoodooOchre[1] + (C.hoodooCream[1] - C.hoodooOchre[1]) * strata
          rock[2] = C.hoodooOchre[2] + (C.hoodooCream[2] - C.hoodooOchre[2]) * strata
          mixInto(col, rock, clamp01(badProv.hoodoo * (0.35 + 0.55 * cliff)))
        }
      }
    }
    // Beach.
    if (!dry) mixInto(col, C.shore, smooth(8, 2, h - seaLevel) * 0.9)
    // Trees.
    const tree = bilerp(ov.trees, ovN, ogi, ofx, ofz)
    if (tree > 0) mixInto(col, C.tree, clamp01(tree * 1.4) * 0.75)
    // Snow, ragged at its lower edge and thinner on steep faces. On Alpine (below full-summit snowLine),
    // broaden snow-capped mountain chains so Alpine reads unmistakably snowy from orbit next to Archipelago (#545).
    const alpineBroaden = isAlpine && settings.snowLine < 1
    const effectiveSnowLine = alpineBroaden ? snowLine * 0.62 : snowLine
    if (!glacial && h + v2 * 40 > effectiveSnowLine) {
      const snowAmt = smooth(effectiveSnowLine, effectiveSnowLine + (alpineBroaden ? 36 : 50), h + v2 * 40) * smooth(alpineBroaden ? 0.62 : 0.5, 0.2, slope)
      mixInto(col, C.snow, alpineBroaden ? clamp01(snowAmt * 1.15) : snowAmt)
    }
    // Roads, barely: from space a track is a thread, and a ring road must not make a target.
    const road = bilerp(data.roadDist, n, gi, fx, fz)
    if (road < 9) mixInto(col, C.road, smooth(9, 4, road) * 0.07)
    // Relief from the height map's own normals, a little stronger than before, so terraces read as steps.
    const relief = 0.4 + 0.85 * (shade - 0.6) / 0.6
    if (glacial) {
      const iz = (gi / n) | 0, ix = gi - iz * n
      shadeGlacialGround(-half + (ix + fx) * cell, -half + (iz + fz) * cell, nx, ny, nz, relief, slope)
    } else {
      const lit = relief * (cratered ? craterShade(nx, ny, nz) : 1)
      col[0] *= lit; col[1] *= lit; col[2] *= lit
    }
    // Lake, rivers and pools over the ground, with soft round shores.
    const molten = bilerp(ov.molten, ovN, ogi, ofx, ofz)
    const wet = Math.max(molten, bilerp(ov.liquid, ovN, ogi, ofx, ofz))
    if (wet > 0.42) {
      keepWet[0] = col[0]; keepWet[1] = col[1]; keepWet[2] = col[2]
      liquid(molten === wet, 0.6, nx, ny, nz)
      const t = smooth(0.42, 0.58, wet)
      col[0] = keepWet[0] + (col[0] - keepWet[0]) * t; col[1] = keepWet[1] + (col[1] - keepWet[1]) * t; col[2] = keepWet[2] + (col[2] - keepWet[2]) * t
      return t
    }
    return 0
  }
  const tileIndexed = (gi: number, fx: number, fz: number, ogi: number, ofx: number, ofz: number, nx: number, ny: number, nz: number): number => {
    const h = bilerp(H, n, gi, fx, fz), t = dry ? 1 : smooth(seaLevel - 1.5, seaLevel + 1.5, h)
    let wet = 0
    if (t > 0) { wet = groundAt(h, gi, fx, fz, ogi, ofx, ofz, nx, ny, nz); if (t < 1) { land[0] = col[0]; land[1] = col[1]; land[2] = col[2] } }
    if (t < 1) {
      // Sea: shallower water lightens, a lava sea glows brighter toward its shore.
      liquid(lavaSea, smooth(lavaSea ? -30 : -60, 0, h - seaLevel), nx, ny, nz)
      if (t > 0) { col[0] += (land[0] - col[0]) * t; col[1] += (land[1] - col[1]) * t; col[2] += (land[2] - col[2]) * t }
      wet = wet * t + (1 - t) * seaWet
    }
    return wet
  }
  // The tile at world (x, z): sets col, returns how wet it is (0 dry ground, 1 sea). The coast
  // is blended across a couple of metres of height, so it is a smooth curve, not stair steps.
  const tile = (wx: number, wz: number, nx: number, ny: number, nz: number): number => {
    let gx = (wx + half) * invCell, gz = (wz + half) * invCell
    gx = gx < 0 ? 0 : gx > maxIdx ? maxIdx : gx
    gz = gz < 0 ? 0 : gz > maxIdx ? maxIdx : gz
    const ix = gx | 0, iz = gz | 0
    let ogx = (wx + half) * ovInvCell, ogz = (wz + half) * ovInvCell
    ogx = ogx < 0 ? 0 : ogx > ovMaxIdx ? ovMaxIdx : ogx
    ogz = ogz < 0 ? 0 : ogz > ovMaxIdx ? ovMaxIdx : ogz
    const oix = ogx | 0, oiz = ogz | 0
    return tileIndexed(iz * n + ix, gx - ix, gz - iz, oiz * ovN + oix, ogx - oix, ogz - oiz, nx, ny, nz)
  }
  // The same world's ground where the tile does not reach: noise of its land share.
  const beyond = (nx: number, ny: number, nz: number): number => {
    if (dry) {
      farGround(nx, ny, nz)
      if (glacial) shadeGlacialCap(nx, ny, nz)
      else if (cratered) { const k = craterShade(nx, ny, nz); col[0] *= k; col[1] *= k; col[2] *= k }
      return 0
    }
    const v = valueNoise(N, nx * 3.1 + 7.3, ny * 3.1, nz * 3.1) * 0.6 + valueNoise(N, nx * 9 + 1.7, ny * 9, nz * 9) * 0.3
      + valueNoise(N, nx * 27 + 4.1, ny * 27, nz * 27) * 0.1
    const coast = v - shareCut
    if (coast < 0) { liquid(lavaSea, smooth(-0.08, 0, coast), nx, ny, nz); return seaWet }
    farGround(nx, ny, nz)
    if (glacial) shadeGlacialCap(nx, ny, nz)
    // On Alpine, paint crisp snow-capped mountain ranges across outer landmasses too (#545).
    if (isAlpine && coast > 0.03) {
      const ridge = 1 - Math.abs(valueNoise(N, nx * 12 + 21.4, ny * 12, nz * 12) * 2 - 1)
      const alpineSnow = smooth(0.03, 0.14, coast) * smooth(0.38, 0.76, ridge)
      mixInto(col, C.snow, clamp01(alpineSnow * 0.95))
    }
    mixInto(col, C.shore, smooth(0.02, 0, coast) * 0.8)
    return 0
  }

  const keep: RGB = [0, 0, 0]
  // Precompute longitude trig, wrapped world X, and X bilinear grid indices once per column.
  const cosLon = new Float64Array(width), sinLon = new Float64Array(width), wxTable = new Float64Array(width)
  const ixTable = new Int32Array(width), fxTable = new Float64Array(width)
  const oixTable = new Int32Array(width), ofxTable = new Float64Array(width)
  for (let px = 0; px < width; px++) {
    const lon = ((px + 0.5) / width) * Math.PI * 2 - Math.PI
    cosLon[px] = Math.cos(lon)
    sinLon[px] = Math.sin(lon)
    const wx = wrap(lon * perRadian)
    wxTable[px] = wx
    let gx = (wx + half) * invCell
    gx = gx < 0 ? 0 : gx > maxIdx ? maxIdx : gx
    const ix = gx | 0
    ixTable[px] = ix; fxTable[px] = gx - ix
    let ogx = (wx + half) * ovInvCell
    ogx = ogx < 0 ? 0 : ogx > ovMaxIdx ? ovMaxIdx : ogx
    const oix = ogx | 0
    oixTable[px] = oix; ofxTable[px] = ogx - oix
  }
  const volcano = data.layout.volcano
  const vx = volcano.x, vz = volcano.z, vRad = volcano.radius, vRadSq = vRad * vRad, invVRad = 1 / vRad
  const polarScale = vRad * 3
  for (let py = 0; py < height; py++) {
    const lat = Math.PI / 2 - ((py + 0.5) / height) * Math.PI
    const cosLat = Math.cos(lat), sinLat = Math.sin(lat)
    // Toward the poles the tile's rows give way to the noise: by 70 degrees it is all noise.
    const away = smooth(0.8, 0.94, Math.abs(sinLat))
    // Polar caps: Alpine carries prominent snow/ice caps from ~40 deg latitude so it stands apart
    // from tropical Archipelago (zero polar ice); other water worlds keep subtle caps (#545).
    const absLat = Math.abs(sinLat)
    const polar = isAlpine
      ? smooth(0.62, 0.86, absLat)
      : isArchipelago
        ? 0
        : smooth(0.93, 0.985, absLat)
    const wz = wrap(-lat * perRadian)
    let gz = (wz + half) * invCell
    gz = gz < 0 ? 0 : gz > maxIdx ? maxIdx : gz
    const iz = gz | 0, fz = gz - iz, izRow = iz * n
    let ogz = (wz + half) * ovInvCell
    ogz = ogz < 0 ? 0 : ogz > ovMaxIdx ? ovMaxIdx : ogz
    const oiz = ogz | 0, ofz = ogz - oiz, oizRow = oiz * ovN
    const dzV = wz - vz, dzVSq = dzV * dzV
    const rowOff = py * width * 4
    const ny = sinLat
    const polarBlend = ny > 0.92 ? smooth(0.92, 0.96, ny) : 0
    for (let px = 0; px < width; px++) {
      // Unit vector: +x towards (lon 0, lat 0), +y north, +z east.
      const nx = cosLat * cosLon[px], nz = cosLat * sinLon[px]
      let wet = 0
      if (away < 1) {
        const wx = wxTable[px]
        wet = tileIndexed(izRow + ixTable[px], fxTable[px], fz, oizRow + oixTable[px], ofxTable[px], ofz, nx, ny, nz)
        // The polar projection below owns the summit. Across the repeating longitude
        // bands continue the surrounding lowlands instead of painting extra calderas.
        const dxV = wx - vx
        const rSq = dxV * dxV + dzVSq
        if (rSq < vRadSq) {
          const blend = smooth(0.95, 0.6, Math.sqrt(rSq) * invVRad)
          keep[0] = col[0]; keep[1] = col[1]; keep[2] = col[2]
          farGround(nx, ny, nz)
          if (glacial) shadeGlacialGround(wx, wz, nx, ny, nz, 1, 0)
          col[0] = keep[0] + (col[0] - keep[0]) * blend
          col[1] = keep[1] + (col[1] - keep[1]) * blend
          col[2] = keep[2] + (col[2] - keep[2]) * blend
          wet *= 1 - blend
        }
      }
      if (away > 0 && ny < 0.96) {
        keep[0] = col[0]; keep[1] = col[1]; keep[2] = col[2]
        const far = beyond(nx, ny, nz)
        if (away < 1) {
          col[0] = keep[0] + (col[0] - keep[0]) * away; col[1] = keep[1] + (col[1] - keep[1]) * away; col[2] = keep[2] + (col[2] - keep[2]) * away
          wet += (far - wet) * away
        } else wet = far
      }
      if (polar > 0 && ny < 0.96) {
        if (lavaSea && wet > 0.5) mixInto(col, C.crust, polar * 0.7)
        else if (!lavaSea && !dry) {
          let pAmt = polar * (snowy ? 0.9 : 0.35)
          if (isAlpine) {
            const capEdge = valueNoise(N, nx * 8 + 13.1, ny * 8, nz * 8)
            pAmt = smooth(0.62, 0.84, absLat + (capEdge - 0.5) * 0.14) * 0.96
          }
          if (!glacial) mixInto(col, C.snow, pAmt)
          wet *= 1 - pAmt
        }
      }
      // Project the real caldera and its ridges onto a tangent plane at the pole.
      if (polarBlend > 0) {
        keep[0] = col[0]; keep[1] = col[1]; keep[2] = col[2]
        const summitWet = tile(wrap(vx + nx * polarScale), wrap(vz + nz * polarScale), nx, ny, nz)
        col[0] = keep[0] + (col[0] - keep[0]) * polarBlend
        col[1] = keep[1] + (col[1] - keep[1]) * polarBlend
        col[2] = keep[2] + (col[2] - keep[2]) * polarBlend
        wet += (summitWet - wet) * polarBlend
      }
      const o = rowOff + px * 4
      // Alpha is dryness: 255 ground, 0 open sea, lake or river. The lobby reads it for
      // glints on water and the glow of lava, so it never has to guess from the colour.
      out[o] = col[0]; out[o + 1] = col[1]; out[o + 2] = col[2]; out[o + 3] = (255 * (1 - clamp01(wet)) + 0.5) | 0
    }
  }
  const site = primarySite(base.id, seed, overrides)
  const map: PlanetMap = site ? { width, height, data: out, site } : customMap(width, height, out, seed, actual)
  if (!relief) return map

  // Relief (#747): a separate pass at half size, read the way the colour is, so it never changes
  // the RGBA above. Base and span from the generated heights.
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i < H.length; i++) { const v = H[i]; if (v < lo) lo = v; if (v > hi) hi = v }
  const heightBase = dry ? (Number.isFinite(lo) ? lo : 0) : seaLevel
  const rawSpan = hi - heightBase
  const spanM = Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : 1
  const rw = Math.max(1, width >> 1), rh = Math.max(1, height >> 1)
  const rdata = new Uint8Array(rw * rh)
  // Ground above base at world (x, z); 0 under the sea or any lake, river or pool, eased across the
  // same coast and shore bands the colour uses.
  const groundAbove = (wx: number, wz: number): number => {
    let gx = (wx + half) * invCell, gz = (wz + half) * invCell
    gx = gx < 0 ? 0 : gx > maxIdx ? maxIdx : gx
    gz = gz < 0 ? 0 : gz > maxIdx ? maxIdx : gz
    const ix = gx | 0, iz = gz | 0
    const h = bilerp(H, n, iz * n + ix, gx - ix, gz - iz)
    const land = dry ? 1 : smooth(seaLevel - 1.5, seaLevel + 1.5, h)
    if (land <= 0) return 0
    let ogx = (wx + half) * ovInvCell, ogz = (wz + half) * ovInvCell
    ogx = ogx < 0 ? 0 : ogx > ovMaxIdx ? ovMaxIdx : ogx
    ogz = ogz < 0 ? 0 : ogz > ovMaxIdx ? ovMaxIdx : ogz
    const oix = ogx | 0, oiz = ogz | 0
    const liquid = bilerp(ov.liquid, ovN, oiz * ovN + oix, ogx - oix, ogz - oiz)
    return Math.max(0, h - heightBase) * land * (1 - smooth(0.42, 0.58, liquid))
  }
  for (let ry = 0; ry < rh; ry++) {
    const rlat = Math.PI / 2 - ((ry + 0.5) / rh) * Math.PI
    const rcos = Math.cos(rlat), ny = Math.sin(rlat)
    const away = smooth(0.8, 0.94, Math.abs(ny))
    const polarBlend = ny > 0.92 ? smooth(0.92, 0.96, ny) : 0
    const wz = wrap(-rlat * perRadian), dzVSq = (wz - vz) * (wz - vz)
    for (let rx = 0; rx < rw; rx++) {
      const rlon = ((rx + 0.5) / rw) * Math.PI * 2 - Math.PI
      let r = 0
      if (away < 1) {
        const wx = wrap(rlon * perRadian)
        r = groundAbove(wx, wz)
        // The equatorial bands do not repeat the caldera: the colour paints lowland there.
        const rSq = (wx - vx) * (wx - vx) + dzVSq
        if (rSq < vRadSq) r *= 1 - smooth(0.95, 0.6, Math.sqrt(rSq) * invVRad)
      }
      // Beyond the tile the ground is noise with no height: fade out as the colour fades in.
      r *= 1 - away
      if (polarBlend > 0) {
        const nx = rcos * Math.cos(rlon), nz = rcos * Math.sin(rlon)
        r += (groundAbove(wrap(vx + nx * polarScale), wrap(vz + nz * polarScale)) - r) * polarBlend
      }
      rdata[ry * rw + rx] = (clamp01(r / spanM) * 255 + 0.5) | 0
    }
  }
  map.relief = { data: rdata, width: rw, height: rh, base: heightBase, spanM, worldRadiusM: perRadian }
  return map
}

// Sky tiles only read pixels. Defer the full-size terrain until a worker asks for
// the arrival, without retaining the painter's terrain and scratch buffers.
function customMap(width: number, height: number, data: Uint8ClampedArray, seed: number, settings: TerrainSettings): PlanetMap {
  let site: PlanetMap['site'] | undefined
  return { width, height, data, get site() { return site ??= customSite(seed, settings) } }
}

// Reuse the last custom landing across the worker's small and close paintings.
let lastSite: { key: string; site: PlanetMap['site'] } | undefined
function customSite(seed: number, settings: TerrainSettings): PlanetMap['site'] {
  const key = JSON.stringify([seed, settings])
  if (lastSite?.key === key) return [...lastSite.site]
  const terrain = generateTerrain(seed, settings, { landing: true })
  const pad = designedArrival(new HeightSampler(terrain))
  const site = planetMapSite(pad.x, pad.z, terrain.size)
  lastSite = { key, site }
  return [...site]
}
