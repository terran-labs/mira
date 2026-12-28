import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { createCast, reshapeCast, type CastHandle } from '../../src/world/creatures/cast'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { ALPINE_SKY_FAMILY, type createAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { changedGround, NotingSampler } from '../../src/world/terrain/groundTiles'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { homeGround } from './homeGround'

afterEach(() => setDayClock(() => Date.now() / 1000))

// Include the warm-up meshes. As for the other late animals, compare the shader inputs,
// including material invalidations, even when the same mesh is reused.
function inventory(scene: THREE.Scene) {
  const meshes = new Set<THREE.Mesh>(), materials = new Set<THREE.Material>()
  const shaders = new Set<string>(), rigs = new Set<THREE.Skeleton>()
  scene.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return
    const mesh: THREE.Mesh = node
    meshes.add(mesh)
    const rig = node instanceof THREE.SkinnedMesh ? node.skeleton : undefined
    if (rig) rigs.add(rig)
    const layout = Object.entries(mesh.geometry.attributes).map(([name, a]) =>
      [name, a.array.constructor.name, a.itemSize, a.normalized].join('/'))
    for (const m of [mesh.material].flat()) {
      materials.add(m)
      shaders.add([m.uuid, m.version, m.customProgramCacheKey(), rig?.bones.length, node.receiveShadow, ...layout].join('|'))
    }
  })
  return { meshes, materials, shaders, rigs }
}

function count<T>(before: Set<T>, now: Set<T>) {
  expect(now.size).toBe(before.size)
  return [...now].filter(a => !before.has(a)).length
}

const skyOf = (cast: CastHandle) => cast.living[0].member as ReturnType<typeof createAlpineSky>

it('keeps the Alpine sky through a distant stroke, a dug eagle perch and undo', () => {
  const seed = 373048
  applyPlanet('alpine', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const { made, shape } = homeGround(generateTerrain(seed, currentTerrainSettings()))
  const sampler = new NotingSampler(made), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const game = { scene, camera, worldInView: false, isPaused: false }
  function context(ground = sampler, player = game): WorldFaunaContext {
    const data = ground.data, trees = forestOccupancy(data), survey = faunaGround(ground, seaLevel())
    return { game: player as unknown as Game, data, sampler: ground, ...survey, liquidHeightAt: survey.stillWater,
      clear: (x, z, r) => !trees.overlaps(x, z, r) }
  }
  const keep = new Keepsakes()
  let time = 1_800_000_000
  setDayClock(() => time)
  let cast = createCast(context(), [ALPINE_SKY_FAMILY], keep)!
  const sky = skyOf(cast), before = inventory(scene)
  function edit(label: string, data: TerrainData) {
    const changed = changedGround(sampler.data, data)!
    sampler.data = data
    cast = reshapeCast(cast, context(), asked => !changed.meets(asked), keep)!
    expect(skyOf(cast) === sky).toBe(true)
    const now = inventory(scene)
    const added = {
      meshes: count(before.meshes, now.meshes), materials: count(before.materials, now.materials),
      shaders: count(before.shaders, now.shaders), rigs: count(before.rigs, now.rigs),
    }
    console.log('Alpine sky', label, 'new', added)
    expect(added).toEqual({ meshes: 0, materials: 0, shaders: 0, rigs: 0 })
  }
  try {
    expect(before.rigs.size).toBeGreaterThan(0)
    const first = sky.plan, path = first.paths[0], rock = path.perches[0], eagle = sky.birds[0]
    expect(rock).toBeDefined()
    const dig = ({ x, z }: { x: number; z: number }): SculptStamp =>
      ({ t: SCULPT.carve, x: wrapCoord(x, made.size), z: wrapCoord(z, made.size), r: 18, a: 12 })
    edit('far', shape([dig({ x: rock.x + made.size / 2, z: rock.z })]))
    expect(sky.plan === first).toBe(true)

    // Stand under the pair during their rest. Digging their seat cannot cut straight to a new pose.
    time = Math.floor(time / path.period) * path.period - path.phase + 8
    camera.position.set(rock.x + 10, rock.y + 2, rock.z)
    camera.lookAt(rock.x, rock.y, rock.z)
    camera.updateMatrixWorld()
    game.worldInView = true
    cast.update(1)
    expect(eagle.flight.perched).toBe(1)
    const at = eagle.root.position.clone(), mate = sky.birds[1], beside = mate.root.position.clone()
    edit('perch', shape([dig(rock)]))
    expect(sampler.heightAt(rock.x, rock.z)).toBeLessThan(rock.y)
    expect(eagle.root.visible).toBe(true)
    expect(eagle.root.position.distanceTo(at)).toBeLessThan(.01)
    expect(mate.root.position.distanceTo(beside)).toBeLessThan(.01)
    expect(sky.plan.paths[0].perches).toEqual(path.perches.slice(1))
    expect(sky.plan.paths[2] === first.paths[2]).toBe(true)
    const joined = createCast(context(new NotingSampler(sampler.data), { ...game, scene: new THREE.Scene() }), [ALPINE_SKY_FAMILY])!
    try {
      expect(skyOf(joined).plan.paths[0].knots).toEqual(sky.plan.paths[0].knots)
      expect(joined.whereabouts('golden-eagle:1', time)?.x).toBe(cast.whereabouts('golden-eagle:1', time)?.x)
    } finally { joined.dispose() }

    game.worldInView = false
    if (path.perches.length > 1) edit('last rock', shape(path.perches.map(dig)))
    cast.update(2)
    expect(cast.whereabouts('golden-eagle', time)).toBeUndefined()
    expect(sky.birds.slice(0, 2).every(b => !b.root.visible)).toBe(true)
    edit('undo', made)
    expect(sky.plan === first).toBe(true)
    expect(eagle.root.visible).toBe(true)
    expect(eagle.root.position.distanceTo(at)).toBeLessThan(.01)
    expect(cast.whereabouts('golden-eagle', time)?.y).toBeCloseTo(rock.y, 4)

    // The mate's clearance check must not throw it straight up when a hill rises under the pair.
    game.worldInView = true
    edit('raise', shape([{ ...dig(rock), t: SCULPT.raise }]))
    expect(sampler.heightAt(rock.x, rock.z)).toBeGreaterThan(rock.y)
    expect(eagle.root.position.distanceTo(at)).toBeLessThan(.01)
    expect(mate.root.position.distanceTo(beside)).toBeLessThan(.01)
  } finally {
    cast.dispose()
    keep.dispose()
  }
}, 30_000)
