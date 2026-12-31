import type { TerrainLayout } from './generate'
import type { TerrainSettings } from './settings'
import { hash2, smoothstep } from './noise'

interface Fold {
  x: number; z: number; dx: number; dz: number
  length: number; gap: number; bias: number; rake: number; crown: number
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
  const broken = smoothstep(.2, .68, s.cragDensity)
  const high = smoothstep(124, 182, s.mesaHeight)
  const rows = Math.max(3, Math.round(size / Math.max(35, 54 - 19 * broken - 19 * high)))
  const cols = Math.max(3, Math.round(size / Math.max(55, 166 - 104 * broken - 79 * high)))
  const pitch = size / rows, span = size / cols
  const wind = Math.atan2(l.windZ, l.windX)
  const alongX = Math.abs(l.windX) > Math.abs(l.windZ)
  const n = Math.ceil(size / 32), scale = n / size
  const bins = Array.from({ length: n * n }, (): Fold[] => [])
  const legs: Fold[] = []
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const h = hash2(i, j, l.seeds.ridge)
    if (h % 3 === 0 && (broken > .5 || !(h & 4)) && !(high > .5 && (h & 8))) continue
    const k = hash2(i, j, l.seeds.spire)
    const a = (i + .25 + (k & 255) / 510) * pitch - l.half
    const b = (j + ((k >>> 8) & 255) / 256) * span - l.half
    const x = 4 * Math.round((alongX ? a : b) / 4)
    const z = 4 * Math.round((alongX ? b : a) / 4)
    const angle = wind + (((h >>> 16) & 255) / 255 - .5) * 1.13 + (k % 8 === 0 ? 1.36 : 0)
    const direction = Math.round(angle * 4 / Math.PI) & 3
    const axis = direction === 3 && (k & 3) ? ((k >>> 7) & 2) : direction
    const dx = axis === 0 ? 1 : axis === 2 ? 0 : Math.SQRT1_2
    const dz = axis === 0 ? 0 : axis === 2 ? 1 : axis === 1 ? dx : -dx
    // Rapier and the clipmap both cut from (1,0) to (0,1). The other
    // diagonal needs two equal rows at the top to bridge that cut.
    const row = axis & 1 ? 4 * Math.SQRT1_2 : 4
    const crown = axis === 3 ? row / 2 : 0
    const length = span * ((k % 7 === 0 ? .5 : 1.14 + high * .14) + (k >>> 24) / 480)
    const width = (h & 15) === 0 ? 18 : 4 + ((h >>> 4) & 7) * (.74 - .36 * broken)
    const gap = Math.round((width - crown) / row) * row + crown
    const bias = ((h >>> 11) & 7) * .16 - .56
    const rake = [0, 0, 0, 0, 0, 0, 1, -1][(k >>> 16) & 7]
    const leg = { x, z, dx, dz, length, gap, bias, rake, crown }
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

export interface Crust { glass: number }

/** Three planes, steepening from 7 to 16 to 26 degrees toward the lip. */
export function foldHeight(back: number) {
  return Math.max(0, (24 - back) * .123) + Math.max(0, (17 - back) * .164)
    + Math.max(0, (11 - back) * .201)
}

export function pressure(l: TerrainLayout, s: TerrainSettings, x: number, z: number) {
  const { n, bins, scale } = fractures(l, s)
  const size = l.half * 2
  x -= Math.floor((x + l.half) / size) * size
  z -= Math.floor((z + l.half) / size) * size
  const i = Math.floor((x + l.half) * scale)
  const j = Math.floor((z + l.half) * scale)
  let height = 0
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
  }
  return height
}
