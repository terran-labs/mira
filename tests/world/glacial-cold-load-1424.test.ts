import { createHash } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { flashSwitches } from '../../src/core/flashSwitches'
import { drain } from '../../src/core/sliced'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, materials } from '../../src/world/creatures/worldFauna/sculpt'
import { planLeads } from '../../src/world/terrain/seaLeads'
import { floeHomesSteps, narwhalWater } from '../../src/world/terrain/floes/mount'
import { planNarwhalsSteps } from '../../src/world/creatures/iceFauna/narwhals'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { seaLevel } from '../../src/world/seaLevel'
import { GLACIAL_RESIDENTS_RECIPE } from '../../src/world/creatures/glacialFauna'
import { setCelebrationOverride } from '../../src/world/creatures/celebrations'
import { caveVillageReach } from '../../src/world/yetiCamp/cave'
import type { Game, System } from '../../src/core/Game'

const initialMeet = flashSwitches.meet
beforeAll(initPhysics)

afterEach(() => {
  flashSwitches.meet = initialMeet
  setCelebrationOverride('auto')
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

describe('Glacial cold-load recovery invariants (#1424)', () => {
  it('hides hidden-root and non-active LOD SkinnedMeshes on FaunaBatch.build while warming shared pipelines', () => {
    const top = new THREE.Group()
    const batch = new FaunaBatch()
    const palette = materials(true, true)
    const makeGeo = () => {
      const g = new THREE.BoxGeometry(0.4, 0.4, 0.4)
      const count = g.attributes.position.count
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(0.5), 3))
      return g
    }

    const hiddenRoot = joint(top, 'Hidden animal')
    hiddenRoot.visible = false
    batch.add(hiddenRoot, false, [makeGeo(), makeGeo(), makeGeo()])
    batch.add(hiddenRoot, true, [makeGeo(), undefined, undefined])

    const visibleRoot = joint(top, 'Visible animal')
    visibleRoot.visible = true
    visibleRoot.userData.level = 0
    batch.add(visibleRoot, false, [makeGeo(), makeGeo(), makeGeo()])

    batch.build(top, palette.fur, palette.polished, false)
    const skinned = top.children.filter((c): c is THREE.SkinnedMesh => c instanceof THREE.SkinnedMesh)
    const hiddenMeshes = skinned.filter(m => m.name.startsWith('Hidden animal,'))
    const visibleMeshes = skinned.filter(m => m.name.startsWith('Visible animal,'))
    expect(hiddenMeshes.length).toBe(4)
    expect(hiddenMeshes.every(m => !m.visible)).toBe(true)
    expect(visibleMeshes.length).toBe(3)
    expect(visibleMeshes.filter(m => m.visible).length).toBe(1)
    expect(visibleMeshes.find(m => m.visible)?.name).toContain('near')

    const camera = new THREE.PerspectiveCamera()
    const warm = [...batch.warmMeshes(camera)]
    expect(warm).toHaveLength(2)
    for (const mesh of [...hiddenMeshes, ...visibleMeshes]) {
      expect(warm.some(w => w instanceof THREE.SkinnedMesh && w.material === mesh.material &&
        w.skeleton.bones.length === mesh.skeleton.bones.length && w.receiveShadow === mesh.receiveShadow)).toBe(true)
    }
    batch.dispose()
    palette.dispose()
  })

  it('keeps Glacial 526290 cavern placements and Yeti sanctuary geometry bit-identical', () => {
    applyPlanet('ice', 526290, { nameSeed: 1 })
    const data = generateTerrain(526290, currentTerrainSettings())
    const caverns = data.caverns ?? []
    expect(caverns.length).toBe(9)
    const yeti = caverns.find(c => c.yetiSanctuary)!
    expect(yeti).toBeTruthy()
    expect(yeti.kind).toBe('through-tunnel')
    expect(yeti.archetype).toBe('tight-tunnel')
    expect(yeti.x).toBeCloseTo(-534.0, 2)
    expect(yeti.z).toBeCloseTo(-198.0, 2)
    expect(yeti.length).toBe(82)
    expect(yeti.clearRadius).toBeCloseTo(69.0, 2)
    const hash = createHash('sha256').update(JSON.stringify(caverns)).digest('hex').slice(0, 16)
    // The snapshot includes the outer ground patches after road grading and ridge smoothing.
    // The tenth, a stamped spring cave, went with #1383. The other nine kept every value, one by one.
    expect(hash).toBe('73730e5db6b0e87d')
  })

  it('defers distant Yeti sanctuary near build at spawn and materializes it synchronously on ?meet=yeti arrival', () => {
    applyPlanet('ice', 526290, { nameSeed: 1 })
    const data = generateTerrain(526290, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const world = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const caverns = new Caverns(scene, world, sampler, camera, look, rock, true, true, () => null, true)
    try {
      caverns.rebuild()
      // On Glacial 526290 the Yeti hall is ~807 m from spawn pad 0: no near mesh or collider built at boot.
      expect(caverns.stats.near).toBe(0)
      expect(caverns.stats.collider).toBe(0)

      const profile = qualityProfile.value, level = qualityLevel.value
      try {
        params.set(qualityProfile.def.id, 1)
        params.set(qualityLevel.def.id, 2)
        const finds = [...caverns.precompileMeshes()].find(mesh => (mesh.material as THREE.Material).name === 'cave-finds')
        expect(finds?.geometry.index?.count).toBe(3)
        expect(finds?.visible).toBe(false)
        expect(finds?.receiveShadow).toBe(false)
        expect(scene.getObjectById(finds!.id)).toBe(finds)
      } finally {
        params.set(qualityProfile.def.id, profile)
        params.set(qualityLevel.def.id, level)
      }

      const yeti = data.caverns!.find(c => c.yetiSanctuary)!
      const s = yeti.yetiSanctuary!
      // Arrival right beside the Yeti sanctuary (as in ?meet=yeti) builds its full near mesh + solid collider under cover.
      params.set(qualityProfile.def.id, 2)
      try {
        const warm = [...caverns.precompileMeshes()].find(m => m.material === rock.material && m.castShadow)
        expect(warm).toBeDefined()
        caverns.prepareArrival(s.terraceX, s.terraceZ)
        const vault = [...caverns.precompileMeshes()].find(m => m.material === rock.material
          && m.position.x === yeti.centreX && m.position.z === yeti.centreZ && m.castShadow)
        expect(vault, 'the Yeti vault must block the moon with the prepared rock material').toBeDefined()
      } finally {
        params.set(qualityProfile.def.id, profile)
      }
      expect(caverns.stats.near).toBeGreaterThan(10_000)
      expect(caverns.stats.collider).toBeGreaterThan(5_000)
      expect(caverns.solidCaves).toBeGreaterThanOrEqual(1)
    } finally {
      caverns.dispose()
      look.dispose()
      world.free()
    }
  })

  it('reuses a precomputed narwhal pod in floeHomesSteps with bit-identical floe placement', () => {
    applyPlanet('ice', 526290, { nameSeed: 1 })
    const data = generateTerrain(526290, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const sea = seaLevel()
    const leads = planLeads(data, sea, {
      leads: 4, pools: 3, width: 14, length: 240, shelf: 28,
      great: 1, greatLength: 420, greatWidth: 46, basins: 3, basinSize: 95, ragged: 0.7,
    })
    const ground = (x: number, z: number) =>
      leadEdgeAt(leads, x, z) < 0 ? sampler.heightAt(x, z) : Math.max(sampler.heightAt(x, z), leads.sea)
    const worldObj = { seed: data.seed, size: data.size, ice: leads.sea, clear: undefined, ground, leads, cell: data.cell }
    const pod = drain(planNarwhalsSteps(worldObj, leads, data.cell))
    const viaShared = drain(floeHomesSteps(leads, data.seed, data, pod))
    const leadsClone = { ...leads }
    const viaFresh = drain(floeHomesSteps(leadsClone, data.seed, data))
    expect(viaShared.plan.count).toBe(viaFresh.plan.count)
    expect(Array.from(viaShared.plan.homeX)).toEqual(Array.from(viaFresh.plan.homeX))
    expect(Array.from(viaShared.plan.homeZ)).toEqual(Array.from(viaFresh.plan.homeZ))
    expect(narwhalWater(data, leads)?.length ?? 0).toBe(narwhalWater(data, leadsClone)?.length ?? 0)
  })

  it.each(['approach', 'background', 'meet'])('prepares the village at the right time and preserves warmed skins on %s', async mode => {
    if (mode === 'meet') flashSwitches.meet = 'Yeti'
    setCelebrationOverride('winter-solstice')
    applyPlanet('ice', 526290, { nameSeed: 1 })
    const data = generateTerrain(526290, currentTerrainSettings())
    sealSeam(data)
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const pad = data.layout.spawns[0]
    // Built later only where it cannot be drawn from the landing (#1477), so arrive on the far side of the world from it.
    const hall = data.caverns!.find(c => c.yetiSanctuary)!.yetiSanctuary!
    const from = mode === 'meet' ? pad : { x: hall.hearthX + data.size / 2, z: hall.hearthZ + data.size / 2 }
    if (mode !== 'meet') expect(Math.hypot(data.size / 2, data.size / 2)).toBeGreaterThan(caveVillageReach(false))
    camera.position.set(from.x, sampler.heightAt(from.x, from.z) + 5, from.z)
    const systems: System[] = []
    let playing = false
    let hidden: THREE.Mesh[] = []
    const fakeGame = {
      scene,
      camera,
      backend: 'webgpu',
      isPaused: false,
      get worldInView() { return playing },
      add(sys: System) { systems.push(sys); return sys },
      remove() {},
      warmHiddenMeshes(meshes: THREE.Mesh[]) { hidden = meshes; return () => { hidden = [] } },
    } as unknown as Game
    const ctx = {
      data,
      game: fakeGame,
      sampler,
      liquidHeightAt: () => -Infinity,
      interiorVisible: () => true,
    }
    const gen = GLACIAL_RESIDENTS_RECIPE.create(ctx as never)
    const family = ('next' in gen ? drain(gen) : gen) as { update(t: number): void; dispose(): void }
    try {
      const village = () => scene.getObjectByName('Yeti cave civilization')
      const primary = systems.flatMap(sys => [...sys.precompileLongestMeshes?.() ?? []])
        .filter((m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh)
      const materials = primary.map(m => m.material as THREE.Material)
      expect(materials.map(m => m.name)).toEqual(expect.arrayContaining(['Festive Yeti knit', 'Sierra wildlife coat', 'Sierra wildlife gloss']))
      expect(new Set(materials).size).toBe(primary.length)
      const assertWarmed = () => {
        scene.getObjectByName('Glacial residents')!.traverse(mesh => {
          if (!(mesh instanceof THREE.SkinnedMesh)) return
          expect(primary.some((w, i) => materials[i] === mesh.material &&
            w.skeleton.bones.length === mesh.skeleton.bones.length && w.receiveShadow === mesh.receiveShadow), mesh.name).toBe(true)
        })
      }
      assertWarmed()
      if (mode === 'meet') {
        expect(village()).toBeTruthy()
        const discovery = systems.flatMap(sys => [...sys.precompileMeshes?.() ?? []])
        expect(discovery.some(mesh => (mesh.material as THREE.Material).name === 'Yeti approach lanterns')).toBe(true)
        return
      }
      for (const sys of systems) await sys.warmCpuDuringBatch?.(async () => {})
      family.update(1)
      expect(village()).toBeUndefined()
      expect(hidden).toHaveLength(0)
      const confirmation = systems.flatMap(sys => [...sys.precompileMeshes?.() ?? []])
      for (const mesh of primary) expect(confirmation).toContain(mesh)
      assertWarmed()
      if (mode === 'approach') {
        camera.position.set(hall.terraceX, hall.terraceY + 3, hall.terraceZ)
        family.update(2)
      } else {
        playing = true
        family.update(2)
        expect(village()).toBeUndefined()
        for (let i = 1; !village() && i <= 600; i++) family.update(2 + i / 60)
        expect(hidden.length).toBeGreaterThan(0)
      }
      expect(village()).toBeTruthy()
      assertWarmed()
    } finally {
      family.dispose()
    }
  })
})
