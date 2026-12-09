/**
 * Mars dust devils (issue 486, Phase 2). Each test names the bug a player would see.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { GLSLNodeBuilder, QuadMesh, WGSLNodeBuilder, WebGPURenderer } from 'three/webgpu'
import { params } from '../../shared/params'
import { weatherDustDevils } from '../../shared/previewParams'
import { DEVIL, devilsNear, slopeAt, type Devil, type DevilQuery, type DevilTerrain } from '../../src/world/weather/dustDevilsField'
import { DEVIL_INSTANCES, DustDevils, dustDevilCount, dustDevilsActive, finiteDevil } from '../../src/world/weather/dustDevils'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { applyPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { seaLevel } from '../../src/world/seaLevel'
import { sharedTerrain } from './sharedTerrain'

const WRAP = 8000
/** Plains with gentle swell, a crater whose wall is steep, and a basin below the sea. */
const terrain: DevilTerrain = {
  wrapSize: WRAP,
  heightAt(x: number, z: number) {
    const swell = 6 * Math.sin(x / 420) * Math.cos(z / 380)
    const r = Math.hypot(x - 1200, z + 900)
    const wall = r < 700 ? 90 * Math.exp(-(((r - 520) / 60) ** 2)) - (r < 450 ? 40 : 0) : 0
    const basin = Math.hypot(x + 2000, z - 1500) < 600 ? -30 : 0
    return 10 + swell + wall + basin
  },
}
const SEA = 0
const query = (over: Partial<DevilQuery> = {}): DevilQuery => ({
  seed: 1234, time: 1_765_000_000, camX: 0, camZ: 0, range: 1000, max: 4, sea: SEA, heading: t => 0.3 + 0.0001 * t, ...over,
})
const near = (q: DevilQuery) => { const out: Devil[] = []; devilsNear(terrain, q, out); return out }

