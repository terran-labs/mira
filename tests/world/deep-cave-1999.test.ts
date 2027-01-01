/** The great cave of #1999 in a real world: one closed wall of rock, the floor that the support query promises, and nothing of it where it is not asked for. */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { FLOOR_LIFT, floorAt, planDistance } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, supportBelowAt, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'

function world(deepCave: number): TerrainData {
  applyPlanet('volcanic', 255104, { nameSeed: 1 })
  return generateTerrain(255104, { ...currentTerrainSettings(), caves: 1, landlocked: 1, deepCave })
}

describe('a great cave', () => {
  it('has no hole in its rock, and its floor is the one the support query gives', () => {
    const data = world(1)
    applyRealHoleOpenings(data)
    const c = data.caverns!.find(k => k.deep)!, { vertices: P, indices: I } = buildCavernVolume(data, c, 1).collider
    const ids = new Map<string, number>(), id = (v: number) => { const k = `${P[3 * v].toFixed(3)},${P[3 * v + 1].toFixed(3)},${P[3 * v + 2].toFixed(3)}`, was = ids.get(k); if (was !== undefined) return was; ids.set(k, v); return v }
    const edges = new Map<string, number>()
    for (let i = 0; i < I.length; i += 3) {
      const t = [id(I[i]), id(I[i + 1]), id(I[i + 2])]
      for (let k = 0; k < 3; k++) { const a = Math.min(t[k], t[(k + 1) % 3]), b = Math.max(t[k], t[(k + 1) % 3]); if (a !== b) edges.set(`${a}_${b}`, (edges.get(`${a}_${b}`) ?? 0) + 1) }
    }
    // Where it opens to the sky it joins the land's own surface: at the mouth and round the shaft's rim.
    const open: string[] = [], shaft = c.skylights![0]
    for (const [edge, n] of edges) if (n === 1) {
      const v = +edge.split('_')[0], s = P[3 * v] + c.centreX - c.x, t = P[3 * v + 2] + c.centreZ - c.z
      if (s > 16 && Math.hypot(s - shaft.s, t - shaft.t) > shaft.radius + 8) open.push(`${s.toFixed(0)}, ${t.toFixed(0)}, ${P[3 * v + 1].toFixed(0)}`)
    }
    expect(open).toEqual([])
    const wrong: string[] = []
    for (let s = 14; s < 250; s += 3) for (let t = -92; t < 30; t += 3) {
      if (planDistance(c, s, t) > -3) continue
      const x = c.x + s, z = c.z + t, floor = floorAt(c, s, t) + FLOOR_LIFT
      for (const up of [1, 6]) { const y = supportBelowAt(data, x, floor + up, z, terrainSurfaceAt(data, x, z)).y; if (Math.abs(y - floor) > 0.3) wrong.push(`${s}, ${t}: ${y.toFixed(1)} for ${floor.toFixed(1)}`) }
    }
    expect(wrong).toEqual([])
  }, 30_000)

  it('is in no world that does not ask for it', () => {
    const plain = world(0), trial = world(1)
    expect(plain.caverns!.some(c => c.deep)).toBe(false)
    // The trial's plain is the only ground it changes.
    const c = trial.caverns!.find(k => k.deep)!, n = plain.resolution, half = plain.size / 2
    let far = 0
    for (let i = 0; i < plain.heights.length; i++) if (plain.heights[i] !== trial.heights[i]) far = Math.max(far, Math.hypot(-half + (i % n) * plain.cell - c.centreX, -half + Math.floor(i / n) * plain.cell - c.centreZ))
    expect(far).toBeLessThan(330)
  }, 30_000)
})
