/**
 * A stroke beside a cave (#542).
 *
 * The bug this catches: opening a cave put the square of ground round it back as it was, so every hill, hollow and pond a
 * player made within 130 m of one was gone, and one across the edge of that square ended in a wall. And the light: such a
 * stroke let the day into every cave of the world for a second.
 */
import { Vector3 } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { cavesAlone } from '../../src/world/terrain/caves/cavernStands'
import { applyRealHoleOpenings, isRealHoleEligible } from '../../src/world/terrain/caves/realHoles'
import { buildAccessGrids } from '../../src/world/terrain/caves/skyAccess'
import { ACCESS_FADE_MS, setSkyAccessGrids, skyAccessHere, skyAccessTextureState } from '../../src/world/terrain/caves/skyAccessNodes'
import { ACCESS_CELL, gridDistanceAt } from '../../src/world/terrain/caves/skyAccessParams'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround, sameValue } from '../../src/world/terrain/groundTiles'
import { sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/** How far a player's work moved each sample. */
const moved = ({ heights, made }: TerrainData) => heights.map((h, i) => h - made!.heights[i])

describe.each(PLANETS.map(p => p.id))('on %s', id => {
  it('stands once the caves are open as it was laid, in the open and across the edge of the hill a cave remembers', () => {
    applyPlanet(id, 11, { nameSeed: 1, resetWorld: true, fresh: true })
    snapSeaLevel()
    const settings = currentTerrainSettings(), plain = generateTerrain(11, settings), { cell, size } = plain
    const stamps: SculptStamp[] = []
    for (const c of plain.caverns ?? []) {
      if (!isRealHoleEligible(c)) continue
      const { ix0, iz0, nx, nz } = c.ground, west = ix0 * cell - size / 2, south = iz0 * cell - size / 2
      // Where the ground is no longer the cave's own, and on the very edge of the square.
      for (const [x, z] of [[c.centreX + c.clearRadius + 34, c.centreZ], [west, c.centreZ + 9], [west + (nx - 1) * cell, south + (nz - 1) * cell]]) {
        stamps.push({ t: stamps.length % 2 ? SCULPT.carve : SCULPT.raise, x: wrapCoord(x, size), z: wrapCoord(z, size), r: 18, a: 6 })
      }
    }
    if (!stamps.length) return
    const data = generateTerrain(11, settings, { sculpt: stamps, made: true }), laid = moved(data)
    expect(laid.filter(by => Math.abs(by) > 2).length, 'the strokes moved the ground').toBeGreaterThan(20)
    for (const world of [data, data.made!]) { sealSeam(world); applyRealHoleOpenings(world) }
    const kept = moved(data)
    let worst = 0
    for (let i = 0; i < laid.length; i++) worst = Math.max(worst, Math.abs(kept[i] - laid[i]))
    expect(worst, 'metres of a stroke lost to an open cave').toBeLessThan(0.01)
    // What asks only whether the caves are the same ones keeps what it has, as the lakes do.
    expect(sameValue(cavesAlone(data.made!), cavesAlone(data), true), 'the caves are the ones they were').toBe(true)
  }, 60_000)
})

it('leaves every cave dark while the darkness of the one beside a stroke is worked out again', async () => {
  applyPlanet('alpine', 11, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const settings = currentTerrainSettings(), opened = (sculpt?: SculptStamp[]) => {
    const data = generateTerrain(11, settings, sculpt && { sculpt, made: false })
    sealSeam(data)
    applyRealHoleOpenings(data)
    return data
  }
  const made = opened(), cave = made.caverns!.find(isRealHoleEligible)!, grids = buildAccessGrids(made)
  const shaped = opened([{ t: SCULPT.raise, x: wrapCoord(cave.centreX + cave.clearRadius + 34, made.size), z: cave.centreZ, r: 18, a: 6 }])
  const changed = changedGround(made, shaped)!
  expect(changed.empty, 'the stroke moved the ground').toBe(false)
  // The place farthest from the sky in each cave that goes well in.
  const deep = grids.flatMap((g, cave) => {
    let far = 0, at: [number, number, number] | undefined
    for (let k = 0; k < g.d.length; k++) {
      const s = g.s0 + (k % g.ns) * ACCESS_CELL, t = g.t0 + Math.floor(k / g.ns) * ACCESS_CELL
      const p: [number, number, number] = [g.x + s * g.dirX - t * g.dirZ, g.baseY + g.roof[k] - 6, g.z + s * g.dirZ + t * g.dirX], d = gridDistanceAt(g, ...p)
      if (d > far) { far = d; at = p }
    }
    return at && far > 20 ? [{ cave, at }] : []
  })
  const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), { data: made, disposed: false, skyAccessOf: null, skyAccessDue: new Set<number>(), skyAccessMs: 0, game: { camera: { position: new Vector3() } } })
  const built = () => vi.waitFor(() => expect(terrain.skyAccessDue.size).toBe(0), { timeout: 30_000 })
  const texels = () => (skyAccessTextureState().texture.image.data as unknown as Uint16Array).slice()
  try {
    terrain.buildSkyAccess()
    await built()
    const settled = performance.now() + ACCESS_FADE_MS, light = () => deep.map(p => skyAccessHere(...p.at, settled)), dark = light()
    expect(deep.length, 'caves to look into').toBeGreaterThan(2)
    for (const at of dark) expect(at, 'a cave is dark').toBeLessThan(0.3)

    terrain.data = shaped
    terrain.buildSkyAccess(changed)
    expect(deep.some(p => terrain.skyAccessDue.has(p.cave)), 'one of them to work out again').toBe(true)
    expect(terrain.skyAccessDue.size, 'only those beside the stroke').toBeLessThan(grids.length)
    expect(light(), 'daylight in a cave while it is worked out').toEqual(dark)
    await built()
    light().forEach((at, i) => expect(at, 'the new darkness fades in once more').toBeCloseTo(dark[i], 3))

    // Worked out again in place, it is what a world laid out afresh has.
    const kept = texels()
    terrain.skyAccessOf = null
    terrain.buildSkyAccess()
    await built()
    const fresh = texels()
    expect(kept.length).toBe(fresh.length)
    expect(kept.findIndex((v, i) => v !== fresh[i]), 'the first texel that differs').toBe(-1)
  } finally {
    setSkyAccessGrids([], 0)
  }
}, 60_000)
