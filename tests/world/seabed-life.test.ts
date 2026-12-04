import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetFor, type QualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SeabedLife, buildSeabedLifeLayout, waterKelpDetail, waterKelpFade } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterBioPulse, waterKelpGlow, waterNightGlow, waterSeabedLife, waterSunPath } from '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(waterSeabedLife.def.id, waterSeabedLife.def.default)
  params.set(waterKelpGlow.def.id, waterKelpGlow.def.default)
  params.set(waterBioPulse.def.id, waterBioPulse.def.default)
  params.set(waterNightGlow.def.id, waterNightGlow.def.default)
  params.set(waterSunPath.def.id, waterSunPath.def.default)
  params.set(waterKelpDetail.def.id, waterKelpDetail.def.default)
  params.set(waterKelpFade.def.id, waterKelpFade.def.default)
})

describe('shallow seabed life, alien kelp, and seaweeds (#20 + overnight flora)', () => {
  it('places deterministic cobbles, seagrass, alien kelp forests, exotic seaweeds, and fish on water worlds', () => {
    for (const biome of ['archipelago', 'alpine', 'swamp'] as const) {
      applyPlanet(biome, 1)
      const data = sharedTerrain(1, currentTerrainSettings())
      const s = new HeightSampler(data)
      const sea = 0
      const a = buildSeabedLifeLayout(data, sea, 1, false)
      const b = buildSeabedLifeLayout(data, sea, 1, false)
      expect(a, biome).toEqual(b)
      expect(a.cobbles.length, biome).toBeGreaterThan(20)
      expect(a.grass.length, biome).toBeGreaterThan(30)
      expect(a.fish.length, biome).toBeGreaterThan(20)
      expect(a.kelp.length, `${biome} alien kelp forests`).toBeGreaterThan(20)
      expect(a.seaweed.length, `${biome} exotic seaweeds`).toBeGreaterThan(25)
      // Bug this catches: mushrooms growing under water again (#186).
      expect('mushrooms' in a, `${biome} has no sea mushrooms`).toBe(false)
      expect(a.lanterns.length, `${biome} luminous lantern plumes`).toBeGreaterThan(15)

      const n = new THREE.Vector3()
      for (const c of a.cobbles) {
        const depth = sea - c.y
        expect(depth).toBeGreaterThanOrEqual(1.1 - 1e-4)
        expect(depth).toBeLessThanOrEqual(9.5 + 1e-4)
        expect(c.scaleY * 0.42).toBeLessThan(0.55)
      }
      for (const g of a.grass) {
        const depth = sea - g.y
        expect(depth).toBeGreaterThanOrEqual(0.8 - 1e-4)
        expect(depth).toBeLessThanOrEqual(16 + 1e-4)
        expect(1 - s.normalAt(g.x, g.z, n).y).toBeLessThan(0.45)
      }
      for (const k of a.kelp) {
        const depth = sea - k.y
        expect(depth).toBeGreaterThanOrEqual(3.2 - 1e-4)
        expect(depth).toBeLessThanOrEqual(34 + 1e-4)
        expect(k.height).toBeGreaterThanOrEqual(2.1)
        expect(k.y + k.height).toBeLessThanOrEqual(sea - 1.3)
        expect(Number.isFinite(k.girth) && k.girth > 0).toBe(true)
      }
      for (const w of a.seaweed) {
        const depth = sea - w.y
        expect(depth).toBeGreaterThanOrEqual(1.2 - 1e-4)
        expect(depth).toBeLessThanOrEqual(24 + 1e-4)
        expect(w.height).toBeGreaterThanOrEqual(0.65)
        expect(w.y + w.height).toBeLessThanOrEqual(sea - 0.55)
      }
      for (const l of a.lanterns) {
        const depth = sea - l.y
        expect(depth).toBeGreaterThanOrEqual(1.4 - 1e-4)
        expect(depth).toBeLessThanOrEqual(30 + 1e-4)
        expect(l.height).toBeGreaterThanOrEqual(0.85)
        expect(l.y + l.height).toBeLessThanOrEqual(sea - 0.65)
      }
      for (const f of a.fish) {
        expect(f.cy + f.bobAmp).toBeLessThanOrEqual(sea - 0.5)
        expect(Number.isFinite(f.radius) && f.radius > 1).toBe(true)
      }
      // A school keeps one pace: fish that each kept their own would scatter round the loop.
      const paces = new Map<string, Set<number>>()
      for (const f of a.fish) {
        const key = `${f.cx},${f.cz}`
        paces.set(key, (paces.get(key) ?? new Set()).add(f.speed))
      }
      for (const set of paces.values()) expect(set.size, `${biome} school pace`).toBe(1)
    }
  })

  it('produces zero seabed life on dry, lava-sea, or frozen-sea worlds', () => {
    const empty = { cobbles: [], grass: [], fish: [], kelp: [], seaweed: [], lanterns: [] }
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

  it('hides meshes completely at Minimal/Low presets, scales monotonically, and accepts vehicle sway updates', () => {
    for (const id of ['water.sunPath', 'water.seabedLife']) {
      for (let level = 1; level <= 5; level++) {
        expect(Number(presetFor(level as QualityLevel)[id])).toBeGreaterThanOrEqual(
          Number(presetFor((level - 1) as QualityLevel)[id]),
        )
      }
    }
    expect(presetFor(0)['water.seabedLife']).toBe(0)
    expect(presetFor(1)['water.seabedLife']).toBe(0)
    expect(Number(presetFor(2)['water.seabedLife'])).toBeGreaterThan(0)
    expect(waterKelpGlow.value).toBe(1)
    expect(waterBioPulse.value).toBe(1)
    expect(waterNightGlow.value).toBe(1.25)

    applyPlanet('swamp', 9)
    const data = sharedTerrain(9, currentTerrainSettings())
    const scene = new THREE.Scene()
    const life = new SeabedLife(scene, new HeightSampler(data))
    const group = scene.getObjectByName('seabed-life')!
    expect(group).toBeTruthy()
    expect(group.visible).toBe(true)
    expect(life.kelpCount).toBeGreaterThan(20)
    expect(life.seaweedCount).toBeGreaterThan(25)
    expect(scene.getObjectByName('seabed-mushrooms')).toBeUndefined()
    expect(life.lanternCount).toBeGreaterThan(15)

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
    expect(planted.length).toBeGreaterThan(100)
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
    // The fade is off by default; this drives it on, then off below.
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
})
