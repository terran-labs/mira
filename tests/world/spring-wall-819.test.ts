import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { floorAt, isSpringOutlet, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { shapeSpringWall } from '../../src/world/terrain/caves/springWall'

const defaults = params.snapshot('world')
afterEach(() => params.applySnapshot(defaults, 'preset'))

for (const [planet, seed] of [['ice', 7], ['alpine', 894493], ['archipelago', 8526]] as const) {
  it(`${planet} ${seed} keeps the solid wall on the visible rock without tearing the bed or ground`, () => {
    applyPlanet(planet, seed, { fresh: true, nameSeed: 165886336, resetWorld: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const mouths = data.caverns!.filter(c => c.springSurvey && c.realHole && isSpringOutlet(c))
    expect(mouths.length).toBeGreaterThan(0)
    for (const c of mouths) {
      const volume = buildCavernVolume(data, c, 1)
      const { rock, collider } = volume
      const before = collider.vertices.slice()
      const pinned = new Uint8Array(before.length / 3)
      const local = { s: 0, t: 0 }
      for (let k = 0; k < before.length; k += 3) {
        const x = before[k] + c.centreX, y = before[k + 1], z = before[k + 2] + c.centreZ
        const { s } = toLocal(c, x, z, local)
        if (y <= floorAt(c, s) + 3.5 || y >= terrainSurfaceAt(data, x, z) - 1) pinned[k / 3] = 1
      }
      shapeSpringWall(data, c, volume)
      const { positions, normals, indices } = rock
      expect(Buffer.from(positions.buffer).equals(Buffer.from(collider.vertices.buffer))).toBe(true)
      expect(Buffer.from(indices.buffer).equals(Buffer.from(collider.indices.buffer))).toBe(true)
      expect(positions.every(Number.isFinite) && normals.every(Number.isFinite)).toBe(true)
      let displaced = 0, maxShift = 0
      for (let i = 0; i < positions.length; i += 3) {
        const shift = Math.hypot(positions[i] - before[i], positions[i + 1] - before[i + 1], positions[i + 2] - before[i + 2])
        if (!shift) continue
        displaced++
        maxShift = Math.max(maxShift, shift)
        const hill = terrainSurfaceAt(data, positions[i] + c.centreX, positions[i + 2] + c.centreZ)
        if (positions[i + 1] > hill) throw Error('Spring wall sticking out above the hill')
      }
      for (let j = 0; j < indices.length; j += 3) {
        if (!(pinned[indices[j]] || pinned[indices[j + 1]] || pinned[indices[j + 2]])) continue
        for (let i = j; i < j + 3; i++) {
          const k = indices[i] * 3
          for (let a = k; a < k + 3; a++) {
            if (!Object.is(before[a], positions[a])) throw Error('A triangle at the bed or terrain join moved')
          }
        }
      }
      console.info(planet, seed, c.seed, { displaced, maxShift })
    }
  }, 60_000)
}
