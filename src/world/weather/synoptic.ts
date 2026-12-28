/**
 * Synoptic weather (issue 438): the systems a world's cloud cover is laid out in.
 *
 * The weather map (weatherMap.ts) gave every world the same kind of sky: an even scatter of
 * cloud and gap from three octaves of noise. From orbit that reads as a texture. Real weather
 * is organised: a low draws cloud into spiral arms round a dense core, a front is a long band
 * across the globe, and a high is a wide basin of clear air. This module lays those out on the
 * wrapping tile, seeded, in a mix that is each planet's own.
 *
 * It answers one question per place: how much each kind of system contributes there. The map
 * builder turns that into its four channels. Nothing here knows about textures or shaders.
 *
 * What is true and what is chosen:
 *  - Everything is periodic on the tile: a system near an edge continues across it.
 *  - A high clears to exactly nothing in its middle and eases at its rim, so the cloud shadows
 *    cut from the same map show no step.
 *  - The archetypes are chosen to make each planet read differently from orbit. They are not
 *    simulations of its climate.
 */

/** One planet's mix of systems. */
export interface SynopticArchetype {
  /** Lows: how many (least and most), their radius as a share of the tile, and how many spiral arms. */
  lows: readonly [number, number]; lowRadius: number; arms: number
  /** Highs: how many, and their radius as a share of the tile. */
  highs: readonly [number, number]; highRadius: number
  /** Frontal bands: how many, and their half width as a share of the tile. */
  fronts: readonly [number, number]; frontWidth: number
  /** Compact storm cells: how many, and their radius as a share of the tile. */
  cells: readonly [number, number]; cellRadius: number
  /** How much of the old even scatter stays between the systems, 0 to 1. */
  background: number
  /** A plume downwind of the highest ground (a volcano's): 0 none, 1 full. */
  plume: number
}

const NONE = [0, 0] as const
/** By terrain.look (shared/recipes.ts RECIPE_IDS). */
export const SYNOPTIC: readonly SynopticArchetype[] = [
  // 0 volcanic: a plume off the summit and dark banded fronts.
  { lows: NONE, lowRadius: 0.2, arms: 2, highs: [1, 1], highRadius: 0.26, fronts: [1, 2], frontWidth: 0.05, cells: NONE, cellRadius: 0.06, background: 0.3, plume: 1 },
  // 1 desert: wide clear highs, one or two long dust-front ribbons, little else.
  { lows: NONE, lowRadius: 0.2, arms: 2, highs: [2, 2], highRadius: 0.36, fronts: [1, 2], frontWidth: 0.035, cells: NONE, cellRadius: 0.06, background: 0.12, plume: 0 },
  // 2 alpine: caps on the peaks (the lift channel), a front, a high over clear ridges.
  { lows: [0, 1], lowRadius: 0.22, arms: 2, highs: [1, 1], highRadius: 0.28, fronts: [1, 1], frontWidth: 0.05, cells: NONE, cellRadius: 0.06, background: 0.32, plume: 0 },
  // 3 archipelago: one great comma spiral with a towering core, trade cumulus between.
  { lows: [1, 1], lowRadius: 0.3, arms: 2, highs: [1, 1], highRadius: 0.24, fronts: [0, 1], frontWidth: 0.045, cells: NONE, cellRadius: 0.06, background: 0.42, plume: 0 },
  // 4 ice: a polar vortex in three bands, low sheets, a clear cold high.
  { lows: [1, 1], lowRadius: 0.32, arms: 3, highs: [1, 1], highRadius: 0.26, fronts: NONE, frontWidth: 0.05, cells: NONE, cellRadius: 0.06, background: 0.30, plume: 0 },
  // 5 obsidian: as volcanic.
  { lows: NONE, lowRadius: 0.2, arms: 2, highs: [1, 1], highRadius: 0.26, fronts: [1, 2], frontWidth: 0.05, cells: NONE, cellRadius: 0.06, background: 0.3, plume: 1 },
  // 6 badlands: a few isolated storm cells and vast clear sky.
  { lows: NONE, lowRadius: 0.2, arms: 2, highs: [2, 2], highRadius: 0.34, fronts: NONE, frontWidth: 0.05, cells: [3, 4], cellRadius: 0.07, background: 0.05, plume: 0 },
  // 7 moon: no air; the map is not read.
  { lows: NONE, lowRadius: 0.2, arms: 2, highs: NONE, highRadius: 0.3, fronts: NONE, frontWidth: 0.05, cells: NONE, cellRadius: 0.06, background: 1, plume: 0 },
  // 8 mire: an overcast shelf with breaks, one weak low.
  { lows: [1, 1], lowRadius: 0.24, arms: 2, highs: [1, 1], highRadius: 0.2, fronts: NONE, frontWidth: 0.05, cells: NONE, cellRadius: 0.06, background: 0.75, plume: 0 },
  // 9 Mars (#485): stark clear thin air with zero storm cells or Earth fronts; faint dust banner off the shield.
  { lows: NONE, lowRadius: 0.2, arms: 2, highs: [2, 2], highRadius: 0.42, fronts: NONE, frontWidth: 0.03, cells: NONE, cellRadius: 0.06, background: 0.02, plume: 0.12 },
]
const DEFAULT: SynopticArchetype = { lows: [1, 1], lowRadius: 0.24, arms: 2, highs: [1, 1], highRadius: 0.26, fronts: [1, 1], frontWidth: 0.05, cells: NONE, cellRadius: 0.06, background: 0.4, plume: 0 }

