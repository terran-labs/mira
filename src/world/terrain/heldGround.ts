/**
 * The ground a planet's own places stand on (#542).
 *
 * What a player shapes, pours and lays goes onto the finished planet, after its roads, lakes,
 * landmarks and bases have chosen where to be (generate.ts playerPasses), so an edit changes the
 * ground it touches and nothing else. Before, shaping ran first: the lakes, landmarks and bases then
 * picked their sites from the shaped ground, and one hollow dug anywhere could move a lake or a base
 * on the far side of the world.
 *
 * What stands on the ground at a fixed height must then keep its ground, or a carve would leave it
 * in the air. This says how firmly each sample is held: 1 under a landmark, a base, a cave, an arrival
 * pad, Rift's town and port (#2180) or the world arch and the way through it (#993), fading to 0 a little beyond it. Roads are not held: they lie on the ground, so a road
 * rises over a hill raised under it (sculpt.ts).
 */
import { archClearingDiscs } from '../arch/archClearing'
import { spaceBaseDiscs } from '../architecture/baseFootprint'
import { mastAt } from '../riftTraffic/mast'
import type { TerrainData } from './generate'

/** How far beyond a structure its hold fades out, m: a bank a vehicle can drive, not a wall at the paving. */
export const HOLD_FADE = 20
/** Ground kept round an arrival pad's centre, m: its staging surface and the first length driven off it. */
const PAD_HOLD = 22
/** Rift's town and port with their graded ground and outermost lots, the shuttle's pad and the relay's foot, m. */
const TOWN_HOLD = 120
const PORT_HOLD = 88
const SHUTTLE_HOLD = 20
const MAST_HOLD = 14
/** Ground kept beyond a river's water, m, and how far that fades. */
const RIVER_BANK = 5
const RIVER_FADE = 14
/** Over this a sample belongs to the structure: nothing is poured there and no river crosses it. */
export const HELD = 0.5

const smooth = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

type Hold = Float32Array | null
const structures = new WeakMap<TerrainData, Hold>()
const rivers = new WeakMap<TerrainData, Hold>()

/** Raise `hold` to 1 within `r` of a point, fading to nothing `fade` beyond it. The tile wraps. */
function stamp(data: TerrainData, hold: Float32Array, x: number, z: number, r: number, fade: number): void {
  const { resolution: n, cell, size } = data
  const m = n - 1, half = size / 2, reach = r + fade
  const wrap = (i: number): number => ((i % m) + m) % m
  const cx = (x + half) / cell, cz = (z + half) / cell
  const span = Math.min(m >> 1, Math.ceil(reach / cell))
  for (let iz = Math.floor(cz) - span; iz <= Math.ceil(cz) + span; iz++) {
    const row = wrap(iz) * n
    for (let ix = Math.floor(cx) - span; ix <= Math.ceil(cx) + span; ix++) {
      const d = Math.hypot(ix - cx, iz - cz) * cell
      if (d >= reach) continue
      const i = row + wrap(ix)
      const v = 1 - smooth(r, reach, d)
      if (v > hold[i]) hold[i] = v
    }
  }
}

/** The tile's last row and column are the image of its first. */
function seal(data: TerrainData, hold: Float32Array): Float32Array {
  const n = data.resolution, m = n - 1
  for (let i = 0; i < n; i++) { hold[i * n + m] = hold[i * n]; hold[m * n + i] = hold[i] }
  return hold
}

/**
 * How firmly each sample is held by what stands on it, or null on a world with nothing standing.
 * Worked out once a world, after the planet's own passes have placed everything.
 */
