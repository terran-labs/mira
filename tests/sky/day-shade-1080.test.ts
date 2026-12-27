/**
 * Issue #1080: dark grass in a hill's shade was nearly black under a bright morning sky. light.dayShade keeps a part
 * of the dusk ground minimum (#1151) on by day.
 *
 * What must stay true at any setting: worlds without air keep their black shadows, dusk and night do not move, the
 * minimum never dips on the way from day to dusk, sunlit ground is credited with its sun, and the ground's shader
 * reads no more textures than before (Fire at desktop Ultra has none to spare).
 */
import * as THREE from 'three/webgpu'
import { normalView } from 'three/tsl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { DUSK_FLOOR_FROM, DUSK_FLOOR_FULL, dimAmount, duskGroundFloor, lightDayShade } from '../../src/world/sky/dimLight'
import * as orbit from '../../src/world/sky/ephemeris'
import { TerminatorSkyLight } from '../../src/world/sky/terminatorNodes'
import { outdoorMinimum } from '../../src/world/terrain/alpineCliffs/surface'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { landSkylightHere } from '../../src/world/weather/terrainShade'

const SETTINGS = [0, 0.05, 0.35, 0.5, 1]

afterEach(() => {
  vi.restoreAllMocks()
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
})

describe('the ground minimum by day (#1080)', () => {
  it('leaves airless worlds, dusk and night alone, and never dips between day and dusk', () => {
    for (const day of SETTINGS) {
      for (let y = 1; y >= -1; y -= 0.02) expect(duskGroundFloor(y, 0, day)).toBe(dimAmount(y))
      for (let y = DUSK_FLOOR_FULL; y >= -1; y -= 0.02) expect(duskGroundFloor(y, 1, day)).toBeCloseTo(duskGroundFloor(y, 1), 12)
      let last = 0
      for (let y = 1; y >= DUSK_FLOOR_FULL; y -= 0.01) {
        const now = duskGroundFloor(y, 1, day)
        expect(now).toBeGreaterThanOrEqual(last - 1e-12)
        last = now
      }
      expect(duskGroundFloor(1, 1, day)).toBeCloseTo(day, 12)
    }
    expect(duskGroundFloor(1, 1, NaN)).toBe(0)
  })

  it('counts the sun by day only while it is on, and takes the sun out again at dusk', () => {
    applyPlanet('alpine', 894493, { timeOfDay: 12 })
    params.set('sun.dayLength', 0)
    // Aurora storms run on the wall clock, and one passing by lights the night by itself.
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 27))
    let sunY = 1
    vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _t, _h, _lat, _az, sun) => {
      sun.splice(0, 3, Math.sqrt(Math.max(0, 1 - sunY * sunY)), sunY, 0)
      return []
    })
    const scene = new THREE.Scene()
    const env = createEnvironment(
      { scene, camera: new THREE.PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false } as unknown as Game,
      { size: 2048, heightAt: () => 0 } as unknown as Terrain,
    )
    const skies = () => scene.children.filter((o): o is TerminatorSkyLight => o instanceof TerminatorSkyLight)
    const at = (y: number) => { sunY = y; for (let f = 0; f < 10; f++) env.update!(1, 0); return { ...skyAccessLight } }
    try {
      const off = [0.8, DUSK_FLOOR_FROM, 0.08, -0.3].map(at)
      expect(off.map((l) => l.key > 0)).toEqual([false, false, false, true])
      const first = skies()
      expect(first.map((s) => s.dayShade)).toEqual([Boolean(lightDayShade.def.default)])

      params.set(lightDayShade.def.id, 0.35)
      expect(skies().map((s) => s.dayShade)).toEqual([true])
      const on = [0.8, DUSK_FLOOR_FROM, 0.08, -0.3].map(at)
      // By day the sun counts for all it gives level ground; at dusk and at night the same numbers as with it off.
      expect(on[0].groundLight).toBeCloseTo(on[0].sky + on[0].key * 0.8, 9)
      expect(on[0].key).toBeGreaterThan(on[0].sky)
      for (const i of [2, 3]) for (const k of ['key', 'duskFloor', 'groundLight', 'night'] as const) expect(on[i][k], k).toBeCloseTo(off[i][k], 9)
    } finally {
      env.dispose?.()
    }
  })

  it('reads no more textures with it on', () => {
    const ground = () => {
      const m = new THREE.MeshStandardNodeMaterial({ fog: false })
      m.userData.ownNightMinimum = true
      m.emissiveNode = outdoorMinimum(normalView).floor
      return m
    }
    const shader = (dayShade: boolean) => {
      const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(renderer, { _bindings: undefined, hasFeature: () => false, hasCompatibility: () => false }); Object.assign(renderer.backend, { renderer })
      const sky = new TerminatorSkyLight(0xffffff, 0xffffff, 1), scene = new THREE.Scene(), mesh = new THREE.Mesh(new THREE.PlaneGeometry(), ground())
      Object.assign(sky, { land: true, dayShade, colorNode: landSkylightHere })
      scene.add(mesh, sky)
      const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; build(): void; fragmentShader: string }
      Object.assign(b, { scene, camera: new THREE.PerspectiveCamera(), lightsNode: new THREE.LightsNode().setLights([sky]) })
      b.build()
      return b.fragmentShader
    }
    const count = (text: string, what: RegExp) => (text.match(what) ?? []).length, off = shader(false), on = shader(true)
    expect(on).not.toBe(off)
    for (const what of [/textureSample\w*\(|textureLoad\(/g, /:\s*sampler\b/g, /:\s*texture_\w+/g]) expect(count(on, what)).toBe(count(off, what))
  })
})
