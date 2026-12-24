/**
 * Cave search reach boxes (#840). The cave pass skips grid points that lie outside a set of boxes
 * drawn round a cavern's plan, on the promise that such a point is farther from the plan than the
 * reach being asked about. If a box were ever too small, the pass would leave rock where a cave
 * should be cut, or accept a cave that breaks a road: ground a player drives on would change.
 *
 * Two checks, both old against new, side by side (no stored numbers):
 *  - on real caverns, and on the same caverns stretched and broken, no point outside the boxes is
 *    within reach of the plan;
 *  - a whole world built with the boxes switched off is the same world, byte for byte.
 *
 * The world comparison builds four worlds, which takes several seconds: it is the only check that
 * covers every caller of the boxes at once, including ones added later.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { distanceToPolyline, distanceToPolylineCapped } from '../../src/world/terrain/raster'
import {
  CAVERN_REACH, type CavernPlacement, outsidePlanReach, planDistance, planReachBoxes, planReachSpan,
  planReachWindow, setPlanReachFilter, toLocal,
} from '../../src/world/terrain/caves/cavernShape'

afterAll(() => { setPlanReachFilter(true); applyPlanet('volcanic', 1, { nameSeed: 0 }) })

const SEED = 4
const WORLDS = ['alpine', 'volcanic'] as const

function build(planet: string, filter: boolean): TerrainData {
  applyPlanet(planet, SEED, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  setPlanReachFilter(filter)
  try { return generateTerrain(SEED, { ...currentTerrainSettings() }) } finally { setPlanReachFilter(true) }
}

const bytes = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)
const plan = (c: CavernPlacement) => JSON.stringify(c, (key, value) => (key === 'ground' ? undefined : value))

/** The same cavern with its pieces pushed to sizes and shapes no generator makes today. */
function stretched(c: CavernPlacement): CavernPlacement[] {
  const copy = (): CavernPlacement => JSON.parse(plan(c)) as CavernPlacement
  const out: CavernPlacement[] = []
  // Wider sections, as a roofless channel or a broad hall would need.
  const wide = copy()
  wide.tunnelHalf *= 3; wide.chamberLong *= 2; wide.chamberWide *= 2.5
  for (const b of [...(wide.branches ?? []), ...(wide.subBranches ?? [])]) { b.halfWidth *= 3; b.pocketRadius *= 2; b.length *= 1.7 }
  for (const loop of wide.loops ?? []) loop.halfWidth *= 4
  for (const ch of wide.chambers ?? []) { ch.radiusLong *= 2; ch.radiusWide *= 3 }
  out.push(wide)
  // Thin fissures and branches that run backwards, sideways and nowhere.
  const thin = copy()
  thin.tunnelHalf *= 0.2; thin.bend = -thin.bend * 2
  thin.branches = [...(thin.branches ?? []),
    { startS: 10, startT: 2, dirS: -0.6, dirT: 0.8, length: 40, halfWidth: 1, height: 9, pocketRadius: 0.5, pocketHeight: 9 },
    { startS: 30, startT: -4, dirS: 0, dirT: -1, length: 25, halfWidth: 6, height: 4, pocketRadius: 14, pocketHeight: 8 },
    { startS: 20, startT: 0, dirS: 2, dirT: 0.5, length: 30, halfWidth: 3, height: 4, pocketRadius: 5, pocketHeight: 5 },
    { startS: 5, startT: 5, dirS: 0, dirT: 0, length: 12, halfWidth: 3, height: 4, pocketRadius: 4, pocketHeight: 5 },
  ]
  thin.chambers = [...(thin.chambers ?? []), { ...(thin.chambers?.[0] ?? {}), s: 40, t: 30, radiusLong: 3, radiusWide: 22 } as NonNullable<CavernPlacement['chambers']>[number]]
  out.push(thin)
  return out
}

