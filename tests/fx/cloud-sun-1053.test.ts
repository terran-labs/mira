/**
 * The two lights a cloud was missing (issue 1053): the sky's own sun (post.cloudSun) and the sunlit ground's light on its
 * base (post.cloudGround). What must stay true at any setting and on any world, a player's own included: clouds are never
 * darker for them, do not glow at sunset or at night, never jump in brightness as the sun moves, keep the ground's own
 * colour, and are never non-finite; at 0 the march is today's shader; moving either by hand is covered; and the Mire keeps
 * its own dark sky (#1321).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { skyMarsBlueLow, skyTerminatorScale, skyTerminatorScaleFrom } from '../../shared/previewParams'
import { QualityController } from '../../src/core/quality'
import { cloudGroundLight, groundColour, skySunCurve, skySunGain } from '../../src/fx/post/cloudSun'
import { postCloudGround, postCloudSun } from '../../src/fx/post/params'
import { applyBounce, lightBounce } from '../../src/world/lightRig'
import { updateCurve } from '../../src/world/curve'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { atmoLive } from '../../src/world/sky/planetaryAtmo'
import { createDeckLight, deckPlacement, deckSunLights, type PaintedDeckSource } from '../../src/world/sky/paintedDeck'
import { currentSkyParams, skyAtmoHeight, skyTurbidity, sunIntensity } from '../../src/world/sky/skyParams'
import { terminatorLive, terminatorSpread } from '../../src/world/sky/terminator'
import { mireSporeVeil } from '../../src/world/weather/mireSporeVeil'
import { atmosphereValue } from '../../src/world/weather/params'
import { marchSource, shaderReads } from '../lib/cloudMarchSource'
import { shaderScopeErrors } from '../lib/shaderScope'

const SETTINGS = [postCloudSun, postCloudGround]
afterEach(() => {
  vi.unstubAllGlobals()
  for (const p of [...SETTINGS, mireSporeVeil]) params.set(p.def.id, p.def.default, 'preset')
  applyPlanet('volcanic', 1, { source: 'preset' })
})
const SIZE = 2048
const sunCurve = () => skySunCurve(currentSkyParams(), sunIntensity.value, SIZE)
const HEIGHTS = Array.from({ length: 401 }, (_, i) => -1 + i / 200)

describe("the sky's own sun on clouds (#1053)", () => {
  it('never darkens a cloud, leaves night alone, and moves with the sun without a step, on every world', () => {
    for (const { id } of PLANETS) {
      applyPlanet(id, 1, { source: 'preset' })
      const curve = [...sunCurve()]
      for (const strength of [0, 0.25, 0.5, 1]) {
        let last = 1
        for (const y of HEIGHTS) {
          const gain = skySunGain(curve, y, strength), at = `${id} sun ${y} strength ${strength}`
          expect(Number.isFinite(gain) && gain >= 1 - 1e-9, at).toBe(true)
          if (y <= 0 || strength === 0) expect(gain, at).toBe(1)
          // A two hundredth of the sun's climb is a minute or two of play: no jump in it.
          expect(Math.abs(Math.log(gain / last)), at).toBeLessThan(0.2)
          last = gain
        }
      }
      // A world with air has a sky brighter than its clouds' sun can make it; one with none has no sky to match.
      if (atmosphereValue() > 0) expect(skySunGain(curve, 1, 1), id).toBeGreaterThan(1)
      else expect(skySunGain(curve, 1, 1), id).toBe(1)
    }
  })

  it("is worked out from the sky's settings, so a player's own sky has its own", () => {
    applyPlanet('alpine', 1, { source: 'preset' })
    const gain = (intensity = sunIntensity.value) => skySunGain(skySunCurve(currentSkyParams(), intensity, SIZE), 1, 0.5)
    const alpine = gain()
    expect(alpine).toBeGreaterThan(1)
    params.set(skyTurbidity.def.id, Number(skyTurbidity.value) * 2)
    expect(gain()).not.toBe(alpine)
    // No sunlight at all, and more than any slider gives: still a number.
    for (const intensity of [0, 1e-9, 1e6]) expect(Number.isFinite(gain(intensity))).toBe(true)
  })

  it('is one sum a world: a climb to orbit and a passing day neither do it again nor change it', () => {
    const { lightSpread, duskLift } = terminatorLive, { altitude, dust } = atmoLive
    /** What a frame at `height` with the sun at `sunY` leaves behind before the clouds ask. */
    const frame = (height: number, sunY: number): void => {
      updateCurve(new THREE.Vector3(0, height, 0), SIZE)
      atmoLive.altitude = height
      atmoLive.dust = { ...dust, on: 1, broad: [sunY, sunY, sunY], forward: [sunY, sunY, sunY] }
      terminatorLive.lightSpread = 1 / terminatorSpread(skyTerminatorScale.value, skyTerminatorScaleFrom.value, height, skyAtmoHeight.value)
      terminatorLive.duskLift = 1 - sunY
    }
    try {
      for (const id of ['alpine', 'ares', 'ice']) {
        applyPlanet(id, 1, { source: 'preset' })
        const turbidity = Number(skyTurbidity.value)
        const fresh = (height: number, sunY: number): number[] => {
          params.set(skyTurbidity.def.id, turbidity + 1); sunCurve()
          params.set(skyTurbidity.def.id, turbidity); frame(height, sunY)
          return [...sunCurve()]
        }
        const ground = fresh(2, 0.9)
        expect(ground.some(v => v > 0), id).toBe(true)
        // The array is the module's own, so a sum done again would write over the mark.
        const curve = sunCurve(), was = curve[0], mark = -123
        curve[0] = mark
        for (let height = 2; height < 3000; height += 7) { frame(height, Math.sin(height)); expect(sunCurve()[0], `${id} at ${height} m`).toBe(mark) }
        curve[0] = was
        // Joining a room in orbit at dusk gives the sun that a start on the ground at noon does.
        expect(fresh(2500, 0.05), id).toEqual(ground)
      }
      // The dust's own settings are among the sky's.
      applyPlanet('ares', 1, { source: 'preset' })
      const before = [...sunCurve()], blue = Number(skyMarsBlueLow.value)
      params.set(skyMarsBlueLow.def.id, blue + 2)
      expect([...sunCurve()]).not.toEqual(before)
      params.set(skyMarsBlueLow.def.id, blue)
    } finally {
      Object.assign(terminatorLive, { lightSpread, duskLift }); Object.assign(atmoLive, { altitude, dust })
      updateCurve(new THREE.Vector3(0, 2, 0), SIZE)
    }
  })
})