/** The most of each kind any planet has: what a shader keeps room for, so that one serves them all (weatherMix.ts). */
const mostOf = (kind: 'lows' | 'highs' | 'fronts' | 'cells') => Math.max(...[...SYNOPTIC, DEFAULT].map(a => a[kind][1]))
export const MOST_SYSTEMS = { lows: mostOf('lows'), highs: mostOf('highs'), fronts: mostOf('fronts'), cells: mostOf('cells') }

export const archetypeFor = (look: number): SynopticArchetype => SYNOPTIC[Math.round(look)] ?? DEFAULT

interface Low { x: number; z: number; r: number; arms: number; twist: number; turn: number }
interface High { x: number; z: number; r: number }
interface Front { x: number; z: number; nx: number; nz: number; width: number; wave: number; phase: number; lobes: number }
interface Cell { x: number; z: number; r: number }

/** The systems of one world, placed. */
export interface SynopticSystems { lows: Low[]; highs: High[]; fronts: Front[]; cells: Cell[]; plume: { x: number; z: number; strength: number; cos: number; sin: number } | null; background: number }

/** What the systems give one place, each 0 to 1. */
export interface SynopticSample {
  /** Cloud drawn in by lows, fronts, cells and a plume, before any high clears it. */
  cover: number
  /** How far a high has cleared the air here: 1 in its middle. */
  clear: number
  /** How heaped the cloud is here: a low's core, a front's line, a storm cell. */
  tower: number
  /** How much of the old even scatter shows here. */
  background: number
}

const wrap = (d: number) => d - Math.round(d)
const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/**
 * Place a world's systems. `peak` is where its highest ground stands, in tile shares (0 to 1), for a
 * plume; `heading` is the way the wind carries it, radians, 0 toward +x and pi / 2 toward +z.
 */
export function placeSystems(seed: number, look: number, peak?: { x: number; z: number }, heading = 0): SynopticSystems {
  const a = archetypeFor(look)
  let s = (Math.imul(Math.abs(Math.floor(seed)) + 17, 0x9e3779b1) ^ Math.imul(Math.round(look) + 3, 0x85ebca6b)) >>> 0 || 1
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s * (1 / 4294967296) }
  const count = ([lo, hi]: readonly [number, number]) => lo + Math.floor(rnd() * (hi - lo + 1))
  const lows: Low[] = [], highs: High[] = [], fronts: Front[] = [], cells: Cell[] = []
  for (let i = count(a.lows); i > 0; i--) lows.push({ x: rnd(), z: rnd(), r: a.lowRadius * (0.85 + 0.3 * rnd()), arms: a.arms, twist: 3.2 + 1.6 * rnd(), turn: rnd() * Math.PI * 2 })
  // A high keeps clear of the lows' cores: it is tried a few times and the farthest place kept.
  for (let i = count(a.highs); i > 0; i--) {
    let best = { x: rnd(), z: rnd() }, bestD = -1
    for (let attempt = 0; attempt < 6; attempt++) {
      const x = rnd(), z = rnd()
      let d = 9
      for (const l of lows) d = Math.min(d, Math.hypot(wrap(x - l.x), wrap(z - l.z)))
      for (const h of highs) d = Math.min(d, Math.hypot(wrap(x - h.x), wrap(z - h.z)))
      if (d > bestD) { bestD = d; best = { x, z } }
    }
    highs.push({ x: best.x, z: best.z, r: a.highRadius * (0.9 + 0.2 * rnd()) })
  }
  for (let i = count(a.fronts); i > 0; i--) {
    // An oblique line that closes on the torus: it crosses the tile a whole number of times each way.
    const kx = rnd() < 0.5 ? 1 : -1, kz = 1, len = Math.hypot(kx, kz)
    fronts.push({ x: rnd(), z: rnd(), nx: kz / len, nz: -kx / len, width: a.frontWidth * (0.8 + 0.4 * rnd()), wave: 0.03 + 0.03 * rnd(), phase: rnd() * Math.PI * 2, lobes: 2 + Math.floor(rnd() * 2) })
  }
  for (let i = count(a.cells); i > 0; i--) cells.push({ x: rnd(), z: rnd(), r: a.cellRadius * (0.8 + 0.5 * rnd()) })
  return { lows, highs, fronts, cells, plume: a.plume > 0 && peak ? { x: peak.x, z: peak.z, strength: a.plume, cos: Math.cos(heading), sin: Math.sin(heading) } : null, background: a.background }
}

