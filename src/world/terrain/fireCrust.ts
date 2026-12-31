import type { TerrainLayout } from './generate'
import type { TerrainSettings } from './settings'
import { hash2, smoothstep } from './noise'

interface Fold {
  x: number; z: number; dx: number; dz: number
  broad: boolean; length: number; gap: number; bias: number; rake: number; crown: number
}

/** The hot joints need a clear bed before the final fissure is traced. */
export function fissurePick(seed: number, leg: Fold, family: number) {
  const pick = hash2(leg.x, leg.z, seed ^ family)
  return pick % 5 === 0 ? pick : undefined
}

/** Scatter finite straight fractures across the cooled flows. Neighbouring
 * rows start at different stations. Gaps leave low tables between them. */
function fracturePlan(l: TerrainLayout, s: TerrainSettings) {
  const size = l.half * 2
  const rows = Math.max(3, Math.round(size / 35))
  const cols = Math.max(3, Math.round(size / 62))
  const pitch = size / rows, span = size / cols
  const alongX = Math.abs(l.windX) > Math.abs(l.windZ)
  const n = Math.ceil(size / 32), scale = n / size
  const bins = Array.from({ length: n * n }, (): Fold[] => [])
  const legs: Fold[] = []
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const h = hash2(i, j, l.seeds.ridge)
    if (h % 3 === 0) continue
    const k = hash2(i, j, l.seeds.spire)
    const a = (i + .25 + (k & 255) / 510) * pitch - l.half
    const b = (j + ((k >>> 8) & 255) / 256) * span - l.half
    const x = 4 * Math.round((alongX ? a : b) / 4)
    const z = 4 * Math.round((alongX ? b : a) / 4)
    // Tilt the wind vector by a seeded shear, sometimes across the
    // grain. Snap to the nearest grid axis at the half-octant boundary.
    const t = (((h >>> 16) & 255) / 255 - .5) * 1.13
    const skew = t * (1 + t * t * (.333333333 + t * t * (.133333333 + t * t * .062)))
    const u = l.windX - skew * l.windZ, v = l.windZ + skew * l.windX
    const wx = k % 8 ? u : .214 * u - v, wz = k % 8 ? v : u + .214 * v
    const seam = Math.SQRT2 - 1
    const direction = Math.abs(wz) < seam * Math.abs(wx) ? 0 : Math.abs(wx) < seam * Math.abs(wz) ? 2 : wx * wz > 0 ? 1 : 3
    const axis = direction === 3 && (k & 3) ? ((k >>> 7) & 2) : direction
    const dx = axis === 0 ? 1 : axis === 2 ? 0 : Math.SQRT1_2
    const dz = axis === 0 ? 0 : axis === 2 ? 1 : axis === 1 ? dx : -dx
    // Rapier and the clipmap both cut from (1,0) to (0,1). The other
    // diagonal needs two equal rows at the top to bridge that cut.
    const row = axis & 1 ? 4 * Math.SQRT1_2 : 4
    const crown = axis === 3 ? row / 2 : 0
    const broad = h % 7 < 3
    const length = span * ((broad ? 1.58 : k % 7 === 0 ? .5 : 1.08) + (k >>> 24) / 480)
    const width = (h & 15) === 0 ? 18 : 4 + ((h >>> 4) & 7) * .38
    const gap = Math.round((width - crown) / row) * row + crown
    const bias = ((h >>> 11) & 7) * .16 - .56
    const rake = [0, 0, 0, 0, 0, 0, 1, -1][(k >>> 16) & 7]
    const leg = { broad, x, z, dx, dz, length, gap, bias, rake, crown }
    legs.push(leg)
    // Index only the bins touched by the two slopes. Translate across
    // the seam once here so every height query uses the same local plane.
    const across = gap + crown + 24, along = length * .5 + Math.abs(rake) * across
    const rx = Math.abs(dx) * across + Math.abs(dz) * along
    const rz = Math.abs(dz) * across + Math.abs(dx) * along
    const x0 = Math.floor((x + l.half - rx) * scale), x1 = Math.floor((x + l.half + rx) * scale)
    const z0 = Math.floor((z + l.half - rz) * scale), z1 = Math.floor((z + l.half + rz) * scale)
    for (let u = x0; u <= x1; u++) for (let v = z0; v <= z1; v++) {
      const wx = Math.floor(u / n), wz = Math.floor(v / n)
      bins[(v - wz * n) * n + u - wx * n].push(wx || wz ? { ...leg, x: x - wx * size, z: z - wz * size } : leg)
    }
  }
  return { legs, n, bins, scale }
}

type Plan = ReturnType<typeof fracturePlan>
const plans = new WeakMap<TerrainLayout, Plan>()

export function fractures(l: TerrainLayout, s: TerrainSettings) {
  let plan = plans.get(l)
  if (!plan) plans.set(l, plan = fracturePlan(l, s))
  return plan
}

export interface Crust { glass: number; lift: number; flatten: number }

/** Three planes, steepening from 7 to 16 to 26 degrees toward the lip. */
export function foldHeight(back: number) {
  return Math.max(0, (24 - back) * .123) + Math.max(0, (17 - back) * .164)
    + Math.max(0, (11 - back) * .209)
}

export function pressure(l: TerrainLayout, s: TerrainSettings, x: number, z: number, mask: Crust) {
  const { n, bins, scale } = fractures(l, s)
  const size = l.half * 2
  x -= Math.floor((x + l.half) / size) * size
  z -= Math.floor((z + l.half) / size) * size
  const i = Math.floor((x + l.half) * scale)
  const j = Math.floor((z + l.half) * scale)
  let height = 0, broad = 0
  for (const leg of bins[j * n + i]) {
    const u = x - leg.x, v = z - leg.z
    const d = u * leg.dx + v * leg.dz
    const back = Math.abs(d) - leg.gap
    if (back >= 24 + leg.crown) continue
    const end = leg.length * .5 - Math.abs(v * leg.dx - u * leg.dz + d * leg.rake)
    if (end <= 0) continue
    // Plane cuts at the two ends close the crack and leave a way out.
    const climb = foldHeight(Math.max(0, back - leg.crown)) * (1 + Math.sign(d) * leg.bias / 8)
    // The lower lip sheds a talus slope across the bottom of the split.
    // The higher side keeps its abrupt, broken return face.
    const crest = Math.min(climb, end * .48)
    const toe = leg.gap - leg.crown
    let relief = crest
    if (Math.abs(d) < toe) {
      const fromLow = toe + (leg.bias > 0 ? d : -d)
      const low = Math.min(end * .48, foldHeight(0) * (1 - Math.abs(leg.bias) / 8))
      relief = Math.max(crest - (toe - Math.abs(d)) * .96, low - fromLow * .49)
    }
    height = Math.max(height, relief)
    if (leg.broad) broad = Math.max(broad, relief)
  }
  mask.flatten = height - broad
  return height
}