describe("the sunlit ground's light on cloud bases (#1053)", () => {
  it("has the colour the land's own bounce has, on every world", () => {
    params.set(lightBounce.def.id, 1)
    const bounced = new THREE.Color(), black = new THREE.Color(0, 0, 0), white = new THREE.Color(1, 1, 1), out = new THREE.Vector3()
    for (const { id } of PLANETS) {
      applyPlanet(id, 1, { source: 'preset' })
      applyBounce(bounced, black, white, 1)
      const ground = groundColour(Number(params.get('terrain.look')!.value))
      for (const c of ['r', 'g', 'b'] as const) expect(ground[c], `${id} ${c}`).toBeCloseTo(bounced[c], 9)
      // Never more light than the ground sends up, less the higher the cloud, and none at 0.
      let last = Infinity
      for (const height of [0, 200, 2000, 50_000]) {
        cloudGroundLight(height, 1, out)
        expect(out.y, id).toBeGreaterThan(0)
        expect(out.y, id).toBeLessThanOrEqual(Math.min(last, ground.g / Math.PI))
        last = out.y
      }
      cloudGroundLight(200, 0, out)
      expect(out.toArray()).toEqual([0, 0, 0])
    }
  })
})

describe('both settings in the march (#1053)', () => {
  it('are changed behind the settings veil, on and off alike', async () => {
    const store = { getItem: () => null, setItem() {}, removeItem() {} }, nothing = (): void => {}
    vi.stubGlobal('window', { localStorage: store, sessionStorage: store, devicePixelRatio: 1, addEventListener: nothing, removeEventListener: nothing, dispatchEvent: () => true })
    vi.stubGlobal('document', { hidden: false, addEventListener: nothing, removeEventListener: nothing })
    vi.stubGlobal('navigator', { userAgent: 'anything', maxTouchPoints: 0, gpu: { requestAdapter: async () => ({ isFallbackAdapter: false, limits: { maxTextureDimension2D: 16384 } }) } })
    vi.stubGlobal('location', { search: '' })
    const quality = new QualityController()
    await quality.initialize()
    let covered = 0
    quality.needsPostWarm = () => true
    quality.preparePostChange = (_label, apply) => { covered++; apply() }
    for (const p of SETTINGS) { params.set(p.def.id, 0.2); params.set(p.def.id, 0) }
    expect(covered).toBe(2 * SETTINGS.length)
    quality.dispose()
  })

  it('build on every shader path, alone and together, with no texture read of their own', () => {
    const paths = [['WGSL f16', THREE.WGSLNodeBuilder, true], ['WGSL f32', THREE.WGSLNodeBuilder, false], ['GLSL', THREE.GLSLNodeBuilder, false]] as const
    for (const [name, Builder, f16] of paths) {
      const errors = (s: { vertex: string; fragment: string }): string[] => shaderScopeErrors(s.vertex, s.fragment, name === 'GLSL' ? 'glsl' : 'wgsl')
      const today = marchSource(Builder, f16), built = new Set([today.fragment])
      for (const options of [{ skySun: true }, { groundLight: true }, { skySun: true, groundLight: true }]) {
        const with_ = marchSource(Builder, f16, options), at = `${name} ${JSON.stringify(options)}`
        built.add(with_.fragment)
        expect(errors(with_), at).toEqual(errors(today))
        expect(shaderReads(with_.fragment), at).toBe(shaderReads(today.fragment))
      }
      // Each is its own shader: neither setting is lost on the way in.
      expect(built.size, name).toBe(4)
    }
  }, 30_000)

  it('leave the Mire its own dark sky, and are back at once in a world a player changes to', () => {
    const rgb: [number, number, number] = [0.3, 0.4, 0.5]
    const { clouds, perFrame } = marchSource(THREE.WGSLNodeBuilder, false, { skySun: true, groundLight: true }, { sky: { params: currentSkyParams(), intensity: sunIntensity.value, zenith: rgb, toward: rgb, twilight: rgb, aurora: rgb } })
    let renderId = 0
    const go = (world: string): void => {
      applyPlanet(world, 1, { source: 'preset' })
      Object.assign(clouds, { look: Number(params.get('terrain.look')!.value) })
      Object.assign(clouds.sky as object, { params: currentSkyParams(), intensity: sunIntensity.value })
    }
    const vectors = perFrame.filter(n => n.value instanceof THREE.Vector3 || n.value instanceof THREE.Vector4)
    const frame = (): string[] => { renderId++; return vectors.map(n => { n.update({ renderId }); return (n.value as THREE.Vector4).toArray().join() }) }
    const set = (sun: number, ground: number): void => { params.set(postCloudSun.def.id, sun); params.set(postCloudGround.def.id, ground) }
    // The two lights are the numbers that move with the two settings, and no other does.
    go('alpine'); set(0, 0)
    const none = frame()
    set(0.3, 0.5)
    const alpine = frame(), lights = alpine.flatMap((v, i) => v === none[i] ? [] : [i])
    expect(lights).toHaveLength(2)
    const now = (): string[] => { const all = frame(); return lights.map(i => all[i]) }, on = lights.map(i => alpine[i]), off = ['0,0,0,0', '0,0,0']
    expect(now()).toEqual(on)
    // There and back twice with nothing built again, and the settings left where they were.
    for (let n = 0; n < 2; n++) {
      go('swamp')
      expect(now().sort()).toEqual([...off].sort())
      go('alpine')
      expect(now()).toEqual(on)
    }
    // It is the Mire's own cloud look that keeps them out: a host who turns that off has them there too.
    go('swamp'); params.set(mireSporeVeil.def.id, 0)
    for (const v of now()) expect(off).not.toContain(v)
  })

  // The painted sky (#954) stands in for the march below High: a cloud that kept its old light there would dim with every step down.
  it('reach the painted sky as they reach the march, on every world', () => {
    const rgb: [number, number, number] = [0.3, 0.4, 0.5], light = createDeckLight()
    const { clouds, perFrame } = marchSource(THREE.WGSLNodeBuilder, false, { skySun: true, groundLight: true }, { sky: { params: currentSkyParams(), intensity: sunIntensity.value, zenith: rgb, toward: rgb, twilight: rgb, aurora: rgb } })
    const vectors = perFrame.filter(n => n.value instanceof THREE.Vector3 || n.value instanceof THREE.Vector4)
    let renderId = 0
    for (const { id } of PLANETS) for (const [sun, ground] of [[0.3, 0.5], [1, 1], [0, 0]]) {
      applyPlanet(id, 1, { source: 'preset' })
      Object.assign(clouds, { look: Number(params.get('terrain.look')!.value) })
      Object.assign(clouds.sky as object, { params: currentSkyParams(), intensity: sunIntensity.value })
      params.set(postCloudSun.def.id, sun); params.set(postCloudGround.def.id, ground)
      renderId++
      const marched = vectors.map(n => { n.update({ renderId }); return (n.value as THREE.Vector4).toArray().join() })
      deckSunLights({ clouds, sunDirection: { x: 0.6, y: 0.5, z: 0.62 }, eye: { x: 0, y: 40, z: 0 } } as unknown as PaintedDeckSource, deckPlacement(clouds as never).base, light)
      expect(marched, `${id} sun ${sun}`).toContain(light.skySun.toArray().join())
      expect(marched, `${id} ground ${ground}`).toContain(light.ground.toArray().join())
    }
  })
})
