/**
 * Falling snow, rain and ash (#954, src/world/weather/fall/). Each case names the fault a player would see.
 * How hard, how fast and how many are tuned by eye and are not held here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { keepFallVoice } from '../../src/audio/fallVoice'
import { PLANET_LORE } from '../../src/world/planetFacts'
import { setCopyDeviceForTest } from '../../src/core/midPassCopy'
import type { Terrain } from '../../src/world/Terrain'
import { FALL_OVER_RIVER, WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { orderFor, trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { type AshField, ashField, ashShare } from '../../src/world/weather/fall/ashFall'
import { type FallSky, FallingWeather } from '../../src/world/weather/fall/FallingWeather'
import { CARRY_TALL, CARRY_WIDE, GRADES, LAYERS, VEIL_TALL, VEIL_WIDE, carry, fittedBox, squallShare, squallsAt } from '../../src/world/weather/fall/fallMath'
import { FALL_LOOKS, type FallPlace, fallAmount, fallLookFor } from '../../src/world/weather/fall/looks'
import { fallNow } from '../../src/world/weather/fall/fallNow'
import { fallCount, fallHold, fallVeils, weatherFall } from '../../src/world/weather/fall/params'
import { type WeatherAt, type WeatherState, emptyWeather } from '../../src/world/weather/weatherState'
import { validateShaderMesh } from '../lib/shaderScope'

const ALPINE = RECIPE_IDS.indexOf('alpine'), MOON = RECIPE_IDS.indexOf('moon')
const open: FallPlace = { rain: 1, cover: 0.9, top: 300, ash: 1, y: 40, snowLine: Infinity, enclosure: 0, submerged: false }

const made: FallingWeather[] = []
function world(options: { prepare?: (label: string, apply: () => void) => void; liquid?: number; vehicle?: unknown; backend?: 'webgpu' | 'webgl'; weather?: Partial<WeatherAt> | null } = {}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  camera.position.set(10, 40, -20)
  const terrain = { size: 2048, wrapSize: 2048, heightAt: () => 0, liquidHeightAt: () => options.liquid ?? -Infinity } as unknown as Terrain
  const sky = {
    horizonColor: new THREE.Color(0.4, 0.5, 0.6), sunColor: new THREE.Color(3, 3, 3), lightDirection: new THREE.Vector3(0, 1, 0),
  } as unknown as FallSky
  const game = { scene, camera, backend: options.backend ?? 'webgpu', ...options.prepare ? { quality: { preparePostChange: options.prepare } } : {} }
  const said: WeatherAt = { ...emptyWeather(), rain: 1, cover: 0.7, base: 300, top: 500, windX: 3, windZ: 1, ...options.weather }
  const state = { at: (_x: number, _z: number, _t?: number, out = emptyWeather()) => Object.assign(out, said) } as Pick<WeatherState, 'at'>
  const fall = new FallingWeather(game as never, terrain, sky, () => (options.vehicle ?? null) as never, () => options.weather === null ? null : state)
  made.push(fall)
  return { scene, camera, fall }
}

afterEach(() => {
  for (const fall of made.splice(0)) fall.dispose()
  for (const param of [weatherFall, fallHold, fallCount, fallVeils]) params.set(param.def.id, param.def.default)
  params.set('terrain.look', params.get('terrain.look')!.def.default)
  setCopyDeviceForTest(undefined)
})

describe('falling weather switched off', () => {
  it('is off unless asked for, and then makes nothing at all', () => {
    expect(weatherFall.def.default).toBe(0)
    params.set('terrain.look', ALPINE); params.set(fallHold.def.id, 1)
    const tracked = trackedAcrossWater().size
    const { scene, fall } = world()
    fall.update(1 / 60)
    expect(scene.children).toHaveLength(0)
    expect([...fall.precompileMeshes(), ...fall.precompileQualityMeshes()]).toHaveLength(0)
    expect(trackedAcrossWater().size).toBe(tracked)
    // Not one audio node either: the context is never touched.
    const context = new Proxy({}, { get() { throw new Error('an audio node was made') } }) as BaseAudioContext
    expect(keepFallVoice(undefined, context, {} as AudioNode)).toBeUndefined()
  })

  it('takes everything with it when it is switched off in play', () => {
    params.set('terrain.look', ALPINE); params.set(fallHold.def.id, 1); params.set(weatherFall.def.id, 2)
    const tracked = trackedAcrossWater().size
    const { scene, fall } = world()
    fall.update(1 / 60)
    expect(scene.children).toHaveLength(2)
    params.set(weatherFall.def.id, 0)
    fall.update(1 / 60)
    expect(scene.children).toHaveLength(0)
    expect(trackedAcrossWater().size).toBe(tracked)
    expect(fallNow).toMatchObject({ amount: 0, built: false })
  })

  it('waits for the settings veil, so no shader is built in view', () => {
    params.set('terrain.look', ALPINE)
    const waiting: (() => void)[] = []
    const prepare = vi.fn((_label: string, apply: () => void) => { waiting.push(apply) })
    const { scene, fall } = world({ prepare })
    params.set(weatherFall.def.id, 1)
    fall.update(1 / 60); fall.update(1 / 60)
    expect(prepare).toHaveBeenCalledOnce()
    expect(scene.children).toHaveLength(0)
    waiting.pop()!()
    expect(scene.children).toHaveLength(1)
    params.set(weatherFall.def.id, 0)
    fall.update(1 / 60)
    waiting.pop()!()
    expect(scene.children).toHaveLength(0)
  })

  it('builds once for two changes behind one veil', () => {
    params.set('terrain.look', ALPINE)
    const waiting: (() => void)[] = []
    const { fall } = world({ prepare: (_label, apply) => { waiting.push(apply) } })
    params.set(weatherFall.def.id, 1); fall.update(1 / 60)
    params.set(weatherFall.def.id, 2); fall.update(1 / 60)
    expect(waiting).toHaveLength(2)
    waiting[0]()
    const built = [...fall.meshes]
    expect(built).toHaveLength(2)
    waiting[1]()
    expect(fall.meshes).toEqual(built)
  })

  it('is neither built nor heard at a level that draws none, and comes with the climb', () => {
    params.set('terrain.look', ALPINE); params.set(fallHold.def.id, 1); params.set(weatherFall.def.id, 2)
    params.set(fallCount.def.id, 0); params.set(fallVeils.def.id, 0)
    const veil = vi.fn()
    const { scene, fall } = world({ prepare: veil })
    fall.update(1 / 60)
    expect(scene.children).toHaveLength(0)
    const silent = new Proxy({}, { get() { throw new Error('an audio node was made') } }) as BaseAudioContext
    expect(keepFallVoice(undefined, silent, {} as AudioNode)).toBeUndefined()
    // A level with flakes and no curtains, then one with both: each under the climb's own cover.
    params.set(fallCount.def.id, 900); fall.prepareClimb()
    expect(fall.meshes.map(m => m.name)).toEqual(['falling-flakes'])
    params.set(fallVeils.def.id, 8); fall.prepareClimb()
    const built = [...fall.meshes]
    expect(built.map(m => m.name)).toEqual(['falling-flakes', 'falling-curtains'])
    fall.update(1 / 60)
    expect(fallNow.amount).toBeGreaterThan(0)
    // Shed in play: unseen and silent at once, but kept, so the climb back in play builds nothing in view.
    params.set(fallCount.def.id, 0); params.set(fallVeils.def.id, 0)
    fall.update(1 / 60)
    expect(built.map(m => m.visible)).toEqual([false, false])
    expect(fallNow.amount).toBe(0)
    params.set(fallCount.def.id, 900); params.set(fallVeils.def.id, 8)
    fall.update(1 / 60)
    expect(fall.meshes).toEqual(built)
    expect(veil).not.toHaveBeenCalled()
  })
})

describe('falling weather', () => {
  it('is already falling on the first frame of a scene', () => {
    params.set('terrain.look', ALPINE); params.set(fallHold.def.id, 1); params.set(weatherFall.def.id, 1)
    const { fall } = world()
    fall.update(1 / 60)
    const first = fallNow.amount
    expect(fall.meshes[0].visible).toBe(true)
    for (let i = 0; i < 120; i++) fall.update(1 / 60)
    expect(first).toBeGreaterThan(0)
    expect(fallNow.amount).toBeCloseTo(first, 6)
  })

  it('comes on from nothing when the weather turns', () => {
    params.set('terrain.look', ALPINE); params.set(fallHold.def.id, 0); params.set(weatherFall.def.id, 1)
    const { fall } = world()
    fall.update(1 / 60)
    expect(fall.meshes[0].visible).toBe(false)
    params.set(fallHold.def.id, 0.1)
    for (let i = 0; i < 600; i++) fall.update(1 / 60)
    expect(fall.meshes[0].visible).toBe(true)
  })

  it('draws behind the water when the lens is under it, and leaves nothing registered', () => {
    params.set('terrain.look', ALPINE); params.set(weatherFall.def.id, 3)
    const { fall } = world()
    const meshes = fall.meshes
    expect(meshes).toHaveLength(2)
    for (const mesh of meshes) {
      expect((mesh.material as THREE.Material).transparent).toBe(true)
      expect(trackedAcrossWater().get(mesh)).toBe('above')
      expect(mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
      expect(orderFor(mesh.renderOrder, true)).toBeLessThan(WATER_RENDER_ORDER)
    }
    fall.dispose()
    for (const mesh of meshes) expect(trackedAcrossWater().has(mesh)).toBe(false)
  })

  it('draws after the clouds and before a vehicle\'s glass, so cloud behind it cannot cover it', () => {
    params.set('terrain.look', ALPINE); params.set(weatherFall.def.id, 2)
    const { fall } = world()
    expect(fall.meshes).toHaveLength(2)
    for (const mesh of fall.meshes) {
      // Cloud and fog go over all that is drawn up to here (CloudBackdrop.ts afterWater); a wing's tint is the first glass, at -1.
      expect(mesh.renderOrder, mesh.name).toBeGreaterThan(WATER_RENDER_ORDER + FALL_OVER_RIVER)
      expect(mesh.renderOrder, mesh.name).toBeLessThan(-1)
    }
  })

  it('every preview builds its shaders for WebGPU and WebGL 2', () => {
    params.set('terrain.look', ALPINE)
    for (const preview of [1, 2, 3]) {
      params.set(weatherFall.def.id, preview)
      const { fall } = world()
      expect(fall.meshes).toHaveLength(preview === 1 ? 1 : 2)
      for (const mesh of fall.meshes) expect(validateShaderMesh(mesh), `${mesh.name}, preview ${preview}`).toEqual([])
    }
  })

  it('draws no curtain where it would end in a hard line or leave the view behind it unsmoothed', () => {
    params.set('terrain.look', ALPINE); params.set(fallHold.def.id, 1); params.set(weatherFall.def.id, 3)
    // A phone makes no copy of the scene's depth to fade against.
    setCopyDeviceForTest({ webkit: false, touch: true })
    expect(world().fall.meshes.map(m => m.name)).toEqual(['falling-flakes'])
    setCopyDeviceForTest({ webkit: false, touch: false })
    // WebGL 2 cannot leave the motion of what is behind a curtain alone.
    expect(world({ backend: 'webgl' }).fall.meshes.map(m => m.name)).toEqual(['falling-flakes'])
    const { fall } = world(), curtains = fall.meshes[1]
    fall.update(1 / 60)
    expect(curtains.visible).toBe(true)
    params.set('fx.softParticles', 0)
    fall.update(1 / 60)
    params.set('fx.softParticles', 1)
    expect(curtains.visible).toBe(false)
  })

  it('never falls under water or on an airless world', () => {
    params.set(fallHold.def.id, 1); params.set(weatherFall.def.id, 1)
    params.set('terrain.look', ALPINE)
    const sunk = world({ liquid: 60 })
    sunk.fall.update(1 / 60)
    expect(sunk.fall.meshes[0].visible).toBe(false)
    params.set('terrain.look', MOON)
    const moon = world()
    moon.fall.update(1 / 60)
    expect(moon.fall.meshes[0].visible).toBe(false)
    expect(fallNow.amount).toBe(0)
  })

  it('falls through the cloud from its top and never over it, whatever this player has done to the picture of it', () => {
    params.set('terrain.look', ALPINE); params.set(fallHold.def.id, 1); params.set(weatherFall.def.id, 2)
    const sliders = ['post.cloudBase', 'post.cloudDepth'].map(id => params.get(id)!)
    for (const slider of sliders) params.set(slider.def.id, slider.def.max!)
    try {
      // The camera is at 40 m: under the cloud, on a summit inside it, and on one that stands out of it.
      for (const [base, top, falls] of [[300, 500, true], [10, 300, true], [10, 30, false]] as const) {
        const { fall } = world({ weather: { base, top } })
        fall.update(1 / 60)
        expect(fall.meshes.map(m => m.visible), `cloud from ${base} to ${top}`).toEqual([falls, falls])
        expect(fallNow.amount > 0).toBe(falls)
        // What is drawn ends where what is heard does: a cut at the base would leave a summit the sound of snow and none to see.
        if (falls) expect((fall as unknown as { u: { between: { value: THREE.Vector2 } } }).u.between.value.y).toBe(top)
      }
    } finally { for (const slider of sliders) params.set(slider.def.id, slider.def.default) }
    // No world, as in the lobby: no weather to fall.
    const { fall } = world({ weather: null })
    fall.update(1 / 60)
    expect(fall.meshes[0].visible).toBe(false)
  })

  it('keeps out of the driven cockpit on dry land, where the water cutout is switched off', () => {
    params.set('terrain.look', ALPINE); params.set(weatherFall.def.id, 1)
    const { fall } = world({ vehicle: { kind: 'buggy', object: { matrixWorld: new THREE.Matrix4().makeTranslation(5, 1, 5) } } })
    const inside = fall as unknown as { refreshCockpit(): void; dryBox: THREE.Vector4 }
    inside.refreshCockpit()
    expect(inside.dryBox.w).toBe(1)
  })

  it('knows the driver\'s seat from a lens outside, where the see-through nose hides nothing', () => {
    params.set('terrain.look', ALPINE); params.set(weatherFall.def.id, 1)
    const { camera, fall } = world({ vehicle: { kind: 'buggy', object: { matrixWorld: new THREE.Matrix4().makeTranslation(5, 1, 5) } } })
    const seen = fall as unknown as { refreshCockpit(): void; drySeat: THREE.Vector4 }
    // The driver's eye is 0.94 m over the buggy's origin (vehicleCutout.ts).
    for (const [y, z, seated] of [[1.94, 5, 1], [3.5, 12, 0]] as const) {
      camera.position.set(5, y, z)
      camera.updateMatrixWorld()
      seen.refreshCockpit()
      expect(seen.drySeat.w, `lens at ${y}, ${z}`).toBe(seated)
    }
  })
})

describe('what falls where', () => {
  it('is what the planet card says', () => {
    for (const id of ['alpine', 'archipelago', 'volcanic', 'ice', 'obsidian'] as const) {
      expect(PLANET_LORE[id].weather[0]).toMatch(/fall|rain|dust/i)
      expect(fallLookFor(id), id).not.toBeNull()
    }
    // "Bone dry" and "None".
    expect(fallLookFor('desert')).toBeNull()
    expect(fallLookFor('moon')).toBeNull()
  })

  it('stops in a cave, under water, above the clouds and under a clear sky', () => {
    for (const [id, look] of Object.entries(FALL_LOOKS)) {
      expect(fallAmount(look, { ...open, enclosure: 1 }, 1), id).toBe(0)
      expect(fallAmount(look, { ...open, submerged: true }, 1), id).toBe(0)
      if (look.source !== 'cloud') continue
      expect(fallAmount(look, open), id).toBeGreaterThan(0)
      expect(fallAmount(look, { ...open, y: open.top + 1 }), id).toBe(0)
      expect(fallAmount(look, { ...open, cover: 0 }), id).toBe(0)
    }
    // Ice crystals are the other way about: they need the clear sky.
    expect(fallAmount(FALL_LOOKS.ice!, { ...open, rain: 0, cover: 0 })).toBeGreaterThan(0)
    expect(fallAmount(FALL_LOOKS.ice!, open)).toBe(0)
  })

  it('ash falls down the wind from what throws it, and none far up the wind', () => {
    const wrap = 2048, crater = { x: 900, z: 100, rimRadius: 120, rimHeight: 260, lake: null }
    const vents = [{ x: 910, y: 240, z: 90, kind: 'smoke', size: 5 }, { x: -300, y: 40, z: 700, kind: 'smoke', size: 5 }, { x: 0, y: 5, z: 0, kind: 'embers', size: 3 }]
    const field: AshField = ashField({ vents: () => vents, summit: () => crater, wrapSize: wrap } as never)
    // The crater and the cone outside it; not the smoke inside the crater, nor a river's embers.
    expect(field.sources).toHaveLength(2)
    for (const heading of [0, 1.1, 2.6, 4.4]) {
      const at = (along: number, across = 0) => ashShare(field, crater.x + Math.cos(heading) * along - Math.sin(heading) * across,
        crater.z + Math.sin(heading) * along + Math.cos(heading) * across, heading, 0.5, wrap)
      expect(at(0)).toBeGreaterThan(0.9)
      expect(at(450)).toBeGreaterThan(at(-450))
    }
    // With only the crater to look at: nothing far up the wind or far to the side, and calm air keeps it close.
    const alone: AshField = { ...field, sources: field.sources.slice(0, 1) }
    expect(ashShare(alone, crater.x - 500, crater.z, 0, 0.5, wrap)).toBe(0)
    expect(ashShare(alone, crater.x + 200, crater.z + 800, 0, 0.5, wrap)).toBeLessThan(0.05)
    expect(ashShare(alone, crater.x + 500, crater.z, 0, 0, wrap)).toBe(0)
    // The plume crosses the seam of the world whole.
    expect(ashShare(alone, wrap / 2, 100, 0, 0.5, wrap)).toBeCloseTo(ashShare(alone, -wrap / 2, 100, 0, 0.5, wrap), 9)
    // A world with nothing that smokes has no ash.
    expect(ashShare(ashField({} as never), 0, 0, 0, 0.5, wrap)).toBe(0)
    expect(fallAmount(FALL_LOOKS.volcanic!, { ...open, ash: 0 })).toBe(0)
    expect(fallAmount(FALL_LOOKS.volcanic!, { ...open, rain: 0, cover: 0 })).toBeGreaterThan(0)
  })

  it('snows harder above the snow line, and a broken value draws nothing', () => {
    const snow = FALL_LOOKS.alpine!
    expect(fallAmount(snow, { ...open, snowLine: 100, y: 220 })).toBeGreaterThan(fallAmount(snow, { ...open, snowLine: 100, y: 5 }))
    for (const key of ['rain', 'cover', 'y'] as const) {
      const v = fallAmount(snow, { ...open, snowLine: 100, [key]: NaN })
      expect(Number.isFinite(v) && v >= 0 && v <= 1, key).toBe(true)
    }
  })
})

describe('where the flakes are', () => {
  const place = (home: number, carried: number, camera: number, box: number) => {
    const v = (home * box + carried - camera) / box
    return v - Math.floor(v)
  }
  /** How far apart two places in a repeating box are. */
  const apart = (a: number, b: number) => { const d = Math.abs(a - b) % 1; return Math.min(d, 1 - d) }

  it('stay put as the camera crosses the seam of the world', () => {
    for (const wrap of [500, 1024, 2048, 4096]) {
      const box = fittedBox(wrap)
      for (const boxes of [...LAYERS, VEIL_WIDE]) {
        expect(apart(place(0.37, 5.1, wrap / 2, boxes * box), place(0.37, 5.1, -wrap / 2, boxes * box))).toBeLessThan(1e-6)
      }
    }
  })

  it('do not jump when the carried distance starts again', () => {
    const box = fittedBox(2048)
    for (const boxes of [...LAYERS, VEIL_WIDE]) {
      expect(apart(place(0.2, 0, 3, boxes * box), place(0.2, CARRY_WIDE * box, 3, boxes * box))).toBeLessThan(1e-6)
    }
    for (let grade = 2; grade < 2 + GRADES; grade++) for (const boxes of LAYERS) {
      expect(apart(place(0.2, 0, 3, boxes * box), place(0.2, -CARRY_TALL * box * grade / GRADES, 3, boxes * box))).toBeLessThan(1e-6)
    }
    // The curtains sink at a third.
    expect(apart(place(0.2, 0, 3, VEIL_TALL * box), place(0.2, -CARRY_TALL * box / GRADES, 3, VEIL_TALL * box))).toBeLessThan(1e-6)
    const at = { x: 1, y: 1, z: 1 }
    carry(at, NaN, Infinity, 2, 0.016, box)
    expect(Number.isFinite(at.x + at.y + at.z)).toBe(true)
  })

  it('squalls are the same for two players and match across the seam', () => {
    const wrap = 2048, make = () => squallsAt(wrap, 1.1, 90, 5000, { ax: 0, az: 0, bx: 0, bz: 0, phaseA: 0, phaseB: 0 })
    const a = make(), b = make()
    expect(a).toEqual(b)
    expect(squallShare(a, -wrap / 2, 40, 0.8)).toBeCloseTo(squallShare(a, wrap / 2, 40, 0.8), 6)
    for (let x = 0; x < 400; x += 7) {
      const v = squallShare(a, x, 3 * x, 0.8)
      expect(v).toBeGreaterThanOrEqual(0.2 - 1e-9)
      expect(v).toBeLessThanOrEqual(1)
    }
  })
})
