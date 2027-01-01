import { expect, it } from 'vitest'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { chamberCentreS, centreline, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { caveDripstoneDensity } from '../../src/world/terrain/caves/formations'
import { planStone } from '../../src/world/terrain/caves/formations/hallStone'

it('keeps the ice hall roof populated and distant drips identical after local rock edits', () => {
  const seed = canonicalSeed('ice')
  applyPlanet('ice', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('ice') })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const c = data.caverns![1]
  const volume = buildCavernVolume(data, c, nearVoxel(c))
  const { rock } = volume
  const original = planStone(data, c, volume, 1).speleothems
  const s = chamberCentreS(c)
  const drips = original.filter(a => a.kind !== 'stalagmite')
  const density = caveDripstoneDensity.def.default
  const visible = planStone(data, c, volume, density).speleothems
  const middle = visible.filter(a => {
    if (a.kind === 'stalagmite') return false
    const p = toLocal(c, a.x + c.centreX, a.z + c.centreZ, { s: 0, t: 0 })
    return ((p.s - s) / c.chamberLong) ** 2 + ((p.t - centreline(c, s)) / c.chamberWide) ** 2 < 0.3
  })
  expect(middle.some(a => a.kind === 'curtain')).toBe(true)
  expect(middle.some(a => a.kind === 'stalactite')).toBe(true)

  // Excise one patch, add points to a second, then reverse the entire point list.
  const from = drips[0]
  const distance = (x: number, z: number, p: typeof from) => Math.hypot(x - p.x, z - p.z)
  const to = drips.find(p => distance(p.x, p.z, from) > 20)!
  const order: number[] = []
  for (let i = rock.skin.length - 1; i >= 0; i--) {
    const x = rock.positions[i * 3], z = rock.positions[i * 3 + 2]
    if (distance(x, z, from) < 3) continue
    order.push(i)
    if (distance(x, z, to) < 3) order.push(i)
  }
  const remap = (a: Float32Array, stride: number) =>
    Float32Array.from({ length: order.length * stride }, (_, j) => a[order[Math.floor(j / stride)] * stride + j % stride])
  const edited = { ...rock, positions: remap(rock.positions, 3), normals: remap(rock.normals, 3),
    skin: remap(rock.skin, 1), occlusion: remap(rock.occlusion, 1) }
  const after = planStone(data, c, { ...volume, rock: edited }, 1).speleothems
  const far = (p: typeof from) => distance(p.x, p.z, from) > 9 && distance(p.x, p.z, to) > 9
  expect(after).not.toContainEqual(from)
  expect(original.filter(far).some(p => p.kind === 'stalagmite')).toBe(true)
  expect(original.filter(far).some(p => p.kind !== 'stalagmite')).toBe(true)
  expect(after.filter(far)).toEqual(original.filter(far))
  const thinned = planStone(data, c, { ...volume, rock: edited }, density).speleothems
  expect(thinned.filter(far)).toEqual(visible.filter(far))
})