describe('where dust devils are', () => {
  it('two clients at the same place and moment see the same devils (no per-player weather)', () => {
    for (const t of [1_765_000_000, 1_765_000_123.5, 1_765_004_000]) {
      const a = near(query({ time: t })), b = near(query({ time: t }))
      expect(b).toEqual(a)
      // A second player a little way off shares every devil both can see, at the same place.
      const c = near(query({ time: t, camX: 150, camZ: -80 }))
      for (const d of c) {
        const same = a.find(e => e.id === d.id)
        if (same && same.alpha > 0.05 && d.alpha > 0.05) {
          expect(d.x).toBeCloseTo(same.x, 6); expect(d.z).toBeCloseTo(same.z, 6); expect(d.height).toBe(same.height)
        }
      }
    }
  })

  it('stands over the real Mars: a devil is usually in reach, never on its volcano flanks', () => {
    // The first capture found none: the field was cut too coarse for Mars's 2048 m world, whose
    // shield volcano leaves only about a third of its ground level enough.
    for (const seed of [4, 1]) {
      applyPlanet('ares', seed)
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const mars: DevilTerrain = { wrapSize: data.size, heightAt: (x, z) => sampler.heightAt(x, z) }
      const half = data.size / 2, probe = { gx: 0, gz: 0, slope: 0, y: 0 }
      let some = 0, total = 0
      const tries = 120
      for (let k = 0; k < tries; k++) {
        const out: Devil[] = []
        devilsNear(mars, query({ seed, sea: seaLevel(), time: 1_765_000_000 + k * 61, camX: -half + ((k * 733) % data.size), camZ: -half + ((k * 1291) % data.size) }), out)
        const standing = out.filter(d => d.alpha > 0.3)
        if (standing.length) some++
        total += standing.length
        for (const d of out) { slopeAt(mars, d.x, d.z, probe); expect(probe.slope).toBeLessThan(DEVIL.slopeFadeHi); expect(probe.y).toBeGreaterThan(seaLevel()) }
      }
      expect(some / tries, `seed ${seed}`).toBeGreaterThan(0.85)
      expect(total / tries, `seed ${seed}`).toBeGreaterThan(1.5)
    }
    applyPlanet('volcanic', 1)
  })

  it('a devil drifts and lives on: it does not jump between frames', () => {
    const t0 = 1_765_000_050
    const a = near(query({ time: t0 })), b = near(query({ time: t0 + 1 / 60 }))
    for (const d of b) {
      const prev = a.find(e => e.id === d.id)
      if (!prev) continue
      expect(Math.hypot(d.x - prev.x, d.z - prev.z)).toBeLessThan(0.5)
      expect(Math.abs(d.alpha - prev.alpha)).toBeLessThan(0.05)
    }
  })

  it('at the edge of the count none pops in or out as the camera moves', () => {
    // Two devils swapping places as nearest-but-one must cross over faded, not blink.
    for (let k = 0; k < 400; k++) {
      const camX = -2000 + k * 1.5, camZ = 300 + k * 0.7
      const a = near(query({ camX, camZ, max: 2 })), b = near(query({ camX: camX + 1.5, camZ: camZ + 0.7, max: 2 }))
      for (const d of a) if (!b.find(e => e.id === d.id)) expect(d.alpha, `devil ${d.id} vanished at step ${k}`).toBeLessThan(0.12)
      for (const d of b) if (!a.find(e => e.id === d.id)) expect(d.alpha, `devil ${d.id} appeared at step ${k}`).toBeLessThan(0.12)
    }
  })

  it('never stands on the sea, a steep slope or a crater wall, and never on the player', () => {
    const probe = { gx: 0, gz: 0, slope: 0, y: 0 }
    let seen = 0
    for (let k = 0; k < 160; k++) {
      const camX = ((k * 977) % WRAP) - WRAP / 2, camZ = ((k * 1601) % WRAP) - WRAP / 2
      const playerX = camX + 20, playerZ = camZ - 10
      for (const d of near(query({ time: 1_765_000_000 + k * 37, camX, camZ, playerX, playerZ }))) {
        seen++
        slopeAt(terrain, d.x, d.z, probe)
        expect(probe.y).toBeGreaterThan(SEA)
        expect(probe.slope).toBeLessThan(DEVIL.slopeFadeHi)
        expect(Math.hypot(d.x - playerX, d.z - playerZ)).toBeGreaterThan(DEVIL.clearIn)
      }
    }
    expect(seen).toBeGreaterThan(100)
  })

  it('keeps to the configured count, and keeps a few in view on open plains', () => {
    let total = 0, samples = 0
    for (let k = 0; k < 200; k++) {
      for (const max of [2, 3, 4]) {
        const list = near(query({ time: 1_765_000_000 + k * 53, camX: -3000 + k * 31, camZ: 2500 - k * 17, max }))
        expect(list.length).toBeLessThanOrEqual(max)
        if (max === 4) { total += list.filter(d => d.alpha > 0.2).length; samples++ }
      }
    }
    // Most of the time two to four are standing within reach; never a crowd, rarely none.
    expect(total / samples).toBeGreaterThan(1.5)
    expect(total / samples).toBeLessThanOrEqual(4)
  })

  it('is the same devil in every image of a wrapping world', () => {
    const a = near(query({ camX: 100, camZ: 100 })), b = near(query({ camX: 100 + WRAP, camZ: 100 - WRAP }))
    expect(b.map(d => d.id)).toEqual(a.map(d => d.id))
    for (let i = 0; i < a.length; i++) { expect(b[i].x - a[i].x).toBeCloseTo(WRAP, 6); expect(b[i].z - a[i].z).toBeCloseTo(-WRAP, 6) }
  })

  it('draws nothing from broken inputs rather than a column to infinity', () => {
    expect(near(query({ time: Number.NaN }))).toHaveLength(0)
    expect(near(query({ camX: Number.POSITIVE_INFINITY }))).toHaveLength(0)
    expect(near(query({ heading: () => Number.NaN })).every(finiteDevil)).toBe(true)
    const broken: DevilTerrain = { wrapSize: WRAP, heightAt: () => Number.NaN }
    const out: Devil[] = []
    expect(devilsNear(broken, query(), out)).toBe(0)
  })
})

