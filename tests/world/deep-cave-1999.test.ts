/** The great cave of #1999 in a real world: one closed wall of rock, the floor that the support query promises, and nothing of it where it is not asked for. */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { type CaveFrame, FLOOR_LIFT, floorAt, planDistance, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { layTrial } from '../../src/world/terrain/caves/deep/deepPlacement'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, supportBelowAt, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'

function world(deepCave: number): TerrainData {
  applyPlanet('volcanic', 255104, { nameSeed: 1 })
  return generateTerrain(255104, { ...currentTerrainSettings(), caves: 1, landlocked: 1, deepCave })
}

/** The new Fire land has its mouths to the north and south; a slanting one shows that no axis is special. */
const WAYS: [string, CaveFrame | null][] = [['east, as the trial', null], ['south', { x: 560, z: 540, dirX: 0, dirZ: 1 }], ['on a slant', { x: 480, z: 560, dirX: 0.6, dirZ: 0.8 }]]

describe('a great cave', () => {
  it.each(WAYS)('has no hole in its rock, and its floor is the one the support query gives: %s', (_, mouth) => {
    const data = world(mouth ? 0 : 1)
    if (mouth) layTrial(data, mouth)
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
      const v = +edge.split('_')[0], { s, t } = toLocal(c, P[3 * v] + c.centreX, P[3 * v + 2] + c.centreZ, { s: 0, t: 0 })
      if (s > 16 && Math.hypot(s - shaft.s, t - shaft.t) > shaft.radius + 8) open.push(`${s.toFixed(0)}, ${t.toFixed(0)}, ${P[3 * v + 1].toFixed(0)}`)
    }
    expect(open).toEqual([])
    const wrong: string[] = []
    for (let s = 14; s < 250; s += 3) for (let t = -92; t < 30; t += 3) {
      if (planDistance(c, s, t) > -3) continue
      const { x, z } = toWorld(c, s, t, { x: 0, z: 0 }), floor = floorAt(c, s, t) + FLOOR_LIFT
      for (const up of [1, 6]) { const y = supportBelowAt(data, x, floor + up, z, terrainSurfaceAt(data, x, z)).y; if (Math.abs(y - floor) > 0.3) wrong.push(`${s}, ${t}: ${y.toFixed(1)} for ${floor.toFixed(1)}`) }
    }
    expect(wrong).toEqual([])
  }, 30_000)

  it('is in no world that does not ask for it', () => {
    expect(world(0).caverns!.some(c => c.deep)).toBe(false)
    expect(world(1).caverns!.filter(c => c.deep).length).toBe(1)
  }, 30_000)
})