describe('cave search reach boxes (#840)', () => {
  const on = new Map<string, TerrainData>(), off = new Map<string, TerrainData>()
  for (const planet of WORLDS) { off.set(planet, build(planet, false)); on.set(planet, build(planet, true)) }

  it.each(WORLDS)('%s: a world built without the boxes is the same world', planet => {
    const a = off.get(planet)!, b = on.get(planet)!
    expect(b.caverns!.length, 'the world has caves to compare').toBeGreaterThan(0)
    for (const key of ['heights', 'volcanic', 'roadDist', 'trees'] as const) {
      expect(Buffer.compare(bytes(a[key]), bytes(b[key])), key).toBe(0)
    }
    expect(b.caverns!.map(plan)).toEqual(a.caverns!.map(plan))
    for (let i = 0; i < a.caverns!.length; i++) {
      const ga = a.caverns![i].ground, gb = b.caverns![i].ground
      expect(Boolean(gb)).toBe(Boolean(ga))
      if (ga && gb) expect(Buffer.compare(bytes(ga.heights), bytes(gb.heights)), `cavern ${i} ground`).toBe(0)
    }
  })

  it('no point outside the boxes is within reach of the plan, on real and stretched caverns', () => {
    let skipped = 0, tested = 0
    const span: [number, number] = [0, 0], row: [number, number] = [0, 0]
    for (const planet of WORLDS) for (const real of on.get(planet)!.caverns!) for (const c of [real, ...stretched(real)]) {
      for (const reach of [3, CAVERN_REACH]) {
        const boxes = planReachBoxes(c, reach)
        for (let s = -260; s <= 460; s += 3.1) {
          planReachSpan(boxes, s, span)
          planReachSpan(boxes, s, row, c, reach)
          for (let t = -360; t <= 360; t += 3.3) {
            tested++
            const outside = outsidePlanReach(boxes, s, t)
            // The per-row span of the boxes must never rule out a point the boxes keep.
            if (!outside && (t < span[0] || t > span[1])) throw new Error(`span drops a kept point at s ${s}, t ${t} (${planet}, reach ${reach})`)
            // The span with the bore measured exactly rules out more, and must still be right.
            if (!outside && !(t < row[0] || t > row[1])) continue
            skipped++
            const d = planDistance(c, s, t)
            if (!(d >= reach)) throw new Error(`skipped a point ${d.toFixed(3)} m from the plan at s ${s}, t ${t} (${planet}, reach ${reach})`)
          }
        }
      }
    }
    // The boxes must actually rule points out, or the check above proves nothing.
    expect(skipped).toBeGreaterThan(tested / 4)
  })

  it('the narrowed grid window keeps every cell within reach', () => {
    const local = { s: 0, t: 0 }
    for (const planet of WORLDS) {
      const data = on.get(planet)!
      const n = data.resolution, cell = data.cell, half = data.size / 2
      for (const c of data.caverns!) {
        const boxes = planReachBoxes(c, CAVERN_REACH)
        const [x0, z0, x1, z1] = planReachWindow(c, boxes, cell, half, 0, 0, n - 1, n - 1)
        for (let iz = 0; iz < n; iz += 2) for (let ix = 0; ix < n; ix += 2) {
          if (ix >= x0 && ix <= x1 && iz >= z0 && iz <= z1) continue
          toLocal(c, ix * cell - half, iz * cell - half, local)
          const d = planDistance(c, local.s, local.t)
          if (!(d >= CAVERN_REACH)) throw new Error(`window drops a cell ${d.toFixed(2)} m from the plan (${planet})`)
        }
      }
    }
  })

  it('the indexed road and river clearance answers as the full distance does', () => {
    // The cave pass asks "is this point within `cap` of the line" through the indexed search (#840).
    let near = 0
    for (const planet of WORLDS) {
      const data = on.get(planet)!
      const lines = [...data.roads.map(r => ({ points: r.points, closed: r.closed })), ...data.lava.rivers.map(r => ({ points: r.points, closed: false }))]
      expect(lines.length).toBeGreaterThan(0)
      const half = data.size / 2
      for (const line of lines) for (const cap of [0, 9.5, 28, 42]) {
        for (let z = -half; z <= half; z += 37) for (let x = -half; x <= half; x += 41) {
          const full = distanceToPolyline(line.points, line.closed, x, z) < cap
          if (full) near++
          if ((distanceToPolylineCapped(line.points, line.closed, x, z, cap) < cap) !== full) throw new Error(`clearance differs at ${x}, ${z}, cap ${cap} (${planet})`)
        }
        // On the line itself and just off it.
        for (const p of line.points) for (const off of [0, cap - 1e-9, cap, cap + 1e-9]) {
          const full = distanceToPolyline(line.points, line.closed, p.x + off, p.z) < cap
          if (full) near++
          if ((distanceToPolylineCapped(line.points, line.closed, p.x + off, p.z, cap) < cap) !== full) throw new Error(`clearance differs beside a vertex, cap ${cap} (${planet})`)
        }
      }
    }
    expect(near).toBeGreaterThan(100)
  })
})
