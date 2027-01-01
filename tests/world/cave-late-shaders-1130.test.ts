/**
 * What a cave shows only from near by has its shaders prepared before the player gets there (#1130).
 *
 * The bug this catches: the lower phone levels enter without the cave finds' shader, to keep the entry
 * short, and nothing asked for it afterwards. The first cave to come into view stopped the picture while
 * it compiled; beside a landing the cave is in view already during the fall, before anything can be asked
 * for in the background, so there the entry prepares it. A stand-in whose attributes differ from the drawn
 * mesh prepares another pipeline and leaves the stop where it was, so the two are compared here.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import { terrainCaves } from '../../shared/previewParams'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { Caverns } from '../../src/world/terrain/caves/Caverns'

beforeAll(initPhysics)
afterAll(() => { for (const p of [qualityProfile, qualityLevel, terrainCaves]) params.set(p.def.id, p.def.default) })

/** Everything of a mesh that chooses its pipeline and is not the same for the whole scene. */
const layout = (m: THREE.Mesh) => ({
  attributes: Object.entries(m.geometry.attributes).map(([name, a]) => `${name} ${a.itemSize} ${a.array.constructor.name}`).sort(),
  indexed: m.geometry.index !== null, receiveShadow: m.receiveShadow, castShadow: m.castShadow,
})