describe('the dust devils system', () => {
  const setLook = (v: number) => params.set('terrain.look', v)
  afterEach(() => { params.set('terrain.look', params.get('terrain.look')!.def.default); weatherDustDevils.value = weatherDustDevils.def.default })
  const make = () => {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const sun = { sunDirection: new THREE.Vector3(0.4, 0.6, 0.2), sunColor: new THREE.Color(1, 0.9, 0.8) }
    return { scene, camera, devils: new DustDevils({ scene, camera }, terrain, sun, () => ({ x: 400, z: 400 })) }
  }

  it('is off in production and on every world but Mars: nothing drawn, nothing prepared', () => {
    expect(weatherDustDevils.def.default).toBe(0)
    for (const look of [0, 1, 2, 3, 4, 5, 6, 7, 8]) expect(dustDevilsActive(look, 1)).toBe(false)
    expect(dustDevilsActive(LOOK_MARS, 0)).toBe(false)
    const { devils } = make()
    try {
      for (const [look, on] of [[1, 1], [LOOK_MARS, 0], [7, 1]] as const) {
        setLook(look); weatherDustDevils.value = on
        devils.update()
        expect(devils.mesh.count).toBe(0)
        expect(devils.mesh.visible).toBe(false)
        expect([...devils.precompileMeshes()]).toHaveLength(0)
      }
    } finally { devils.dispose() }
  })

  it('on Mars draws its devils from the one mesh built with the world, prepared under cover', () => {
    const { devils } = make()
    try {
      setLook(LOOK_MARS); weatherDustDevils.value = 1
      const mesh = devils.mesh, material = mesh.material, geometry = mesh.geometry
      const prepared = [...devils.precompileMeshes()]
      expect(prepared.length).toBe(1); expect(prepared[0]).toBe(mesh)
      expect(mesh.count).toBeGreaterThan(0) // the covered draw has an instance to build from
      let drawn = 0
      for (let k = 0; k < 40; k++) {
        ;(devils as unknown as { game: { camera: THREE.Camera } }).game.camera.position.set(-3000 + k * 150, 20, 2000 - k * 90)
        devils.update()
        expect(mesh.count).toBeLessThanOrEqual(Math.min(DEVIL_INSTANCES, dustDevilCount.value))
        drawn += mesh.count
      }
      expect(drawn).toBeGreaterThan(0)
      // Nothing new is built in play: the same mesh, material and geometry throughout.
      expect(devils.mesh).toBe(mesh); expect(mesh.material).toBe(material); expect(mesh.geometry).toBe(geometry)
      // Transparent, so it takes part in the water's draw order (AGENTS.md).
      expect(trackedAcrossWater().has(mesh)).toBe(true)
    } finally { devils.dispose() }
  })

  it('a held moment and a forecast give exactly what is drawn, for capture tools', () => {
    const { devils, camera } = make()
    try {
      setLook(LOOK_MARS); weatherDustDevils.value = 1
      camera.position.set(-1500, 20, 900)
      devils.hold(1_765_000_200)
      devils.update()
      const forecast = devils.devilsAt(-1500, 900)
      expect(devils.mesh.count).toBe(forecast.length)
      devils.update()
      expect(devils.devilsAt(-1500, 900)).toEqual(forecast) // held: nothing moves
      for (const d of forecast) {
        const pts = devils.boundsOf(d)
        expect(pts.length).toBeGreaterThan(0)
        expect(pts.every(p => p.every(Number.isFinite))).toBe(true)
        expect(Math.max(...pts.map(p => p[1]))).toBeGreaterThan(d.y + d.height * 0.4)
      }
      devils.hold(null)
      expect(devils.now()).toBeGreaterThan(1_700_000_000)
    } finally { devils.dispose() }
  })

  describe.each([['WGSL', WGSLNodeBuilder], ['GLSL', GLSLNodeBuilder]] as const)('in %s', (_name, Builder) => {
    it('builds its shader', () => {
      const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined })
      Object.assign(renderer.backend, { renderer })
      renderer.hasFeature = () => false
      renderer.hasCompatibility = () => false
      const { devils, camera, scene } = make()
      try {
        const builder = new Builder(devils.mesh as unknown as QuadMesh, renderer)
        Object.assign(builder, { camera, scene })
        const native = builder as unknown as { build(): void; fragmentShader: string; vertexShader: string }
        native.build()
        expect(native.vertexShader.length).toBeGreaterThan(500)
        expect(native.fragmentShader.length).toBeGreaterThan(500)
      } finally { devils.dispose() }
    })
  })
})
