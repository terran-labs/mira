import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { Chimneys } from '../../src/world/terrain/thermalVents'
import { KELP_LOD_HOLD, KELP_LOD_REACH, SeabedLife, buildKelpForms, buildSeabedLifeLayout, kelpLod, nearestOnTriangle, waterKelpDetail, waterKelpFade, waterKelpMorph } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterBioPulse, waterClarity, waterKelpGlow, waterNightGlow, waterSeabedLife, waterSunPath } from '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'
import { waterRootedContact, waterShaftContact } from '../../shared/previewParams'
import { KELP_FOOT_SIDES, KELP_FOOT_TOP, kelpFootVertices } from '../../src/world/terrain/kelpFoot'
import { setFrondParting } from '../../src/world/terrain/SeabedLife'
import { REEF_FISH, REEF_SWELL, reefFish } from '../../src/world/terrain/reefFish'
import { ReefSchools } from '../../src/world/terrain/reefSchools'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(waterSeabedLife.def.id, waterSeabedLife.def.default)
  params.set(waterKelpGlow.def.id, waterKelpGlow.def.default)
  params.set(waterBioPulse.def.id, waterBioPulse.def.default)
  params.set(waterNightGlow.def.id, waterNightGlow.def.default)
  params.set(waterSunPath.def.id, waterSunPath.def.default)
  params.set(waterKelpDetail.def.id, waterKelpDetail.def.default)
  params.set(waterKelpFade.def.id, waterKelpFade.def.default)
  params.set(waterKelpMorph.def.id, waterKelpMorph.def.default)
  params.set(waterRootedContact.def.id, waterRootedContact.def.default)
  params.set(waterShaftContact.def.id, waterShaftContact.def.default)
  params.set(waterClarity.def.id, waterClarity.def.default)
  params.set(qualityProfile.def.id, qualityProfile.def.default)
})

describe('rooted seabed contact (#566)', () => {
  beforeAll(async () => { await RAPIER.init() })

  it('keeps the generated kelp cone solid with flexible shafts enabled', () => {
    applyPlanet('swamp', 562949, { nameSeed: 233193579 })
    snapSeaLevel()
    params.set(waterRootedContact.def.id, 1)
    params.set(waterShaftContact.def.id, 1)
    params.set(waterSeabedLife.def.id, 1)
    const data = sharedTerrain(562949, currentTerrainSettings())
    const plants = buildSeabedLifeLayout(data, 0, 1, false, true).kelp
    const plant = plants.reduce((a, b) => Math.hypot(a.x - 733.4, a.z + 669.2) < Math.hypot(b.x - 733.4, b.z + 669.2) ? a : b)
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const life = new SeabedLife(new THREE.Scene(), new HeightSampler(data), undefined, world)
    try {
      life.syncColliders(plant.x, plant.z)
      let foot: RAPIER.Collider | undefined
      world.forEachCollider(collider => {
        const p = collider.translation()
        if (Math.hypot(p.x - plant.x, p.y - plant.y, p.z - plant.z) < 0.01) foot = collider
      })
      expect(foot?.parent()).toBeNull()
      expect(foot?.shapeType()).toBe(RAPIER.ShapeType.TriMesh)
      const points = kelpFootVertices(plant.height, plant.girth, plant.yaw)
      const high = { x: plant.x, y: plant.y + KELP_FOOT_TOP * plant.height, z: plant.z }
      const row = 2 * KELP_FOOT_SIDES * 3
      const vertex = { x: plant.x + points[row], y: plant.y + points[row + 1], z: plant.z + points[row + 2] }
      expect(foot?.projectPoint(vertex, false)?.point).toMatchObject({
        x: expect.closeTo(vertex.x, 3), y: expect.closeTo(vertex.y, 3), z: expect.closeTo(vertex.z, 3),
      })
      const shaftOnly = { ...high, y: high.y + 0.2 }
      expect(foot?.projectPoint(shaftOnly, false)?.isInside).toBe(false)
      const nearMiss = { ...vertex, x: plant.x + points[row] * 1.1, z: plant.z + points[row + 2] * 1.1 }
      expect(foot?.projectPoint(nearMiss, false)?.isInside).toBe(false)
      const sideRay = new RAPIER.Ray(nearMiss, { x: -points[row], y: 0, z: -points[row + 2] })
      expect(foot?.castRay(sideRay, 1, false)).toBeCloseTo(0.1, 3)
    } finally {
      life.dispose()
      world.free()
    }
  })

})