export function structureHold(data: TerrainData): Hold {
  const known = structures.get(data)
  if (known !== undefined) return known
  const discs: { x: number; z: number; r: number }[] = []
  for (const pad of data.layout?.spawns ?? []) discs.push({ x: pad.x, z: pad.z, r: PAD_HOLD })
  if (data.monument) discs.push({ x: data.monument.x, z: data.monument.z, r: data.monument.radius })
  for (const a of data.architectures ?? []) discs.push({ x: a.x, z: a.z, r: a.radius * a.scale })
  for (const a of data.arches ?? []) discs.push({ x: a.x, z: a.z, r: a.halfSpan + 2 * a.pierRadius })
  for (const c of data.caves ?? []) discs.push({ x: c.x, z: c.z, r: c.clearRadius })
  for (const c of data.caverns ?? []) discs.push({ x: c.centreX, z: c.centreZ, r: c.clearRadius })
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) discs.push({ x: d.x, z: d.z, r: d.r })
    if (base.featured) discs.push({ x: base.featured.x, z: base.featured.z, r: 36 })
  }
  for (const p of data.riftStart ? [data.riftStart, ...data.riftStart.beside] : []) discs.push({ x: p.x, z: p.z, r: PAD_HOLD })
  if (data.riftTraffic) {
    const { town, port, townPad, beacon } = data.riftTraffic
    discs.push({ x: town.x, z: town.z, r: TOWN_HOLD }, { x: port.x, z: port.z, r: PORT_HOLD }, { x: townPad.x, z: townPad.z, r: SHUTTLE_HOLD })
    if (beacon) discs.push({ ...mastAt(town, beacon, data.size), r: MAST_HOLD })
  }
  if (data.worldArch) for (const d of archClearingDiscs(data.worldArch)) discs.push({ x: d.x, z: d.z, r: d.radius })
  let hold: Hold = null
  if (discs.length) {
    hold = new Float32Array(data.resolution * data.resolution)
    for (const d of discs) stamp(data, hold, d.x, d.z, d.r, HOLD_FADE)
    seal(data, hold)
  }
  structures.set(data, hold)
  return hold
}

/**
 * How firmly each sample is held by the planet's own rivers, whose water keeps its height: shaping
 * leaves the bed and the banks, so no river hangs in the air or runs under a hill. The player's own
 * rivers hold nothing: they are laid again after every edit.
 */
export function riverHold(data: TerrainData): Hold {
  const known = rivers.get(data)
  if (known !== undefined) return known
  let hold: Hold = null
  const own = data.lava.rivers.filter(river => !river.player)
  if (own.length) {
    hold = new Float32Array(data.resolution * data.resolution)
    for (const river of own) {
      const r = river.width * 0.5 + RIVER_BANK
      const pts = river.points
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[Math.min(i + 1, pts.length - 1)]
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / Math.max(data.cell, r * 0.6)))
        for (let k = 0; k < steps; k++) stamp(data, hold, a.x + (b.x - a.x) * k / steps, a.z + (b.z - a.z) * k / steps, r, RIVER_FADE)
      }
    }
    for (const river of own) {
      // The basin a river rises in and the one it fills. A lake it ends in is kept by its shore instead (sculpt.ts).
      for (const basin of [river.source, river.seaMouth ? undefined : river.pool]) {
        if (basin && basin.radius < 40 && !data.lava.pools.includes(basin)) stamp(data, hold, basin.x, basin.z, basin.radius + RIVER_BANK, RIVER_FADE)
      }
    }
    seal(data, hold)
  }
  rivers.set(data, hold)
  return hold
}

/** The hold at a place, from its nearest sample. */
export function holdAt(data: Pick<TerrainData, 'resolution' | 'cell' | 'size'>, hold: Hold, x: number, z: number): number {
  if (!hold) return 0
  const { resolution: n, cell, size } = data
  const m = n - 1, half = size / 2
  const wrap = (i: number): number => ((i % m) + m) % m
  return hold[wrap(Math.round((z + half) / cell)) * n + wrap(Math.round((x + half) / cell))]
}

/** True where a landmark, a base, a cave, an arrival pad or the world arch stands, for the build dock's hints. */
export function groundIsHeld(data: TerrainData, x: number, z: number): boolean {
  return holdAt(data, structureHold(data), x, z) > HELD
}

/**
 * Where a river started at (x, z) rises: there, or on held ground the nearest free ground beside it,
 * so a source set on an arrival pad still makes a river and never one through a base.
 */
export function freeSource(held: (x: number, z: number) => boolean, x: number, z: number): { x: number; z: number } | null {
  if (!held(x, z)) return { x, z }
  for (let r = 4; r <= 160; r += 4) {
    const n = Math.max(12, Math.ceil(r * Math.PI / 4))
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2
      const px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r
      if (!held(px, pz)) return { x: px, z: pz }
    }
  }
  return null
}