/**
 * The systems' say at a place (x, z in tile shares, any real number: it wraps), once they have been carried
 * (ox, oz) tile shares on. A plume stays on its peak. weatherMix.ts systemsAt is all of this but the plume again,
 * for a shader: change both. A test holds them together.
 */
export function sampleSystems(sys: SynopticSystems, x: number, z: number, out: SynopticSample = { cover: 0, clear: 0, tower: 0, background: 0 }, ox = 0, oz = 0): SynopticSample {
  let cover = 0, tower = 0, clear = 0
  const px = x, pz = z
  x -= ox; z -= oz
  for (const l of sys.lows) {
    const dx = wrap(x - l.x), dz = wrap(z - l.z), d = Math.hypot(dx, dz) / l.r
    if (d >= 1.6) continue
    // Arms: bands that wind in toward the core, tighter the nearer it. The core itself is solid.
    const angle = Math.atan2(dz, dx) + l.turn
    const arm = 0.5 + 0.5 * Math.cos(l.arms * (angle + l.twist * Math.sqrt(d)))
    const reach = 1 - smooth(0.75, 1.6, d)
    const core = 1 - smooth(0.1, 0.3, d)
    const eye = smooth(0.02, 0.07, d)
    const c = Math.max(core, reach * smooth(0.35, 0.8, arm)) * eye
    cover = Math.max(cover, c)
    tower = Math.max(tower, Math.max(core, reach * arm * 0.6) * eye)
  }
  for (const f of sys.fronts) {
    // Distance from the line, which waves a little along its own length.
    const along = (x - f.x) * -f.nz + (z - f.z) * f.nx
    const off = wrap(((x - f.x) * f.nx + (z - f.z) * f.nz) * Math.SQRT2) / Math.SQRT2 + f.wave * Math.sin(along * Math.PI * 2 * Math.SQRT2 * f.lobes + f.phase)
    const band = Math.exp(-(off * off) / (f.width * f.width))
    cover = Math.max(cover, band)
    tower = Math.max(tower, band * 0.7)
  }
  for (const c of sys.cells) {
    const d = Math.hypot(wrap(x - c.x), wrap(z - c.z)) / c.r
    if (d >= 1.5) continue
    const body = 1 - smooth(0.55, 1.5, d)
    cover = Math.max(cover, body)
    tower = Math.max(tower, 1 - smooth(0.2, 1.1, d))
  }
  if (sys.plume) {
    // A wedge that widens and thins downwind from the summit (dx along the wind, dz across it).
    const ex = wrap(px - sys.plume.x), ez = wrap(pz - sys.plume.z), { cos, sin } = sys.plume
    const dx = ex * cos + ez * sin, dz = ez * cos - ex * sin
    if (dx > -0.03 && dx < 0.45) {
      const half = 0.02 + 0.22 * Math.max(0, dx)
      const across = Math.exp(-(dz * dz) / (half * half))
      const along = smooth(-0.03, 0.02, dx) * (1 - smooth(0.2, 0.45, dx))
      const p = across * along * sys.plume.strength
      cover = Math.max(cover, p)
      tower = Math.max(tower, p * (1 - smooth(0.05, 0.25, dx)))
    }
  }
  for (const h of sys.highs) {
    const d = Math.hypot(wrap(x - h.x), wrap(z - h.z)) / h.r
    if (d < 1) clear = Math.max(clear, 1 - smooth(0.5, 1, d))
  }
  out.cover = Math.min(1, cover); out.clear = clear; out.tower = Math.min(1, tower); out.background = sys.background
  return out
}