it('prepares the near rock’s sun shadows before a desktop driver reaches the first cave', () => {
  applyPlanet('ares', 102488, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  params.set(qualityProfile.def.id, 2)
  const data = generateTerrain(102488, currentTerrainSettings()); sealSeam(data)
  const cave = data.caverns![0]
  const scene = new THREE.Scene(), physics = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
  const camera = new THREE.PerspectiveCamera()
  const clip = new THREE.MeshStandardNodeMaterial()
  const caves = new Caverns(scene, physics, new HeightSampler(data), camera, look, rock, true, true, () => clip)
  try {
    const prepared = [...caves.precompileMeshes()]
    expect(caves.nearBuiltCount).toBe(0)
    const caster = prepared.find(m => m.material === rock.material && m.castShadow)
    expect(caster, 'both sun maps need the rock before the drive').toBeDefined()
    expect(scene.getObjectById(caster!.id)).toBe(caster)
    expect(caster!.visible).toBe(false)
    caster!.geometry.computeBoundingSphere()
    expect(caster!.geometry.boundingSphere!.radius, 'the warm mesh cannot cast a visible shadow').toBe(0)
    expect([...caves.precompileQualityMeshes()]).toContain(caster)
    camera.position.set(cave.centreX, 0, cave.centreZ)
    for (let i = 0; i < 2000 && !caves.nearBuiltCount; i++) {
      caves.syncColliders(cave.centreX, cave.centreZ)
      caves.update(1 / 60)
    }
    const near = [...caves.precompileMeshes()].find(m => m.name === 'cavern-rock-1m')!
    expect(layout(caster!)).toEqual(layout(near))
    expect(near.material).toBe(caster!.material)
  } finally {
    caves.dispose(); clip.dispose(); rock.dispose(); look.dispose(); physics.free()
  }
})

it('asks for them in the background after the landing, as the meshes that will be drawn', () => {
  applyPlanet('alpine', 856324, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  params.set(qualityProfile.def.id, 1)
  params.set(qualityLevel.def.id, 2)
  const data = generateTerrain(856324, currentTerrainSettings()); sealSeam(data)
  const cave = data.caverns!.find(c => c.mineralPool && c.hasCrystals)!
  // The place farthest from every cave.
  let away = { x: 0, z: 0, d: -1 }
  for (let x = 0; x < data.size; x += 64) for (let z = 0; z < data.size; z += 64) {
    const d = Math.min(...data.caverns!.map(c => Math.hypot(
      (x - c.centreX) - data.size * Math.round((x - c.centreX) / data.size),
      (z - c.centreZ) - data.size * Math.round((z - c.centreZ) / data.size)) - c.clearRadius))
    if (d > away.d) away = { x, z, d }
  }
  const scene = new THREE.Scene(), physics = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(cave.centreX, 0, cave.centreZ)
  const caverns = new Caverns(scene, physics, new HeightSampler(data), camera, look, rock, true, true)
  const asked: THREE.Mesh[][] = []
  let landed = false
  caverns.warmBehind = () => landed ? meshes => { asked.push(meshes); return () => {} } : null
  const entered = (...at: { x: number; z: number }[]) => { caverns.landings = () => at; return [...caverns.precompileMeshes()].map(m => m.name) }
  const names = (meshes: THREE.Mesh[]) => meshes.map(m => m.name)
  const drive = (seconds: number) => { for (let t = 0; t < seconds; t += 0.1) caverns.update(0.1) }
  try {
    // The rock's shader is one of the longest: it has to start with the first covered draw (#1477), as a mesh the
    // caves themselves draw, and asking for it must not count as having asked for the rest.
    const first = [...caverns.precompileLongestMeshes()]
    expect(first, 'one mesh is enough, every cave shares the shader').toHaveLength(1)
    expect(first[0].geometry.index!.count, 'with something to draw').toBeGreaterThan(0)
    expect([...caverns.precompileMeshes()], 'and one the caves draw').toContain(first[0])
    expect(entered(away), 'far from every cave the entry stays as short as it was').not.toContain('cave-finds-warm')
    caverns.syncColliders(cave.centreX, cave.centreZ)
    drive(30)
    expect(asked, 'nothing before the landing').toHaveLength(0)
    landed = true
    drive(0.1)
    expect(asked, 'at once beside a cave').toHaveLength(1)
    expect(names(asked[0]), 'what the entry left out').toContain('cave-finds-warm')
    drive(30)
    expect(asked, 'and once').toHaveLength(1)

    // The governor takes a level off in play, away from every cave.
    expect(away.d, 'a place away from the caves').toBeGreaterThan(520)
    caverns.syncColliders(away.x, away.z)
    params.set(qualityLevel.def.id, 1)
    drive(1)
    expect(asked, 'the first seconds are left alone').toHaveLength(1)
    drive(30)
    expect(asked, 'then again, for the new level').toHaveLength(2)

    // The same level entered again, beside the cave: nothing of it is left for the fall or for later but its pool.
    // A reload that no room answers goes from the pad to its saved place only after the entry has prepared (#1101).
    expect(entered(away, { x: cave.centreX, z: cave.centreZ }), 'on the pad, with a saved place beside a cave').toEqual(expect.arrayContaining(['cave-finds-warm', 'cavern-spring-warm']))
    expect(entered({ x: cave.centreX, z: cave.centreZ }), 'a landing beside a cave').toContain('cave-finds-warm')
    drive(30)
    expect(asked, 'the entry has prepared the finds and the pool').toHaveLength(2)

    // Its pool is drawn within 110 m of the eye, which is some way behind the vehicle. Beside the landing it is in the
    // first picture, and its shader was built in sight there (#1477). Farther off it stays with the background.
    const pool = cave.mineralPool!, others = data.caverns!.filter(c => c !== cave && c.mineralPool).map(c => c.mineralPool!)
    const near = (x: number, z: number) => Math.min(...others.map(p => wrapDistance(x, z, p.x, p.z, data.size)))
    const at = (metres: number) => Array.from({ length: 64 }, (_, i) => i * Math.PI / 32)
      .map(a => ({ x: pool.x + metres * Math.cos(a), z: pool.z + metres * Math.sin(a) })).find(p => near(p.x, p.z) > 150)!
    for (const metres of [0, 109, 139]) expect(entered(at(metres)), `a landing ${metres} m from it`).toContain('cavern-spring-warm')
    expect(entered(at(141)), 'a landing 141 m from it').not.toContain('cavern-spring-warm')
    drive(30)
    expect(asked).toHaveLength(3)
    expect(names(asked[2]), 'the pool stays with the background').toContain('cavern-spring-warm')

    for (const mesh of asked[1]) {
      let root: THREE.Object3D = mesh
      while (root.parent) root = root.parent
      expect(root, `${mesh.name} in the drawn scene`).toBe(scene)
      expect(mesh.visible, `${mesh.name} unseen`).toBe(false)
    }
    for (let i = 0; i < 20_000 && !caverns.wonderMeshes().length; i++) { caverns.syncColliders(cave.centreX, cave.centreZ); caverns.update(1 / 60) }
    const wonders = caverns.wonderMeshes()[0]
    expect(wonders.spring, 'this cave has a pool').toBeDefined()
    const drawn = [...wonders.levelMeshes, wonders.spring!]
    expect(drawn.length).toBeGreaterThan(0)
    for (const mesh of drawn) {
      // A mesh in the cave's own rock material is drawn with the shader the rock was entered with.
      if ((mesh.material as THREE.Material).name === 'cave-rock') continue
      const standIn = asked[1].find(m => m.material === mesh.material)
      expect(standIn, `a stand-in for ${mesh.name}`).toBeDefined()
      expect(layout(standIn!)).toEqual(layout(mesh))
    }
  } finally {
    caverns.dispose(); rock.dispose(); look.dispose(); physics.free()
  }
}, 120_000)