describe('shallow seabed life, alien kelp, and seaweeds (#20 + overnight flora)', () => {
  it('keeps a frond swept forward as its root passes beneath the hull', () => {
    const matrix = new THREE.Matrix3()
    setFrondParting(matrix, -3, 4)
    for (const distance of [-1, -0.01, 0, 0.01, 1]) {
      const push = new THREE.Vector3(-0.6 * distance, 0.8 * distance, 1).applyMatrix3(matrix)
      expect(-0.6 * push.x + 0.8 * push.y).toBeCloseTo(1)
    }
    setFrondParting(matrix, 0, 0)
    expect(new THREE.Vector3(0.3, -0.4, 1).applyMatrix3(matrix).toArray()).toEqual([0.3, -0.4, 1])
  })
  it('places deterministic cobbles, seagrass, alien kelp forests, exotic seaweeds, and fish on water worlds', () => {
    for (const biome of ['archipelago', 'alpine', 'swamp'] as const) {
      applyPlanet(biome, 1)
      const data = sharedTerrain(1, currentTerrainSettings())
      const sea = 0
      const a = buildSeabedLifeLayout(data, sea, 1, false)
      const b = buildSeabedLifeLayout(data, sea, 1, false)
      expect(a, biome).toEqual(b)
      for (const kind of ['cobbles', 'grass', 'fish', 'kelp', 'seaweed', 'lanterns'] as const) expect(a[kind].length, `${biome} ${kind}`).toBeGreaterThan(0)
      // Bug this catches: mushrooms growing under water again (#186).
      expect('mushrooms' in a, `${biome} has no sea mushrooms`).toBe(false)

      // Nothing planted out of the water, and nothing tall enough to stand through the surface.
      for (const p of [...a.cobbles, ...a.grass]) expect(p.y, biome).toBeLessThan(sea)
      for (const p of [...a.kelp, ...a.seaweed, ...a.lanterns]) {
        expect(p.height, biome).toBeGreaterThan(0)
        expect(p.y + p.height, biome).toBeLessThan(sea)
      }
      for (const k of a.kelp) expect(Number.isFinite(k.girth) && k.girth > 0).toBe(true)
      for (const f of a.fish) {
        expect(f.cy + f.bobAmp).toBeLessThan(sea)
        expect(Number.isFinite(f.radius) && f.radius > 0).toBe(true)
      }
      // A school keeps one pace: fish that each kept their own would scatter round the loop.
      const paces = new Map<string, Set<number>>()
      const kinds = new Map<string, number>()
      for (const f of a.fish) {
        const key = `${f.cx},${f.cz}`
        if (biome !== 'archipelago') expect(f.species).toBeUndefined()
        else {
          expect(f.species).toBeDefined()
          if (!kinds.has(key)) kinds.set(key, f.species!)
          expect(f.species).toBe(kinds.get(key))
        }
        paces.set(key, (paces.get(key) ?? new Set()).add(f.speed))
      }
      for (const set of paces.values()) expect(set.size, `${biome} school pace`).toBe(1)
    }
  })

  it('leaves a body height between every pair throughout the school’s round', () => {
    applyPlanet('archipelago', 8526)
    const data = sharedTerrain(8526, currentTerrainSettings())
    const { fish } = buildSeabedLifeLayout(data, 0, 1, false)
    const bounds = REEF_FISH.map((_, kind) => {
      // Enclose every position of each tail and fin, even when both
      // sinusoids peak together. A change of heading preserves this ball.
      const { pos, surf } = reefFish(kind)
      let radius = 0, top = 0, bottom = 0
      for (let i = 0; i < pos.length / 3; i++) {
        const flutter = .022 * Math.abs(surf[4*i+2] * surf[4*i+3])
        const reach = Math.abs(pos[3*i]) + .12*(surf[4*i]+.03) + flutter
        const y = pos[3*i+1]
        radius = Math.max(radius, Math.hypot(reach, Math.abs(y)+.6*flutter, pos[3*i+2]))
        top = Math.max(top, y+.6*flutter)
        bottom = Math.min(bottom, y-.6*flutter)
      }
      return { radius, height: top-bottom }
    })
    let worst = Infinity, pairs = 0
    for (let i = 0; i < fish.length; i++) {
      const f = fish[i], body = bounds[f.species!]
      for (const other of fish.slice(i+1)) {
        if (f.cx !== other.cx || f.cz !== other.cz) continue
        if (f.beat === other.beat || f.cy === other.cy) throw Error('Identical reef neighbours')
        // Rotation is common, so at every instant the horizontal chord
        // is at least this long, even if both fish bob to the same depth.
        const chord = Math.hypot(f.radius - other.radius*Math.cos(f.phase-other.phase),
          other.radius*Math.sin(f.phase-other.phase)) * (1-REEF_SWELL)
        const clear = chord - body.radius * (f.scale+other.scale)
        worst = Math.min(worst, clear/(body.height*Math.max(f.scale,other.scale)))
        pairs++
      }
    }
    console.info('Reef pairs', pairs, 'minimum clear heights', worst)
    expect(pairs).toBeGreaterThan(0)
    expect(worst).toBeGreaterThanOrEqual(1)
  })

  it('never asks for endless copies of a reef fish that has not been synced yet', () => {
    // Bug this catches: the graphics card refuses an endless count, and that frame draws nothing more (#1942).
    const school = new THREE.Mesh(new THREE.InstancedBufferGeometry(), new THREE.MeshStandardNodeMaterial())
    for (const [name, width] of [['shoalCenter', 3], ['fishOrbit', 4], ['fishTint', 4], ['fishSeparation', 2]] as const) {
      school.geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(5 * width).fill(1), width))
    }
    school.geometry.instanceCount = 5
    const reef = new ReefSchools(0, [school])
    expect(reef.mesh.geometry.instanceCount).toBeLessThanOrEqual(5)
    reef.sync()
    expect(reef.mesh.geometry.instanceCount).toBe(5)
  })

  it('packs every visible reef fish exactly once into the draw for its species', () => {
    applyPlanet('archipelago', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const scene = new THREE.Scene()
    const life = new SeabedLife(scene, new HeightSampler(data))
    try {
      const fish = buildSeabedLifeLayout(data, 0, 1, false).fish
      const id = (name: string, phase: number) => name + '/' + Math.fround(phase)
      for (const density of [1, .5, 1]) {
        params.set(waterSeabedLife.def.id, density)
        life.update()
        const schools = new Map<string, string[]>()
        for (const f of fish) {
          const key = `${f.cx},${f.cz}`
          if (!schools.has(key)) schools.set(key, [])
          schools.get(key)!.push(id(REEF_FISH[f.species!].name, f.phase))
        }
        const expected = [...schools.values()].flatMap(g => g.slice(0, Math.round(g.length*density)))
        const drawn: string[] = [], kinds = new Set<string>()
        scene.traverseVisible(mesh => {
          if (mesh.name !== 'seabed-fish') return
          const kind = mesh.userData.reefKind
          expect(kinds.has(kind)).toBe(false)
          kinds.add(kind)
          const g = (mesh as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry
          const triangles = g.index!.count / 3
          expect(triangles).toBeLessThanOrEqual(324 * 1.2)
          if (density === 1) console.info(kind, triangles, 'triangles per fish,', g.instanceCount, 'fish')
          for (let i = 0; i < g.instanceCount; i++) drawn.push(id(kind, g.attributes.fishOrbit.getZ(i)))
        })
        expect(kinds.size).toBe(REEF_FISH.length)
        expect(drawn.sort()).toEqual(expected.sort())
      }
    } finally { life.dispose() }
  })

  it('produces zero seabed life on dry, lava-sea, or frozen-sea worlds', () => {
    const empty = { vents: [], cobbles: [], grass: [], fish: [], kelp: [], seaweed: [], lanterns: [] }
    applyPlanet('moon', 1)
    const moon = sharedTerrain(1, currentTerrainSettings())
    expect(buildSeabedLifeLayout(moon, 0, 1, false)).toEqual(empty)

    applyPlanet('volcanic', 1)
    const volcanic = sharedTerrain(1, currentTerrainSettings())
    expect(buildSeabedLifeLayout(volcanic, 0, 0, false)).toEqual(empty)

    applyPlanet('ice', 1)
    const ice = sharedTerrain(1, currentTerrainSettings())
    expect(buildSeabedLifeLayout(ice, 0, 1, true)).toEqual(empty)
  })

  it('hides every mesh when the sea life is off, and brings it back', () => {
    applyPlanet('swamp', 9)
    const data = sharedTerrain(9, currentTerrainSettings())
    const scene = new THREE.Scene()
    const life = new SeabedLife(scene, new HeightSampler(data))
    const group = scene.getObjectByName('seabed-life')!
    expect(group).toBeTruthy()
    expect(group.visible).toBe(true)
    expect(life.kelpCount).toBeGreaterThan(0)
    expect(life.seaweedCount).toBeGreaterThan(0)
    expect(scene.getObjectByName('seabed-mushrooms')).toBeUndefined()
    expect(life.lanternCount).toBeGreaterThan(0)

    life.setVehicle(120, -4, 80, 14)
    params.set('water.kelpGlow', 1.4)
    params.set('water.seabedLife', 0)
    life.update()
    expect(group.visible).toBe(false)

    params.set('water.seabedLife', 1)
    life.update()
    expect(group.visible).toBe(true)
    life.dispose()
  })

  // Bug this catches: kelp missing, drawn twice, or half drawn near the camera, where it is
  // dealt between its plain mesh and its full-detail mesh and fades from one to the other (#229).
  it('draws every kelp plant once, or once in each form with shares that add to one, as the camera moves', () => {
    applyPlanet('archipelago', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const life = new SeabedLife(scene, new HeightSampler(data), camera)
    life.setDrawDistance(240)
    const planted = buildSeabedLifeLayout(data, 0, 1, false).kelp
    expect(planted.length).toBeGreaterThan(1)
    // As the meshes hold them: 32-bit floats.
    const key = (x: number, y: number, z: number): string => `${Math.fround(x)},${Math.fround(y)},${Math.fround(z)}`
    const want = planted.map(k => key(k.x, k.y, k.z)).sort()
    /** Every plant drawn, each once, after checking how it is drawn; and how many are whole in the full form or changing. */
    const drawn = (): { all: string[]; full: number; changing: number } => {
      const plain = new Map<string, number>(), detailed = new Map<string, number>()
      scene.getObjectByName('seabed-life')!.traverse(o => {
        if (o.name !== 'seabed-kelp' && o.name !== 'seabed-kelp-detail') return
        const g = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry
        const a = g.getAttribute('floraOrigin'), spin = g.getAttribute('floraSpin'), into = o.name === 'seabed-kelp' ? plain : detailed
        // A mesh is shown exactly when it holds plants.
        if (o.name === 'seabed-kelp-detail') expect(o.visible).toBe(g.instanceCount > 0)
        for (let i = 0; i < g.instanceCount; i++) {
          const k = key(a.getX(i), a.getY(i), a.getZ(i))
          // Never twice in one form.
          expect(into.has(k)).toBe(false)
          into.set(k, spin.getW(i))
        }
      })
      let full = 0, changing = 0
      for (const [k, share] of detailed) {
        if (share === 0) {
          // Whole in the full form: not in the plain one at all.
          expect(plain.has(k)).toBe(false)
          full++
        } else {
          // Changing form: the plain one hides exactly what the full one shows.
          expect(share).toBeLessThan(0)
          expect(share).toBeGreaterThan(-1)
          expect(plain.get(k)).toBeCloseTo(-share, 6)
          changing++
        }
      }
      // A plant only in the plain form is whole.
      for (const [k, share] of plain) if (!detailed.has(k)) expect(share).toBe(0)
      return { all: [...new Set([...plain.keys(), ...detailed.keys()])].sort(), full, changing }
    }
    // Exercise the fixed-distance fade independently of the level-dependent morph.
    params.set(waterKelpMorph.def.id, 0)
    params.set(waterKelpFade.def.id, 6)
    life.update()
    expect(drawn().all).toEqual(want)
    // Drive the camera from one kelp to another far away, through and past both.
    const from = planted[0], to = planted.reduce((far, k) => Math.hypot(k.x - from.x, k.z - from.z) > Math.hypot(far.x - from.x, far.z - from.z) ? k : far, from)
    let sawFull = 0, sawChanging = 0
    for (let step = -4; step <= 44; step++) {
      const f = step / 40
      camera.position.set(from.x + (to.x - from.x) * f, from.y + 2 + (to.y - from.y) * f, from.z + (to.z - from.z) * f)
      life.update()
      const now = drawn()
      expect(now.all).toEqual(want)
      sawFull = Math.max(sawFull, now.full); sawChanging = Math.max(sawChanging, now.changing)
    }
    expect(sawFull).toBeGreaterThan(0)
    expect(sawChanging).toBeGreaterThan(0)
    // No fade: a plant is in one form or the other, never both.
    camera.position.set(from.x, from.y + 2, from.z)
    params.set(waterKelpFade.def.id, 0)
    life.update()
    expect(drawn().changing).toBe(0)
    expect(drawn().full).toBeGreaterThan(0)
    // Turned off, and with the sea life thinned, still each shown plant once and none detailed.
    params.set(waterKelpDetail.def.id, 0)
    life.update()
    expect(drawn()).toEqual({ all: want, full: 0, changing: 0 })
    params.set(waterKelpDetail.def.id, waterKelpDetail.def.default)
    params.set('water.seabedLife', 0.5)
    life.update()
    const thinned = drawn()
    expect(thinned.all.length).toBeGreaterThan(planted.length * 0.4)
    expect(thinned.all.length).toBeLessThan(planted.length * 0.6)
    life.dispose()
  })
  // #229: a kelp plant changing form must not be seen to. These hold what makes that true.
  it('lands every vertex of the full kelp form on the plain form, so the change of form moves nothing', () => {
    const { plain, full } = buildKelpForms()
    expect(plain.morph.pos.every(v => v === 0) && plain.morph.nor.every(v => v === 0) && plain.morph.col.every(v => v === 0)).toBe(true)
    for (const arr of [full.morph.pos, full.morph.nor, full.morph.col]) {
      expect(arr.length).toBe(full.pos.length)
      expect(arr.every(Number.isFinite)).toBe(true)
    }
    expect(plain.pos.length).toBeLessThan(full.pos.length)
    const tris: number[][][] = []
    for (let t = 0; t < plain.pos.length; t += 9) tris.push([0, 3, 6].map(o => [plain.pos[t + o], plain.pos[t + o + 1], plain.pos[t + o + 2]]))
    let worst = 0
    for (let i = 0; i < full.pos.length; i += 3) {
      const p = [full.pos[i] + full.morph.pos[i], full.pos[i + 1] + full.morph.pos[i + 1], full.pos[i + 2] + full.morph.pos[i + 2]]
      let best = Infinity
      for (const [a, b, c] of tris) {
        const w = nearestOnTriangle(p, a, b, c)
        best = Math.min(best, Math.hypot(a[0] * w[0] + b[0] * w[1] + c[0] * w[2] - p[0], a[1] * w[0] + b[1] * w[1] + c[1] * w[2] - p[1], a[2] * w[0] + b[2] * w[1] + c[2] * w[2] - p[2]))
        if (best < 1e-6) break
      }
      worst = Math.max(worst, best)
      // And lit as the plain form is: a unit normal, a colour the plain form could have.
      const n = Math.hypot(full.nor[i] + full.morph.nor[i], full.nor[i + 1] + full.morph.nor[i + 1], full.nor[i + 2] + full.morph.nor[i + 2])
      expect(n).toBeGreaterThan(0.99)
      expect(n).toBeLessThan(1.01)
    }
    // The plant is one unit tall: a hundredth of a millimetre on a ten metre kelp.
    expect(worst).toBeLessThan(1e-5)
  })

  it('keeps today\'s single detail distance while the morph is off, at every graphics level', () => {
    params.set(waterKelpMorph.def.id, 0)
    for (let level = 0; level <= 5; level++) expect(kelpLod(level)).toEqual({ reach: waterKelpDetail.def.default, band: 0, hold: 0 })
    params.set(waterKelpMorph.def.id, 14)
    let last = 0
    for (let level = 0; level <= 5; level++) {
      const lod = kelpLod(level)
      expect(lod.reach).toBe(waterKelpDetail.def.default * KELP_LOD_REACH[level])
      // The morph never starts beyond the distance the full form is drawn to.
      expect(lod.band).toBeLessThanOrEqual(lod.reach)
      expect(lod.reach).toBeGreaterThanOrEqual(last)
      last = lod.reach
    }
  })

  it('holds a kelp plant in its form at the boundary: no change back and forth as the camera drifts', () => {
    applyPlanet('archipelago', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const life = new SeabedLife(scene, new HeightSampler(data), camera)
    life.setDrawDistance(240)
    params.set('gfx.quality', 3)
    params.set(waterKelpMorph.def.id, 14)
    const plant = buildSeabedLifeLayout(data, 0, 1, false).kelp[0]
    const key = `${Math.fround(plant.x)},${Math.fround(plant.y)},${Math.fround(plant.z)}`
    const isFull = (): boolean => {
      let found = false
      scene.getObjectByName('seabed-life')!.traverse(o => {
        if (o.name !== 'seabed-kelp-detail') return
        const g = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry, a = g.getAttribute('floraOrigin')
        for (let i = 0; i < g.instanceCount; i++) if (`${a.getX(i)},${a.getY(i)},${a.getZ(i)}` === key) found = true
      })
      return found
    }
    const reach = kelpLod(3).reach, mid = plant.y + plant.height * 0.5
    const stand = (metres: number): boolean => { camera.position.set(plant.x + metres, mid, plant.z); life.update(); return isFull() }
    // Coming in: plain until inside the detail distance.
    expect(stand(reach + KELP_LOD_HOLD + 4)).toBe(false)
    expect(stand(reach + KELP_LOD_HOLD * 0.5)).toBe(false)
    expect(stand(reach - 1)).toBe(true)
    // Drifting out and back across the boundary: it keeps the full form.
    for (const metres of [reach + 0.5, reach - 0.5, reach + KELP_LOD_HOLD * 0.5, reach + 0.2]) expect(stand(metres)).toBe(true)
    // Leaving for good: plain again past the hold, and it stays plain coming back to the boundary.
    expect(stand(reach + KELP_LOD_HOLD + 1)).toBe(false)
    expect(stand(reach + KELP_LOD_HOLD * 0.5)).toBe(false)
    params.set('gfx.quality', params.get('gfx.quality')!.def.default)
    life.dispose()
  })
  // #229: every kelp patch of a form draws from one vertex buffer. Faults this holds off: a
  // copy a patch again (tens of megabytes on a phone), a buffer left on the GPU after its
  // world, and a patch drawn from a buffer another patch's disposal freed.
  it('shares one vertex buffer a kelp form across patches, through a rebuild and a dispose', () => {
    applyPlanet('archipelago', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const life = new SeabedLife(scene, new HeightSampler(data), camera)
    life.setDrawDistance(240)
    life.update()
    type KelpMesh = THREE.Mesh<THREE.InstancedBufferGeometry>
    const kelp = (): KelpMesh[] => {
      const found: KelpMesh[] = []
      scene.getObjectByName('seabed-life')!.traverse(o => { if (o.name === 'seabed-kelp' || o.name === 'seabed-kelp-detail') found.push(o as KelpMesh) })
      return found
    }
    const bufferOf = (m: KelpMesh) => (m.geometry.getAttribute('position') as THREE.InterleavedBufferAttribute).data
    const PER_VERTEX = ['position', 'normal', 'color', 'floraSurf', 'floraMorphPos', 'floraMorphNor', 'floraMorphCol']
    // The renderer's side of it, as three r187 does it (renderers/common/Geometries.js and
    // Attributes.js): a buffer is made when a geometry using it is first drawn, and freed
    // when any geometry using it is disposed.
    const onGpu = new Set<object>()
    let uploads = 0, drawnFromFreed = 0
    const watched = new WeakSet<object>()
    const draw = (): void => {
      for (const m of kelp()) {
        const buffer = bufferOf(m)
        if (!watched.has(m.geometry)) {
          watched.add(m.geometry)
          m.geometry.addEventListener('dispose', () => { onGpu.delete(buffer) })
        }
        if (!onGpu.has(buffer)) { onGpu.add(buffer); uploads++ }
      }
    }
    const first = kelp()
    expect(first.length).toBeGreaterThan(1)
    // Two buffers for the whole sea: one a form, and all seven per-vertex values in it.
    const plain = new Set(first.filter(m => m.name === 'seabed-kelp').map(bufferOf))
    const full = new Set(first.filter(m => m.name === 'seabed-kelp-detail').map(bufferOf))
    expect(plain.size).toBe(1)
    expect(full.size).toBe(1)
    expect([...plain][0]).not.toBe([...full][0])
    for (const m of first) for (const name of PER_VERTEX) expect((m.geometry.getAttribute(name) as THREE.InterleavedBufferAttribute).data).toBe(bufferOf(m))
    // Per-plant values stay each patch's own.
    expect(new Set(first.map(m => m.geometry.getAttribute('floraOrigin'))).size).toBe(first.length)
    draw()
    expect(onGpu.size).toBe(2)
    expect(uploads).toBe(2)

    // A world rebuild: every old patch is disposed before any new one exists, and the new
    // patches use the same two buffers.
    let disposed = 0, madeBeforeAllDisposed = false
    for (const m of first) m.geometry.addEventListener('dispose', () => {
      disposed++
      if (kelp().some(k => !first.includes(k))) madeBeforeAllDisposed = true
    })
    life.rebuild()
    expect(disposed).toBe(first.length)
    expect(madeBeforeAllDisposed).toBe(false)
    // Freed with the old world, though the buffers themselves are kept for the new one.
    expect(onGpu.size).toBe(0)
    const second = kelp()
    expect(second.length).toBe(first.length)
    for (const m of second) expect(first.includes(m)).toBe(false)
    expect(new Set(second.map(bufferOf))).toEqual(new Set([...plain, ...full]))
    // No patch of the new world is drawn from a buffer that is not there.
    for (const m of second) if (onGpu.size && !onGpu.has(bufferOf(m))) drawnFromFreed++
    draw()
    expect(drawnFromFreed).toBe(0)
    expect(onGpu.size).toBe(2)
    expect(uploads).toBe(4)

    // Leaving the world: nothing of the kelp is left on the GPU or in the scene.
    life.dispose()
    expect(onGpu.size).toBe(0)
    expect(scene.getObjectByName('seabed-kelp')).toBeUndefined()
    expect(scene.getObjectByName('seabed-kelp-detail')).toBeUndefined()
  })

  it('frustum-culls behind the camera underwater, respects Beer-Lambert maxDist, and disables mobile receiveShadow (#445)', () => {
    applyPlanet('archipelago', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 1000)
    camera.updateProjectionMatrix()

    // Mobile build disables CSM receiveShadow on swaying seabed meshes and hydrothermal chimneys (#151/#445).
    params.set(qualityProfile.def.id, 1)
    const mobileLife = new SeabedLife(scene, new HeightSampler(data), camera)
    const mobileStone = new THREE.MeshStandardNodeMaterial()
    const mobileChimneys = new Chimneys(scene, mobileStone)
    expect(mobileChimneys.mesh.receiveShadow).toBe(false)
    mobileChimneys.dispose()
    mobileStone.dispose()
    mobileLife.setDrawDistance(240)
    const mobileMeshes: THREE.Mesh[] = []
    scene.getObjectByName('seabed-life')!.traverse(o => {
      if (o instanceof THREE.Mesh && o.name.startsWith('seabed-')) mobileMeshes.push(o)
    })
    expect(mobileMeshes.length).toBeGreaterThan(0)
    for (const m of mobileMeshes) expect(m.receiveShadow, m.name).toBe(false)

    // Pick a real kelp patch and place the submerged camera outside its cull sphere (+16 m margin).
    const kelp = mobileMeshes.find(m => m.name === 'seabed-kelp' && m.geometry.boundingSphere)!
    const sp = kelp.geometry.boundingSphere!
    const distFromCenter = sp.radius + 32
    camera.position.set(sp.center.x, -4, sp.center.z + distFromCenter)
    // Looking toward -Z (directly at the patch) keeps it visible.
    camera.lookAt(sp.center.x, -4, sp.center.z)
    params.set(waterClarity.def.id, 20)
    mobileLife.update()
    expect(kelp.visible).toBe(true)

    // Turning 180 degrees away (+Z) underwater culls the patch behind the camera.
    camera.lookAt(sp.center.x, -4, sp.center.z + distFromCenter + 100)
    mobileLife.update()
    expect(kelp.visible).toBe(false)

    // Beer-Lambert underwater maxDist cap: beyond mobile cap (max(65, clarity*3.2)) culls even in front.
    params.set(waterClarity.def.id, 10)
    camera.position.set(sp.center.x, -4, sp.center.z + sp.radius + 85)
    camera.lookAt(sp.center.x, -4, sp.center.z)
    mobileLife.update()
    expect(kelp.visible).toBe(false)

    // Raising clarity expands Beer-Lambert underwater reach and reveals the patch again.
    params.set(waterClarity.def.id, 35)
    mobileLife.update()
    expect(kelp.visible).toBe(true)
    mobileLife.dispose()

    // Desktop retains receiveShadow = true on seabed meshes and hydrothermal chimneys.
    params.set(qualityProfile.def.id, 2)
    const desktopLife = new SeabedLife(scene, new HeightSampler(data), camera)
    const desktopStone = new THREE.MeshStandardNodeMaterial()
    const desktopChimneys = new Chimneys(scene, desktopStone)
    expect(desktopChimneys.mesh.receiveShadow).toBe(true)
    desktopChimneys.dispose()
    desktopStone.dispose()
    const desktopMeshes: THREE.Mesh[] = []
    scene.getObjectByName('seabed-life')!.traverse(o => {
      if (o instanceof THREE.Mesh && o.name.startsWith('seabed-')) desktopMeshes.push(o)
    })
    expect(desktopMeshes.length).toBeGreaterThan(0)
    for (const m of desktopMeshes) expect(m.receiveShadow, m.name).toBe(true)
    desktopLife.dispose()
  })
})

describe('uniform seabed density thinning across patches (#600)', () => {
  beforeAll(async () => { await RAPIER.init() })

  it('thins kelp uniformly across north and south halves of every patch at density < 1 without raising global counts', () => {
    applyPlanet('alpine', 7)
    snapSeaLevel()
    params.set(waterSeabedLife.def.id, 0.35)
    params.set(waterKelpDetail.def.id, 0)
    const data = sharedTerrain(7, currentTerrainSettings())
    const fullLayout = buildSeabedLifeLayout(data, 0, 1, false, true)
    const scene = new THREE.Scene()
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const life = new SeabedLife(scene, new HeightSampler(data), undefined, world)
    try {
      life.update()
      const grp = scene.getObjectByName('seabed-life')!
      const cell = data.size / 8
      const half = data.size * 0.5
      let northHalf = 0
      let southHalf = 0
      let drawnTotal = 0
      const drawnKeys = new Set<string>()
      let southGroveWithin40 = 0

      // Pick the densest southern-patch-edge grove from the full layout (terrain-excavated
      // submarine sea caves may occupy any one fixed coordinate, #705) and verify proportional
      // coverage survives uniform 0.35 thinning.
      let groveX = 444, groveZ = 764, groveFull = 0
      for (const k of fullLayout.kelp) {
        const lz = ((k.z + half) % cell + cell) % cell
        if (lz < cell * 0.72) continue
        let count = 0
        for (const o of fullLayout.kelp) {
          if (Math.hypot(o.x - k.x, o.z - k.z) <= 40) count++
        }
        if (count > groveFull) { groveFull = count; groveX = k.x; groveZ = k.z }
      }
      expect(groveFull).toBeGreaterThan(1)

      for (const ch of grp.children) {
        if (!(ch instanceof THREE.Mesh) || ch.name !== 'seabed-kelp') continue
        const geom = ch.geometry as THREE.InstancedBufferGeometry
        const arr = geom.getAttribute('floraOrigin').array
        const count = geom.instanceCount
        drawnTotal += count
        for (let i = 0; i < count; i++) {
          const x = arr[i * 4]
          const z = arr[i * 4 + 2]
          drawnKeys.add(`${x.toFixed(2)},${z.toFixed(2)}`)
          const localZ = ((z + half) % cell + cell) % cell
          if (localZ < cell * 0.5) northHalf++
          else southHalf++
          if (Math.hypot(x - groveX, z - groveZ) <= 40) southGroveWithin40++
        }
      }

      // Total drawn count matches ~35% of the unchanged layout (no global density inflation).
      expect(drawnTotal).toBeGreaterThan(Math.floor(fullLayout.kelp.length * 0.30))
      expect(drawnTotal).toBeLessThan(Math.ceil(fullLayout.kelp.length * 0.40))
      // Southern halves of patches must not be shaved bare by row-major prefix slicing.
      const southShare = southHalf / Math.max(1, northHalf + southHalf)
      expect(southShare).toBeGreaterThan(0.35)
      expect(southShare).toBeLessThan(0.65)
      // The densest grove at a southern patch edge is thinned, never emptied.
      expect(southGroveWithin40).toBeGreaterThan(0)

      // 1:1 collider-to-drawn parity at density 0.35 (zero invisible holdfasts).
      life.syncColliders(groveX, groveZ)
      let colliderCount = 0
      world.forEachCollider(col => {
        const p = col.translation()
        colliderCount++
        expect(drawnKeys.has(`${p.x.toFixed(2)},${p.z.toFixed(2)}`)).toBe(true)
      })
      expect(colliderCount).toBeGreaterThan(0)
    } finally {
      life.dispose()
      world.free()
    }
  })
})
