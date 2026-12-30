import { it, expect } from 'vitest'
import { canonicalSeed, canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { findCount, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'

it.each(PLANETS.map(p => p.id))('keeps distant %s finds fixed after two local rock edits', id => {
  const seed = canonicalSeed(id)
  applyPlanet(id, seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed(id) })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const c = data.caverns?.find(p => p.hasCrystals && !p.yetiSanctuary && !p.volcanicGlow && !p.magmaPool)
  if (!c) return
  const volume = buildCavernVolume(data, c, nearVoxel(c))
  const { rock } = volume
  const before = planCaveFinds(data, c, volume)
  expect(before).toHaveLength(findCount(c))
  const first = before[0]
  const p = rock.positions
  // Move the first anchor and split a corner off a distant face. Reverse the
  // vertex list, preserving the other triangles and all their attributes.
  const distance = (f: typeof first, v: number) =>
    Math.hypot(f.x - p[3 * v], f.y - p[3 * v + 1], f.z - p[3 * v + 2])
  const corner = rock.indices.findIndex(v => before.every(f => distance(f, v) > 7))
  expect(corner).toBeGreaterThanOrEqual(0)
  const n = rock.skin.length
  const copy = (a: Float32Array, width: number) => {
    const b = new Float32Array((n + 1) * width)
    for (let v = 0; v <= n; v++) {
      const from = v === n ? rock.indices[corner] : v
      for (let k = 0; k < width; k++) b[(n - v) * width + k] = a[from * width + k]
    }
    return b
  }
  const positions = copy(p, 3)
  for (let v = 0; v < n; v++) if (distance(first, v) < 0.3) positions[3 * (n - v) + 1] += 0.15
  positions[1] += 0.1
  const indices = rock.indices.map(v => n - v)
  indices[corner] = 0
  const edited = { ...rock, positions, indices, skin: copy(rock.skin, 1), normals: copy(rock.normals, 3),
    occlusion: copy(rock.occlusion, 1) }
  const after = planCaveFinds(data, c, { ...volume, rock: edited })
  const far = (f: typeof first) => Math.hypot(f.x - first.x, f.y - first.y, f.z - first.z) > 6.3 &&
    distance(f, rock.indices[corner]) > 6.1
  expect(before.filter(far).length).toBeGreaterThan(0)
  expect(after.filter(far)).toEqual(before.filter(far))
  expect(after).not.toContainEqual(first)
}, 30000)
